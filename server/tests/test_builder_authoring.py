"""Exercise revision-bound authoring through the canonical websocket entry point."""

import json

import pytest

from app.models import BuilderAuthoringResultPacket


@pytest.fixture
def authoring(make_world, tmp_path):
    sounds = tmp_path / "ambiance"
    sounds.mkdir()
    (sounds / "rain.ogg").write_bytes(b"fixture")
    world = make_world(
        structure_presets={"brick": {"title": "Brick", "movementBlocked": True}},
        ambiance_sounds_dir=sounds,
    )
    actor = world.join("Builder", x=4, y=4)
    wall = world.server.structure_service.add_wall(
        actor, preset_id="brick", direction="north"
    )
    ambiance = world.server.ambiance_service.add_ambiance(actor)
    return world, actor, wall.id, ambiance.id


async def request(world, actor, **values):
    packet = {
        "type": "builder_authoring",
        "requestId": "authoring-test",
        "action": "inspect",
        **values,
    }
    await world.server._handle_message(actor, json.dumps(packet))
    result = world.transport.last_packet_of_type(actor, BuilderAuthoringResultPacket)
    assert result.requestId == packet["requestId"]
    return result


def field(result, key):
    return next(row for row in result.fields if row["id"] == key)


async def edit(world, actor, prior, key, value=None, **values):
    return await request(
        world,
        actor,
        kind=prior.kind,
        targetId=prior.targetId,
        parentId=prior.parentId,
        action="set",
        expectedRevision=prior.revision,
        field=key,
        value=value,
        **values,
    )


async def test_door_choices_and_creation_share_support_and_parent_revision(authoring):
    world, actor, wall_id, _ = authoring
    inspected = await request(world, actor, kind="wall", targetId=wall_id)
    choices = inspected.placement["options"]
    assert choices
    coordinate = int(choices[0]["id"])
    created = await request(
        world,
        actor,
        kind="door",
        action="create",
        parentId=wall_id,
        expectedRevision=inspected.revision,
        value=coordinate,
    )
    assert created.ok
    latest = await request(world, actor, kind="wall", targetId=wall_id)
    assert choices[0]["id"] not in {row["id"] for row in latest.placement["options"]}
    stale = await request(
        world,
        actor,
        kind="door",
        action="create",
        parentId=wall_id,
        expectedRevision=inspected.revision,
        value=coordinate,
    )
    assert not stale.ok and "changed" in stale.message


async def test_absolute_wall_edges_keep_embedded_door_position_and_dynamic_side_labels(
    authoring,
):
    world, actor, wall_id, _ = authoring
    wall = await request(world, actor, kind="wall", targetId=wall_id)
    assert wall.ok
    assert wall.placement["value"] == 4
    wall = await edit(world, actor, wall, "setEnd", 8)
    assert wall.ok, wall.message
    assert field(wall, "setEnd")["displayValue"] == "8, 5, 0"
    door = await request(
        world,
        actor,
        kind="door",
        parentId=wall_id,
        action="create",
        expectedRevision=wall.revision,
        value=6,
    )
    assert door.ok, door.message
    assert door.entity["offset"] == 2
    # Move the start atomically by more than one square, preserving the doorway's edge.
    wall = await request(world, actor, kind="wall", targetId=wall_id)
    wall = await edit(world, actor, wall, "setStart", 2)
    assert wall.ok, wall.message
    assert wall.entity["doors"][0]["offset"] == 4
    denied = await edit(world, actor, wall, "setStart", 7)
    assert not denied.ok
    assert denied.entity == wall.entity
    wall = await edit(world, actor, wall, "orientation", "vertical")
    assert wall.ok, wall.message
    stale = await edit(world, actor, door, "title", "New title")
    assert not stale.ok
    assert (
        field(stale, "keypadSides") if stale.entity["unlockMode"] == "keypad" else True
    )
    assert stale.entity["title"] == "Door"


async def test_ambiance_edges_and_slide_share_existing_validation_and_stale_refresh(
    authoring,
):
    world, actor, _, ambiance_id = authoring
    original = await request(world, actor, kind="ambiance", targetId=ambiance_id)
    wider = await edit(world, actor, original, "endX", 6)
    assert wider.ok
    moved = await edit(world, actor, wider, "slideX", 8)
    assert moved.ok
    assert moved.entity["startX"] == 8 and moved.entity["endX"] == 10
    assert field(moved, "slideX")["displayValue"] == "8 to 10"
    invalid = await edit(world, actor, moved, "endX", 7)
    assert not invalid.ok and invalid.entity == moved.entity
    stale = await edit(world, actor, original, "volume", 45)
    assert not stale.ok and stale.revision == moved.revision
    volume = await edit(world, actor, moved, "volume", 45)
    assert volume.ok and volume.entity["volume"] == 45


