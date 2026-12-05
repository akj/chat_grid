"""Incline authoring projections, revision binding and the shared client fixture."""

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app import incline_authoring as authoring
from app.entity_authoring import draft_values
from app.models import InclineAuthoringResultPacket, InclineUpsertPacket

STAIRS = dict(
    name="Stairs", lowerX=5, lowerY=10, lowerZ=0, direction="east",
    length=20, riseTenths=20,
)  # fmt: skip


async def request(world, actor, action, **values):
    world.transport.clear()
    await world.server._handle_message(
        actor,
        json.dumps(
            dict(type="incline_authoring", action=action, requestId="request", **values)
        ),
    )
    return world.transport.last_packet_of_type(actor, InclineAuthoringResultPacket)


def rows(result):
    return {row["id"]: row for row in result.fields}


async def test_new_draft_starts_at_the_builder_and_previews_every_field(world):
    actor = world.join("Builder", x=5, y=5, z=0)
    draft = await request(world, actor, "new")
    assert draft.ok and draft.inclineId is None and draft.revision is None
    assert draft.draft == dict(
        name="Incline",
        lowerX=5,
        lowerY=5,
        lowerZ=0,
        direction="east",
        length=10,
        riseTenths=10,
        travelTimeMs=200,
    )
    assert [row["id"] for row in draft.fields] == [
        "name", "lowerX", "lowerY", "lowerZ", "direction", "length", "rise",
        "travelTimeMs", "upperEndpoint", "create",
    ]  # fmt: skip
    assert rows(draft)["upperEndpoint"]["displayValue"] == "15, 5, 10"
    assert not world.server.incline_service.inclines

    for field, value, key, stored in (
        ("name", "  West stairs  ", "name", "West stairs"),
        ("lowerX", 6, "lowerX", 6),
        ("lowerY", 7.0, "lowerY", 7),
        ("lowerZ", 1, "lowerZ", 1),
        ("direction", "north", "direction", "north"),
        ("length", 3, "length", 3),
        ("rise", 0.5, "riseTenths", 5),
        ("travelTimeMs", 1000, "travelTimeMs", 1000),
    ):
        draft = await request(
            world, actor, "set", draft=draft.draft, field=field, value=value
        )
        assert draft.ok, (field, draft.message)
        assert draft.draft[key] == stored
    # Unsupported, fractional drafts stay editable; only creation validates them.
    assert rows(draft)["rise"]["value"] == 0.5
    assert rows(draft)["upperEndpoint"]["displayValue"] == "6, 10, 2.5"
    failed = await request(world, actor, "create", draft=draft.draft)
    assert (failed.ok, failed.message) == (
        False,
        "The upper endpoint must reach a whole elevation.",
    )


async def test_rise_steps_in_exact_tenths(world):
    actor = world.join("Builder")
    draft = (await request(world, actor, "new")).draft | {"riseTenths": 1}
    seen = []
    for operation in ["next"] * 9 + ["pageUp", "previous"]:
        result = await request(
            world, actor, "set", draft=draft, field="rise", operation=operation
        )
        draft = result.draft
        seen.append(rows(result)["rise"]["value"])
    assert seen == [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 2, 1.9]
    assert draft["riseTenths"] == 19


async def test_incline_travel_time_is_versioned_and_survives_dataset_reload(world):
    actor = world.join("Builder", x=5, y=10)
    created = await request(world, actor, "create", draft=STAIRS)
    assert created.draft["travelTimeMs"] == 200
    edited = await request(
        world,
        actor,
        "set",
        inclineId=created.inclineId,
        expectedRevision=created.revision,
        field="travelTimeMs",
        value=1000,
    )
    assert edited.ok and edited.draft["travelTimeMs"] == 1000
    stale = await request(
        world,
        actor,
        "set",
        inclineId=created.inclineId,
        expectedRevision=created.revision,
        field="travelTimeMs",
        value=100,
    )
    assert not stale.ok and stale.draft["travelTimeMs"] == 1000
    service = world.server.incline_service
    service.restore_state(service.dump_state())
    assert service.inclines[created.inclineId].travelTimeMs == 1000


def test_restore_rejects_unannouncable_incline_names(world):
    service = world.server.incline_service
    saved = {**STAIRS, "id": "stairs", "name": "  West stairs  "}
    service.restore_state([saved])
    with pytest.raises(ValidationError):
        service.restore_state([{**saved, "name": "   "}])
    assert service.inclines["stairs"].name == "West stairs"


