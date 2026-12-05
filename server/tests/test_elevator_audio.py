"""Authoritative door timelines and doorway passenger audience regressions."""

from dataclasses import replace

import pytest

from app.models import ElevatorPassengerPacket, ElevatorPositionPacket, WelcomePacket
from app.world_restore import public_world


@pytest.mark.asyncio
async def test_public_snapshots_sample_current_phase_for_late_join_and_reconnect(
    world, monkeypatch
):
    rider = world.join("Rider")
    runtime = world.server.item_runtime.elevator
    clock = [10000]
    runtime.callbacks = replace(runtime.callbacks, now_ms=lambda: clock[0])
    monkeypatch.setattr(runtime, "_restart_task", lambda _: None)
    car = world.server.item_service.default_item(rider, "elevator")
    world.server.item_service.add_item(car)
    await runtime.use(rider, car)
    clock[0] += 1200
    phase = public_world(world.server)["items"][0]["elevatorAcousticPhase"]
    assert phase == dict(id=10000, state="opening", elapsedMs=1200, durationMs=2563.107)
    clock[0] += 500
    refreshed = public_world(world.server)["items"][0]["elevatorAcousticPhase"]
    assert refreshed["id"] == phase["id"] and refreshed["elapsedMs"] == 1700
    assert car.elevatorAcousticPhase is None
    await runtime.cancel(car.id)
    assert "elevatorAcousticPhase" not in public_world(world.server)["items"][0]


@pytest.mark.asyncio
@pytest.mark.parametrize(("doorway_z", "destination_z"), [(0, 0), (80, 40)])
async def test_passenger_notice_targets_cabin_and_departure_landing_once(
    world, monkeypatch, doorway_z, destination_z
):
    runtime = world.server.item_runtime.elevator
    monkeypatch.setattr(runtime, "_restart_task", lambda _: None)
    rider = world.join("Rider", x=10, y=10, z=doorway_z)
    cabin = world.join("Cabin", x=10, y=10, z=doorway_z)
    landing = world.join("Landing", x=30, y=10, z=doorway_z)
    far = world.join("Far", x=31, y=10, z=doorway_z)
    below = world.join("Below", x=10, y=10, z=40)
    other_car = world.join("Other car", x=10, y=10, z=doorway_z)
    other_car.elevator_id = "another-car"
    car = world.server.item_service.default_item(rider, "elevator")
    car.params.update(
        floorZs=[0, 80], currentZ=doorway_z, state="door_open", doorOpen=True
    )
    world.server.item_service.add_item(car)
    cabin.elevator_id = car.id
    await runtime.use(rider, car)
    await runtime.use(rider, car)
    assert rider.z == destination_z
    for listener in [cabin, landing]:
        notices = world.transport.packets_of_type(listener, ElevatorPassengerPacket)
        assert [notice.event for notice in notices] == ["entered", "left"]
        assert [notice.message for notice in notices] == [
            "Rider entered Elevator.",
            "Rider left Elevator.",
        ]
    for listener in [rider, far, below, other_car]:
        assert not world.transport.packets_of_type(listener, ElevatorPassengerPacket)


@pytest.mark.parametrize(("origin", "destination"), [(0, 80), (80, 0)])
async def test_passing_cabin_position_is_public_and_never_changes_saved_landing(
    world, monkeypatch, origin, destination
):
    rider = world.join("Rider", x=10, y=10, z=origin)
    runtime = world.server.item_runtime.elevator
    car = world.server.item_service.default_item(rider, "elevator")
    car.params.update(
        currentZ=origin, targetZ=destination, state="moving", floorZs=[0, 40, 80]
    )
    world.server.item_service.add_item(car)
    rider.elevator_id = car.id
    heights = []

    async def tick(delay):
        snapshot = public_world(world.server)["items"][0]
        heights.append(snapshot["elevatorTravelZ"])
        assert snapshot["params"]["currentZ"] == origin
        assert car.elevatorTravelZ is None
        assert all(
            "elevatorTravelZ" not in value
            for value in world.server.item_service.dump_state()
        )

    monkeypatch.setattr("app.items.types.elevator.runtime.asyncio.sleep", tick)
    await runtime.advance_travel(car, origin, destination)
    packets = world.transport.packets_of_type(rider, ElevatorPositionPacket)
    assert packets and all(packet.itemId == car.id for packet in packets)
    assert any(abs(packet.z - 40) <= 2 for packet in packets)
    assert heights == sorted(heights, reverse=destination < origin)
    assert rider.z == packets[-1].z
    car.params.update(state="idle", currentZ=destination)
    assert "elevatorTravelZ" not in public_world(world.server)["items"][0]


async def test_welcome_projects_closed_cabin_wall_policy(world):
    listener = world.join("Listener")
    await world.server._send_welcome(listener)
    welcome = world.transport.last_packet_of_type(listener, WelcomePacket)
    assert welcome.worldConfig["elevatorAcoustics"] == {
        "soundTransmission": 0.25,
        "occlusionLowpassHz": 800,
    }
