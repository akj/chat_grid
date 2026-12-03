"""Only the server decides when a currently opened item loses availability."""

import json
from unittest.mock import AsyncMock

import pytest

from app.models import (
    AuthPermissionsPacket,
    BroadcastPositionPacket,
    ItemInteractionView,
    ItemInteractionResultPacket,
    ItemPianoNoteBroadcastPacket,
    ItemPianoStatusPacket,
    ItemSessionClosedPacket,
    ItemUpsertPacket,
)


def position(client):
    return BroadcastPositionPacket(
        type="update_position",
        id=client.id,
        x=client.x,
        y=client.y,
        z=client.z,
        facingDeg=client.facing_deg,
        acousticZoneId="floor:0",
    )


async def send(world, actor, **packet):
    if (
        packet.get("type") in {"item_piano_note", "item_piano_recording"}
        and actor.item_session is not None
    ):
        packet.setdefault("sessionId", actor.item_session.id)
    await world.server._handle_message(actor, json.dumps(packet))


def setup(world, kind="widget"):
    actor = world.join("visitor", x=5, y=5, permissions={"item.use"})
    item = world.server.item_service.default_item(actor, kind)
    world.server.item_service.add_item(item)
    return actor, item, world.server.item_runtime.item_sessions


@pytest.mark.asyncio
async def test_multisquare_session_survives_inner_step_and_closes_once_on_leaving(
    world,
):
    actor, item, sessions = setup(world)
    item.endX = 7
    identity = await sessions.open(actor, item.id, "interaction")
    actor.x = 6
    await world.server.delivery.send(actor, position(actor))
    assert actor.item_session.id == identity
    assert not world.transport.packets_of_type(actor, ItemSessionClosedPacket)
    actor.x = 8
    await world.server.delivery.send(actor, position(actor))
    await world.server.delivery.send(actor, position(actor))
    closes = world.transport.packets_of_type(actor, ItemSessionClosedPacket)
    assert len(closes) == 1 and closes[0].sessionId == identity
    assert actor.item_session is None


@pytest.mark.asyncio
async def test_remote_view_policy_and_permissions_belong_to_server(world):
    actor, item, sessions = setup(world)
    view = ItemInteractionView(
        id="remote", kind="list", title="Remote", requiresProximity=False
    )
    assert "requiresProximity" not in view.model_dump()
    identity = await sessions.open(
        actor, item.id, "interaction", requires_proximity=view.requiresProximity
    )
    actor.x = 30
    await world.server.delivery.send(actor, position(actor))
    assert actor.item_session.id == identity
    actor.permissions.clear()
    await world.server.delivery.send(
        actor,
        AuthPermissionsPacket(
            type="auth_permissions", role="user", voiceSendAllowed=False
        ),
    )
    assert actor.item_session is None
    assert (
        "allowed"
        in world.transport.last_packet_of_type(actor, ItemSessionClosedPacket).reason
    )


@pytest.mark.asyncio
async def test_unrelated_updates_do_not_recheck_session_and_matching_move_does(
    world, monkeypatch
):
    actor, item, sessions = setup(world)
    await sessions.open(actor, item.id, "interaction")
    original = sessions.error
    calls = []

    def check(*args):
        calls.append(args)
        return original(*args)

    monkeypatch.setattr(sessions, "error", check)
    peer = world.join("peer", x=5, y=5)
    other = world.server.item_service.default_item(peer, "widget")
    await world.server.delivery.send(actor, position(peer))
    await world.server.delivery.send(
        actor, ItemUpsertPacket(type="item_upsert", item=other)
    )
    assert not calls
    item.x = 10
    await world.server.delivery.send(
        actor, ItemUpsertPacket(type="item_upsert", item=item)
    )
    assert len(calls) == 1
    assert actor.item_session is None


