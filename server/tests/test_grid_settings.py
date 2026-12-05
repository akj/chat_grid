"""Live settings validation, durable overrides, and current role grants."""

import json

import pytest

from app.grid_settings import GridSettings
from app.models import GridBrandingPacket, GridSettingsResultPacket, WelcomePacket
from app.platform_service import PlatformService


def settings(path=None):
    return GridSettings(
        path,
        PlatformService(state_file=None),
        grid_name="Default grid",
        welcome_message="Welcome",
        motd="",
        start_square=None,
    )


def test_live_overrides_survive_restart_without_replacing_other_defaults(tmp_path):
    path = tmp_path / "grid_settings.json"
    first = settings(path)
    assert first.set("gridName", "New grid", 0) == "New grid"
    first.set("startSquare", " 3, +4, 40 ", 1)
    restored = GridSettings(
        path,
        PlatformService(state_file=None),
        grid_name="TOML grid",
        welcome_message="New TOML description",
        motd="Daily update",
        start_square=(0, 0, 0),
    )
    assert restored.revision == 2
    assert restored.values() == {
        "gridName": "New grid",
        "welcomeMessage": "New TOML description",
        "motd": "Daily update",
        "startSquare": "3, 4, 40",
    }


@pytest.mark.parametrize(
    "value", ["1, 2", "1,2,3.0", "１,2,0", "1000001,2,0", "99,99,0"]
)
def test_invalid_start_does_not_change_settings(value):
    current = settings()
    before = current.values()
    with pytest.raises(ValueError):
        current.set("startSquare", value, 0)
    assert current.values() == before
    assert current.revision == 0


def test_failed_storage_keeps_the_previous_values(tmp_path, monkeypatch):
    current = settings(tmp_path / "grid_settings.json")
    before = current.values()

    def fail(*_args):
        raise OSError("storage full")

    monkeypatch.setattr("app.grid_settings.write_json_atomic", fail)
    with pytest.raises(OSError):
        current.set("motd", "Daily update", 0)
    assert current.values() == before
    assert current.revision == 0


async def send(world, client, **values):
    await world.server._handle_message(
        client,
        json.dumps({"type": "grid_settings", "requestId": "settings", **values}),
    )
    return world.transport.last_packet_of_type(client, GridSettingsResultPacket)


async def test_settings_recheck_grants_and_reject_stale_edits(world):
    auth = world.server.auth_service
    auth.create_role("settings-editor")
    auth.set_role_permission("settings-editor", "server.manage_settings", True)
    session = auth.register("editor", "password99")
    auth.set_user_role("editor", "settings-editor")
    client = world.join("editor", user_id=session.user.id)
    opened = await send(world, client, action="inspect")
    assert opened.ok
    assert [field["id"] for field in opened.fields] == [
        "gridName",
        "welcomeMessage",
        "motd",
        "startSquare",
    ]
    accepted = await send(
        world,
        client,
        action="set",
        field="startSquare",
        value="7,8,40",
        expectedRevision=opened.revision,
    )
    assert accepted.ok
    assert world.server.platform_service.spawn() == (7, 8, 40)
    stale = await send(
        world,
        client,
        action="set",
        field="motd",
        value="Outdated",
        expectedRevision=opened.revision,
    )
    assert not stale.ok and stale.revision == accepted.revision
    assert world.server.motd == ""
    auth.set_role_permission("settings-editor", "server.manage_settings", False)
    denied = await send(
        world,
        client,
        action="set",
        field="motd",
        value="Revoked",
        expectedRevision=accepted.revision,
    )
    assert not denied.ok and denied.fields == [] and denied.values == {}
    assert world.server.motd == ""
    auth.set_role_permission("settings-editor", "server.manage_settings", True)
    auth.set_user_status("editor", "disabled")
    assert not (await send(world, client, action="inspect")).ok


async def test_malformed_settings_packet_returns_a_matching_error(world):
    client = world.join("editor")
    result = await send(world, client, action="set", field="gridName", value=42)
    assert not result.ok and result.requestId == "settings"
    assert result.message == "Grid settings action is invalid."


async def test_public_title_updates_live_and_motd_arrives_on_welcome(world):
    auth = world.server.auth_service
    session = auth.register("manager", "password99")
    auth.set_user_role("manager", "admin")
    manager = world.join("manager", user_id=session.user.id)
    listener = world.join("listener")
    opened = await send(world, manager, action="inspect")
    title = await send(
        world,
        manager,
        action="set",
        field="gridName",
        value="Night grid",
        expectedRevision=opened.revision,
    )
    assert title.ok
    assert (
        world.transport.last_packet_of_type(listener, GridBrandingPacket).gridName
        == "Night grid"
    )
    motd = await send(
        world,
        manager,
        action="set",
        field="motd",
        value="Meet on the roof.",
        expectedRevision=title.revision,
    )
    assert motd.ok
    await world.server._send_welcome(listener)
    info = world.transport.last_packet_of_type(listener, WelcomePacket).serverInfo
    assert info is not None and info["motd"] == "Meet on the roof."
    assert info["gridName"] == "Night grid"
