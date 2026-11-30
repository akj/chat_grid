"""Action projections share the server's ownership, placement and elevator rules."""

import json

import pytest

from app.models import ItemActionsResultPacket, ItemActionResultPacket
from tests.conftest import World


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
    }
    assert await actions(world, owner, nearby=True) == {}
    owner.x = item.x
    projection = await actions(world, owner, item.id)
    assert {"edit", "duplicate", "transfer", "pickup", "delete"} <= {
        action.id for action in projection[item.id]
    }
    owner.permissions = set()
    assert (await actions(world, owner, item.id))[item.id] == []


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
    assert (await actions(world, owner, item.id))[item.id] == []
    await world.server._handle_message(
        owner, json.dumps({"type": "item_duplicate", "itemId": item.id})
    )
    assert len(world.server.item_service.items) == 1
    assert (
        world.transport.last_packet_of_type(owner, ItemActionResultPacket).ok is False
    )
    assert await actions(world, owner, "missing") == {}
