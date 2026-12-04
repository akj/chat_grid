"""Obsolete writes and stale confirmations cannot bypass canonical editor state."""

import json

import pytest

from app import builder_authoring
from app.models import (
    AmbianceActionResultPacket,
    InclineActionResultPacket,
    PlatformActionResultPacket,
    RegionActionResultPacket,
    StructureActionResultPacket,
    TravelatorActionResultPacket,
)


@pytest.fixture
def authored(make_world, tmp_path):
    sounds = tmp_path / "sounds"
    sounds.mkdir()
    (sounds / "rain.ogg").write_bytes(b"fixture")
    world = make_world(
        structure_presets={"brick": {"title": "Brick"}},
        ambiance_sounds_dir=sounds,
    )
    actor = world.join("Builder", x=4, y=4)
    server = world.server
    entities = {
        "structure": server.structure_service.add_wall(
            actor, preset_id="brick", direction="north"
        ),
        "ambiance": server.ambiance_service.add_ambiance(actor),
        "region": server.region_service.add_region(actor),
        "travelator": server.travelator_service.add(
            dict(
                name="Walkway",
                startX=10,
                startY=10,
                endX=12,
                endY=10,
                floorZ=0,
            )
        ),
        "incline": server.incline_service.add(
            dict(
                name="Stairs",
                lowerX=10,
                lowerY=12,
                lowerZ=0,
                direction="north",
                length=20,
                riseTenths=20,
            )
        ),
        "platform": server.platform_service.mutate(
            None,
            dict(
                name="Island",
                startX=45,
                startY=0,
                endX=46,
                endY=0,
                z=0,
            ),
        ),
    }
    return world, actor, entities


RESULTS = {
    "structure": StructureActionResultPacket,
    "ambiance": AmbianceActionResultPacket,
    "region": RegionActionResultPacket,
    "travelator": TravelatorActionResultPacket,
    "incline": InclineActionResultPacket,
    "platform": PlatformActionResultPacket,
}


def service(server, kind):
    return getattr(server, kind + "_service")


def state(server):
    return {kind: service(server, kind).dump_state() for kind in RESULTS}


@pytest.mark.parametrize(
    "kind, packet",
    [
        ("structure", dict(type="structure_resize_wall", endpoint="end", delta=1)),
        ("structure", dict(type="structure_slide_wall", delta=1)),
        ("structure", dict(type="structure_rotate_wall", orientation="vertical")),
        ("structure", dict(type="structure_update_wall", soundTransmission=0.5)),
        ("ambiance", dict(type="ambiance_update", volume=30)),
        ("ambiance", dict(type="ambiance_resize", edge="east", delta=1)),
        ("ambiance", dict(type="ambiance_slide", axis="x", delta=1)),
        ("region", dict(type="region_update", name="Unreviewed")),
        ("region", dict(type="region_resize", edge="east", delta=1)),
        ("region", dict(type="region_slide", axis="x", delta=1)),
        ("travelator", dict(type="travelator_update", secondsPerSquare=0.2)),
        ("platform", dict(type="platform_update", startX=44)),
    ],
)
async def test_obsolete_writes_return_a_correlated_denial_without_mutation(
    authored, kind, packet
):
    world, actor, entities = authored
    before = state(world.server)
    await world.server._handle_message(
        actor,
        json.dumps(
            {**packet, kind + "Id": entities[kind].id, "requestId": "old-editor"}
        ),
    )
    result = world.transport.last_packet_of_type(actor, RESULTS[kind])
    assert not result.ok and result.requestId == "old-editor"
    assert state(world.server) == before


@pytest.mark.parametrize("kind", RESULTS)
async def test_delete_requires_the_exact_state_reviewed_at_confirmation(authored, kind):
    world, actor, entities = authored
    server = world.server
    entity = entities[kind]
    reviewed = builder_authoring.revision(entity)
    if kind == "structure":
        changed = server.structure_service.update_wall(
            entity.id,
            sound_transmission=0.5,
            preset_id=None,
            occlusion_lowpass_hz=None,
            contact_sound=None,
        )
    elif kind == "ambiance":
        changed = server.ambiance_service.update_ambiance(entity.id, name="Changed")
    elif kind == "region":
        changed = server.region_service.update_region(entity.id, name="Changed")
    elif kind in ("travelator", "incline"):
        changed = service(server, kind).update(entity.id, {"name": "Changed"})
    else:
        changed = server.platform_service.mutate(entity.id, {"name": "Changed"})
    current = builder_authoring.revision(changed)
    assert reviewed != current
    for expected in (None, reviewed, current):
        packet = dict(
            type=kind + "_delete", requestId="confirmation", **{kind + "Id": entity.id}
        )
        if expected is not None:
            packet["expectedRevision"] = expected
        before = state(server)
        await server._handle_message(actor, json.dumps(packet))
        result = world.transport.last_packet_of_type(actor, RESULTS[kind])
        assert result.requestId == "confirmation"
        assert result.ok is (expected == current)
        if not result.ok:
            assert state(server) == before
