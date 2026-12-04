"""Exercise server-owned belts through real world movement and collision rules."""

import json

import pytest
from app.models import (
    BroadcastChatMessagePacket,
    BroadcastPositionPacket,
    WorldSoundPacket,
    DoorActionPacket,
)


def add_belt(world, **values):
    return world.server.travelator_service.add(
        dict(
            name="Moving sidewalk",
            startX=20,
            startY=20,
            endX=25,
            endY=20,
            floorZ=0,
            **values,
        )
    )


def clock(world, monkeypatch):
    now = [100_000]
    monkeypatch.setattr(world.server.item_service, "now_ms", lambda: now[0])
    world.server.travelator_runtime.now_ms = lambda: now[0]
    return now


async def walk(world, client, dx=1, dy=0):
    await world.server._handle_message(
        client, json.dumps(dict(type="move", dx=dx, dy=dy))
    )


async def test_entrance_waits_then_automatic_steps_and_manual_walking_are_independent(
    world, monkeypatch
):
    belt = add_belt(world)
    client = world.join("Rider", x=20, y=20)
    now = clock(world, monkeypatch)
    runtime = world.server.travelator_runtime
    await runtime.tick()
    now[0] += 1000
    await runtime.tick()
    assert (client.x, client.riding_travelator_id) == (20, None)
    await walk(world, client)
    assert (client.x, client.riding_travelator_id) == (21, belt.id)
    now[0] += 99
    await runtime.tick()
    assert client.x == 21
    now[0] += 1
    await runtime.tick()
    assert client.x == 22
    assert (
        world.transport.last_packet_of_type(client, BroadcastPositionPacket).movement
        == "travelator"
    )
    assert (
        world.transport.last_packet_of_type(
            client, BroadcastPositionPacket
        ).travelatorId
        == belt.id
    )
    # Automatic movement did not consume this window's manual step.
    now[0] += 100
    await walk(world, client, -1)
    assert client.x == 21
    await runtime.tick()
    assert client.x == 22
    # No catch-up burst after a delayed event loop.
    now[0] += 10000
    await runtime.tick()
    assert client.x == 23
    await runtime.tick()
    assert client.x == 23


@pytest.mark.parametrize("entry_x", [21, 25])
async def test_middle_and_opposite_end_board_and_can_step_sideways(
    world, monkeypatch, entry_x
):
    belt = add_belt(world)
    client = world.join("Rider", x=entry_x, y=20)
    now = clock(world, monkeypatch)
    runtime = world.server.travelator_runtime
    await runtime.tick()
    assert client.riding_travelator_id == belt.id
    now[0] += 100
    await runtime.tick()
    assert client.x == entry_x + 1
    if entry_x == 25:
        assert client.riding_travelator_id is None
    else:
        await walk(world, client, 0, 1)
        assert client.riding_travelator_id is None
        now[0] += 500
        await runtime.tick()
        assert (client.x, client.y) == (entry_x + 1, 21)


async def test_live_speed_changes_and_delete_reconcile_without_new_input(
    world, monkeypatch
):
    belt = add_belt(world)
    client = world.join("Rider", x=21, y=20)
    now = clock(world, monkeypatch)
    runtime = world.server.travelator_runtime
    await runtime.tick()
    world.server.travelator_service.update(belt.id, {"secondsPerSquare": 1})
    now[0] += 999
    await runtime.tick()
    assert client.x == 21
    now[0] += 1
    await runtime.tick()
    assert client.x == 22
    world.server.travelator_service.update(belt.id, {"secondsPerSquare": 0.05})
    now[0] += 49
    await runtime.tick()
    assert client.x == 22
    now[0] += 1
    await runtime.tick()
    assert client.x == 23
    world.server.travelator_service.remove(belt.id)
    await runtime.tick()
    assert client.riding_travelator_id is None
    assert (
        world.transport.last_packet_of_type(
            client, BroadcastPositionPacket
        ).ridingTravelatorId
        is None
    )


async def test_legacy_forced_packets_cannot_add_a_second_clock(world):
    belt = add_belt(world)
    client = world.join("Rider", x=21, y=20)
    await world.server._handle_message(
        client,
        json.dumps(dict(type="update_position", x=22, y=20, z=0, travelatorId=belt.id)),
    )
    assert client.x == 21


