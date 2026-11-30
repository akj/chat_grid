"""Verify belt movement uses ordinary geometry with an independent rate budget."""

import json

import pytest
from app.models import BroadcastChatMessagePacket, WorldSoundPacket


def add_belt(world):
    return world.server.travelator_service.add(
        dict(name="Moving sidewalk", startX=20, startY=20, endX=25, endY=20, floorZ=0)
    )


async def move(world, client, x, y=20, belt=None):
    packet = dict(type="update_position", x=x, y=y, z=0)
    if belt is not None:
        packet["travelatorId"] = belt.id
    await world.server._handle_message(client, json.dumps(packet))


async def test_belt_and_walking_have_independent_budgets(world, monkeypatch):
    belt = add_belt(world)
    client = world.join("Rider", x=21, y=20)
    monkeypatch.setattr(world.server.item_service, "now_ms", lambda: 100_000)
    await move(world, client, 22, belt=belt)
    assert client.x == 22
    await move(world, client, 23, belt=belt)
    assert client.x == 22
    await move(world, client, 21)
    assert client.x == 21
    monkeypatch.setattr(world.server.item_service, "now_ms", lambda: 100_100)
    await move(world, client, 22, belt=belt)
    assert client.x == 22


@pytest.mark.parametrize("x,y", [(20, 20), (23, 20), (21, 21)])
async def test_belt_rejects_backward_sideways_and_multiple_steps(world, x, y):
    belt = add_belt(world)
    client = world.join("Rider", x=21, y=20)
    await move(world, client, x, y, belt)
    assert (client.x, client.y) == (21, 20)


async def test_belt_id_does_not_grant_extra_movement_off_the_belt(world):
    belt = add_belt(world)
    client = world.join("Walker", x=19, y=20)
    await move(world, client, 20, belt=belt)
    assert client.x == 19


@pytest.mark.parametrize("blocked", [True, False])
async def test_belt_uses_wall_passage_and_audio_without_spoken_rejection(
    make_world, blocked
):
    world = make_world(
        structure_presets={
            "brick": {
                "title": "Wall",
                "movementBlocked": blocked,
                "contactSound": "/sounds/wall.ogg",
            }
        }
    )
    belt = add_belt(world)
    client = world.join("Rider", x=21, y=20)
    listener = world.join("Listener")
    world.server.structure_service.add_wall(client, preset_id="brick", direction="east")
    await move(world, client, 22, belt=belt)
    assert client.x == (21 if blocked else 22)
    assert world.transport.packets_of_type(listener, WorldSoundPacket)
    assert not world.transport.packets_of_type(client, BroadcastChatMessagePacket)