@pytest.mark.parametrize(
    "field, change, message",
    [
        ("rise", dict(value=0.25), "Enter the rise in tenths, such as 0.5."),
        ("rise", dict(value=0), "Keep rise per square from 0.1 to 100."),
        ("rise", dict(value=100.1), "Keep rise per square from 0.1 to 100."),
        ("rise", dict(value="1"), "Enter a number for this property."),
        ("rise", dict(value=True), "Enter a number for this property."),
        ("rise", dict(operation="previous"), "End of range."),
        ("length", dict(value=2.5), "Enter a whole number."),
        (
            "travelTimeMs",
            dict(value=99),
            "Keep travel time per square (ms) from 100 to 1000.",
        ),
        (
            "travelTimeMs",
            dict(value=1001),
            "Keep travel time per square (ms) from 100 to 1000.",
        ),
        ("travelTimeMs", dict(value=200.5), "Enter a whole number."),
        (
            "upperEndpoint",
            dict(value="1, 2, 3"),
            "Upper endpoint is calculated and cannot be set.",
        ),
        ("riseTenths", dict(value=1), "Unknown incline property."),
        ("id", dict(value=1), "Unknown incline property."),
        ("create", dict(value=1), "Unknown incline property."),
    ],
)
async def test_invalid_draft_edits_are_rejected_unchanged(
    world, field, change, message
):
    actor = world.join("Builder")
    draft = (await request(world, actor, "new")).draft | {"riseTenths": 1}
    rejected = await request(world, actor, "set", draft=draft, field=field, **change)
    assert (rejected.ok, rejected.message, rejected.draft) == (False, message, draft)


async def test_live_edits_are_revision_bound_and_broadcast(world):
    actor = world.join("Builder", x=5, y=10)
    created = await request(world, actor, "create", draft=STAIRS)
    assert created.ok and created.inclineId and created.revision
    assert rows(created)["delete"]["confirmation"] == "Delete Stairs?"
    upsert = world.transport.last_packet_of_type(actor, InclineUpsertPacket)
    assert upsert.incline.listEntry == {
        "id": created.inclineId,
        "label": "Stairs, 5, 10 to 25, 10, elevation 0 to 40",
        "tooltip": "Press Enter to edit this incline.",
    }

    async def edit(expected, field, **change):
        return await request(
            world,
            actor,
            "set",
            inclineId=created.inclineId,
            expectedRevision=expected,
            field=field,
            **change,
        )

    slid = await edit(created.revision, "lowerY", operation="next")
    assert slid.ok and slid.draft["lowerY"] == 11 and slid.revision != created.revision
    stale = await edit(created.revision, "name", value="Late")
    assert (stale.ok, stale.message) == (
        False,
        "This incline changed. Review its current values and try again.",
    )
    assert (stale.draft, stale.revision) == (slid.draft, slid.revision)
    unsupported = await edit(slid.revision, "lowerZ", value=1)
    assert (unsupported.ok, unsupported.message) == (
        False,
        "Both incline endpoints need a platform at their elevations.",
    )
    inspected = await request(world, actor, "inspect", inclineId=created.inclineId)
    assert (inspected.draft, inspected.revision) == (slid.draft, slid.revision)


async def test_permission_is_required_and_denials_leak_no_projection(world):
    outsider = world.join("Outsider", permissions=set())
    denied = await request(world, outsider, "new")
    assert (denied.ok, denied.message, denied.fields) == (
        False,
        "Not authorized to edit world inclines.",
        None,
    )
    missing = await request(world, world.join("Builder"), "inspect", inclineId="x")
    assert (missing.ok, missing.message, missing.draft) == (
        False,
        "Incline not found.",
        None,
    )


def test_client_projection_fixture_tracks_server_contract():
    path = (
        Path(__file__).resolve().parents[2]
        / "client/src/input/inclineAuthoring.fixture.json"
    )
    fixture = json.loads(path.read_text(encoding="utf-8-sig"))
    projected = authoring.candidate(
        STAIRS | dict(lowerX=0, lowerY=0, length=10, riseTenths=5)
    )
    assert fixture == dict(
        draft=draft_values(projected),
        fields=authoring.project(projected, existing=True),
    )
    upper = next(row for row in fixture["fields"] if row["id"] == "upperEndpoint")
    assert upper["displayValue"] == "10, 0, 5"
