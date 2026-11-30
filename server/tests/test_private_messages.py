"""Private messages stay within the two intended connections."""

import asyncio
import json
import logging
from typing import cast

import pytest
from websockets.asyncio.server import ServerConnection

from app.delivery import WebsocketTransport
from app.models import (
    AuthResultPacket,
    BroadcastChatMessagePacket,
    PrivateMessageDeliveryPacket,
    PrivateRecipientResultPacket,
)

from .conftest import World


async def lookup(world: World, sender, nickname: str) -> PrivateRecipientResultPacket:
    await world.server._handle_message(
        sender,
        json.dumps(
            {
                "type": "private_recipient_lookup",
                "requestId": "lookup-1",
                "nickname": nickname,
            }
        ),
    )
    return world.transport.last_packet_of_type(sender, PrivateRecipientResultPacket)


@pytest.mark.asyncio
async def test_unicode_lookup_pins_online_recipient_and_keeps_message_quota(world):
    sender = world.join("Sender")
    recipient = world.join("Straße")
    observer = world.join("Other")
    for _ in range(5):
        result = await lookup(world, sender, "STRASSE")
        assert result.targetId == recipient.id
        assert result.peerNickname == "Straße"
        assert result.requestId == "lookup-1"
    assert (await lookup(world, sender, "STRASSE")).error
    assert not world.transport.packets_to(recipient)
    assert not world.transport.packets_to(observer)
    for _ in range(5):
        await send(world, sender, recipient.id, "hi")
    assert (
        len(world.transport.packets_of_type(recipient, PrivateMessageDeliveryPacket))
        == 5
    )


@pytest.mark.asyncio
async def test_lookup_requires_one_eligible_full_name_and_chat_permission(world):
    sender = world.join("Sender")
    one = world.join("Straße")
    two = world.join("STRASSE")
    assert (await lookup(world, sender, "Stra")).error
    assert (await lookup(world, sender, "Straße")).error
    two.revoked = True
    assert (await lookup(world, sender, "strasse")).targetId == one.id
    one.world_ready = False
    assert (await lookup(world, sender, "Straße")).error
    sender.permissions.discard("chat.send")
    assert (
        await lookup(world, sender, "Sender")
    ).error == "You are not allowed to send chat messages."


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["missing", "closed", "timeout"])
async def test_failed_socket_write_reports_error_without_success_copy(world, failure):
    sender = world.join("Alex")
    recipient = world.join("Sam")
    observer = world.join("Observer")

    class SenderSocket:
        def __init__(self):
            self.messages = []

        async def send(self, data):
            self.messages.append(json.loads(data))

    class RecipientSocket:
        def __init__(self):
            self.transport = self
            self.aborted = False

        async def send(self, data):
            if failure == "closed":
                raise ConnectionError("closed during send")
            await asyncio.Event().wait()

        def abort(self):
            self.aborted = True

    sender_socket = SenderSocket()
    observer_socket = SenderSocket()
    recipient_socket = RecipientSocket()
    sender.websocket = cast(ServerConnection, sender_socket)
    observer.websocket = cast(ServerConnection, observer_socket)
    recipient.websocket = cast(
        ServerConnection, None if failure == "missing" else recipient_socket
    )
    world.server.delivery.transport = WebsocketTransport(send_timeout_seconds=0.01)

    await send(world, sender, recipient.id, "secret")

    assert len(sender_socket.messages) == 1
    response = sender_socket.messages[0]
    assert response["type"] == "chat_message"
    assert response["system"] is True
    assert "could not receive" in response["message"]
    assert "secret" not in response["message"]
    assert observer_socket.messages == []
    assert recipient_socket.aborted is (failure == "timeout")


async def send(world: World, sender, target_id: str, message: str) -> None:
    await world.server._handle_message(
        sender,
        json.dumps(
            {"type": "private_message", "targetId": target_id, "message": message}
        ),
    )


@pytest.mark.asyncio
async def test_private_delivery_uses_authenticated_identity_and_literal_body(world):
    sender = world.join("Alex")
    recipient = world.join("Sam")
    observer = world.join("Observer")
    await world.server._handle_message(
        sender,
        json.dumps(
            {
                "type": "private_message",
                "targetId": recipient.id,
                "message": "/me says hello",
                "senderNickname": "Forged",
            }
        ),
    )
    incoming = world.transport.last_packet_of_type(
        recipient, PrivateMessageDeliveryPacket
    )
    assert incoming.direction == "incoming"
    assert incoming.peerNickname == "Alex"
    assert incoming.message == "/me says hello"
    outgoing = world.transport.last_packet_of_type(sender, PrivateMessageDeliveryPacket)
    assert outgoing.direction == "outgoing"
    assert outgoing.peerNickname == "Sam"
    assert outgoing.message == incoming.message
    assert len(world.transport.packets_to(sender)) == 1
    assert len(world.transport.packets_to(recipient)) == 1
    assert world.transport.packets_to(observer) == []


