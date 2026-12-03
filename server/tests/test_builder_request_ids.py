"""Echo authoring request IDs on canonical outcomes and every rejection path."""

import json

import pytest

from app.builder_authoring import revision
from app.models import (
    BuilderAuthoringResultPacket,
    AmbianceActionResultPacket,
    RegionActionResultPacket,
    StructureActionResultPacket,
)

RESULTS = {
    "structure": StructureActionResultPacket,
    "ambiance": AmbianceActionResultPacket,
    "region": RegionActionResultPacket,
}


def create(kind):
    return (
        {"type": "structure_add_wall", "preset": "brick", "direction": "north"}
        if kind == "structure"
        else {"type": f"{kind}_add"}
    )


def setup(make_world, tmp_path):
    sounds = tmp_path / "ambiances"
    sounds.mkdir(exist_ok=True)
    (sounds / "rain.ogg").write_bytes(b"fixture")
    return make_world(
        structure_presets={"brick": {"title": "Brick", "movementBlocked": True}},
        ambiance_sounds_dir=sounds,
    )


@pytest.mark.parametrize("kind", RESULTS)
async def test_all_builder_mutations_echo_their_request_id(make_world, tmp_path, kind):
    world = setup(make_world, tmp_path)
    actor = world.join("Builder", x=4, y=4)

    async def send(packet, tag):
        await world.server._handle_message(
            actor, json.dumps({**packet, "requestId": tag})
        )
        reply_type = (
            BuilderAuthoringResultPacket
            if packet["type"] == "builder_authoring"
            else RESULTS[kind]
        )
        result = world.transport.last_packet_of_type(actor, reply_type)
        assert result.requestId == tag and result.ok, result.message
        return result

    added = await send(create(kind), "create")
    id_key = "structureId" if kind == "structure" else f"{kind}Id"
    entity_id = getattr(added, id_key)
    entities = {
        "structure": world.server.structure_service.structures,
        "ambiance": world.server.ambiance_service.ambiances,
        "region": world.server.region_service.regions,
    }[kind]
    fields = {
        "structure": [
            ("setEnd", 6),
            ("slide", 6),
            ("orientation", "vertical"),
            ("soundTransmission", 0.5),
        ],
        "ambiance": [("endX", 6), ("slideX", 5), ("volume", 30)],
        "region": [("endX", 6), ("slideX", 5), ("name", "Studio")],
    }
    for field, value in fields[kind]:
        intent = (
            dict(type="region_update", regionId=entity_id)
            if kind == "region"
            else dict(
                type="builder_authoring",
                kind="wall" if kind == "structure" else kind,
                action="set",
                targetId=entity_id,
            )
        )
        await send(
            {
                **intent,
                "field": field,
                "value": value,
                "expectedRevision": revision(entities[entity_id]),
            },
            field,
        )
    await send(
        {
            "type": f"{kind}_delete",
            id_key: entity_id,
            "expectedRevision": revision(entities[entity_id]),
        },
        "delete",
    )


@pytest.mark.parametrize("kind", RESULTS)
@pytest.mark.parametrize("failure", ["permission", "missing"])
async def test_builder_rejections_keep_request_identity(
    make_world, tmp_path, kind, failure
):
    world = setup(make_world, tmp_path)
    actor = world.join(
        "Builder",
        x=4,
        y=4,
        **({"role": "user", "permissions": set()} if failure == "permission" else {}),
    )
    packet = create(kind)
    if failure == "missing":
        packet = (
            {
                "type": "structure_update_wall",
                "structureId": "missing",
                "soundTransmission": 0.5,
            }
            if kind == "structure"
            else {"type": f"{kind}_update", f"{kind}Id": "missing", "name": "Studio"}
        )
    await world.server._handle_message(
        actor, json.dumps({**packet, "requestId": "rejected-operation"})
    )
    result = world.transport.last_packet_of_type(actor, RESULTS[kind])
    assert not result.ok
    assert result.requestId == "rejected-operation"


def test_catalog_uses_the_current_grids_wall_and_ambiance_choices(make_world, tmp_path):
    world = setup(make_world, tmp_path)
    actor = world.join("Builder")
    catalog = world.server._build_ui_definitions(actor)["builderCatalog"]
    wall_type = next(row for row in catalog["wall"] if row["id"] == "type")
    ambiance_type = next(row for row in catalog["ambiance"] if row["id"] == "type")
    assert [(r["id"], r["label"]) for r in wall_type["options"]] == [("brick", "Brick")]
    assert "blocks movement" in wall_type["options"][0]["tooltip"]
    assert [(r["id"], r["label"]) for r in ambiance_type["options"]] == [
        ("rain", "Rain")
    ]


async def test_welcome_advertises_correlated_builder_results(make_world, tmp_path):
    from app.models import WelcomePacket

    world = setup(make_world, tmp_path)
    actor = world.join("Builder")
    await world.server._send_welcome(actor)
    welcome = world.transport.last_packet_of_type(actor, WelcomePacket)
    assert "builder_action_ids" in welcome.serverInfo["capabilities"]