@pytest.mark.parametrize("blocked", [True, False])
async def test_belt_uses_wall_passage_and_debounces_blockage_without_speech(
    make_world, monkeypatch, blocked
):
    world = make_world(
        structure_presets={
            "brick": {
                "title": "Wall",
                "movementBlocked": blocked,
                "contactSound": "/sounds/wall.ogg",
            }
        }
    )
    add_belt(world)
    client = world.join("Rider", x=21, y=20)
    listener = world.join("Listener")
    world.server.structure_service.add_wall(client, preset_id="brick", direction="east")
    now = clock(world, monkeypatch)
    runtime = world.server.travelator_runtime
    await runtime.tick()
    now[0] += 100
    await runtime.tick()
    assert client.x == (21 if blocked else 22)
    assert (
        len(
            [
                packet
                for packet in world.transport.packets_of_type(
                    listener, WorldSoundPacket
                )
                if packet.sound == "/sounds/wall.ogg"
            ]
        )
        == 1
    )
    assert (
        len(
            [
                packet
                for packet in world.transport.packets_of_type(client, WorldSoundPacket)
                if packet.sound == "/sounds/wall.ogg"
            ]
        )
        == 1
    )
    assert not world.transport.packets_of_type(client, BroadcastChatMessagePacket)
    now[0] += 100
    await runtime.tick()
    assert (
        len(
            [
                packet
                for packet in world.transport.packets_of_type(client, WorldSoundPacket)
                if packet.sound == "/sounds/wall.ogg"
            ]
        )
        == 1
    )


async def test_blocked_rider_resumes_when_another_user_opens_the_door(
    make_world, monkeypatch
):
    world = make_world(
        structure_presets={
            "brick": {
                "title": "Wall",
                "movementBlocked": True,
                "contactSound": "/sounds/wall.ogg",
            }
        }
    )
    add_belt(world)
    rider = world.join("Rider", x=21, y=20)
    wall = world.server.structure_service.add_wall(
        rider, preset_id="brick", direction="east"
    )

    async def door_action(actor, action, **values):
        if action == "add":
            return await world.server.door_runtime.handle(
                actor,
                DoorActionPacket.model_validate(
                    dict(
                        type="door_action", structureId=wall.id, action=action, **values
                    )
                ),
                can_edit=lambda: True,
            )
        current = world.server.structure_service.structures[wall.id].doors[0]
        await world.server._handle_message(
            actor,
            json.dumps(
                dict(
                    type="door_action",
                    structureId=wall.id,
                    action="interact",
                    revision=current.revision,
                    **values,
                )
            ),
        )

    await door_action(rider, "add", offset=0)
    door = world.server.structure_service.structures[wall.id].doors[0]
    now = clock(world, monkeypatch)
    runtime = world.server.travelator_runtime
    await runtime.tick()
    now[0] += 100
    await runtime.tick()
    assert rider.x == 21
    other = world.join("Other", x=22, y=20)
    await door_action(other, "open", doorId=door.id)
    now[0] += 100
    await runtime.tick()
    assert rider.x == 22


async def test_short_teleport_to_entrance_resets_boarding_even_between_ticks(
    world, monkeypatch
):
    add_belt(world)
    client = world.join("Rider", x=21, y=20)
    now = clock(world, monkeypatch)
    runtime = world.server.travelator_runtime
    await runtime.tick()
    assert client.riding_travelator_id
    # The shared teleport runtime increments this marker at reservation, even if
    # the complete trip occurs between two periodic belt observations.
    client.motion_generation += 1
    client.x = 20
    now[0] += 500
    await runtime.tick()
    assert (client.x, client.riding_travelator_id) == (20, None)
    client.motion_generation += 1
    client.x = 23
    await runtime.tick()
    now[0] += 100
    await runtime.tick()
    assert client.x == 24


async def test_elevator_not_ready_and_revoked_users_do_not_ride(world, monkeypatch):
    add_belt(world)
    clients = [
        world.join("Cabin", x=21, y=20, elevator_id="car"),
        world.join("Loading", x=21, y=20, world_ready=False),
        world.join("Revoked", x=21, y=20, revoked=True),
    ]
    now = clock(world, monkeypatch)
    await world.server.travelator_runtime.tick()
    now[0] += 1000
    await world.server.travelator_runtime.tick()
    assert all(
        client.x == 21 and client.riding_travelator_id is None for client in clients
    )


async def test_real_teleport_stops_old_belt_and_boards_the_destination(
    world, monkeypatch
):
    from .test_teleport_runtime import ControlledSleep, _wait_for_transition_end

    add_belt(world)
    client = world.join("Rider", x=21, y=20)
    now = clock(world, monkeypatch)
    runtime = world.server.travelator_runtime
    teleport = world.server.item_runtime.teleport
    sleep = ControlledSleep()
    teleport._sleep = sleep
    await runtime.tick()
    assert client.riding_travelator_id
    assert await teleport.begin(client, (20, 20, 0), style="travel", duration_ms=1)
    await sleep.wait_for_call(1)
    assert client.riding_travelator_id is None
    assert (
        world.transport.last_packet_of_type(
            client, BroadcastPositionPacket
        ).ridingTravelatorId
        is None
    )
    now[0] += 100
    await runtime.tick()
    assert client.x == 21 and client.riding_travelator_id is None
    sleep.release_next()
    await _wait_for_transition_end(world.server, client)
    await runtime.tick()
    assert client.x == 20 and client.riding_travelator_id is None
    assert await teleport.begin(client, (23, 20, 0), style="travel", duration_ms=1)
    await sleep.wait_for_call(2)
    sleep.release_next()
    await _wait_for_transition_end(world.server, client)
    await runtime.tick()
    assert client.x == 23 and client.riding_travelator_id
    now[0] += 100
    await runtime.tick()
    assert client.x == 24


