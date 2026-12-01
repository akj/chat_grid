"""Verify simultaneous editor snapshots can submit independent permission edits."""

import json

from app.models import AdminActionResultPacket


async def test_two_role_editors_receive_only_their_accepted_field(world):
    first = world.join("First")
    second = world.join("Second")
    world.server.auth_service.create_role("stage")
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
