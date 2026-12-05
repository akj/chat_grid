"""Exercise discovery through the authenticated signaling packet router."""

import json

import pytest

from app.models import LocateResultPacket


async def request(world, actor, kind):
    await world.server._handle_message(
        actor, json.dumps({"type": "locate", "kind": kind})
    )
    return world.transport.last_packet_of_type(actor, LocateResultPacket).target


@pytest.mark.asyncio
async def test_locate_user_ranks_connected_people_by_3d_distance(world):
    actor = world.join("Listener", x=5, y=5)
    world.join("Not ready", x=5, y=5).world_ready = False
    assert await request(world, actor, "user") is None
    above = world.join("Above", x=5, y=5, z=40)
    assert (await request(world, actor, "user")).id == above.id
    world.join("Far", x=8, y=8)
    target = world.join("Near", x=6, y=5)
    found = await request(world, actor, "user")
    assert (found.id, found.x, found.y, found.z) == (target.id, 6, 5, 0)


@pytest.mark.asyncio
async def test_locate_uses_nearest_widget_edge_and_configured_elevator_stop(world):
    actor = world.join("Listener", x=5, y=5, z=40)
    service = world.server.item_service
    widget = service.default_item(actor, "widget")
    widget.x, widget.y, widget.z = 0, 0, 35
    widget.endX, widget.endY, widget.endZ = 4, 6, 42
    service.add_item(widget)
    elevator = service.default_item(actor, "elevator")
    elevator.x, elevator.y, elevator.z = 3, 4, 0
    elevator.params["floorZs"] = [0, 40]
    service.add_item(elevator)
    found = await request(world, actor, "item")
    assert (found.id, found.x, found.y, found.z) == (widget.id, 4, 5, 40)
    widget.carrierId = actor.id
    found = await request(world, actor, "item")
    assert (found.id, found.x, found.y, found.z) == (elevator.id, 3, 4, 40)
    actor.z = 22
    world.server.platform_service.platforms["second-floor"].teleportable = False
    found = await request(world, actor, "item")
    assert (found.id, found.z) == (elevator.id, 40)
    service.remove_item(elevator.id)
    widget.carrierId = None
    found = await request(world, actor, "item")
    assert (found.id, found.z) == (widget.id, 35)
