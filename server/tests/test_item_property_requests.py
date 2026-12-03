"""Correlate property acknowledgements with delayed browser editor requests."""

import json

import pytest

from app.models import ItemActionResultPacket


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "outcome", ["accepted", "missing", "denied", "carried", "unsupported", "limited"]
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
        fieldEdit=dict(
            field="width", operation="set", value=1, expectedVersion=item.version
        ),
    )
    if outcome == "missing":
        packet["itemId"] = "missing"
    elif outcome == "denied":
        owner.permissions = set()
    elif outcome == "carried":
        item.carrierId = world.join("Other", x=40, y=40).id
    elif outcome == "unsupported":
        packet["fieldEdit"]["value"] = 2
    elif outcome == "limited":
        monkeypatch.setattr(world.server, "_consume_rate_limit", lambda *_: False)

    await world.server._handle_message(owner, json.dumps(packet))

    result = world.transport.last_packet_of_type(owner, ItemActionResultPacket)
    assert result.requestId == "item-property-9"
    assert result.ok == (outcome == "accepted")


@pytest.mark.parametrize(
    ("permission", "is_owner", "allowed"),
    [
        ("item.edit.own", True, True),
        ("item.edit.own", False, False),
        ("item.edit.any", False, True),
    ],
)
async def test_update_from_another_floor_checks_edit_permission(
    world, permission, is_owner, allowed
):
    owner = world.join("Builder")
    item = world.server.item_service.default_item(owner, "widget")
    world.server.item_service.add_item(item)
    editor = owner if is_owner else world.join("Editor")
    editor.x, editor.y, editor.z = 10, 11, 5
    editor.permissions = {permission}
    await world.server._handle_message(
        editor,
        json.dumps(
            dict(
                type="item_update",
                itemId=item.id,
                fieldEdit=dict(
                    field="title",
                    operation="set",
                    value="Away",
                    expectedVersion=item.version,
                ),
            )
        ),
    )
    result = world.transport.last_packet_of_type(editor, ItemActionResultPacket)
    assert result.ok is allowed
    assert world.server.item_service.items[item.id].title == (
        "Away" if allowed else item.title
    )


@pytest.mark.parametrize("action", ["pickup", "delete"])
async def test_pickup_and_delete_still_require_proximity(world, action):
    owner = world.join("Builder")
    item = world.server.item_service.default_item(owner, "widget")
    world.server.item_service.add_item(item)
    owner.x += 1
    await world.server._handle_message(
        owner, json.dumps(dict(type=f"item_{action}", itemId=item.id))
    )
    result = world.transport.last_packet_of_type(owner, ItemActionResultPacket)
    assert not result.ok
    assert result.message == "Item is not on your square."
