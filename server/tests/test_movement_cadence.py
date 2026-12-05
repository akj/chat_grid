"""Surface movement timing through normal move and climb intents."""

import json

import pytest

from app.models import (
    ClimbRefusedPacket,
    MovementPolicyPacket,
    PlatformUpsertPacket,
    WelcomePacket,
    WorldSoundPacket,
)


async def send(world, client, **packet):
    await world.server._handle_message(client, json.dumps(packet))


@pytest.mark.parametrize("interval", [100, 200, 1000])
async def test_platform_cadence_rejects_early_steps_and_accepts_the_deadline(
    world, monkeypatch, interval
):
    server = world.server
    platform = server.platform_service.platform_at(5, 5, 0)
    server.platform_service.mutate(platform.id, {"travelTimeMs": interval})
    client = world.join("walker", x=5, y=5)
    now = [10_000]
    monkeypatch.setattr(server.item_service, "now_ms", lambda: now[0])
    await send(world, client, type="move", dx=1, dy=0)
    now[0] += interval - min(20, interval // 10) - 1
    await send(world, client, type="move", dx=1, dy=0)
    assert client.x == 6
    now[0] = 10_000 + interval
    await send(world, client, type="move", dx=1, dy=0)
    assert client.x == 7


async def test_single_step_incline_uses_its_cadence_from_either_landing(
    world, monkeypatch
):
    server = world.server
    server.incline_service.add(
        dict(
            name="Short stairs",
            lowerX=5,
            lowerY=5,
            lowerZ=0,
            direction="east",
            length=1,
            riseTenths=400,
            travelTimeMs=1000,
        )
    )
    client = world.join("climber", x=5, y=5)
    now = [10_000]
    monkeypatch.setattr(server.item_service, "now_ms", lambda: now[0])
    await send(world, client, type="move", dx=0, dy=1)
    now[0] += 200
    await send(world, client, type="move", dx=0, dy=-1)
    now[0] += 200
    await send(world, client, type="climb", direction="up")
    assert (client.x, client.y, client.z) == (5, 5, 0)
    now[0] += 800
    await send(world, client, type="climb", direction="up")
    assert (client.x, client.y, client.z) == (6, 5, 40)
    now[0] += 979
    await send(world, client, type="climb", direction="down")
    assert client.z == 40
    now[0] += 21
    await send(world, client, type="climb", direction="down")
    assert (client.x, client.y, client.z) == (5, 5, 0)


async def test_current_surface_timing_is_projected_at_welcome_and_after_edit(world):
    server = world.server
    client = world.join("walker", x=5, y=5)
    await server._send_welcome(client)
    welcome = world.transport.last_packet_of_type(client, WelcomePacket)
    assert welcome.worldConfig["movementPolicy"] == {
        "walkMs": 200,
        "climbUpMs": 200,
        "climbDownMs": 200,
    }
    platform = server.platform_service.platform_at(5, 5, 0)
    accepted = server.platform_service.mutate(platform.id, {"travelTimeMs": 100})
    await server.delivery.broadcast(
        PlatformUpsertPacket(type="platform_upsert", platform=accepted)
    )
    policy = world.transport.last_packet_of_type(client, MovementPolicyPacket)
    assert policy.walkMs == policy.climbUpMs == policy.climbDownMs == 100


@pytest.mark.parametrize("interval", [100, 1000])
def test_jitter_allowance_does_not_accumulate_extra_steps(world, interval):
    server = world.server
    client = world.join("walker")
    assert server._consume_movement_budget(client, 10_000, 1, interval)
    for step in range(1, 20):
        assert server._consume_movement_budget(
            client, 10_000 + step * interval - 10, 1, interval
        )
        assert not server._consume_movement_budget(
            client, 10_000 + step * interval - 9, 1, interval
        )
    assert client.next_movement_at_ms == 10_000 + 20 * interval


async def test_slow_platform_edge_contact_stays_quiet_while_held(world, monkeypatch):
    server = world.server
    platform = server.platform_service.platform_at(40, 5, 0)
    server.platform_service.mutate(platform.id, {"travelTimeMs": 1000})
    client = world.join("walker", x=40, y=5)
    now = [10_000]
    monkeypatch.setattr(server.item_service, "now_ms", lambda: now[0])
    for _ in range(3):
        await send(world, client, type="move", dx=1, dy=0)
        now[0] += 1000
    assert len(world.transport.packets_of_type(client, WorldSoundPacket)) == 1


async def test_slow_incline_landing_suppresses_the_first_held_repeat(
    world, monkeypatch
):
    server = world.server
    server.incline_service.add(
        dict(
            name="Short stairs",
            lowerX=5,
            lowerY=5,
            lowerZ=0,
            direction="east",
            length=1,
            riseTenths=400,
            travelTimeMs=1000,
        )
    )
    client = world.join("climber", x=5, y=5)
    now = [10_000]
    monkeypatch.setattr(server.item_service, "now_ms", lambda: now[0])
    await send(world, client, type="climb", direction="up")
    for _ in range(3):
        now[0] += 1000
        await send(world, client, type="climb", direction="up")
    assert world.transport.packets_of_type(client, ClimbRefusedPacket) == []
    now[0] += 2001
    await send(world, client, type="climb", direction="up")
    assert len(world.transport.packets_of_type(client, ClimbRefusedPacket)) == 1


@pytest.mark.parametrize("direction", ["up", "down"])
async def test_rotation_refreshes_the_selected_climb_timing(world, direction):
    server = world.server
    if direction == "up":
        flights = [(5, 5, "north", 100), (5, 5, "east", 1000)]
        client = world.join("climber", x=5, y=5, z=0, facing_deg=0)
    else:
        flights = [(5, 3, "north", 100), (3, 5, "east", 1000)]
        client = world.join("climber", x=5, y=5, z=40, facing_deg=180)
    for x, y, heading, interval in flights:
        server.incline_service.add(
            dict(
                name=heading,
                lowerX=x,
                lowerY=y,
                lowerZ=0,
                direction=heading,
                length=2,
                riseTenths=200,
                travelTimeMs=interval,
            )
        )
    first = server._movement_policy(client)
    assert (first.climbUpMs if direction == "up" else first.climbDownMs) == 100
    for _ in range(2):
        await send(world, client, type="turn", direction="right")
    rotated = world.transport.last_packet_of_type(client, MovementPolicyPacket)
    assert (rotated.climbUpMs if direction == "up" else rotated.climbDownMs) == 1000