@pytest.mark.asyncio
async def test_explicit_exit_and_stale_exit_do_not_close_reopened_item(world):
    actor, item, sessions = setup(world, "whiteboard")
    await send(world, actor, type="item_use", itemId=item.id)
    first = world.transport.last_packet_of_type(
        actor, ItemInteractionResultPacket
    ).sessionId
    assert first and actor.item_session.id == first
    await send(world, actor, type="item_session_exit", itemId=item.id, sessionId=first)
    assert actor.item_session is None
    await send(world, actor, type="item_use", itemId=item.id)
    second = actor.item_session.id
    assert second != first
    await send(world, actor, type="item_session_exit", itemId=item.id, sessionId=first)
    assert actor.item_session.id == second
    await send(
        world,
        actor,
        type="item_interaction",
        itemId=item.id,
        sessionId=first,
        requestId="old",
        action={"id": "read"},
    )
    assert not world.transport.last_packet_of_type(
        actor, ItemInteractionResultPacket
    ).ok
    assert actor.item_session.id == second


@pytest.mark.asyncio
@pytest.mark.parametrize("trigger", ["movement", "permission"])
async def test_piano_leaving_releases_peer_note_once_even_when_cleanup_reenters(
    world, monkeypatch, trigger
):
    actor, item, sessions = setup(world, "piano")
    peer = world.join("listener", x=5, y=5)
    await send(world, actor, type="item_use", itemId=item.id)
    identity = world.transport.last_packet_of_type(
        actor, ItemPianoStatusPacket
    ).sessionId
    assert identity
    await send(
        world,
        actor,
        type="item_piano_note",
        itemId=item.id,
        keyId="KeyA",
        midi=60,
        on=True,
    )
    piano = world.server.item_runtime.piano
    original = piano.release_client_item

    async def cleanup(client, item_id, session_id):
        assert client.item_session is None
        await original(client, item_id, session_id)
        # Finalizing a recording can publish the same item while this projector awaits.
        await world.server.delivery.send(
            client, ItemUpsertPacket(type="item_upsert", item=item)
        )

    wrapped = AsyncMock(side_effect=cleanup)
    monkeypatch.setattr(piano, "release_client_item", wrapped)
    if trigger == "movement":
        actor.x = 6
        await world.server.delivery.send(actor, position(actor))
    else:
        actor.permissions.clear()
        await world.server.delivery.send(
            actor,
            AuthPermissionsPacket(
                type="auth_permissions", role="user", voiceSendAllowed=False
            ),
        )
    await world.server.delivery.send(actor, position(actor))
    assert wrapped.await_count == 1
    assert len(world.transport.packets_of_type(actor, ItemSessionClosedPacket)) == 1
    notes = world.transport.packets_of_type(peer, ItemPianoNoteBroadcastPacket)
    assert [note.on for note in notes] == [True, False]
    assert not piano.active_keys_by_client[actor.id]
    await world.server.item_runtime.prepare_client_disconnect(actor)
    assert wrapped.await_count == 1


@pytest.mark.asyncio
async def test_disconnect_cleans_session_and_releases_keys(world):
    actor, item, sessions = setup(world, "piano")
    peer = world.join("listener", x=5, y=5)
    await sessions.open(actor, item.id, "piano")
    await send(
        world,
        actor,
        type="item_piano_note",
        itemId=item.id,
        keyId="KeyA",
        midi=60,
        on=True,
    )
    await world.server.item_runtime.prepare_client_disconnect(actor)
    assert actor.item_session is None
    assert [
        note.on
        for note in world.transport.packets_of_type(peer, ItemPianoNoteBroadcastPacket)
    ] == [True, False]


@pytest.mark.asyncio
async def test_teleport_start_closes_session_before_arrival(world):
    actor, item, sessions = setup(world)
    await sessions.open(actor, item.id, "interaction")
    teleport = world.server.item_runtime.teleport
    assert await teleport.begin(actor, (8, 5, 0))
    try:
        assert actor.item_session is None
        assert (
            "teleport"
            in world.transport.last_packet_of_type(
                actor, ItemSessionClosedPacket
            ).reason
        )
    finally:
        await teleport.client_disconnected(actor)


@pytest.mark.asyncio
async def test_open_rechecks_location_after_awaiting_previous_session_cleanup(
    world, monkeypatch
):
    actor, item, sessions = setup(world, "piano")
    await sessions.open(actor, item.id, "piano")

    async def move_during_cleanup(*_):
        actor.x = 30

    monkeypatch.setattr(
        world.server.item_runtime.piano, "release_client_item", move_during_cleanup
    )
    assert await sessions.open(actor, item.id, "piano", renew=True) is None
    assert actor.item_session is None
