"""Travelators share world validation, live hydration and checkpoint codecs."""

import json

import pytest
from pydantic import ValidationError

from app.config import RateLimitsConfigSection
from app.builder_list import sort_key
from app.travelator_authoring import revision
from app.models import (
    Travelator,
    TravelatorActionResultPacket,
    TravelatorAuthoringResultPacket,
    TravelatorAddPacket,
    TravelatorUpdatePacket,
    TravelatorUpsertPacket,
)
from app.platform_service import PlatformService
from app.travelator_service import TravelatorError, TravelatorService
from app.world_restore import public_world


def geometry(**changes):
    """Return one ordinary eastbound belt's authoring fields."""
    return dict(name="Belt", floorZ=0, startX=1, startY=2, endX=4, endY=2) | changes


@pytest.mark.parametrize(
    "seconds", [True, "0.10", 0.04, 1.01, 0.055, float("nan"), float("inf")]
)
def test_speed_validation_is_shared_by_packets_and_saved_state(seconds):
    for model, values in (
        (Travelator, {"id": "belt", **geometry()}),
        (TravelatorAddPacket, {"type": "travelator_add", **geometry()}),
        (TravelatorUpdatePacket, {"type": "travelator_update", "travelatorId": "belt"}),
    ):
        with pytest.raises(ValidationError):
            model.model_validate({**values, "secondsPerSquare": seconds})


def test_older_saved_belts_default_and_speed_survives_persistence(tmp_path):
    service = TravelatorService(
        state_file=tmp_path / "travelators.json",
        geometry=PlatformService(state_file=None),
    )
    service.restore_state([{"id": "old", **geometry()}])
    assert service.travelators["old"].secondsPerSquare == 0.1
    for seconds in (0.05, 0.29, 1):
        service.update("old", {"secondsPerSquare": seconds})
        service.save_state()
        reloaded = TravelatorService(
            state_file=service.state_file, geometry=service.geometry
        )
        assert reloaded.travelators["old"].secondsPerSquare == seconds


def test_direction_overlap_validation_and_atomic_updates(tmp_path):
    service = TravelatorService(
        state_file=tmp_path / "travelators.json",
        geometry=PlatformService(state_file=None),
    )
    belt = service.add(geometry())
    assert belt.direction == (1, 0)
    assert service.at(3, 2, 0) == belt
    assert service.at(3, 2, 40) is None
    with pytest.raises(TravelatorError, match="overlap"):
        service.add(geometry(startX=3, startY=0, endX=3, endY=4))
    with pytest.raises(TravelatorError, match="straight"):
        service.update(belt.id, {"endY": 3})
    assert service.travelators[belt.id] == belt
    with pytest.raises(TravelatorError, match="platform"):
        service.update(belt.id, {"endX": 41})
    reversed_belt = service.update(belt.id, {"startX": 4, "endX": 1})
    assert reversed_belt.direction == (-1, 0)
    service.save_state()
    reloaded = TravelatorService(
        state_file=service.state_file, geometry=service.geometry
    )
    assert reloaded.travelators == service.travelators


@pytest.mark.asyncio
async def test_authorized_mutations_and_public_hydration(world):
    outsider = world.join("outsider", permissions=set())
    await world.server._handle_message(
        outsider, json.dumps({"type": "travelator_add", **geometry()})
    )
    assert not world.server.travelator_service.travelators
    assert any(
        isinstance(p, TravelatorActionResultPacket) and not p.ok
        for _, p in world.transport.all_deliveries()
    )
    builder = world.join("builder")
    await world.server._handle_message(
        builder,
        json.dumps({"type": "travelator_add", **geometry(secondsPerSquare=0.05)}),
    )
    belt = next(iter(world.server.travelator_service.travelators.values()))
    assert belt.secondsPerSquare == 0.05
    assert any(
        isinstance(p, TravelatorUpsertPacket)
        for _, p in world.transport.all_deliveries()
    )
    public_belt = public_world(world.server)["travelators"][0]
    assert {
        key: value
        for key, value in public_belt.items()
        if key not in {"sortKey", "listEntry"}
    } == belt.model_dump(exclude={"sortKey", "listEntry"})
    assert public_belt["sortKey"] == sort_key(belt.floorZ, belt.name, belt.id)
    assert "sortKey" not in world.server.travelator_service.dump_state()[0]
    await world.server._handle_message(
        builder,
        json.dumps(
            {
                "type": "travelator_authoring",
                "action": "set",
                "requestId": "speed",
                "travelatorId": belt.id,
                "expectedRevision": revision(belt),
                "field": "secondsPerSquare",
                "value": 1,
            }
        ),
    )
    assert world.server.travelator_service.travelators[belt.id].secondsPerSquare == 1
    await world.server._handle_message(
        builder,
        json.dumps(
            {
                "type": "travelator_delete",
                "travelatorId": belt.id,
                "expectedRevision": revision(
                    world.server.travelator_service.travelators[belt.id]
                ),
            }
        ),
    )
    assert not world.server.travelator_service.travelators


@pytest.mark.asyncio
async def test_arrow_updates_use_a_separate_budget_from_creation(
    make_world, monkeypatch
):
    world = make_world(
        rate_limits=RateLimitsConfigSection(item_changes=1, item_updates=2)
    )
    monkeypatch.setattr(world.server.item_service, "now_ms", lambda: 1000)
    builder = world.join("builder")

    await world.server._handle_message(
        builder, json.dumps({"type": "travelator_add", **geometry()})
    )
    created = world.transport.last_packet_of_type(builder, TravelatorActionResultPacket)
    assert created.ok

    async def move_end(end_x, request):
        belt = world.server.travelator_service.travelators[created.travelatorId]
        await world.server._handle_message(
            builder,
            json.dumps(
                dict(
                    type="travelator_authoring",
                    action="set",
                    travelatorId=belt.id,
                    requestId=request,
                    field="setEnd",
                    value=end_x,
                    expectedRevision=revision(belt),
                )
            ),
        )
        return world.transport.last_packet_of_type(
            builder, TravelatorAuthoringResultPacket
        )

    for end_x in (5, 6):
        assert (await move_end(end_x, str(end_x))).ok
    rejected = await move_end(7, "last")
    assert not rejected.ok and rejected.requestId == "last"
    assert world.server.travelator_service.travelators[created.travelatorId].endX == 6


def test_checkpoint_and_restart_keep_travelators(make_world, tmp_path):
    path = tmp_path / "items.json"
    server = make_world(state_file=path).server
    belt = server.travelator_service.add(geometry(secondsPerSquare=0.37))
    checkpoint = server.world_store.capture("Belt", "builder")
    server.travelator_service.remove(belt.id)
    preview = server.world_store.preview(checkpoint["id"])
    server.world_store.restore(checkpoint["id"], preview["worldRevision"], "builder")
    assert server.travelator_service.travelators[belt.id] == belt
    restarted = make_world(state_file=path).server
    assert restarted.travelator_service.travelators[belt.id] == belt


def test_platform_removal_preserves_belt_support(world):
    server = world.server
    server.travelator_service.add(geometry())
    staged = PlatformService(state_file=None)
    staged.platforms.pop("ground")
    with pytest.raises(ValueError, match="platform support"):
        server._validate_platform_world(staged, relocate_players=True)
