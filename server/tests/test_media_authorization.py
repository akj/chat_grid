"""Enforce media grants independently of cooperative signaling clients."""

from types import SimpleNamespace
import time
from unittest.mock import AsyncMock

import pytest
from livekit import api

from app import media_authorization as media
from app.models import AuthLogoutPacket


def controller(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(media, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    control = media.MediaAuthorization("wss://voice.test", "key", "secret", "grid")
    room = SimpleNamespace(
        update_participant=AsyncMock(), remove_participant=AsyncMock()
    )
    control._api = SimpleNamespace(room=room, aclose=AsyncMock())
    return control, room, clock


async def test_grants_retry_then_retirement_wins_over_an_inflight_change(monkeypatch):
    control, room, clock = controller(monkeypatch)
    control.change("client", False, 1000)
    room.update_participant.side_effect = OSError("offline")
    await control.reconcile()
    assert room.update_participant.await_count == 1
    await control.reconcile()
    assert room.update_participant.await_count == 1
    clock[0] += 2

    async def replaced(_):
        control.change("client", None, 1000)

    room.update_participant.side_effect = replaced
    await control.reconcile()
    await control.reconcile()
    room.remove_participant.assert_awaited_once()
    assert room.remove_participant.call_args.args[0].identity == "client"
    # A delayed grant refresh cannot resurrect a retired connection.
    control.change("client", True, 1000)
    await control.reconcile()
    assert room.remove_participant.await_count == 2


async def test_late_join_and_old_token_are_guarded_until_expiry(monkeypatch):
    control, room, clock = controller(monkeypatch)
    room.remove_participant.side_effect = api.TwirpError(
        "not_found", "absent", status=404
    )
    control.change("client", None, 1000)
    await control.reconcile()
    clock[0] += 30
    room.remove_participant.side_effect = None
    await control.reconcile()
    assert room.remove_participant.await_count == 2
    clock[0] = 1001
    await control.reconcile()
    await control.reconcile()
    assert room.remove_participant.await_count == 3
    assert not control._changes


async def test_restriction_updates_live_grants_and_does_not_poll_healthy_users(
    monkeypatch,
):
    control, room, clock = controller(monkeypatch)
    await control.reconcile()
    room.update_participant.assert_not_awaited()
    control.change("client", False, 1000)
    await control.reconcile()
    permission = room.update_participant.call_args.args[0].permission
    assert not permission.can_publish and permission.can_subscribe
    assert not permission.can_publish_data
    control.change("client", True, 1000)
    await control.reconcile()
    clock[0] += 30
    await control.reconcile()
    assert room.update_participant.await_count == 2


async def test_reconciliation_batches_are_bounded_and_stop_closes_the_api(monkeypatch):
    control, room, _ = controller(monkeypatch)
    for number in range(20):
        control.change(str(number), None, 1000)
    await control.reconcile()
    assert room.remove_participant.await_count == 8
    await control.reconcile()
    assert room.remove_participant.await_count == 16
    resource = control._api
    control.start()
    await control.stop()
    resource.aclose.assert_awaited_once()
    assert control._task is None


@pytest.mark.parametrize("event", ["disconnect", "revoke", "logout"])
async def test_signaling_retirement_also_retires_media(world, monkeypatch, event):
    control, room, _ = controller(monkeypatch)
    world.server.media_authorization = control
    client = world.join("owner", media_token_expires_at=1000)
    if event == "disconnect":
        # Used by ordinary disconnect and canonical password-login takeover.
        await world.server._disconnect_client(client)
    elif event == "revoke":
        monkeypatch.setattr(world.server, "_close_with_auth_failure", AsyncMock())
        await world.server._revoke_user_connections(client.user_id, "Account disabled.")
    else:
        monkeypatch.setattr(world.server.delivery, "send", AsyncMock())
        socket = SimpleNamespace(close=AsyncMock())
        client.websocket = socket
        await world.server._handle_auth_packet(
            client, AuthLogoutPacket(type="auth_logout")
        )
        socket.close.assert_awaited_once()
    await control.reconcile()
    room.remove_participant.assert_awaited_once()


async def test_permission_refresh_and_token_issuance_share_current_grants(
    world, monkeypatch
):
    control, room, _ = controller(monkeypatch)
    server = world.server
    server.media_authorization = control
    client = world.join(
        "owner",
        permissions={"voice.send"},
        media_token_expires_at=1000,
        media_publish_allowed=True,
    )
    monkeypatch.setattr(
        server.auth_service,
        "get_user_by_id",
        lambda _: SimpleNamespace(role="user", status="active", permissions=()),
    )
    # A different request can refresh the signaling cache before notification.
    # The last media grant still needs to be revoked independently.
    server._refresh_client_permissions(client)
    await server._send_auth_permissions(client)
    await control.reconcile()
    assert not room.update_participant.call_args.args[0].permission.can_publish
    server.livekit_url, server.livekit_api_key, server.livekit_api_secret = (
        "wss://voice.test",
        "key",
        "secret",
    )
    monkeypatch.setattr(server, "_generate_livekit_token", lambda _: "fresh")
    await server._send_livekit_token(client)
    client.permissions = {"voice.send"}
    await server._send_livekit_token(client)
    await control.reconcile()
    assert room.update_participant.call_args.args[0].permission.can_publish
    assert (
        client.media_token_expires_at > time.monotonic() + media.TOKEN_TTL_SECONDS - 1
    )
    client.revoked = True
    send = AsyncMock()
    monkeypatch.setattr(server.delivery, "send", send)
    await server._send_livekit_token(client)
    send.assert_not_awaited()
