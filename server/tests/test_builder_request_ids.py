"""Echo authoring request IDs on canonical outcomes and every rejection path."""

import json

import pytest

from app.models import (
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
        result = world.transport.last_packet_of_type(actor, RESULTS[kind])
        assert result.requestId == tag
        assert result.ok, result.message
        return result

    added = await send(create(kind), "create")
    id_key = "structureId" if kind == "structure" else f"{kind}Id"
    entity_id = getattr(added, id_key)
    if kind == "structure":
        packets = [
            {"type": "structure_resize_wall", "endpoint": "end", "delta": 1},
            {"type": "structure_slide_wall", "delta": 1},
            {"type": "structure_rotate_wall", "orientation": "vertical"},
            {"type": "structure_update_wall", "soundTransmission": 0.5},
            {"type": "structure_delete"},
        ]
    else:
        packets = [
            {"type": f"{kind}_resize", "edge": "east", "delta": 1},
            {"type": f"{kind}_slide", "axis": "x", "delta": 1},
            {
                "type": f"{kind}_update",
                **({"volume": 30} if kind == "ambiance" else {"name": "Studio"}),
            },
            {"type": f"{kind}_delete"},
        ]
    for index, packet in enumerate(packets):
        await send({**packet, id_key: entity_id}, f"edit-{index}")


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
    assert wall_type["options"] == [{"id": "brick", "label": "Brick"}]
    assert ambiance_type["options"] == [{"id": "rain", "label": "Rain"}]


async def test_welcome_advertises_correlated_builder_results(make_world, tmp_path):
    from app.models import WelcomePacket

    world = setup(make_world, tmp_path)
    actor = world.join("Builder")
    await world.server._send_welcome(actor)
    welcome = world.transport.last_packet_of_type(actor, WelcomePacket)
    assert "builder_action_ids" in welcome.serverInfo["capabilities"]
