"""Verify simultaneous editor snapshots can submit independent permission edits."""

import json

import pytest

from app.models import AdminActionResultPacket, AdminRolesListResultPacket


@pytest.fixture
def world(make_world, tmp_path):
    isolated = make_world(auth_db_path=tmp_path / "auth.db")
    yield isolated
    isolated.server.auth_service.close()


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

    await send({"type": "admin_roles_list"})
    choices = world.transport.last_packet_of_type(actor, AdminRolesListResultPacket)
    assert {role.name for role in choices.roles} == {"manager", "stage"}
    assert set(choices.permissionKeys) == set(account.permissions)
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
