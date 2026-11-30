"""Private messages stay within the two intended connections."""

import json
import logging

import pytest

from app.models import (
    AuthResultPacket,
    BroadcastChatMessagePacket,
    PrivateMessageDeliveryPacket,
)

from .conftest import World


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
