"""Connection replacement, world handoff and passive-resume admission regressions."""

import asyncio
import json
from pathlib import Path
import threading
from typing import cast

import pytest
from websockets.asyncio.server import ServerConnection

from app.models import (
    AuthRequiredPacket,
    AuthResultPacket,
    BroadcastChatMessagePacket,
    SessionReplacedPacket,
    UserLeftPacket,
    WelcomePacket,
)
from .conftest import World


class Socket:
    def __init__(self, *, hold_close=False):
        self.remote_address = ("198.51.100.9", 12345)
        self.closed = False
        self.close_started = asyncio.Event()
        self.release = asyncio.Event()
        if not hold_close:
            self.release.set()

    async def close(self):
        self.close_started.set()
        await self.release.wait()
        self.closed = True


@pytest.fixture
async def grid(make_world, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    world = make_world(
        auth_db_path=tmp_path / "auth.db", state_file=tmp_path / "world.json"
    )
    monkeypatch.setattr(
        world.server, "_sleep_auth_failure_jitter", lambda: asyncio.sleep(0)
    )
    yield world
    for task in list(world.server._session_retirement_tasks):
        task.cancel()
    await asyncio.gather(
        *world.server._session_retirement_tasks, return_exceptions=True
    )
    world.server._flush_state_save()
    world.server.auth_service.close()


async def packet(world, client, **body):
    await world.server._handle_message(client, json.dumps(body))


async def login(world, username, *, socket=None):
    client = world.connect(
        "visitor", websocket=cast(ServerConnection, socket or Socket())
    )
    await packet(
        world, client, type="auth_login", username=username, password="password99"
    )
    return client


@pytest.mark.parametrize(
    "saved_position, expected",
    [(None, (7, 8, 40)), ((99, 99, 40), (7, 8, 40)), ((1, 2, 0), (1, 2, 0))],
)
async def test_welcome_uses_the_configured_start_square_when_needed(
    make_world, saved_position, expected
):
    world = make_world(start_square=(7, 8, 40))
    client = world.connect("visitor", websocket=cast(ServerConnection, Socket()))
    action = "auth_register"
    if saved_position is not None:
        auth = world.server.auth_service
        session = auth.register("player", "password99")
        auth.set_last_position(session.user.id, *saved_position, 0)
        action = "auth_login"

    await packet(world, client, type=action, username="player", password="password99")

    position = world.transport.last_packet_of_type(client, WelcomePacket).player
    assert (position.x, position.y, position.z) == expected


@pytest.mark.asyncio
async def test_replacement_drains_state_drops_inventory_and_does_not_wait_for_old_close(
    grid: World,
):
    service = grid.server.auth_service
    service.register("handoff", "password99")
    old_socket = Socket(hold_close=True)
    old = await login(grid, "handoff", socket=old_socket)
    await packet(grid, old, type="welcome_ready")
    old.x, old.y, old.z, old.facing_deg = 4, 5, 0, 90
    item = grid.server.item_service.default_item(old, "dice")
    item.carrierId = old.id
    grid.server.item_service.add_item(item)
    observer = grid.join("observer")
    grid.transport.clear()
    try:
        winner = await asyncio.wait_for(login(grid, "handoff"), timeout=3)
        await asyncio.wait_for(old_socket.close_started.wait(), timeout=1)
        assert old.revoked and not old.authenticated
        assert old.websocket not in grid.server.clients
        assert old.websocket not in grid.server.authenticated_clients
        assert (winner.x, winner.y, winner.z, winner.facing_deg) == (4, 5, 0, 90)
        assert item.carrierId is None
        assert (item.x, item.y, item.z) == (4, 5, 0)
        assert len(grid.transport.packets_of_type(observer, UserLeftPacket)) == 1
        terminal = grid.transport.packets_of_type(old, SessionReplacedPacket)
        assert len(terminal) == 1
        assert (
            terminal[0].message
            == "You were signed out because this account logged in elsewhere."
        )
        assert not old_socket.closed
        grid.transport.clear()
        await packet(
            grid, old, type="chat_submit", requestId="late", message="late message"
        )
        await packet(grid, old, type="welcome_ready")
        await packet(grid, old, type="auth_logout")
        await grid.server.delivery.send(
            old, AuthResultPacket(type="auth_result", ok=True, message="late")
        )
        assert not grid.transport.packets_to(old)
        assert not grid.transport.packets_of_type(observer, BroadcastChatMessagePacket)
        assert service.resume(winner.session_token).user.id == winner.user_id
        winner.x = 9
        grid.server._persist_client_position(winner, force=True)
        await grid.server._disconnect_client(old)
        saved = service.get_user_by_id(winner.user_id)
        assert saved is not None and saved.last_x == 9
        assert not grid.transport.packets_of_type(observer, UserLeftPacket)
    finally:
        old_socket.release.set()
        await asyncio.gather(*grid.server._session_retirement_tasks)


@pytest.mark.asyncio
async def test_same_winning_token_cannot_displace_live_socket_but_password_can(
    grid: World,
):
    service = grid.server.auth_service
    initial = service.register("resume", "password99")
    winner = await login(grid, "resume")
    for token in [initial.token, winner.session_token]:
        passive = grid.connect("visitor", websocket=cast(ServerConnection, Socket()))
        await packet(grid, passive, type="auth_resume", sessionToken=token)
        assert not passive.authenticated
        assert grid.transport.last_packet_of_type(passive, AuthResultPacket).ok is False
        assert (
            grid.transport.last_packet_of_type(
                passive, AuthResultPacket
            ).clearResumeHint
            is True
        )
        assert grid.transport.packets_of_type(passive, AuthRequiredPacket)
        assert not grid.transport.packets_of_type(winner, SessionReplacedPacket)
        assert service.resume(winner.session_token).user.id == winner.user_id
    await packet(
        grid, passive, type="auth_login", username="resume", password="password99"
    )
    await asyncio.sleep(0)
    assert passive.authenticated and winner.revoked
    assert passive.session_token is not None
    assert service.resume(passive.session_token).user.id == passive.user_id
    service.register("neighbor", "password99")
    neighbor = await login(grid, "neighbor")
    assert neighbor.authenticated and not passive.revoked
    assert neighbor.websocket.remote_address[0] == passive.websocket.remote_address[0]


@pytest.mark.asyncio
async def test_manual_reconnect_switches_devices_and_rotates_one_time_tokens(
    grid: World,
):
    service = grid.server.auth_service
    web = grid.connect("visitor", websocket=cast(ServerConnection, Socket()))
    await packet(
        grid, web, type="auth_register", username="cross_device", password="password99"
    )
    web_result = grid.transport.last_packet_of_type(web, AuthResultPacket)
    web_token = web_result.reconnectToken
    assert web_token

    phone = await login(grid, "cross_device")
    phone_result = grid.transport.last_packet_of_type(phone, AuthResultPacket)
    phone_token = phone_result.reconnectToken
    assert phone.authenticated and phone_token and web.revoked

    web_again = grid.connect("visitor", websocket=cast(ServerConnection, Socket()))
    await packet(grid, web_again, type="auth_reconnect", reconnectToken=web_token)
    web_again_result = grid.transport.last_packet_of_type(web_again, AuthResultPacket)
    web_again_token = web_again_result.reconnectToken
    assert web_again.authenticated and web_again_token and phone.revoked
    replay = grid.connect("visitor", websocket=cast(ServerConnection, Socket()))
    await packet(grid, replay, type="auth_reconnect", reconnectToken=web_token)
    assert not replay.authenticated and not web_again.revoked
    assert grid.transport.last_packet_of_type(replay, AuthResultPacket).clearResumeHint

    phone_again = grid.connect("visitor", websocket=cast(ServerConnection, Socket()))
    await packet(grid, phone_again, type="auth_reconnect", reconnectToken=phone_token)
    assert phone_again.authenticated and web_again.revoked

    resume = grid.connect("visitor", websocket=cast(ServerConnection, Socket()))
    await packet(
        grid, resume, type="auth_resume", sessionToken=phone_again.session_token
    )
    assert not resume.authenticated
    assert grid.transport.last_packet_of_type(resume, AuthResultPacket).clearResumeHint

    current = grid.transport.last_packet_of_type(phone_again, AuthResultPacket)
    await packet(grid, phone_again, type="auth_logout")
    after_logout = grid.connect("visitor", websocket=cast(ServerConnection, Socket()))
    await packet(
        grid, after_logout, type="auth_reconnect", reconnectToken=current.reconnectToken
    )
    assert not after_logout.authenticated

    fresh = await login(grid, "cross_device")
    fresh_result = grid.transport.last_packet_of_type(fresh, AuthResultPacket)
    service._db_execute(
        "UPDATE reconnect_tokens SET expires_at_ms = 0 WHERE token_hash = ?",
        (service._hash_token(fresh_result.reconnectToken),),
    )
    service._db_commit()
    expired = grid.connect("visitor", websocket=cast(ServerConnection, Socket()))
    await packet(
        grid, expired, type="auth_reconnect", reconnectToken=fresh_result.reconnectToken
    )
    assert not expired.authenticated


@pytest.mark.asyncio
async def test_disabled_account_resume_clears_hint_to_allow_deliberate_login(
    grid: World,
):
    service = grid.server.auth_service
    session = service.register("disabled_resume", "password99")
    service.set_user_status("disabled_resume", "disabled")
    passive = grid.connect("visitor", websocket=cast(ServerConnection, Socket()))

    await packet(grid, passive, type="auth_resume", sessionToken=session.token)

    result = grid.transport.last_packet_of_type(passive, AuthResultPacket)
    assert result.ok is False
    assert result.clearResumeHint is True


@pytest.mark.asyncio
async def test_cancelled_password_hash_cannot_mint_or_replace_session(
    grid: World, monkeypatch: pytest.MonkeyPatch
):
    service = grid.server.auth_service
    service.register("cancelled", "password99")
    winner = await login(grid, "cancelled")
    entered, release, completed = (
        threading.Event(),
        threading.Event(),
        threading.Event(),
    )
    verify = service.verify_login

    def delayed(*args):
        proof = verify(*args)
        entered.set()
        assert release.wait(timeout=5)
        completed.set()
        return proof

    monkeypatch.setattr(service, "verify_login", delayed)
    candidate = grid.connect("visitor", websocket=cast(ServerConnection, Socket()))
    before = service._db_fetchone("SELECT COUNT(*) AS n FROM sessions")
    assert before is not None
    task = asyncio.create_task(
        packet(
            grid,
            candidate,
            type="auth_login",
            username="cancelled",
            password="password99",
        )
    )
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        release.set()
        assert await asyncio.to_thread(completed.wait, 5)
    after = service._db_fetchone("SELECT COUNT(*) AS n FROM sessions")
    assert after is not None and after["n"] == before["n"]
    assert service.resume(winner.session_token).user.id == winner.user_id
    assert not winner.revoked and not candidate.authenticated


@pytest.mark.asyncio
async def test_inflight_movement_finishes_before_password_handoff(
    grid: World, monkeypatch: pytest.MonkeyPatch
):
    service = grid.server.auth_service
    service.register("moving", "password99")
    old = await login(grid, "moving")
    await packet(grid, old, type="welcome_ready")
    entered, release = asyncio.Event(), asyncio.Event()
    apply = grid.server._apply_position

    async def paused(*args, **kwargs):
        entered.set()
        await release.wait()
        return await apply(*args, **kwargs)

    monkeypatch.setattr(grid.server, "_apply_position", paused)
    moving = asyncio.create_task(packet(grid, old, type="move", dx=1, dy=0))
    await asyncio.wait_for(entered.wait(), 2)
    replacing = asyncio.create_task(login(grid, "moving"))
    try:
        for _ in range(500):
            if grid.server._world_gate._waiting_writers:
                break
            await asyncio.sleep(0.002)
        assert grid.server._world_gate._waiting_writers
        assert not old.revoked
    finally:
        release.set()
    await moving
    winner = await replacing
    assert (winner.x, winner.y, winner.z) == (old.x, old.y, old.z)
    assert old.revoked
