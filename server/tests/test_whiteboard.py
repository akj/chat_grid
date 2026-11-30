"""Shared board messages use authorized actions and stable entry identities."""

import asyncio
import json

import pytest

from app.item_catalog import get_item_definition, ITEM_TYPE_EDITABLE_PROPERTIES
from app.models import (
    ItemActionResultPacket,
    ItemUseSoundPacket,
    WhiteboardResultPacket,
)


def board(world, owner):
    item = world.server.item_service.default_item(owner, "whiteboard")
    world.server.item_service.add_item(item)
    return item


async def change(world, actor, item, action="add", **fields):
    await world.server._handle_message(
        actor,
        json.dumps(
            {
                "type": "whiteboard_action",
                "itemId": item.id,
                "requestId": "test",
                "action": action,
                **fields,
            }
        ),
    )
    return world.transport.last_packet_of_type(actor, WhiteboardResultPacket)


@pytest.mark.asyncio
async def test_board_opens_through_authorized_use_and_secondary_without_sounds(world):
    owner = world.join("owner")
    visitor = world.join("visitor", permissions={"item.use"})
    item = board(world, owner)
    for packet in ("item_use", "item_secondary_use"):
        await world.server._handle_message(
            visitor, json.dumps({"type": packet, "itemId": item.id})
        )
        result = world.transport.last_packet_of_type(visitor, ItemActionResultPacket)
        assert result.ok and result.itemId == item.id and result.message == ""
    assert not world.transport.packets_to(owner)
    definition = get_item_definition("whiteboard")
    assert (
        definition.emit_sound is None
        and definition.use_sound == "sounds/whiteboard.ogg"
    )
    assert ITEM_TYPE_EDITABLE_PROPERTIES["whiteboard"] == ("title",)


@pytest.mark.asyncio
async def test_visitors_append_and_remove_by_id_without_losing_other_messages(world):
    owner = world.join("owner")
    one = world.join("one", permissions={"item.use"})
    two = world.join("two", permissions={"item.use"})
    item = board(world, owner)
    results = await asyncio.gather(
        change(world, one, item, text="first"),
        change(world, two, item, text="second"),
    )
    assert all(result.ok for result in results)
    first, second = item.params["entries"]
    assert first["id"] != second["id"]
    assert [entry["text"] for entry in item.params["entries"]] == ["first", "second"]
    assert (await change(world, one, item, "remove", entryId=first["id"])).ok
    stale = await change(world, two, item, "remove", entryId=first["id"])
    assert not stale.ok
    assert item.params["entries"] == [second]
    assert not world.transport.packets_of_type(owner, WhiteboardResultPacket)
    sounds = world.transport.packets_of_type(owner, ItemUseSoundPacket)
    assert [(s.itemId, s.sound, s.x, s.y, s.z) for s in sounds] == [
        (item.id, "sounds/whiteboard.ogg", item.x, item.y, item.z)
    ] * 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", ["permission", "distance", "carrier", "blank", "length", "quota"]
)
async def test_board_rejects_invalid_or_unavailable_mutations(world, failure):
    owner = world.join("owner")
    visitor = world.join("visitor", permissions={"item.use"})
    item = board(world, owner)
    text = "hello"
    if failure == "permission":
        visitor.permissions.clear()
    elif failure == "distance":
        visitor.x += 1
    elif failure == "carrier":
        item.carrierId = owner.id
    elif failure == "blank":
        text = " \t "
    elif failure == "length":
        text = "x" * 256
    else:
        world.server.rate_limits["item_updates"] = (1, 10000)
        world.server._consume_rate_limit(visitor, "item_updates")
    assert not (await change(world, visitor, item, text=text)).ok
    assert item.params["entries"] == []
    assert not world.transport.packets_of_type(owner, ItemUseSoundPacket)


@pytest.mark.asyncio
async def test_board_limits_and_owner_property_updates_preserve_message_actions(world):
    owner = world.join("owner")
    item = board(world, owner)
    world.server.rate_limits["item_updates"] = (100, 10000)
    for _ in range(20):
        assert (await change(world, owner, item, text="x" * 255)).ok
    assert not (await change(world, owner, item, text="too many")).ok
    assert len(item.params["entries"]) == 20
    await world.server._handle_message(
        owner,
        json.dumps(
            {
                "type": "item_update",
                "itemId": item.id,
                "params": {"entries": []},
            }
        ),
    )
    assert not world.transport.last_packet_of_type(owner, ItemActionResultPacket).ok
    assert len(item.params["entries"]) == 20