async def test_late_joiner_sees_canonical_riding_state_in_welcome(world, monkeypatch):
    from app.models import WelcomePacket

    belt = add_belt(world)
    rider = world.join("Rider", x=21, y=20)
    clock(world, monkeypatch)
    await world.server.travelator_runtime.tick()
    listener = world.join("Listener")
    await world.server._send_welcome(listener)
    welcome = world.transport.last_packet_of_type(listener, WelcomePacket)
    assert (
        next(user for user in welcome.users if user.id == rider.id).ridingTravelatorId
        == belt.id
    )


async def test_platform_edge_bumps_once_while_belt_remains_active(world, monkeypatch):
    world.server.travelator_service.add(
        dict(name="Edge", startX=39, startY=20, endX=40, endY=20, floorZ=0)
    )
    rider = world.join("Rider", x=40, y=20)
    now = clock(world, monkeypatch)
    runtime = world.server.travelator_runtime
    await runtime.tick()
    for _ in range(3):
        now[0] += 100
        await runtime.tick()
    assert rider.x == 40 and rider.riding_travelator_id
    assert (
        len(
            [
                packet
                for packet in world.transport.packets_of_type(rider, WorldSoundPacket)
                if packet.sound == "/sounds/wall.ogg"
            ]
        )
        == 1
    )


async def test_restore_clears_a_rider_when_the_restored_entrance_is_under_them(
    world, monkeypatch
):
    from app.world_restore import reconcile_world_restore

    belt = add_belt(world)
    rider = world.join("Rider", x=21, y=20)
    clock(world, monkeypatch)
    runtime = world.server.travelator_runtime
    await runtime.tick()
    assert rider.riding_travelator_id == belt.id
    world.server.travelator_service.update(belt.id, {"startX": 21})
    await reconcile_world_restore(world.server, {})
    assert rider.riding_travelator_id is None
    assert (
        world.transport.last_packet_of_type(
            rider, BroadcastPositionPacket
        ).ridingTravelatorId
        is None
    )
    await runtime.tick()
    assert rider.riding_travelator_id is None


@pytest.mark.parametrize(
    "end_x,end_y,x,y,expected",
    [
        (15, 20, 19, 20, (18, 20)),
        (20, 25, 20, 21, (20, 22)),
        (20, 15, 20, 19, (20, 18)),
    ],
)
async def test_negative_and_vertical_directions_use_the_same_server_clock(
    world, monkeypatch, end_x, end_y, x, y, expected
):
    world.server.travelator_service.add(
        dict(
            name="Directed belt", startX=20, startY=20, endX=end_x, endY=end_y, floorZ=0
        )
    )
    rider = world.join("Rider", x=x, y=y)
    now = clock(world, monkeypatch)
    runtime = world.server.travelator_runtime
    await runtime.tick()
    now[0] += 100
    await runtime.tick()
    assert (rider.x, rider.y) == expected


async def test_walk_after_automatic_push_uses_the_new_origin(world, monkeypatch):
    belt = add_belt(world)
    client = world.join("Rider", x=21, y=20)
    clock(world, monkeypatch)
    await world.server._advance_travelator(client, belt)
    assert client.x == 22
    await walk(world, client, dx=-1)
    assert client.x == 21
    accepted = world.transport.last_packet_of_type(client, BroadcastPositionPacket)
    assert accepted.movement == "walk" and accepted.travelatorId is None


async def test_walk_edge_sound_comes_from_the_server_once_per_contact(
    world, monkeypatch
):
    client = world.join("Walker", x=0, y=0)
    observer = world.join("Observer")
    now = clock(world, monkeypatch)
    await walk(world, client, dx=-1)
    await walk(world, client, dx=-1)
    assert (
        world.transport.last_packet_of_type(client, BroadcastPositionPacket).movement
        is None
    )
    for listener in (client, observer):
        sounds = world.transport.packets_of_type(listener, WorldSoundPacket)
        assert len(sounds) == 1 and sounds[0].sound == "/sounds/wall.ogg"
    now[0] += world.server.movement_tick_ms * 2 + 1
    await walk(world, client, dx=-1)
    assert (
        len(
            [
                packet
                for packet in world.transport.packets_of_type(client, WorldSoundPacket)
                if packet.sound == "/sounds/wall.ogg"
            ]
        )
        == 2
    )
