"""Opening-time world descriptions and targeted arrival use the same client fixture."""

import json
from pathlib import Path

from app.models import (
    BroadcastPositionPacket,
    ItemActionsResultPacket,
    LocationArrivalPacket,
    ItemUpsertPacket,
    NamedRegion,
    WallDoor,
    WorldReadoutResultPacket,
)
from app.world_readouts import project_arrival

FIXTURE = json.loads(
    (
        Path(__file__).parents[2] / "client/src/state/fixtures/worldReadouts.json"
    ).read_text()
)


def setup_world(make_world):
    world = make_world(
        structure_presets={"brick": {"title": "Wall", "movementBlocked": True}}
    )
    actor = world.join("Builder", x=1, y=1, client_id="self")
    world.join("Alex", x=2, y=1, client_id="peer")
    for key, name, end in (("studio", "Studio", 10), ("closet", "Closet", 1)):
        world.server.region_service.regions[key] = NamedRegion(
            id=key,
            name=name,
            floorZ=0,
            startX=0,
            startY=0,
            endX=end,
            endY=end,
        )
    item = world.server.item_service.default_item(actor, "widget")
    item.id, item.title, item.x, item.y = "box", "Cabinet", 1, 1
    item.endX = 2
    world.server.item_service.add_item(item)
    return world, actor


async def query(world, actor, kind):
    await world.server._handle_message(
        actor,
        json.dumps(
            {
                "type": "world_readout",
                "requestId": "read",
                "kind": kind,
            }
        ),
    )
    return world.transport.last_packet_of_type(actor, WorldReadoutResultPacket)


async def test_location_and_lists_use_canonical_regions_identity_and_order(make_world):
    world, actor = setup_world(make_world)
    assert (await query(world, actor, "location")).text == FIXTURE["location"]
    for kind in ("users", "items"):
        assert [
            row.model_dump() for row in (await query(world, actor, kind)).entries
        ] == FIXTURE[kind]
    # A builder rename is reflected by the next request, without recomputing every player's list.
    world.server.region_service.regions["closet"].name = "Booth"
    assert "Booth, Studio" in (await query(world, actor, "location")).text


async def test_lists_include_users_and_ground_items_on_other_elevations(world):
    actor = world.join("Actor", x=1, y=1)
    peer = world.join("Upper user", x=1, y=1, z=40)
    item = world.server.item_service.default_item(actor, "widget")
    item.id, item.title, item.x, item.y, item.z = "upper-box", "Upper cabinet", 1, 1, 40
    world.server.item_service.add_item(item)
    # Listing is discovery, including targets whose platform currently blocks arrivals.
    world.server.platform_service.platforms["second-floor"].teleportable = False
    assert [
        row.model_dump() for row in (await query(world, actor, "items")).entries
    ] == FIXTURE["crossElevationItems"]
    peer.x += 1
    assert (await query(world, peer, "users")).entries[0].direction == (
        "1 square directly west, 40 squares below"
    )
    lower = world.server.item_service.default_item(actor, "widget")
    lower.x, lower.y = 30, 1
    world.server.item_service.add_item(lower)
    assert [row.id for row in (await query(world, actor, "items")).entries] == [
        lower.id,
        item.id,
    ]


async def test_arrival_combines_item_and_door_once_and_suppresses_same_widget(
    make_world,
):
    world, actor = setup_world(make_world)
    wall = world.server.structure_service.add_wall(
        actor, preset_id="brick", direction="north"
    )
    wall.doors.append(WallDoor(id="door", title="Studio", offset=0))
    actor.discovery_position = (0, 1, 0, "floor:0", None)
    packet = BroadcastPositionPacket(
        type="update_position",
        id=actor.id,
        x=1,
        y=1,
        z=0,
        facingDeg=0,
        acousticZoneId="floor:0",
    )
    arrival = project_arrival(world.server, actor, packet)
    assert arrival.model_dump() == FIXTURE["arrival"]
    assert project_arrival(world.server, actor, packet) is None
    actor.x = 2
    packet = packet.model_copy(update={"x": 2})
    moved = project_arrival(world.server, actor, packet)
    assert moved is not None and moved.labels == ["Alex"] and moved.hasUser


async def test_nearby_targets_prioritize_held_items_and_keep_other_cabins_private(
    make_world,
):
    world, actor = setup_world(make_world)
    held = world.server.item_service.default_item(actor, "widget")
    held.id, held.carrierId = "held", actor.id
    world.server.item_service.add_item(held)
    car = world.server.item_service.default_item(actor, "elevator")
    car.id = "car"
    world.server.item_service.add_item(car)
    actor.elevator_id = car.id
    await world.server._handle_message(
        actor,
        json.dumps(
            {
                "type": "item_actions",
                "requestId": "nearby",
                "nearby": True,
            }
        ),
    )
    result = world.transport.last_packet_of_type(actor, ItemActionsResultPacket)
    assert result.itemOrder == ["held", "car"]
    assert result.defaultUseItemId == "car"
    assert list(result.items) == ["held", "car"]
    outsider = world.join("Outside", x=1, y=1)
    actor.discovery_position = (0, 1, 0, "elevator:car", None)
    arrival = project_arrival(
        world.server,
        actor,
        BroadcastPositionPacket(
            type="update_position",
            id=actor.id,
            x=1,
            y=1,
            z=0,
            facingDeg=0,
            acousticZoneId="elevator:car",
        ),
    )
    assert arrival is None or outsider.nickname not in arrival.labels


async def test_delivery_targets_arrival_to_actor_and_keeps_other_motion_cheap(
    make_world,
):
    world, actor = setup_world(make_world)
    observer = world.join("Observer", x=0, y=0)
    actor.discovery_position = (0, 1, 0, "floor:0", None)
    await world.server.delivery.broadcast(
        BroadcastPositionPacket(
            type="update_position",
            id=actor.id,
            x=1,
            y=1,
            z=0,
            facingDeg=0,
            acousticZoneId="floor:0",
        )
    )
    assert len(world.transport.packets_of_type(actor, LocationArrivalPacket)) == 1
    assert world.transport.packets_of_type(observer, LocationArrivalPacket) == []
    assert observer.discovery_position is None


async def test_item_upsert_updates_identity_without_reannouncing_inside_widget(
    make_world,
):
    world, actor = setup_world(make_world)
    actor.discovery_position = (1, 1, 0, "floor:0", None)
    item = world.server.items["box"]
    await world.server.delivery.broadcast(
        ItemUpsertPacket(type="item_upsert", item=item)
    )
    assert "item/box" in actor.discovery_features
    actor.x = 2
    packet = BroadcastPositionPacket(
        type="update_position",
        id=actor.id,
        x=2,
        y=1,
        z=0,
        facingDeg=0,
        acousticZoneId="floor:0",
    )
    arrival = project_arrival(world.server, actor, packet)
    assert arrival is not None and arrival.labels == ["Alex"]
