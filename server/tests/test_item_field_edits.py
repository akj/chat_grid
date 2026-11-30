"""Exercise authoring through the same packet route used by both clients."""

import json
import pytest

from app.models import ItemActionResultPacket
from app.models import ItemFieldEdit
from app.item_editor import resolve_edit


def test_decimal_adjustment_can_reach_the_lower_bound(world):
    car = world.server.item_service.default_item(world.join("builder"), "elevator")
    car.params["speed"] = 0.2
    step = ItemFieldEdit(field="speed", operation="previous")
    assert resolve_edit(car, step) == 0.1
    car.params["speed"] = 0.1
    with pytest.raises(ValueError, match="End of range"):
        resolve_edit(car, step)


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


async def test_relocating_a_parked_car_returns_one_canonical_edit_notice(world):
    actor = world.join("owner")
    grid = world.server
    car = grid.item_service.default_item(actor, "elevator")
    car.params.update(floorZs=[0, 40], currentZ=40)
    grid.item_service.add_item(car)
    await grid._handle_message(
        actor,
        json.dumps(
            {
                "type": "item_update",
                "itemId": car.id,
                "fieldEdit": {
                    "field": "floorZs",
                    "operation": "set",
                    "expectedVersion": car.version,
                    "value": "0,20",
                },
            }
        ),
    )
    reply = world.transport.last_packet_of_type(actor, ItemActionResultPacket)
    assert reply.ok
    notice = f"Car parked at height {car.params['currentZ']}."
    assert reply.acceptedField["displayValue"].count(notice) == 1
