"""Sign reading, ownership, and length validation."""

import json

import pytest

from app.item_catalog import ITEM_TYPE_EDITABLE_PROPERTIES, ITEM_TYPE_PROPERTY_METADATA
from app.item_service import ItemService
from app.models import ItemActionResultPacket


@pytest.mark.asyncio
async def test_sign_reads_only_to_user_and_preserves_long_text_on_reload(
    world, tmp_path
):
    owner = world.join("Owner")
    reader = world.join("Reader", permissions={"item.use", "item.edit.own"})
    observer = world.join("Observer")
    item = world.server.item_service.default_item(owner, "sign")
    world.server.item_service.add_item(item)
    text = "x" * 1000
    await world.server._handle_message(
        owner,
        json.dumps(
            {
                "type": "item_update",
                "itemId": item.id,
                "fieldEdit": {
                    "field": "text",
                    "operation": "set",
                    "value": text,
                    "expectedVersion": item.version,
                },
            }
        ),
    )
    assert world.transport.last_packet_of_type(owner, ItemActionResultPacket).ok
    world.transport.clear()
    await world.server._handle_message(
        reader, json.dumps({"type": "item_use", "itemId": item.id})
    )
    result = world.transport.last_packet_of_type(reader, ItemActionResultPacket)
    assert result.ok and result.message == text
    assert world.transport.packets_to(observer) == []
    assert world.transport.packets_to(owner) == []

    state_file = tmp_path / "items.json"
    service = ItemService(state_file=state_file)
    service.add_item(world.server.items[item.id])
    service.save_state()
    assert ItemService(state_file=state_file).items[item.id].params == {"text": text}
    assert ITEM_TYPE_EDITABLE_PROPERTIES["sign"] == ("title", "text")
    assert ITEM_TYPE_PROPERTY_METADATA["sign"]["text"]["maxLength"] == 1000


@pytest.mark.asyncio
async def test_sign_changes_require_owner_or_edit_any_and_reject_invalid_text(world):
    owner = world.join("Owner", permissions={"item.edit.own", "item.use"})
    visitor = world.join("Visitor", permissions={"item.edit.own", "item.use"})
    admin = world.join("Admin", permissions={"item.edit.any"})
    item = world.server.item_service.default_item(owner, "sign")
    world.server.item_service.add_item(item)
    await world.server._handle_message(
        visitor,
        json.dumps(
            {
                "type": "item_update",
                "itemId": item.id,
                "fieldEdit": {
                    "field": "text",
                    "operation": "set",
                    "value": "changed",
                    "expectedVersion": item.version,
                },
            }
        ),
    )
    assert not world.transport.last_packet_of_type(visitor, ItemActionResultPacket).ok
    assert world.server.items[item.id].params["text"] == ""
    await world.server._handle_message(
        admin,
        json.dumps(
            {
                "type": "item_update",
                "itemId": item.id,
                "fieldEdit": {
                    "field": "text",
                    "operation": "set",
                    "value": "By admin",
                    "expectedVersion": item.version,
                },
            }
        ),
    )
    assert world.transport.last_packet_of_type(admin, ItemActionResultPacket).ok
    assert world.server.items[item.id].params["text"] == "By admin"
    for invalid in ("x" * 1001, ["text"], 123):
        await world.server._handle_message(
            owner,
            json.dumps(
                {
                    "type": "item_update",
                    "itemId": item.id,
                    "fieldEdit": {
                        "field": "text",
                        "operation": "set",
                        "value": invalid,
                        "expectedVersion": item.version,
                    },
                }
            ),
        )
        assert not world.transport.last_packet_of_type(owner, ItemActionResultPacket).ok
        assert world.server.items[item.id].params["text"] == "By admin"
