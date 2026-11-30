"""Correlate property acknowledgements with delayed browser editor requests."""

import json

import pytest

from app.models import ItemActionResultPacket


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "outcome", ["accepted", "missing", "denied", "unsupported", "limited"]
)
async def test_item_update_returns_request_id_on_every_outcome(
    world, monkeypatch, outcome
):
    owner = world.join("Builder", x=40, y=40)
    item = world.server.item_service.default_item(owner, "widget")
    world.server.item_service.add_item(item)
    packet = dict(
        type="item_update",
        itemId=item.id,
        requestId="item-property-9",
        params={"endX": 40},
    )
    if outcome == "missing":
        packet["itemId"] = "missing"
    elif outcome == "denied":
        owner.permissions = set()
    elif outcome == "unsupported":
        packet["params"] = {"endX": 41}
    elif outcome == "limited":
        monkeypatch.setattr(world.server, "_consume_rate_limit", lambda *_: False)

    await world.server._handle_message(owner, json.dumps(packet))

    result = world.transport.last_packet_of_type(owner, ItemActionResultPacket)
    assert result.requestId == "item-property-9"
    assert result.ok == (outcome == "accepted")


@pytest.mark.asyncio
async def test_open_editor_can_continue_after_player_moves(world):
    owner = world.join("Builder", x=20, y=20)
    item = world.server.item_service.default_item(owner, "widget")
    world.server.item_service.add_item(item)

    async def send(packet):
        await world.server._handle_message(owner, json.dumps(packet))

    await send(dict(type="item_edit", itemId=item.id))
    owner.x = 21
    await send(dict(type="item_update", itemId=item.id, title="Away", requestId="edit"))
    assert world.transport.last_packet_of_type(owner, ItemActionResultPacket).ok
    assert world.server.item_service.items[item.id].title == "Away"
    await send(dict(type="item_edit"))
    await send(dict(type="item_update", itemId=item.id, title="Closed"))
    assert not world.transport.last_packet_of_type(owner, ItemActionResultPacket).ok


@pytest.mark.asyncio
async def test_editor_requires_access_and_rechecks_permissions(world):
    owner = world.join("Builder", x=20, y=20)
    item = world.server.item_service.default_item(owner, "widget")
    world.server.item_service.add_item(item)
    owner.x = 21
    await world.server._handle_message(
        owner, json.dumps(dict(type="item_edit", itemId=item.id))
    )
    assert owner.editing_item_id is None
    owner.x = 20
    await world.server._handle_message(
        owner, json.dumps(dict(type="item_edit", itemId=item.id))
    )
    owner.x = 21
    owner.permissions = set()
    await world.server._handle_message(
        owner, json.dumps(dict(type="item_update", itemId=item.id, title="Forbidden"))
    )
    assert not world.transport.last_packet_of_type(owner, ItemActionResultPacket).ok


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["pickup", "delete"])
async def test_item_changes_revoke_editor_access(world, action):
    editor = world.join("Builder", x=20, y=20)
    other = world.join("Other", x=20, y=20)
    item = world.server.item_service.default_item(editor, "widget")
    world.server.item_service.add_item(item)
    await world.server._handle_message(
        editor, json.dumps(dict(type="item_edit", itemId=item.id))
    )
    assert editor.editing_item_id == item.id
    await world.server._handle_message(
        other, json.dumps(dict(type="item_" + action, itemId=item.id))
    )
    assert editor.editing_item_id is None
