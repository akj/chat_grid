"""Canonical names and compose limits come from the published grid policy."""

import json

import pytest

from app.chat_submission import parse_chat_submission
from app.models import (
    BroadcastNicknamePacket,
    NicknameResultPacket,
    PrivateMessageDeliveryPacket,
    WelcomePacket,
)
from app.names import TEXT_POLICY, nickname_key, normalize_nickname
from app.server import CHAT_DELIVERY_POLICY


def test_names_preserve_printable_spelling_and_script_formatting():
    assert (
        normalize_nickname("  <E\u0301> \U0001f469\u200d\U0001f4bb  ")
        == "<\u00c9> \U0001f469\u200d\U0001f4bb"
    )
    assert nickname_key("Stra\u00dfe") == nickname_key("STRASSE")
    assert nickname_key("E\u0301") == nickname_key("\u00c9")
    assert normalize_nickname("\U0001f600" * 32) == "\U0001f600" * 32
    assert normalize_nickname("E\u0301" * 32) == "\u00c9" * 32
    for invalid in ("A\x00B", "A\nB", "A\x7fB", "A\ud800B", "\U0001f600" * 33):
        with pytest.raises(ValueError):
            normalize_nickname(invalid)
    body = "\U0001f600" * TEXT_POLICY["messageMaxLength"]
    assert parse_chat_submission("/msg \u00c9 " + body).message == body


async def test_display_duplicate_check_and_private_lookup_agree(world):
    owner = world.join("Owner")
    sender = world.join("Sender")
    await world.server._handle_message(
        owner, json.dumps({"type": "update_nickname", "nickname": "  <E\u0301>  "})
    )
    result = world.transport.last_packet_of_type(owner, NicknameResultPacket)
    assert result.accepted and result.effectiveNickname == "<\u00c9>"
    assert (
        world.transport.last_packet_of_type(sender, BroadcastNicknamePacket).nickname
        == "<\u00c9>"
    )
    await world.server._handle_message(
        sender, json.dumps({"type": "update_nickname", "nickname": "<\u00e9>"})
    )
    assert not world.transport.last_packet_of_type(
        sender, NicknameResultPacket
    ).accepted
    await world.server._handle_message(
        sender,
        json.dumps(
            {
                "type": "chat_submit",
                "requestId": "private",
                "message": "'<e\u0301> hello",
            }
        ),
    )
    assert (
        world.transport.last_packet_of_type(owner, PrivateMessageDeliveryPacket).message
        == "hello"
    )
    await world.server._handle_message(
        owner, json.dumps({"type": "update_nickname", "nickname": "Bad\x00Name"})
    )
    result = world.transport.last_packet_of_type(owner, NicknameResultPacket)
    assert not result.accepted and result.effectiveNickname == "<\u00c9>"


@pytest.mark.parametrize(
    "stored,expected", [("bad\x00name", "identity_user"), (" E\u0301 ", "\u00c9 (2)")]
)
async def test_saved_names_are_unique_and_persisted_before_welcome(
    make_world, tmp_path, stored, expected
):
    world = make_world(auth_db_path=tmp_path / "accounts.db")
    world.join("\u00c9")
    auth = world.server.auth_service
    session = auth.register("identity_user", "password99")
    client = world.connect(
        stored, authenticated=True, user_id=session.user.id, username="identity_user"
    )
    await world.server._send_authenticated_welcome(client)
    preflight = world.transport.last_packet_of_type(client, WelcomePacket)
    assert preflight.preflight and preflight.player.nickname == expected
    assert preflight.worldConfig is None
    await world.server._handle_message(client, json.dumps({"type": "welcome_ready"}))
    packet = world.transport.last_packet_of_type(client, WelcomePacket)
    assert not packet.preflight
    assert packet.player.nickname == expected
    assert packet.worldConfig["textPolicy"] == TEXT_POLICY
    assert packet.worldConfig["chatDeliveryPolicy"] == CHAT_DELIVERY_POLICY
    assert auth.get_user_by_id(session.user.id).last_nickname == expected
    auth.close()
