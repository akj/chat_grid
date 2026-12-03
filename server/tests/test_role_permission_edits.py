"""Verify simultaneous editor snapshots can submit independent permission edits."""

import json
from pathlib import Path

import pytest

from app.models import (
    AdminActionResultPacket,
    AdminRolesListResultPacket,
    AuthPermissionsPacket,
    PlatformActionResultPacket,
)


@pytest.fixture
def world(make_world, tmp_path):
    isolated = make_world(auth_db_path=tmp_path / "auth.db")
    yield isolated
    isolated.server.auth_service.close()


async def test_builder_categories_and_stale_edit_follow_role_changes(world):
    fixture = Path(__file__).parents[2] / "client/src/input/builderAccess.fixture.json"
    cases = json.loads(fixture.read_text())
    server = world.server
    auth = server.auth_service
    auth.create_role("designer")
    auth.set_role_permission("designer", "world.platform.edit", True)
    account = auth.register("designer", "password99", role="designer").user
    actor = world.join(
        "Designer",
        user_id=account.id,
        role=account.role,
        permissions=set(account.permissions),
    )
    welcome = server._build_ui_definitions(actor)
    assert welcome["builderCatalog"]["root"] == cases["platformOnly"]
    await server._handle_message(
        actor,
        json.dumps(
            dict(
                type="platform_add",
                name="Bridge",
                startX=41,
                startY=4,
                endX=45,
                endY=4,
                z=0,
            )
        ),
    )
    added = world.transport.last_packet_of_type(actor, PlatformActionResultPacket)
    assert added.ok

    auth.set_role_permission("designer", "world.platform.edit", False)
    auth.set_role_permission("designer", "world.structure.edit", True)
    await server._send_auth_permissions(actor)
    refresh = world.transport.last_packet_of_type(actor, AuthPermissionsPacket)
    assert refresh.builderMenu == cases["structure"]
    await server._handle_message(
        actor, json.dumps(dict(type="platform_delete", platformId=added.platformId))
    )
    denied = world.transport.last_packet_of_type(actor, PlatformActionResultPacket)
    assert not denied.ok
    assert added.platformId in server.platform_service.platforms

    auth.set_role_permission("designer", "world.structure.edit", False)
    await server._send_auth_permissions(actor)
    refresh = world.transport.last_packet_of_type(actor, AuthPermissionsPacket)
    assert refresh.builderMenu == cases["revoked"]
    assert refresh.commandAccess["openWorldBuilder"] is not True


async def test_two_role_editors_receive_only_their_accepted_field(world):
    auth = world.server.auth_service
    first = world.join(
        "First", user_id=auth.register("first", "password99", role="admin").user.id
    )
    second = world.join(
        "Second", user_id=auth.register("second", "password99", role="admin").user.id
    )
    auth.create_role("stage")
    for actor, permission in [(first, "chat.send"), (second, "voice.send")]:
        await world.server._handle_message(
            actor,
            json.dumps(
                {
                    "type": "admin_role_update_permissions",
                    "role": "stage",
                    "permission": permission,
                    "enabled": True,
                }
            ),
        )
        reply = world.transport.last_packet_of_type(actor, AdminActionResultPacket)
        assert reply.ok
        assert reply.permissionValue.model_dump() == {
            "role": "stage",
            "permission": permission,
            "enabled": True,
        }
    current = world.server.auth_service.get_role_by_name("stage")
    assert {"chat.send", "voice.send"} <= set(current["permissions"])


async def test_user_menu_follows_live_chat_grant(world):
    auth = world.server.auth_service
    auth.create_role("visitor")
    account = auth.register("visitor", "password99", role="visitor").user
    actor = world.join(
        "Visitor",
        user_id=account.id,
        role=account.role,
        permissions=set(account.permissions),
    )
    actions = world.server._build_ui_definitions(actor)["userActions"]
    assert [row["id"] for row in actions] == ["mute", "unmute", "teleport"]
    for granted in (True, False):
        auth.set_role_permission("visitor", "chat.send", granted)
        await world.server._send_auth_permissions(actor)
        refresh = world.transport.last_packet_of_type(actor, AuthPermissionsPacket)
        expected = ["mute", "unmute", "teleport"] + (["message"] if granted else [])
        assert [row["id"] for row in refresh.userActions or []] == expected
        assert (
            refresh.userActions
            == world.server._build_ui_definitions(actor)["userActions"]
        )


async def test_delegation_choices_and_mutations_share_current_grants(world):
    auth = world.server.auth_service
    auth.create_role("manager")
    auth.create_role("stage")
    for key in ["chat.send", "role.manage", "user.change_role"]:
        auth.set_role_permission("manager", key, True)
    account = auth.register("manager", "password99", role="manager").user
    actor = world.join("manager", user_id=account.id)
    auth.register("member", "password99", role="stage")

    async def send(packet):
        await world.server._handle_message(actor, json.dumps(packet))

    await send({"type": "admin_roles_list", "requestId": "roles-29"})
    choices = world.transport.last_packet_of_type(actor, AdminRolesListResultPacket)
    assert choices.requestId == "roles-29"
    assert {role.name for role in choices.roles} == {"manager", "stage"}
    assert set(choices.permissionKeys) == set(account.permissions)
    assert choices.roleActions.model_dump() == {
        "add": {"label": "Add role", "tooltip": "Create a new role."},
        "replacement": {
            "label": "Replacement role",
            "tooltip": "Reassign affected users to this role.",
        },
    }
    assignment = {"type": "admin_user_set_role", "username": "member"}
    edit = {"type": "admin_role_update_permissions", "role": "stage", "enabled": True}
    for packet, allowed in [
        ({**assignment, "role": "stage"}, True),
        ({**edit, "permission": "chat.send"}, True),
        ({**assignment, "role": "admin"}, False),
        ({**assignment, "role": "editor"}, False),
        ({**edit, "permission": "voice.send"}, False),
        (
            {"type": "admin_role_delete", "role": "stage", "replacementRole": "admin"},
            False,
        ),
    ]:
        await send(packet)
        assert (
            world.transport.last_packet_of_type(actor, AdminActionResultPacket).ok
            is allowed
        )
    auth.set_role_permission("manager", "chat.send", False)
    await send({**edit, "permission": "chat.send"})
    assert not world.transport.last_packet_of_type(actor, AdminActionResultPacket).ok
    assert auth.get_role_by_name("stage") is not None


async def test_protected_role_delete_action_is_listed_and_denied_by_server(world):
    auth = world.server.auth_service
    actor = world.join(
        "Admin", user_id=auth.register("rootuser", "password99", role="admin").user.id
    )
    await world.server._handle_message(actor, json.dumps({"type": "admin_roles_list"}))
    catalog = world.transport.last_packet_of_type(actor, AdminRolesListResultPacket)
    admin_role = next(role for role in catalog.roles if role.name == "admin")
    assert admin_role.deleteAction.model_dump(exclude_none=True) == {
        "label": "Delete role admin",
        "tooltip": "Delete the current role and reassign affected users.",
        "unavailableMessage": "Admin and user roles cannot be deleted.",
    }

    await world.server._handle_message(
        actor,
        json.dumps(
            {"type": "admin_role_delete", "role": "admin", "replacementRole": "user"}
        ),
    )
    denial = world.transport.last_packet_of_type(actor, AdminActionResultPacket)
    assert not denial.ok
    assert denial.message == "Admin and user roles cannot be deleted."
