"""Travelators share world validation, live hydration and checkpoint codecs."""

import json

import pytest

from app.config import RateLimitsConfigSection
from app.models import TravelatorActionResultPacket, TravelatorUpsertPacket
from app.platform_service import PlatformService
from app.travelator_service import TravelatorError, TravelatorService
from app.world_restore import public_world


def geometry(**changes):
    """Return one ordinary eastbound belt's authoring fields."""
    return dict(name="Belt", floorZ=0, startX=1, startY=2, endX=4, endY=2) | changes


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
        builder, json.dumps({"type": "travelator_add", **geometry()})
    )
    belt = next(iter(world.server.travelator_service.travelators.values()))
    assert any(
        isinstance(p, TravelatorUpsertPacket)
        for _, p in world.transport.all_deliveries()
    )
    assert public_world(world.server)["travelators"] == [belt.model_dump()]
    await world.server._handle_message(
        builder, json.dumps({"type": "travelator_delete", "travelatorId": belt.id})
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

    async def submit(packet):
        await world.server._handle_message(builder, json.dumps(packet))
        return world.transport.last_packet_of_type(
            builder, TravelatorActionResultPacket
        )

    created = await submit({"type": "travelator_add", **geometry()})
    assert created.ok
    update = {"type": "travelator_update", "travelatorId": created.travelatorId}
    for end_x in (5, 6):
        assert (await submit({**update, "endX": end_x})).ok
    rejected = await submit({**update, "endX": 7, "requestId": "last"})
    assert not rejected.ok and rejected.requestId == "last"
    assert world.server.travelator_service.travelators[created.travelatorId].endX == 6


def test_checkpoint_and_restart_keep_travelators(make_world, tmp_path):
    path = tmp_path / "items.json"
    server = make_world(state_file=path).server
    belt = server.travelator_service.add(geometry())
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
