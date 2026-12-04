"""Action projections share the server's ownership, placement and elevator rules."""

import json
from pathlib import Path

import pytest

from app.models import ItemActionsResultPacket, ItemActionResultPacket
from tests.conftest import World
from app.item_targets import nearby_items


def test_nearby_items_owns_held_order_footprints_and_cabin_selection(world: World):
    actor = world.join("owner", x=2, y=1, z=40)
    other = world.join("other")

    def item(identifier, carrier=None):
        result = world.server.item_service.default_item(actor, "widget")
        result.id, result.x, result.y, result.z = identifier, 1, 1, 40
        result.endX, result.endY, result.endZ = 3, 2, 40
        result.carrierId = carrier
        return result

    floor = item("floor")
    held = item("held", actor.id)
    held.x, held.y, held.z = 99, 99, 0
    elsewhere = item("elsewhere")
    elsewhere.x, elsewhere.endX = 20, 22
    wrong_floor = item("lower")
    wrong_floor.z, wrong_floor.endZ = 0, 0
    carried_other = item("other-held", other.id)
    candidates = [floor, held, elsewhere, wrong_floor, carried_other]
    assert [
        entry.id for entry in nearby_items(candidates, actor, on_incline=False)
    ] == ["held", "floor"]
    actor.elevator_id = "cabin"
    assert [
        entry.id for entry in nearby_items(candidates, actor, on_incline=False)
    ] == ["held"]


async def test_map_cells_share_canonical_item_geometry_and_order(world: World):
    fixture = Path(__file__).parents[2] / "client/src/items/fixtures/map-items.json"
    case = json.loads(fixture.read_text())
    actor = world.join("guest", permissions=set())
    lift = world.server.item_service.default_item(actor, "elevator")
    lift.id, lift.x, lift.y = "lift", 1, 1
    lift.params["floorZs"] = [-5, 40]
    lift.occupiedOffsets = [{"x": 1, "y": 0}]
    broad = world.server.item_service.default_item(actor, "widget")
    broad.id, broad.x, broad.y, broad.z = "broad", 1, 1, 40
    broad.endX, broad.endY, broad.endZ = 3, 2, 40
    carried = broad.model_copy(update={"id": "carried", "carrierId": actor.id})
    for item in (lift, broad, carried):
        world.server.item_service.add_item(item)

    async def query(position):
        await world.server._handle_message(
            actor,
            json.dumps(
                {"type": "item_actions", "requestId": "map", "position": position}
            ),
        )
        return world.transport.last_packet_of_type(actor, ItemActionsResultPacket)

    projection = await query(case["position"])
    assert projection.itemOrder == case["itemOrder"]
    assert {
        key: [action.model_dump() for action in value]
        for key, value in projection.items.items()
    } == case["items"]
    assert (await query([2, 1, 0])).itemOrder == []
    assert (await query([1, 1, -5])).itemOrder == []


async def actions(world: World, client, item_id=None, *, nearby=False):
    await world.server._handle_message(
        client,
        json.dumps(
            {
                "type": "item_actions",
                "requestId": "actions",
                "itemId": item_id,
                "nearby": nearby,
            }
        ),
    )
    return world.transport.last_packet_of_type(client, ItemActionsResultPacket).items


@pytest.mark.asyncio
async def test_remote_owner_actions_and_pickup_proximity(world: World):
    owner = world.join(
        "owner",
        x=2,
        y=2,
        permissions={
            "item.edit.own",
            "item.pickup_drop.own",
            "item.transfer.own",
            "item.delete.own",
            "item.create",
        },
    )
    item = world.server.item_service.default_item(owner, "widget")
    world.server.item_service.add_item(item)
    owner.x += 1
    projection = await actions(world, owner, item.id)
    assert {action.id for action in projection[item.id]} == {
        "edit",
        "duplicate",
        "transfer",
        "inspect",
    }
    assert await actions(world, owner, nearby=True) == {}
    owner.x = item.x
    projection = await actions(world, owner, item.id)
    assert {"edit", "duplicate", "transfer", "pickup", "delete"} <= {
        action.id for action in projection[item.id]
    }
    owner.permissions = set()
    assert [
        action.id for action in (await actions(world, owner, item.id))[item.id]
    ] == ["inspect"]


@pytest.mark.asyncio
async def test_moving_and_other_occupied_elevators_hide_delete_and_recheck(
    world: World,
):
    owner = world.join("owner")
    rider = world.join("rider")
    item = world.server.item_service.default_item(owner, "elevator")
    world.server.item_service.add_item(item)
    assert "delete" in {
        action.id for action in (await actions(world, owner, item.id))[item.id]
    }
    rider.elevator_id = item.id
    assert "delete" not in {
        action.id for action in (await actions(world, owner, item.id))[item.id]
    }
    await world.server._handle_message(
        owner, json.dumps({"type": "item_delete", "itemId": item.id})
    )
    assert item.id in world.server.item_service.items
    assert (
        world.transport.last_packet_of_type(owner, ItemActionResultPacket).ok is False
    )
    rider.elevator_id = None
    item.params["state"] = "moving"
    assert "delete" not in {
        action.id for action in (await actions(world, owner, item.id))[item.id]
    }


@pytest.mark.asyncio
async def test_carrier_change_removes_actions_and_rejects_stale_execution(world: World):
    owner = world.join("owner")
    other = world.join("other")
    item = world.server.item_service.default_item(owner, "widget")
    world.server.item_service.add_item(item)
    assert (await actions(world, owner, item.id))[item.id]
    item.carrierId = other.id
    assert [
        action.id for action in (await actions(world, owner, item.id))[item.id]
    ] == ["inspect"]
    await world.server._handle_message(
        owner, json.dumps({"type": "item_duplicate", "itemId": item.id})
    )
    assert len(world.server.item_service.items) == 1
    assert (
        world.transport.last_packet_of_type(owner, ItemActionResultPacket).ok is False
    )
    assert await actions(world, owner, "missing") == {}
