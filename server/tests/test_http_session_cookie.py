from __future__ import annotations

from types import SimpleNamespace
import json
import uuid

import pytest
from websockets.datastructures import Headers
from websockets.http11 import Request

from app.server import (
    AUTH_SESSION_COOKIE_CLIENT_HEADER,
    SignalingServer,
)
from app.auth_service import AuthError


def _request(path: str, headers: dict[str, str] | None = None) -> Request:
    values = Headers()
    for key, value in (headers or {}).items():
        values[key] = value
    return Request(path=path, headers=values)


@pytest.fixture
def server(make_world) -> SignalingServer:
    return make_world(
        host_origin="https://example.com",
        base_path="/chgrid/",
    ).server


async def test_public_branding_returns_only_current_login_text(make_world) -> None:
    grid = make_world(base_path="/ttgrid/", grid_name="Studio", motd="For players")
    grid.server.grid_settings.set("welcomeMessage", "Welcome to Studio", 0)
    grid.server._apply_grid_settings()
    response = await grid.server._process_http_request(
        object(), _request("/ttgrid/auth/session/branding")
    )
    assert response is not None and response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert json.loads(response.body) == {
        "gridName": "Studio",
        "welcomeMessage": "Welcome to Studio",
    }


@pytest.mark.asyncio
async def test_session_cookie_set_endpoint_sets_httponly_cookie(server) -> None:
    username = f"user_{uuid.uuid4().hex[:8]}"
    session = server.auth_service.register(username, "password99")
    request = _request(
        server.auth_session_cookie_set_path,
        headers={
            AUTH_SESSION_COOKIE_CLIENT_HEADER: "1",
            "Authorization": f"Bearer {session.token}",
            "Origin": "https://example.com",
        },
    )

    response = await server._process_http_request(SimpleNamespace(), request)

    assert response is not None
    assert response.status_code == 200
    set_cookie = response.headers.get("Set-Cookie", "")
    assert f"{server.auth_session_cookie_name}=" in set_cookie
    assert "Path=/chgrid/" in set_cookie
    assert "HttpOnly" in set_cookie
    assert "SameSite=Lax" in set_cookie


@pytest.mark.asyncio
async def test_session_cookie_clear_endpoint_expires_cookie(server) -> None:
    request = _request(
        server.auth_session_cookie_clear_path,
        headers={
            AUTH_SESSION_COOKIE_CLIENT_HEADER: "1",
            "Origin": "https://example.com",
        },
    )

    response = await server._process_http_request(SimpleNamespace(), request)

    assert response is not None
    assert response.status_code == 200
    set_cookie = response.headers.get("Set-Cookie", "")
    assert f"{server.auth_session_cookie_name}=" in set_cookie
    assert "Max-Age=0" in set_cookie
    assert "HttpOnly" in set_cookie


@pytest.mark.asyncio
async def test_clear_endpoint_with_device_credential_revokes_only_bound_session(
    server,
) -> None:
    first = server.auth_service.register(f"clear_{uuid.uuid4().hex[:8]}", "password99")
    request = _request(
        server.auth_session_cookie_clear_path,
        headers={
            AUTH_SESSION_COOKIE_CLIENT_HEADER: "1",
            "Authorization": f"Bearer {first.reconnect_token}",
            "Origin": "https://example.com",
        },
    )

    response = await server._process_http_request(SimpleNamespace(), request)

    assert response is not None and response.status_code == 200
    with pytest.raises(AuthError):
        server.auth_service.resume(first.token)
    second = server.auth_service.login(first.user.username, "password99")
    assert server.auth_service.resume(second.token).user.id == second.user.id


@pytest.mark.asyncio
async def test_clear_endpoint_keeps_newer_cookie_for_displaced_device(server) -> None:
    first = server.auth_service.register(f"cookie_{uuid.uuid4().hex[:8]}", "password99")
    second = server.auth_service.login(first.user.username, "password99")
    stale = _request(
        server.auth_session_cookie_clear_path,
        headers={
            AUTH_SESSION_COOKIE_CLIENT_HEADER: "1",
            "Authorization": f"Bearer {first.reconnect_token}",
            "Cookie": f"{server.auth_session_cookie_name}={second.token}",
            "Origin": "https://example.com",
        },
    )

    stale_response = await server._process_http_request(SimpleNamespace(), stale)

    assert stale_response is not None and stale_response.status_code == 200
    assert stale_response.headers.get("Set-Cookie") is None
    assert server.auth_service.resume(second.token).user.id == second.user.id

    current = _request(
        server.auth_session_cookie_clear_path,
        headers={
            AUTH_SESSION_COOKIE_CLIENT_HEADER: "1",
            "Authorization": f"Bearer {second.reconnect_token}",
            "Cookie": f"{server.auth_session_cookie_name}={second.token}",
            "Origin": "https://example.com",
        },
    )
    current_response = await server._process_http_request(SimpleNamespace(), current)
    assert current_response is not None
    assert "Max-Age=0" in current_response.headers.get("Set-Cookie", "")


@pytest.mark.asyncio
async def test_session_cookie_check_endpoint_accepts_valid_cookie(server) -> None:
    username = f"user_{uuid.uuid4().hex[:8]}"
    session = server.auth_service.register(username, "password99")
    request = _request(
        server.auth_session_cookie_check_path,
        headers={
            AUTH_SESSION_COOKIE_CLIENT_HEADER: "1",
            "Cookie": f"{server.auth_session_cookie_name}={session.token}",
            "Origin": "https://example.com",
        },
    )

    response = await server._process_http_request(SimpleNamespace(), request)

    assert response is not None
    assert response.status_code == 204


@pytest.mark.asyncio
async def test_session_cookie_check_endpoint_rejects_missing_cookie(server) -> None:
    request = _request(
        server.auth_session_cookie_check_path,
        headers={
            AUTH_SESSION_COOKIE_CLIENT_HEADER: "1",
            "Origin": "https://example.com",
        },
    )

    response = await server._process_http_request(SimpleNamespace(), request)

    assert response is not None
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_session_cookie_helpers_reject_wrong_origin(server) -> None:
    request = _request(
        server.auth_session_cookie_clear_path,
        headers={
            AUTH_SESSION_COOKIE_CLIENT_HEADER: "1",
            "Origin": "https://evil.example.com",
        },
    )

    response = await server._process_http_request(SimpleNamespace(), request)

    assert response is not None
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_session_cookie_helpers_accept_same_origin_referer_without_origin(
    server,
) -> None:
    request = _request(
        server.auth_session_cookie_clear_path,
        headers={
            AUTH_SESSION_COOKIE_CLIENT_HEADER: "1",
            "Referer": "https://example.com/chgrid/",
        },
    )

    response = await server._process_http_request(SimpleNamespace(), request)

    assert response is not None
    assert response.status_code == 200


def test_session_token_from_websocket_cookie_reads_named_cookie(make_world) -> None:
    server = make_world(base_path="/chgrid/").server
    websocket = SimpleNamespace(
        request=SimpleNamespace(
            headers=Headers(
                {
                    "Cookie": f"foo=bar; {server.auth_session_cookie_name}=abc123; hello=world"
                }
            )
        )
    )

    token = server._session_token_from_websocket_cookie(websocket)

    assert token == "abc123"


def test_session_cookie_name_scopes_to_base_path(make_world) -> None:
    root_server = make_world(base_path="/").server
    nested_server = make_world(base_path="/ttgrid/").server

    assert root_server.auth_session_cookie_name == "chgrid_session_token"
    assert nested_server.auth_session_cookie_name == "chgrid_session_ttgrid"
