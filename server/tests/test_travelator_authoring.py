"""Authoritative travelator authoring projections, concurrency and world validation."""

import json

import pytest

from app import builder_authoring, travelator_authoring as authoring
from app.models import TravelatorAuthoringResultPacket, TravelatorUpsertPacket
from app.travelator_service import TravelatorError


def belt(**changes):
    return authoring.candidate(
        dict(name="Belt", startX=1, startY=2, endX=4, endY=2, floorZ=0) | changes
    )


def test_projection_owns_axes_ranges_reversal_and_turning():
    east = belt()
    rows = {row["id"]: row for row in authoring.project(east, existing=True)}
    assert rows["setStart"]["value"] == 1
    assert rows["setStart"]["range"]["max"] == 3
    assert rows["slide"]["label"] == "Slide vertically"
    west = authoring.set_field(east, "direction", "west")
    assert (west.startX, west.endX) == (4, 1)
    north = authoring.set_field(west, "direction", "north")
    assert (north.startX, north.startY, north.endX, north.endY) == (4, 2, 4, 5)
    north = authoring.set_field(north, "setStart", 3.0)
    assert north.startY == 3
    assert authoring.set_field(north, "slide", 7).endX == 7
    assert rows["setStart"]["range"]["max"] == 3
    with pytest.raises(TravelatorError):
        authoring.set_field(east, "setStart", 4)
    with pytest.raises(TravelatorError):
        authoring.set_field(east, "setEnd", 3.5)
    with pytest.raises(TravelatorError):
        authoring.set_field(east, "id", "injected")
    with pytest.raises(TravelatorError):
        authoring.set_field(east, "secondsPerSquare", True)
    assert authoring.new_draft(1000000, 0, 0).endX == 999999


def test_relative_adjustments_resolve_from_projected_values_and_boundaries():
    east = belt()
    moved = authoring.set_field(east, "setEnd", None, "next")
    assert moved.endX == east.endX + 1
    page = authoring.set_field(east, "secondsPerSquare", None, "pageUp")
    assert page.secondsPerSquare > east.secondsPerSquare
    assert authoring.set_field(east, "direction", None, "previous").direction == (0, 1)
    with pytest.raises(TravelatorError):
        authoring.set_field(east, "name", None, "next")


async def request(world, actor, action, **values):
    world.transport.clear()
    await world.server._handle_message(
        actor,
        json.dumps(
            dict(
                type="travelator_authoring",
                action=action,
                requestId="request",
                **values,
            )
        ),
    )
    return next(
        packet
        for _, packet in world.transport.all_deliveries()
        if isinstance(packet, TravelatorAuthoringResultPacket)
    )


@pytest.mark.asyncio
async def test_preview_create_revision_and_rate_budgets(world):
    actor = world.join("builder")
    actor.x, actor.y, actor.z = 1, 2, 0
    result = await request(world, actor, "new")
    assert result.ok and result.requestId == "request"
    result = await request(
        world, actor, "set", draft=result.draft, field="secondsPerSquare", value=0.123
    )
    assert result.ok and result.draft["secondsPerSquare"] == 0.12
    assert not world.server.travelator_service.travelators
    # An unsupported intermediate draft remains editable; only committing needs support.
    result = await request(
        world, actor, "set", draft=result.draft, field="floorZ", value=5
    )
    assert result.ok and result.draft["floorZ"] == 5
    failed = await request(world, actor, "create", draft=result.draft)
    assert not failed.ok and "platform" in failed.message
    result = await request(
        world, actor, "set", draft=result.draft, field="floorZ", value=0
    )
    created = await request(world, actor, "create", draft=result.draft)
    assert created.ok and created.travelatorId and created.revision
    assert any(
        isinstance(packet, TravelatorUpsertPacket)
        for _, packet in world.transport.all_deliveries()
    )
    old_revision = created.revision
    changed = await request(
        world,
        actor,
        "set",
        travelatorId=created.travelatorId,
        expectedRevision=old_revision,
        field="direction",
        value="north",
    )
    assert changed.ok and changed.revision != old_revision
    stale = await request(
        world,
        actor,
        "set",
        travelatorId=created.travelatorId,
        expectedRevision=old_revision,
        field="setStart",
        value=2,
    )
    assert not stale.ok and stale.revision == changed.revision
    assert stale.draft == changed.draft
    inspected = await request(
        world, actor, "inspect", travelatorId=created.travelatorId
    )
    assert inspected.ok and inspected.revision == changed.revision


@pytest.mark.asyncio
async def test_permission_and_deleted_targets_never_leak_projection(world):
    actor = world.join("outsider", permissions=set())
    denied = await request(world, actor, "new")
    assert not denied.ok and denied.fields is None
    actor = world.join("builder")
    missing = await request(world, actor, "inspect", travelatorId="missing")
    assert not missing.ok and missing.draft is None


def test_web_projection_fixture_tracks_server_contract():
    from pathlib import Path

    path = (
        Path(__file__).resolve().parents[2]
        / "client/src/input/travelatorAuthoring.fixture.json"
    )
    fixture = json.loads(path.read_text(encoding="utf-8-sig"))
    projected = authoring.candidate(
        dict(name="Belt", startX=0, startY=0, endX=5, endY=0, floorZ=0)
    )
    assert fixture == dict(
        draft=authoring.draft_values(projected),
        fields=authoring.project(projected, existing=True),
    )


