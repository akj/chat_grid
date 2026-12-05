"""World admission snapshots cover changes made after version preflight."""

import asyncio
import json

from app.models import (
    BroadcastPositionPacket,
    PlatformRemovePacket,
    PlatformUpsertPacket,
    WelcomePacket,
)


async def login(world, username="joining"):
    world.server.auth_service.register(username, "password99")
    client = world.connect(username)
    await send(
        world, client, type="auth_login", username=username, password="password99"
    )
    return client


async def send(world, client, **packet):
    await world.server._handle_message(client, json.dumps(packet))


async def test_ready_snapshot_includes_current_world_roster_permissions_and_motd(world):
    server = world.server
    departed = world.join("Departed")
    client = await login(world)
    preflight = world.transport.last_packet_of_type(client, WelcomePacket)
    assert preflight.preflight and preflight.items is None and preflight.users == []
    assert preflight.uiDefinitions is None and preflight.worldConfig is None
    assert preflight.serverInfo is not None
    assert preflight.serverInfo["serverVersion"] == server.server_version

    server.clients.pop(departed.websocket)
    current = world.join("Current", x=3, y=4, z=40)
    platform = server.platform_service.mutate("ground", {"name": "Changed ground"})
    item = server.item_service.default_item(current, "widget")
    server.item_service.add_item(item)
    server.auth_service.set_user_role("joining", "admin")
    server.motd = "The current message"

    await send(world, client, type="welcome_ready")
    snapshot = world.transport.last_packet_of_type(client, WelcomePacket)
    assert not snapshot.preflight and client.world_ready
    assert snapshot.platforms is not None and snapshot.items is not None
    assert snapshot.auth is not None and snapshot.uiDefinitions is not None
    assert snapshot.serverInfo is not None
    assert [(peer.id, peer.x, peer.y, peer.z) for peer in snapshot.users] == [
        (current.id, 3, 4, 40)
    ]
    assert (
        next(value for value in snapshot.platforms if value["id"] == platform.id)[
            "name"
        ]
        == "Changed ground"
    )
    assert [value["id"] for value in snapshot.items] == [item.id]
    assert snapshot.auth["role"] == "admin"
    assert snapshot.uiDefinitions["commandAccess"]["openWorldBuilder"]
    assert snapshot.serverInfo["motd"] == "The current message"
    before = world.transport.all_deliveries()
    await send(world, client, type="welcome_ready")
    assert world.transport.all_deliveries() == before


async def test_mutation_during_snapshot_send_follows_the_snapshot(world, monkeypatch):
    mover = world.join("Mover", x=5, y=5)
    client = await login(world)
    started, release = asyncio.Event(), asyncio.Event()
    deliver = world.transport.deliver

    async def pause_final(recipient, packet):
        if (
            recipient is client
            and isinstance(packet, WelcomePacket)
            and not packet.preflight
        ):
            started.set()
            await release.wait()
        return await deliver(recipient, packet)

    monkeypatch.setattr(world.transport, "deliver", pause_final)
    ready = asyncio.create_task(send(world, client, type="welcome_ready"))
    await started.wait()

    async def mutate():
        async with world.server._world_gate.operation():
            changed = world.server.platform_service.mutate(
                "ground", {"name": "After snapshot"}
            )
            await world.server.delivery.broadcast(
                PlatformUpsertPacket(type="platform_upsert", platform=changed)
            )

    mutation = asyncio.create_task(mutate())
    await asyncio.sleep(0)
    moved = asyncio.create_task(send(world, mover, type="move", dx=1, dy=0))
    async with asyncio.timeout(1):
        while not world.transport.packets_of_type(mover, BroadcastPositionPacket):
            await asyncio.sleep(0)
    assert (mover.x, mover.y) == (6, 5)
    assert not client.world_ready and client.websocket not in world.server.clients
    release.set()
    await asyncio.gather(ready, mutation, moved)
    packets = world.transport.packets_to(client)
    snapshot = world.transport.last_packet_of_type(client, WelcomePacket)
    update = world.transport.last_packet_of_type(client, PlatformUpsertPacket)
    assert snapshot.platforms is not None
    assert (
        next(value for value in snapshot.platforms if value["id"] == "ground")["name"]
        != "After snapshot"
    )
    assert update.platform.name == "After snapshot"
    assert packets.index(snapshot) < packets.index(update)


async def test_failed_snapshot_delivery_does_not_admit_or_announce(world, monkeypatch):
    observer = world.join("Observer")
    client = await login(world)
    world.transport.clear()

    async def fail(recipient, packet):
        return False

    monkeypatch.setattr(world.transport, "deliver", fail)
    await send(world, client, type="welcome_ready")
    assert not client.world_ready and client.websocket not in world.server.clients
    assert world.transport.packets_to(observer) == []


async def test_failed_overlapping_join_never_appears_in_another_snapshot(
    world, monkeypatch
):
    first = await login(world, "first")
    second = await login(world, "second")
    started, release = asyncio.Event(), asyncio.Event()
    second_received = asyncio.Event()
    deliver = world.transport.deliver

    async def stall_first(recipient, packet):
        if isinstance(packet, WelcomePacket) and not packet.preflight:
            if recipient is first:
                started.set()
                await release.wait()
                return False
            if recipient is second:
                second_received.set()
        return await deliver(recipient, packet)

    monkeypatch.setattr(world.transport, "deliver", stall_first)
    first_ready = asyncio.create_task(send(world, first, type="welcome_ready"))
    await started.wait()
    second_ready = asyncio.create_task(send(world, second, type="welcome_ready"))
    await second_received.wait()
    assert world.transport.last_packet_of_type(second, WelcomePacket).users == []
    assert first.websocket not in world.server.clients
    release.set()
    await asyncio.gather(first_ready, second_ready)
    assert second.world_ready and not first.world_ready
    assert world.server.delivery.pending_admissions == {}


async def test_platform_removed_during_snapshot_write_corrects_the_joining_position(
    world, monkeypatch
):
    client = await login(world)
    client.x, client.y, client.z = 10, 10, 40
    started, release = asyncio.Event(), asyncio.Event()
    deliver = world.transport.deliver

    async def pause(recipient, packet):
        if (
            recipient is client
            and isinstance(packet, WelcomePacket)
            and not packet.preflight
        ):
            started.set()
            await release.wait()
        return await deliver(recipient, packet)

    monkeypatch.setattr(world.transport, "deliver", pause)
    ready = asyncio.create_task(send(world, client, type="welcome_ready"))
    await started.wait()
    world.server.platform_service.mutate("second-floor", {}, delete=True)
    removal = asyncio.create_task(
        world.server.delivery.broadcast(
            PlatformRemovePacket(type="platform_remove", platformId="second-floor")
        )
    )
    await asyncio.sleep(0)
    release.set()
    await asyncio.gather(ready, removal)
    assert (client.x, client.y, client.z) == world.server.platform_service.spawn()
    correction = world.transport.last_packet_of_type(client, BroadcastPositionPacket)
    assert (correction.x, correction.y, correction.z) == (client.x, client.y, client.z)
