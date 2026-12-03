"""Verify simultaneous editor snapshots can submit independent permission edits."""

import json
from pathlib import Path

import pytest

from app.models import (
    AdminActionResultPacket,
    AdminRolesListResultPacket,
    AuthPermissionsPacket,
    AdminUsersListResultPacket,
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
    stage = auth.create_role("stage")
    for actor, permission in [(first, "chat.send"), (second, "voice.send")]:
        await world.server._handle_message(
            actor,
            json.dumps(
                {
                    "type": "admin_role_update_permissions",
                    "roleId": stage["id"],
                    "permission": permission,
                    "expectedEnabled": False,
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
    member = auth.register("member", "password99", role="stage").user

    async def send(packet):
        await world.server._handle_message(actor, json.dumps(packet))

    await send({"type": "admin_roles_list", "requestId": "roles-29"})
    choices = world.transport.last_packet_of_type(actor, AdminRolesListResultPacket)
    assert choices.requestId == "roles-29"
    assert {role.name for role in choices.roles} == {"manager", "stage"}
    stage = next(role for role in choices.roles if role.name == "stage")
    assert stage.replacementRoles == ["manager"]
    assert set(choices.permissionKeys) == set(account.permissions)
    assert choices.roleActions.model_dump() == {
        "add": {
            "label": "Add role",
            "tooltip": "Create a new role.",
            "fieldLabel": "Role name",
            "maxLength": 32,
        },
        "replacement": {
            "label": "Replacement role",
            "tooltip": "Reassign affected users to this role.",
        },
    }
    assignment = {"type": "admin_user_set_role", "userId": member.id}
    edit = {
        "type": "admin_role_update_permissions",
        "roleId": stage.id,
        "expectedEnabled": False,
    }
    for packet, allowed in [
        ({**assignment, "roleId": stage.id}, True),
        ({**edit, "permission": "chat.send"}, True),
        ({**assignment, "roleId": auth.get_role_by_name("admin")["id"]}, False),
        ({**assignment, "roleId": auth.get_role_by_name("editor")["id"]}, False),
        ({**edit, "permission": "voice.send"}, False),
        (
            {
                "type": "admin_role_delete",
                "roleId": stage.id,
                "replacementRoleId": auth.get_role_by_name("admin")["id"],
            },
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
            {
                "type": "admin_role_delete",
                "roleId": admin_role.id,
                "replacementRoleId": auth.get_role_by_name("user")["id"],
            }
        ),
    )
    denial = world.transport.last_packet_of_type(actor, AdminActionResultPacket)
    assert not denial.ok
    assert denial.message == "Admin and user roles cannot be deleted."


async def test_role_toggle_rejects_a_replayed_editor_value(world):
    auth = world.server.auth_service
    admin = auth.register("rootuser", "password99", role="admin").user
    actor = world.join("Admin", user_id=admin.id)
    stage = auth.create_role("stage")
    request = dict(
        type="admin_role_update_permissions",
        roleId=stage["id"],
        permission="chat.send",
        expectedEnabled=False,
    )
    for request_id, accepted in [("first", True), ("replay", False)]:
        await world.server._handle_message(
            actor, json.dumps({**request, "requestId": request_id})
        )
        result = world.transport.last_packet_of_type(actor, AdminActionResultPacket)
        assert result.requestId == request_id
        assert result.ok is accepted
        assert result.permissionValue.model_dump() == {
            "role": "stage",
            "permission": "chat.send",
            "enabled": True,
        }


async def test_last_active_admin_and_delete_confirmation_follow_the_live_roster(world):
    auth = world.server.auth_service
    admin = auth.register("rootuser", "password99", role="admin").user
    auth.register("member", "password99", role="user")
    actor = world.join(
        "Admin", user_id=admin.id, role=admin.role, permissions=set(admin.permissions)
    )
    for action, expected in [
        (None, {"rootuser", "member"}),
        ("ban", {"member"}),
        ("delete_account", {"member"}),
    ]:
        await world.server._handle_message(
            actor, json.dumps(dict(type="admin_users_list", action=action))
        )
        roster = world.transport.last_packet_of_type(actor, AdminUsersListResultPacket)
        assert {u.username for u in roster.users} == expected
        member = next(u for u in roster.users if u.username == "member")
        assert member.label.startswith("member, user, active, last seen ")
        if action == "delete_account":
            assert member.deleteConfirmation.title == "Delete account member?"
            assert [row.id for row in member.deleteConfirmation.choices] == [
                "no",
                "yes",
            ]
        else:
            assert member.deleteConfirmation is None
    await world.server._handle_message(
        actor, json.dumps(dict(type="admin_roles_list", userId=admin.id))
    )
    roles = world.transport.last_packet_of_type(actor, AdminRolesListResultPacket)
    assert [role.name for role in roles.roles] == ["admin"]
    for intent in [
        dict(type="admin_user_ban"),
        dict(type="admin_user_delete"),
        dict(type="admin_user_set_role", roleId=auth.get_role_by_name("user")["id"]),
    ]:
        await world.server._handle_message(
            actor,
            json.dumps({**intent, "userId": admin.id, "requestId": "stale-admin"}),
        )
        result = world.transport.last_packet_of_type(actor, AdminActionResultPacket)
        assert not result.ok and result.requestId == "stale-admin"


async def test_voice_grant_is_projected_independently_of_role_identity(world):
    auth = world.server.auth_service
    auth.create_role("speaker")
    account = auth.register("speaker", "password99", role="speaker").user
    actor = world.join("Speaker", user_id=account.id)
    for allowed in (False, True, False):
        auth.set_role_permission("speaker", "voice.send", allowed)
        await world.server._send_auth_permissions(actor)
        packet = world.transport.last_packet_of_type(actor, AuthPermissionsPacket)
        assert (
            packet.voiceSendAllowed is allowed
            and "permissions" not in packet.model_dump()
        )
    labels = world.server._build_ui_definitions(actor)["facingLabels"]
    assert [labels[str(i)] for i in range(0, 360, 45)] == [
        "north",
        "northeast",
        "east",
        "southeast",
        "south",
        "southwest",
        "west",
        "northwest",
    ]


@pytest.mark.parametrize(
    ("online", "stamp", "expected"),
    [
        (True, 0, "last seen now"),
        (False, 0, "last seen unknown"),
        (False, 999_999_999, "last seen just now"),
        (False, 1_000_000_000 - 60_000, "last seen 1 minute ago"),
        (False, 1_000_000_000 - 7_200_000, "last seen 2 hours ago"),
        (False, 1_000_000_000 - 259_200_000, "last seen 3 days ago"),
    ],
)
def test_roster_presence_uses_the_server_clock(online, stamp, expected):
    from app.ui_metadata import presence_label

    assert presence_label(online, stamp, 1_000_000_000) == expected


async def test_deleted_account_confirmation_cannot_target_a_reused_username(world):
    auth = world.server.auth_service
    admin = auth.register("rootuser", "password99", role="admin").user
    first = auth.register("member", "password99").user
    actor = world.join("Admin", user_id=admin.id)
    auth.delete_user("member", actor_user_id=admin.id)
    replacement = auth.register("member", "password99").user
    await world.server._handle_message(
        actor,
        json.dumps(
            {
                "type": "admin_user_delete",
                "userId": first.id,
                "requestId": "old-confirm",
            }
        ),
    )
    denied = world.transport.last_packet_of_type(actor, AdminActionResultPacket)
    assert not denied.ok and denied.requestId == "old-confirm"
    assert auth.get_user_by_id(replacement.id) is not None


async def test_recreated_role_rejects_the_old_editor(world):
    auth = world.server.auth_service
    admin = auth.register("rootuser", "password99", role="admin").user
    actor = world.join("Admin", user_id=admin.id)
    old = auth.create_role("stage")
    auth.delete_role("stage", "user")
    current = auth.create_role("stage")
    await world.server._handle_message(
        actor,
        json.dumps(
            dict(
                type="admin_role_update_permissions",
                roleId=old["id"],
                permission="voice.send",
                expectedEnabled=False,
            )
        ),
    )
    assert not world.transport.last_packet_of_type(actor, AdminActionResultPacket).ok
    assert (
        current["id"] != old["id"]
        and "voice.send" not in auth.get_role_by_name("stage")["permissions"]
    )
