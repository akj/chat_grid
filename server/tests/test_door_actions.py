"""Canonical target projection covers approach sides and keypad eligibility."""

from app.door_actions import available_actions
from app.models import WallDoor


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