async def test_keypad_defaults_visibility_and_secrets_never_enter_projections(
    authoring, caplog
):
    world, actor, wall_id, _ = authoring
    wall = await request(world, actor, kind="wall", targetId=wall_id)
    door = await request(
        world,
        actor,
        kind="door",
        parentId=wall_id,
        action="create",
        expectedRevision=wall.revision,
        value=4,
    )
    assert door.ok
    assert not any(row["id"] == "pinRequiredFor" for row in door.fields)
    keyed = await edit(world, actor, door, "pin", pin="0042")
    assert keyed.ok, keyed.message
    assert keyed.entity["hasPin"] and keyed.entity["isLocked"]
    assert keyed.entity["unlockTimeoutSeconds"] == 10
    assert field(keyed, "pinRequiredFor")["value"] == "unlock"
    assert field(keyed, "pin")["displayValue"] == "Set"
    assert [row["label"] for row in field(keyed, "keypadSides")["options"]] == [
        "Both",
        "South",
        "North",
    ]
    wire = json.dumps(
        [packet.model_dump() for packet in world.transport.packets_to(actor)]
    )
    assert "0042" not in wire and "argon2" not in wire
    invalid = await edit(world, actor, keyed, "pin", pin="abcD")
    assert not invalid.ok and "abcD" not in invalid.model_dump_json()
    await world.server._handle_message(
        actor,
        json.dumps(
            {
                "type": "builder_authoring",
                "requestId": "invalid",
                "kind": "door",
                "action": "set",
                "pin": "123456789",
            }
        ),
    )
    assert "123456789" not in caplog.text
    result = world.transport.last_packet_of_type(actor, BuilderAuthoringResultPacket)
    assert result.requestId == "invalid" and not result.ok
    cleared = await edit(world, actor, keyed, "clearPin")
    assert (
        cleared.ok
        and not cleared.entity["hasPin"]
        and cleared.entity["unlockMode"] == "none"
    )


@pytest.mark.parametrize("kind", ["wall", "door", "ambiance"])
async def test_permissions_precede_projection_lookup(authoring, kind):
    world, _, wall_id, ambiance_id = authoring
    guest = world.join("Guest", role="user", permissions=set())
    result = await request(
        world,
        guest,
        kind=kind,
        targetId=ambiance_id if kind == "ambiance" else wall_id,
        parentId=wall_id,
    )
    assert not result.ok
    assert (
        result.entity is None
        and result.fields is None
        and result.revision is None
        and result.placement is None
    )


async def test_reply_projects_newer_state_after_public_broadcast_yields(
    authoring, monkeypatch
):
    world, actor, wall_id, _ = authoring
    wall = await request(world, actor, kind="wall", targetId=wall_id)
    broadcast = world.server.delivery.broadcast

    async def interleave(packet, *args, **kwargs):
        await broadcast(packet, *args, **kwargs)
        world.server.structure_service.slide_wall(wall_id, delta=1)

    monkeypatch.setattr(world.server.delivery, "broadcast", interleave)
    changed = await edit(world, actor, wall, "soundTransmission", 0.35)
    assert changed.ok, changed.message
    assert changed.entity["startY"] == 6
    assert field(changed, "slide")["value"] == 6
    assert field(changed, "soundTransmission")["value"] == 0.35


async def test_door_creation_checks_current_wall_revision_and_existing_placement(
    authoring,
):
    world, actor, wall_id, _ = authoring
    wall = await request(world, actor, kind="wall", targetId=wall_id)
    world.server.structure_service.slide_wall(wall_id, delta=1)
    stale = await request(
        world,
        actor,
        kind="door",
        parentId=wall_id,
        action="create",
        expectedRevision=wall.revision,
        value=4,
    )
    assert not stale.ok
    assert not world.server.structure_service.structures[wall_id].doors
    wall = await request(world, actor, kind="wall", targetId=wall_id)
    door = await request(
        world,
        actor,
        kind="door",
        parentId=wall_id,
        action="create",
        expectedRevision=wall.revision,
        value=4,
    )
    assert door.ok
    wall = await request(world, actor, kind="wall", targetId=wall_id)
    duplicate = await request(
        world,
        actor,
        kind="door",
        parentId=wall_id,
        action="create",
        expectedRevision=wall.revision,
        value=4,
    )
    assert not duplicate.ok
    assert len(world.server.structure_service.structures[wall_id].doors) == 1


async def test_malformed_builder_packets_do_not_log_secret_or_raise(authoring, caplog):
    world, actor, _, _ = authoring
    for bad in [{"kind": []}, {"action": {}}]:
        await world.server._handle_message(
            actor,
            json.dumps(
                {
                    "type": "builder_authoring",
                    "requestId": "bad",
                    "kind": "door",
                    "action": "set",
                    "pin": "987654321",
                    **bad,
                }
            ),
        )
    assert "987654321" not in caplog.text


async def test_door_names_share_the_web_trim_and_nonblank_rule(authoring):
    world, actor, wall_id, _ = authoring
    wall = await request(world, actor, kind="wall", targetId=wall_id)
    door = await request(
        world,
        actor,
        kind="door",
        parentId=wall_id,
        action="create",
        expectedRevision=wall.revision,
        value=4,
    )
    rejected = await edit(world, actor, door, "title", "   ")
    assert not rejected.ok and rejected.entity["title"] == "Door"
    named = await edit(world, actor, door, "title", "  Studio  ")
    assert named.ok and named.entity["title"] == "Studio"