@pytest.mark.asyncio
async def test_preview_and_inspect_do_not_consume_mutation_budget(world, monkeypatch):
    actor = world.join("builder")
    created = await request(
        world, actor, "create", draft=authoring.draft_values(belt())
    )
    calls = []
    monkeypatch.setattr(
        world.server,
        "_consume_rate_limit",
        lambda client, budget: calls.append(budget) or False,
    )
    assert (await request(world, actor, "new")).ok
    assert (
        await request(world, actor, "inspect", travelatorId=created.travelatorId)
    ).ok
    assert (
        await request(
            world,
            actor,
            "set",
            draft=authoring.draft_values(belt()),
            field="name",
            value="Preview",
        )
    ).ok
    assert not calls
    denied = await request(
        world,
        actor,
        "set",
        travelatorId=created.travelatorId,
        expectedRevision=created.revision,
        field="name",
        value="Persist",
    )
    assert not denied.ok and calls == ["item_updates"]
    assert (
        world.server.travelator_service.travelators[created.travelatorId].name == "Belt"
    )


@pytest.mark.asyncio
async def test_concurrent_axis_change_rejects_stale_geometry_atomically(world):
    first = world.join("first")
    second = world.join("second")
    created = await request(
        world, first, "create", draft=authoring.draft_values(belt())
    )
    changed = await request(
        world,
        second,
        "set",
        travelatorId=created.travelatorId,
        expectedRevision=created.revision,
        field="direction",
        value="north",
    )
    assert changed.ok
    denied = await request(
        world,
        first,
        "set",
        travelatorId=created.travelatorId,
        expectedRevision=created.revision,
        field="setEnd",
        value=10,
    )
    assert not denied.ok
    assert denied.draft == changed.draft
    assert not any(
        isinstance(packet, TravelatorUpsertPacket)
        for _, packet in world.transport.all_deliveries()
    )
    invalid = await request(
        world,
        first,
        "set",
        travelatorId=created.travelatorId,
        expectedRevision=changed.revision,
        field="slide",
        value=99,
    )
    assert not invalid.ok and "platform" in invalid.message
    assert invalid.draft == changed.draft


@pytest.mark.asyncio
async def test_relative_operation_uses_live_revision_and_live_value(world):
    actor = world.join("builder")
    created = await request(
        world, actor, "create", draft=authoring.draft_values(belt())
    )
    changed = await request(
        world,
        actor,
        "set",
        travelatorId=created.travelatorId,
        expectedRevision=created.revision,
        field="setEnd",
        operation="next",
    )
    assert changed.ok and changed.draft["endX"] == 5
    stale = await request(
        world,
        actor,
        "set",
        travelatorId=created.travelatorId,
        expectedRevision=created.revision,
        field="setEnd",
        operation="next",
    )
    assert not stale.ok and stale.draft == changed.draft


@pytest.mark.asyncio
async def test_relative_boundary_rejection_returns_canonical_projection_for_existing_and_draft(
    world,
):
    actor = world.join("builder")
    edge_draft = authoring.draft_values(belt(startX=999997, endX=1000000))
    failed_draft = await request(
        world, actor, "set", draft=edge_draft, field="setEnd", operation="next"
    )
    assert not failed_draft.ok
    assert failed_draft.draft == edge_draft and failed_draft.fields

    created = await request(
        world, actor, "create", draft=authoring.draft_values(belt())
    )
    changed = await request(
        world,
        actor,
        "set",
        travelatorId=created.travelatorId,
        expectedRevision=created.revision,
        field="secondsPerSquare",
        value=1.0,
    )
    assert changed.ok
    boundary = await request(
        world,
        actor,
        "set",
        travelatorId=created.travelatorId,
        expectedRevision=changed.revision,
        field="secondsPerSquare",
        operation="next",
    )
    assert not boundary.ok and boundary.draft == changed.draft
    assert boundary.revision == changed.revision


@pytest.mark.asyncio
async def test_reply_refreshes_an_edit_that_changed_during_public_broadcast(
    world, monkeypatch
):
    actor = world.join("builder")
    created = await request(
        world, actor, "create", draft=authoring.draft_values(belt())
    )
    original_broadcast = world.server.delivery.broadcast

    async def broadcast_with_concurrent_edit(packet):
        await original_broadcast(packet)
        if isinstance(packet, TravelatorUpsertPacket):
            world.server.travelator_service.update(
                created.travelatorId, {"name": "Concurrent edit"}
            )

    monkeypatch.setattr(
        world.server.delivery, "broadcast", broadcast_with_concurrent_edit
    )
    result = await request(
        world,
        actor,
        "set",
        travelatorId=created.travelatorId,
        expectedRevision=created.revision,
        field="name",
        value="First edit",
    )
    assert result.ok
    assert result.draft["name"] == "Concurrent edit"
    canonical = world.server.travelator_service.travelators[created.travelatorId]
    assert result.revision == builder_authoring.revision(canonical)