@pytest.mark.asyncio
async def test_private_target_is_connection_and_survives_rename_only(world):
    sender = world.join("Alex")
    recipient = world.join("Sam")
    recipient.nickname = "Samantha"
    await send(world, sender, recipient.id, "hello")
    assert (
        world.transport.last_packet_of_type(
            sender, PrivateMessageDeliveryPacket
        ).peerNickname
        == "Samantha"
    )
    del world.server.clients[recipient.websocket]
    replacement = world.join("Sam")
    world.transport.clear()
    await send(world, sender, recipient.id, "a secret")
    assert world.transport.packets_to(replacement) == []
    assert world.transport.last_packet_of_type(
        sender, BroadcastChatMessagePacket
    ).system


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", ["permission", "self", "blank", "offline", "revoked"]
)
async def test_rejections_are_sender_only(world, failure):
    sender = world.join("Alex")
    recipient = world.join("Sam")
    observer = world.join("Observer")
    target_id = recipient.id
    message = "secret"
    if failure == "permission":
        sender.permissions.discard("chat.send")
    elif failure == "self":
        target_id = sender.id
    elif failure == "blank":
        message = " \t "
    elif failure == "offline":
        recipient.world_ready = False
    else:
        recipient.revoked = True
    await send(world, sender, target_id, message)
    response = world.transport.last_packet_of_type(sender, BroadcastChatMessagePacket)
    assert response.system
    assert world.transport.packets_to(recipient) == []
    assert world.transport.packets_to(observer) == []
    assert not world.transport.packets_of_type(sender, PrivateMessageDeliveryPacket)


@pytest.mark.asyncio
async def test_private_messages_require_authentication(world):
    sender = world.connect("Alex")
    recipient = world.join("Sam")
    await send(world, sender, recipient.id, "secret")
    assert not world.transport.last_packet_of_type(sender, AuthResultPacket).ok
    assert world.transport.packets_to(recipient) == []


@pytest.mark.asyncio
async def test_private_and_public_messages_share_chat_quota(world):
    sender = world.join("Alex")
    recipient = world.join("Sam")
    for index in range(4):
        await world.server._handle_message(
            sender, json.dumps({"type": "chat_message", "message": str(index)})
        )
    await send(world, sender, recipient.id, "last allowed")
    await send(world, sender, recipient.id, "too many")
    assert (
        len(world.transport.packets_of_type(recipient, PrivateMessageDeliveryPacket))
        == 1
    )
    assert (
        "too quickly"
        in world.transport.last_packet_of_type(
            sender, BroadcastChatMessagePacket
        ).message
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("message", ["", "secret" * 84])
async def test_invalid_message_length_is_private_and_redacted(world, caplog, message):
    sender = world.join("Alex")
    recipient = world.join("Sam")
    with caplog.at_level(logging.WARNING):
        await send(world, sender, recipient.id, message)
    assert "secret" not in caplog.text
    assert world.transport.last_packet_of_type(
        sender, BroadcastChatMessagePacket
    ).system
    assert world.transport.packets_to(recipient) == []


@pytest.mark.asyncio
async def test_maximum_body_length_is_accepted(world):
    sender = world.join("Alex")
    recipient = world.join("Sam")
    await send(world, sender, recipient.id, "x" * 500)
    assert (
        world.transport.last_packet_of_type(
            recipient, PrivateMessageDeliveryPacket
        ).message
        == "x" * 500
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "message",
    [
        "/msg Sam secret",
        "'Sam secret",
        '/MSG "Sam" secret',
        " /msg Sam secret",
        "\t'Sam secret",
        "/msg\tSam secret",
    ],
)
async def test_private_command_cannot_be_broadcast_from_old_client(world, message):
    sender = world.join("Alex")
    recipient = world.join("Sam")
    await world.server._handle_message(
        sender, json.dumps({"type": "chat_message", "message": message})
    )
    assert world.transport.last_packet_of_type(
        sender, BroadcastChatMessagePacket
    ).system
    assert world.transport.packets_to(recipient) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("prefix", [" /msg Sam ", "  'Sam "])
async def test_invalid_legacy_private_body_is_redacted(world, caplog, prefix):
    sender = world.join("Alex")
    recipient = world.join("Sam")
    with caplog.at_level(logging.WARNING):
        await world.server._handle_message(
            sender,
            json.dumps({"type": "chat_message", "message": prefix + "secret" * 100}),
        )
    assert "secret" not in caplog.text
    assert world.transport.last_packet_of_type(
        sender, BroadcastChatMessagePacket
    ).system
    assert world.transport.packets_to(recipient) == []
