"""Exercise authoring through the same packet route used by both clients."""

import json

from app.models import ItemActionResultPacket


async def test_remote_field_intents_validate_visibility_versions_and_permissions(world):
    actor = world.join("owner")
    grid = world.server
    item = grid.item_service.default_item(actor, "widget")
    grid.item_service.add_item(item)
    initial_version = item.version
    actor.x += 1

    async def edit(client, **intent):
        await grid._handle_message(
            client,
            json.dumps(
                {
                    "type": "item_update",
                    "itemId": item.id,
                    "fieldEdit": intent,
                    "requestId": "test-field",
                }
            ),
        )
        return world.transport.last_packet_of_type(client, ItemActionResultPacket)

    def fields():
        snapshot = grid.item_runtime.outbound_item(grid.item_service.items[item.id])
        return {row["id"]: row["value"] for row in snapshot.editorFields or []}

    assert fields()["width"] == 1
    assert "emitVolume" not in fields()
    assert not (await edit(actor, field="emitVolume", operation="previous")).ok
    accepted = await edit(actor, field="width", operation="next")
    assert accepted.ok and accepted.acceptedField == {
        "id": "width",
        "value": 2,
        "displayValue": "2",
    }
    assert (await edit(actor, field="width", operation="next")).ok
    assert fields()["width"] == 3
    assert not (
        await edit(
            actor,
            field="title",
            operation="set",
            value="Old",
            expectedVersion=initial_version,
        )
    ).ok
    current = grid.item_service.items[item.id]
    assert (
        await edit(
            actor,
            field="title",
            operation="set",
            value="Current",
            expectedVersion=current.version,
        )
    ).ok
    assert fields()["title"] == "Current"
    guest = world.join("guest", permissions=set())
    assert not (await edit(guest, field="width", operation="next")).ok
    assert fields()["width"] == 3
