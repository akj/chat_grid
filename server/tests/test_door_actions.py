"""Canonical target projection covers approach sides and keypad eligibility."""

from app.door_actions import available_actions
from app.models import WallDoor
from app.models import BuilderAuthoringResultPacket, DoorActionsPacket
from app.builder_authoring import revision
import json


def test_door_targets_use_canonical_edges_and_current_lock_state(make_world):
    world = make_world(structure_presets={"brick": {"title": "Wall"}})
    owner = world.join("Builder", x=4, y=4)
    structures = world.server.structure_service
    wall = structures.add_wall(owner, preset_id="brick", direction="north")
    wall.doors.append(WallDoor(id="studio", offset=0, title="Studio"))
    assert available_actions(structures, owner) == [
        {
            "structureId": wall.id,
            "doorId": "studio",
            "revision": 0,
            "direction": "north",
            "label": "Studio, north",
            "discoveryLabel": "Door north (Studio)",
        }
    ]
    door = wall.doors[0]
    door.hasPin = True
    door.unlockMode = "keypad"
    assert (
        available_actions(structures, owner)[0]["secondaryLabel"]
        == "Lock Studio, north"
    )
    door.isOpen = True
    assert "secondaryLabel" not in available_actions(structures, owner)[0]
    door.isLocked = True
    assert (
        available_actions(structures, owner)[0]["secondaryLabel"]
        == "Unlock Studio, north"
    )
    owner.y += 1
    assert available_actions(structures, owner)[0]["direction"] == "south"
    owner.x += 1
    assert available_actions(structures, owner) == []
    owner.x -= 1
    owner.elevator_id = "car"
    assert available_actions(structures, owner) == []


async def test_stationary_and_moved_listeners_get_updated_door_choices(make_world):
    world = make_world(structure_presets={"brick": {"title": "Wall"}})
    builder = world.join("Builder", x=4, y=4)
    listener = world.join("Listener", x=4, y=4)
    wall = world.server.structure_service.add_wall(
        builder, preset_id="brick", direction="north"
    )
    await world.server._handle_message(
        builder,
        json.dumps(
            {
                "type": "builder_authoring",
                "requestId": "add-door",
                "kind": "door",
                "action": "create",
                "parentId": wall.id,
                "value": wall.startX,
                "expectedRevision": revision(wall),
            }
        ),
    )
    created = world.transport.last_packet_of_type(builder, BuilderAuthoringResultPacket)
    assert created.ok
    targets = world.transport.last_packet_of_type(listener, DoorActionsPacket).targets
    assert (
        targets[0]["doorId"] == created.targetId and "secondaryLabel" not in targets[0]
    )
    await world.server._handle_message(
        builder,
        json.dumps(
            {
                "type": "builder_authoring",
                "requestId": "pin-door",
                "kind": "door",
                "action": "set",
                "parentId": wall.id,
                "targetId": created.targetId,
                "field": "pin",
                "expectedRevision": created.revision,
                "pin": "0042",
            }
        ),
    )
    changed = world.transport.last_packet_of_type(listener, DoorActionsPacket).targets
    assert changed[0]["secondaryLabel"] == "Unlock Door, north"
    await world.server._handle_message(
        listener, json.dumps({"type": "move", "dx": 1, "dy": 0})
    )
    assert (listener.x, listener.y) == (5, 4)
    assert (
        world.transport.last_packet_of_type(listener, DoorActionsPacket).targets == []
    )
