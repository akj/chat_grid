"""List teleport intents resolve and validate against canonical world state."""

import json

import pytest

from app.models import Platform, TeleportTargetResultPacket, TeleportTransitionPacket
from app.teleport_targets import item_teleport_landing, list_teleport_duration

from .test_teleport_runtime import ControlledSleep, _wait_for_transition_end


async def request(world, actor, kind, target_id, **extra):
    await world.server._handle_message(
        actor,
        json.dumps(
            {
                "type": "teleport_to",
                "targetKind": kind,
                "targetId": target_id,
                "requestId": "target-1",
                **extra,
            }
        ),
    )
    return world.transport.last_packet_of_type(actor, TeleportTargetResultPacket)


@pytest.mark.asyncio
async def test_grid_reports_existing_landing_for_user_and_multisquare_item(world):
    actor = world.join("Actor", x=5, y=5)
    peer = world.join("Peer", x=5, y=5)
    widget = world.server.item_service.default_item(actor, "widget")
    widget.x = 4
    widget.endX = 6
    world.server.item_service.add_item(widget)
    for kind, target in (("user", peer.id), ("item", widget.id)):
        result = await request(world, actor, kind, target)
        assert not result.ok and result.message == "Already here."


@pytest.mark.asyncio
async def test_user_snapshot_preserves_timing_facing_and_carried_items(world):
    actor = world.join("Actor", x=5, y=5, facing_deg=225)
    target = world.join("Target", x=9, y=8)
    held = world.server.item_service.default_item(actor, "widget")
    held.carrierId = actor.id
    world.server.item_service.add_item(held)
    sleep = ControlledSleep()
    world.server.item_runtime.teleport._sleep = sleep
    result = await request(world, actor, "user", target.id, x=999, y=999, z=40)
    assert result.ok and result.requestId == "target-1" and not result.message
    phase = world.transport.last_packet_of_type(actor, TeleportTransitionPacket)
    assert (phase.style, phase.durationMs, phase.origin) == (
        "travel",
        250,
        {"x": 5, "y": 5, "z": 0},
    )
    assert (actor.x, actor.y) == (5, 5)
    await sleep.wait_for_call(1)
    assert sleep.calls == [0.25]
    target.x, target.y = 20, 20
    sleep.release_next()
    await _wait_for_transition_end(world.server, actor)
    assert (actor.x, actor.y, actor.z, actor.facing_deg) == (9, 8, 0, 225)
    assert (held.x, held.y, held.z) == (9, 8, 0)
    phases = world.transport.packets_of_type(actor, TeleportTransitionPacket)
    assert [phase.phase for phase in phases] == ["start", "arrive", "complete"]
    assert phases[-1].message == "Moved to Target."


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change", ["left", "revoked", "restricted", "removed", "source_removed"]
)
async def test_arrival_rechecks_target_and_landing(world, change):
    actor = world.join("Actor", x=5, y=5)
    target = world.join("Target", x=8, y=8, z=40)
    sleep = ControlledSleep()
    world.server.item_runtime.teleport._sleep = sleep
    assert (await request(world, actor, "user", target.id)).ok
    await sleep.wait_for_call(1)
    expected = (5, 5, 0)
    if change == "left":
        world.server.clients.pop(target.websocket)
    elif change == "revoked":
        target.revoked = True
    elif change == "restricted":
        world.server.platform_service.platforms["second-floor"].teleportable = False
    elif change == "removed":
        world.server.platform_service.platforms.pop("second-floor")
    else:
        world.server.platform_service.platforms.pop("ground")
        actor.x, actor.y, actor.z = expected = (0, 0, 40)
    sleep.release_next()
    await _wait_for_transition_end(world.server, actor)
    assert (actor.x, actor.y, actor.z) == expected
    phase = world.transport.last_packet_of_type(actor, TeleportTransitionPacket)
    assert phase.phase == "cancel" and phase.message


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["deleted", "carried"])
async def test_item_must_remain_an_eligible_ground_target(world, change):
    actor = world.join("Actor", x=5, y=5)
    item = world.server.item_service.default_item(actor, "widget")
    item.x = 10
    world.server.item_service.add_item(item)
    sleep = ControlledSleep()
    world.server.item_runtime.teleport._sleep = sleep
    assert (await request(world, actor, "item", item.id)).ok
    await sleep.wait_for_call(1)
    if change == "deleted":
        world.server.items.pop(item.id)
    else:
        item.carrierId = actor.id
    sleep.release_next()
    await _wait_for_transition_end(world.server, actor)
    assert (actor.x, actor.y) == (5, 5)
    assert (
        world.transport.last_packet_of_type(actor, TeleportTransitionPacket).phase
        == "cancel"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "restricted_when", ["before_selection", "during_travel", "never"]
)
async def test_item_list_crosses_elevations_and_rechecks_teleportable(
    world, restricted_when
):
    actor = world.join("Actor", x=5, y=5)
    item = world.server.item_service.default_item(actor, "widget")
    item.x, item.y, item.z = 5, 5, 40
    world.server.item_service.add_item(item)
    platform = world.server.platform_service.platforms["second-floor"]
    sleep = ControlledSleep()
    world.server.item_runtime.teleport._sleep = sleep
    if restricted_when == "before_selection":
        platform.teleportable = False
    result = await request(world, actor, "item", item.id)
    if restricted_when == "before_selection":
        assert (
            not result.ok
            and result.message == "No platform allows teleporting to this item."
        )
        assert (actor.x, actor.y, actor.z) == (5, 5, 0)
        return
    assert result.ok
    phase = world.transport.last_packet_of_type(actor, TeleportTransitionPacket)
    assert (phase.x, phase.y, phase.z, phase.durationMs) == (5, 5, 40, 2000)
    await sleep.wait_for_call(1)
    if restricted_when == "during_travel":
        platform.teleportable = False
    else:
        # Moving the item preserves the accepted destination snapshot, as for users.
        item.x, item.y, item.z = 8, 8, 0
    sleep.release_next()
    await _wait_for_transition_end(world.server, actor)
    phase = world.transport.last_packet_of_type(actor, TeleportTransitionPacket)
    if restricted_when == "during_travel":
        assert (actor.x, actor.y, actor.z) == (5, 5, 0)
        assert (
            phase.phase == "cancel"
            and phase.message == "Teleporting to this platform is disabled."
        )
    else:
        assert (actor.x, actor.y, actor.z) == (5, 5, 40)
        assert phase.phase == "complete"


