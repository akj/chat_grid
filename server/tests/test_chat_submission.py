"""Server compose parsing and acknowledgement preserve private delivery boundaries."""

import json
import logging

import pytest

from app.chat_submission import parse_chat_submission
from app.models import (
    BroadcastChatMessagePacket,
    ChatSubmitResultPacket,
    PrivateMessageDeliveryPacket,
)


@pytest.mark.parametrize(
    "prefix", ["/msg Alex hello", "'Alex hello", "  /MSG Alex hello"]
)
def test_private_prefixes(prefix):
    parsed = parse_chat_submission(prefix)
    assert (parsed.nickname, parsed.message, parsed.private) == ("Alex", "hello", True)


def test_quoted_names_and_literal_body():
    parsed = parse_chat_submission('/msg "Alex \\"Ace\\" Lee" /me waves')
    assert (parsed.nickname, parsed.message) == ('Alex "Ace" Lee', "/me waves")
    assert (
        parse_chat_submission("Alex 'tis fine", private_only=True).message
        == "'tis fine"
    )
    assert (
        parse_chat_submission("/msg literal text", target_id="id").message
        == "/msg literal text"
    )
    assert parse_chat_submission('/msg Alex\\"Ace hello').nickname == 'Alex\\"Ace'
    assert not parse_chat_submission("  Hello everyone").private


def test_body_limit_is_independent_of_command_and_quoted_nickname():
    nickname = "A" * 128
    body = "\U0001f600" * 500
    parsed = parse_chat_submission(f'/msg "{nickname}" {body}')
    assert parsed.nickname == nickname and parsed.message == body


@pytest.mark.parametrize(
    "text",
    [
        "/msg",
        "'Alex",
        '/msg "Alex secret',
        '/msg "" secret',
        '/msg "Alex Lee" ',
        "x" * 501,
        "/msg Alex " + "x" * 501,
    ],
)
def test_invalid_private_syntax_never_falls_back_to_public(text):
    with pytest.raises(ValueError):
        parse_chat_submission(text)


async def submit(world, sender, message, **options):
    await world.server._handle_message(
        sender,
        json.dumps(
            {
                "type": "chat_submit",
                "requestId": "draft-1",
                "message": message,
                **options,
            }
        ),
    )
    return world.transport.last_packet_of_type(sender, ChatSubmitResultPacket)


@pytest.mark.asyncio
async def test_canonical_private_lookup_delivers_once_only_to_participants(world):
    sender = world.join("Sender")
    recipient = world.join("Straße")
    observer = world.join("Observer")
    result = await submit(world, sender, "'STRASSE secret")
    assert result.ok and result.private
    assert (
        len(world.transport.packets_of_type(sender, PrivateMessageDeliveryPacket)) == 1
    )
    assert (
        len(world.transport.packets_of_type(recipient, PrivateMessageDeliveryPacket))
        == 1
    )
    assert world.transport.packets_to(observer) == []
    assert world.transport.packets_of_type(sender, BroadcastChatMessagePacket) == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", ["missing", "duplicate", "self", "revoked", "unready"]
)
async def test_recipient_failures_keep_private_text_out_of_public_delivery(
    world, failure
):
    sender = world.join("Sender")
    recipient = world.join("Target")
    observer = world.join("Observer")
    name = "Target"
    if failure == "missing":
        name = "Nobody"
    elif failure == "duplicate":
        world.join("TARGET")
    elif failure == "self":
        name = "Sender"
    elif failure == "revoked":
        recipient.revoked = True
    elif failure == "unready":
        recipient.world_ready = False
    result = await submit(world, sender, f"/msg {name} secret")
    assert not result.ok and result.message
    assert world.transport.packets_to(recipient) == []
    assert world.transport.packets_to(observer) == []


@pytest.mark.asyncio
async def test_public_action_and_existing_server_commands(world):
    sender = world.join("Sender")
    observer = world.join("Observer")
    assert (await submit(world, sender, "hello")).ok
    assert (
        world.transport.last_packet_of_type(
            observer, BroadcastChatMessagePacket
        ).message
        == "hello"
    )
    result = await submit(world, sender, "/me waves")
    assert result.ok and result.action
    assert world.transport.last_packet_of_type(
        observer, BroadcastChatMessagePacket
    ).action
    for command in ("/up", "/version"):
        assert (await submit(world, sender, command)).ok
        assert world.transport.last_packet_of_type(
            sender, BroadcastChatMessagePacket
        ).system


@pytest.mark.asyncio
async def test_permission_quota_and_targeted_menu_share_the_same_delivery(world):
    sender = world.join("Sender")
    recipient = world.join("Target")
    sender.permissions.discard("chat.send")
    result = await submit(world, sender, "hello")
    assert not result.ok and "not allowed" in result.message
    sender.permissions.add("chat.send")
    assert (await submit(world, sender, "/msg literal", targetId=recipient.id)).ok
    assert (
        world.transport.last_packet_of_type(
            recipient, PrivateMessageDeliveryPacket
        ).message
        == "/msg literal"
    )
    for _ in range(4):
        assert (await submit(world, sender, "hello")).ok
    result = await submit(world, sender, "hello")
    assert not result.ok and "quickly" in result.message


@pytest.mark.asyncio
async def test_invalid_packet_redacts_private_body_and_correlates_error(world, caplog):
    sender = world.join("Sender")
    with caplog.at_level(logging.WARNING):
        result = await submit(world, sender, "secret" * 1000)
    assert not result.ok
    assert "secret" not in caplog.text


@pytest.mark.asyncio
async def test_failed_private_delivery_has_one_failed_acknowledgement(world):
    sender = world.join("Sender")
    recipient = world.join("Target")
    recording = world.transport

    class FailingRecipientTransport:
        async def deliver(self, client, packet):
            if client is recipient:
                return False
            return await recording.deliver(client, packet)

    world.server.delivery.transport = FailingRecipientTransport()
    result = await submit(world, sender, "/msg Target secret")
    assert not result.ok and "could not receive" in result.message
    assert recording.packets_of_type(sender, PrivateMessageDeliveryPacket) == []
    assert recording.packets_of_type(sender, BroadcastChatMessagePacket) == []
    assert len(recording.packets_of_type(sender, ChatSubmitResultPacket)) == 1