@pytest.mark.asyncio
async def test_remove_checks_the_message_shown_by_the_confirmation(world):
    owner = world.join("owner")
    visitor = world.join("visitor", permissions={"item.use"})
    item = board(world, owner)
    item.params["entries"] = [{"id": "entry", "text": "new wording"}]
    stale = await change(
        world, visitor, item, "remove", entryId="entry", expectedText="old wording"
    )
    assert not stale.ok
    assert item.params["entries"] == [{"id": "entry", "text": "new wording"}]
    assert (
        await change(
            world, visitor, item, "remove", entryId="entry", expectedText="new wording"
        )
    ).ok


@pytest.mark.asyncio
async def test_any_visitor_replaces_a_message_when_full_without_changing_its_id(world):
    owner = world.join("owner")
    visitor = world.join("visitor", permissions={"item.use"})
    item = board(world, owner)
    item.params["entries"] = [
        {"id": f"entry-{index}", "text": f"message {index}"} for index in range(20)
    ]
    original = [dict(entry) for entry in item.params["entries"]]
    result = await change(
        world,
        visitor,
        item,
        "replace",
        entryId="entry-3",
        expectedText="message 3",
        text="x" * 255,
    )
    assert result.ok and result.message == "Message replaced."
    assert len(item.params["entries"]) == 20
    assert item.params["entries"][3] == {"id": "entry-3", "text": "x" * 255}
    assert item.params["entries"][:3] == original[:3]
    assert item.params["entries"][4:] == original[4:]
    sounds = world.transport.packets_of_type(owner, ItemUseSoundPacket)
    assert len(sounds) == 1 and sounds[0].sound == "sounds/whiteboard.ogg"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure",
    [
        "removed",
        "changed",
        "missing_original",
        "blank",
        "length",
        "permission",
        "distance",
    ],
)
async def test_rejected_replacement_preserves_contents_and_stays_silent(world, failure):
    owner = world.join("owner")
    visitor = world.join("visitor", permissions={"item.use"})
    item = board(world, owner)
    item.params["entries"] = [{"id": "entry", "text": "original"}]
    fields = {"entryId": "entry", "expectedText": "original", "text": "replacement"}
    if failure == "removed":
        item.params["entries"] = []
    elif failure == "changed":
        item.params["entries"][0]["text"] = "someone else's update"
    elif failure == "missing_original":
        fields.pop("expectedText")
    elif failure == "blank":
        fields["text"] = "  "
    elif failure == "length":
        fields["text"] = "x" * 256
    elif failure == "permission":
        visitor.permissions.clear()
    else:
        visitor.x += 1
    original = [dict(entry) for entry in item.params["entries"]]
    assert not (await change(world, visitor, item, "replace", **fields)).ok
    assert item.params["entries"] == original
    assert not world.transport.packets_of_type(owner, ItemUseSoundPacket)


@pytest.mark.asyncio
async def test_board_content_persists_and_duplicate_is_independent(
    make_world, tmp_path
):
    path = tmp_path / "items.json"
    world = make_world(state_file=path)
    owner = world.join("owner")
    item = board(world, owner)
    assert (await change(world, owner, item, text="Keep this")).ok
    await world.server._handle_message(
        owner, json.dumps({"type": "item_duplicate", "itemId": item.id})
    )
    copies = [
        candidate
        for candidate in world.server.items.values()
        if candidate.id != item.id
    ]
    assert len(copies) == 1 and copies[0].params == item.params
    assert (
        await change(
            world, owner, item, "remove", entryId=item.params["entries"][0]["id"]
        )
    ).ok
    assert copies[0].params["entries"][0]["text"] == "Keep this"
    world.server.item_service.save_state()
    restarted = make_world(state_file=path)
    assert restarted.server.items[copies[0].id].params == copies[0].params
    assert restarted.server.items[item.id].params["entries"] == []


@pytest.mark.asyncio
async def test_whiteboard_mutation_waits_for_exclusive_world_operation(world):
    owner = world.join("owner")
    item = board(world, owner)
    async with world.server._world_gate.operation(exclusive=True):
        task = asyncio.create_task(change(world, owner, item, text="after restore"))
        await asyncio.sleep(0)
        assert not task.done() and item.params["entries"] == []
    assert (await task).ok


def test_whiteboard_interaction_limits_are_published_from_the_definition(world):
    from app.items.types.whiteboard.definition import MAX_ENTRIES, MAX_MESSAGE_LENGTH

    definition = next(
        entry
        for entry in world.server._build_ui_definitions()["itemTypes"]
        if entry["type"] == "whiteboard"
    )
    assert definition["interactionMetadata"] == {
        "maxEntries": MAX_ENTRIES,
        "maxMessageLength": MAX_MESSAGE_LENGTH,
        "secondaryUse": True,
    }
