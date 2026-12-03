"""Canonical instrument controls consumed by both presentation clients."""

from dataclasses import replace
import json
from pathlib import Path

from app.models import ItemPianoStatusPacket
from app.item_catalog import get_item_use_cooldown_ms


async def piano_control(world, actor, item, session_id, action):
    await world.server._handle_message(
        actor,
        json.dumps(
            {
                "type": "item_piano_recording",
                "itemId": item.id,
                "sessionId": session_id,
                "action": action,
            }
        ),
    )


def test_elevator_destination_projection_matches_shared_fixture(world):
    runtime = world.server.item_runtime
    owner = world.join("owner")
    car = world.server.item_service.default_item(owner, "elevator")
    car.params.update(floorZs=[0, 20, 40, 60], currentZ=20)
    runtime.elevator.callbacks = replace(
        runtime.elevator.callbacks,
        floor_name=lambda x, y, z: {0: "Ground", 20: "Studio"}.get(
            z, f"open air at z {z}"
        ),
    )
    fixture = json.loads(
        (
            Path(__file__).parents[2]
            / "client/src/items/types/elevator/destinations.fixture.json"
        ).read_text()
    )
    assert runtime.outbound_item(car).elevatorControls == fixture["parked"]
    car.params.update(state="moving", targetZ=40)
    assert runtime.outbound_item(car).elevatorControls == fixture["moving"]
    car.params.update(state="door_open", currentZ=40, targetZ=None)
    assert runtime.outbound_item(car).elevatorControls == fixture["arrived"]
    car.params["floorZs"] = [0, 40]
    assert not runtime.outbound_item(car).elevatorControls["autoOpen"]


async def test_piano_projection_owns_recording_ownership_and_edit_permissions(world):
    server = world.server
    owner = world.join("owner")
    piano = server.item_service.default_item(owner, "piano")
    server.item_service.add_item(piano)
    await server._handle_message(
        owner, json.dumps({"type": "item_use", "itemId": piano.id})
    )
    session_id = owner.item_session.id
    runtime = server.item_runtime.piano
    projected = runtime.controls(owner, piano)
    fixture = json.loads(
        (
            Path(__file__).parents[2]
            / "client/src/items/types/piano/controls.fixture.json"
        ).read_text()
    )
    assert all(row in projected for row in fixture)
    assert (
        next(row for row in projected if row["id"] == "toggleRecord")["label"]
        == "Start recording"
    )

    await piano_control(world, owner, piano, session_id, "toggle_record")
    await piano_control(world, owner, piano, session_id, "toggle_record")
    projected = runtime.controls(owner, piano)
    assert (
        next(row for row in projected if row["id"] == "toggleRecord")["label"]
        == "Resume recording"
    )
    demo = next(row for row in projected if row["id"] == "playDemo")
    assert demo["unavailableMessage"] == "Stop recording before playback."
    assert "recordingActions" not in demo
    neighbor = world.join("neighbor", permissions={"item.use"})
    neighbor_rows = runtime.controls(neighbor, piano)
    assert {row["id"] for row in neighbor_rows if "unavailableMessage" not in row} == {
        "openHelp",
        "stopUseMode",
    }
    owner.permissions = set()
    assert {row["id"] for row in runtime.controls(owner, piano)} == {
        "openHelp",
        "stopUseMode",
    }
    await server.item_runtime.item_sessions.close(owner, notify=False)


async def test_piano_control_refresh_reports_canonical_state_and_rechecks_actions(
    world,
):
    server = world.server
    owner = world.join("owner")
    item = server.item_service.default_item(owner, "piano")
    server.item_service.add_item(item)
    await server._handle_message(
        owner, json.dumps({"type": "item_use", "itemId": item.id})
    )
    session_id = owner.item_session.id
    await piano_control(world, owner, item, session_id, "controls")
    packet = world.transport.last_packet_of_type(owner, ItemPianoStatusPacket)
    assert packet.event == "controls" and packet.recordingState == "idle"
    assert any(row["id"] == "playDemo" for row in packet.controls)
    owner.x += 1
    await piano_control(world, owner, item, session_id, "controls")
    packet = world.transport.last_packet_of_type(owner, ItemPianoStatusPacket)
    assert not any(row["id"] == "playDemo" for row in packet.controls)


async def test_another_players_recording_refreshes_nearby_controls(world, monkeypatch):
    owner = world.join("owner")
    listener = world.join("listener", permissions={"item.use"})
    item = world.server.item_service.default_item(owner, "piano")
    world.server.item_service.add_item(item)
    now = world.server.item_service.now_ms()
    monkeypatch.setattr(world.server.item_service, "now_ms", lambda: now)
    for actor in (owner, listener):
        await world.server._handle_message(
            actor, json.dumps({"type": "item_use", "itemId": item.id})
        )
        assert actor.item_session is not None
        now += get_item_use_cooldown_ms(item.type)
    session_id = owner.item_session.id
    await piano_control(world, owner, item, session_id, "toggle_record")
    await piano_control(world, owner, item, session_id, "toggle_record")
    packet = world.transport.last_packet_of_type(listener, ItemPianoStatusPacket)
    assert packet.event == "controls"
    assert packet.sessionId == listener.item_session.id
    assert {
        row["id"] for row in packet.controls if "unavailableMessage" not in row
    } == {
        "openHelp",
        "stopUseMode",
    }
    assert {row["id"] for row in packet.controls if "unavailableMessage" in row} == {
        "playDemo",
        "playbackRecording",
    }
    await world.server.item_runtime.item_sessions.close(owner, notify=False)