@pytest.mark.asyncio
async def test_elevator_list_teleport_uses_stop_and_sparse_footprint(world):
    actor = world.join("Actor", x=6, y=5, z=40)
    car = world.server.item_service.default_item(actor, "elevator")
    car.x, car.y = 5, 5
    car.params["floorZs"] = [0, 40]
    car.occupiedOffsets = [{"x": 0, "y": 0}, {"x": 2, "y": 0}]
    world.server.item_service.add_item(car)
    sleep = ControlledSleep()
    world.server.item_runtime.teleport._sleep = sleep

    result = await request(world, actor, "item", car.id)
    assert result.ok
    phase = world.transport.last_packet_of_type(actor, TeleportTransitionPacket)
    assert (phase.x, phase.y, phase.z) == (5, 5, 40)
    await sleep.wait_for_call(1)
    sleep.release_next()
    await _wait_for_transition_end(world.server, actor)


def test_widget_landing_uses_nearest_permitted_intersection_without_scanning_cells(
    world,
):
    actor = world.join("Actor", x=0, y=5)
    item = world.server.item_service.default_item(actor, "widget")
    item.x, item.y, item.endX, item.endY = 5, 5, 12, 7
    platforms = world.server.platform_service
    platforms.platforms = {
        "blocked": Platform(
            id="blocked",
            name="Blocked",
            startX=5,
            endX=8,
            startY=5,
            endY=7,
            z=0,
            teleportable=False,
        ),
        "allowed": Platform(
            id="allowed", name="Allowed", startX=10, endX=12, startY=5, endY=7, z=0
        ),
    }
    assert item_teleport_landing(actor, item, platforms) == (10, 5, 0)
    # A closer permitted cell at another elevation wins by three-dimensional distance.
    item.endZ = 10
    platforms.platforms["upper"] = Platform(
        id="upper", name="Upper", startX=5, endX=8, startY=5, endY=7, z=1
    )
    assert item_teleport_landing(actor, item, platforms) == (5, 5, 1)
    assert list_teleport_duration((0, 0, 0), (0, 0, 40)) == 2000
    assert list_teleport_duration((0, 0, 0), (1000, 1000, 0)) == 3000


@pytest.mark.asyncio
async def test_rejections_and_external_relocation_keep_authoritative_positions(world):
    actor = world.join("Actor", x=5, y=5)
    target = world.join("Target", x=10, y=10)
    assert not (await request(world, actor, "user", "missing")).ok
    assert not (await request(world, actor, "user", actor.id)).ok
    actor.elevator_id = "car"
    assert not (await request(world, actor, "user", target.id)).ok
    actor.elevator_id = None
    sleep = ControlledSleep()
    world.server.item_runtime.teleport._sleep = sleep
    assert (await request(world, actor, "user", target.id)).ok
    assert not (await request(world, actor, "user", target.id)).ok
    await sleep.wait_for_call(1)
    # A platform edit can authoritatively relocate an actor while travel is pending.
    actor.x, actor.y = 0, 0
    world.server.clients.pop(target.websocket)
    sleep.release_next()
    await _wait_for_transition_end(world.server, actor)
    assert (actor.x, actor.y, actor.z) == (0, 0, 0)
