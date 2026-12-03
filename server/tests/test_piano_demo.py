"""Server demo playback and release cleanup are shared across client types."""

import asyncio
import json

import pytest

from app.models import ItemPianoNoteBroadcastPacket, ItemPianoStatusPacket


def song(duration=5):
    return dict(
        keys=["KeyA"],
        states=[["piano", "poly", 15, 45, 35, 55, 15]],
        events=[[0, 0, 60, 1, 0], [duration, 0, 60, 0, 0]],
    )


async def action(world, client, item, name):
    await world.server._handle_message(
        client,
        json.dumps(
            dict(
                type="item_piano_recording",
                sessionId=client.item_session.id,
                itemId=item.id,
                action=name,
            )
        ),
    )


async def wait_for_notes(world, client, count):
    async with asyncio.timeout(1):
        while (
            len(
                [
                    note
                    for note in world.transport.packets_of_type(
                        client, ItemPianoNoteBroadcastPacket
                    )
                    if note.on
                ]
            )
            < count
        ):
            await asyncio.sleep(0.001)


async def setup(world):
    actor = world.join("performer", x=5, y=6, permissions={"item.use"})
    peer = world.join("listener", x=5, y=6, permissions={"item.use"})
    item = world.server.item_service.default_item(actor, "piano")
    world.server.item_service.add_item(item)
    for client in (actor, peer):
        world.server.item_runtime.item_last_use_ms.pop(item.id, None)
        await world.server._handle_message(
            client, json.dumps({"type": "item_use", "itemId": item.id})
        )
        assert client.item_session is not None
    world.server.item_runtime.item_last_use_ms.pop(item.id, None)
    world.transport.clear()
    return actor, peer, item


@pytest.mark.asyncio
async def test_demo_reaches_performer_and_peer_without_replacing_recorded_song(
    world, monkeypatch
):
    actor, peer, item = await setup(world)
    item.params["songId"] = "recorded"
    world.server.item_service.piano_songs["recorded"] = song(10)
    monkeypatch.setattr("app.items.types.piano.runtime.demo_song", lambda: song())
    await action(world, actor, item, "demo")
    await asyncio.wait_for(
        world.server.item_runtime.piano.playback_tasks_by_item[item.id], 1
    )
    for listener in (actor, peer):
        notes = world.transport.packets_of_type(listener, ItemPianoNoteBroadcastPacket)
        assert [note.on for note in notes] == [True, False]
        assert notes[0].senderId == notes[1].senderId
        assert notes[0].senderId.startswith(f"item:{item.id}:playback:")
    assert item.params["songId"] == "recorded"
    assert world.server.item_service.piano_songs["recorded"] == song(10)
    assert (
        world.transport.last_packet_of_type(actor, ItemPianoStatusPacket).event
        == "playback_stopped"
    )
    assert not world.server.item_runtime.piano.demo_owner_by_item


@pytest.mark.asyncio
async def test_only_demo_owner_can_stop_after_leaving_piano(world, monkeypatch):
    actor, peer, item = await setup(world)
    runtime = world.server.item_runtime.piano
    monkeypatch.setattr("app.items.types.piano.runtime.demo_song", lambda: song(30000))
    await action(world, actor, item, "demo")
    task = runtime.playback_tasks_by_item[item.id]
    await wait_for_notes(world, peer, 1)
    await action(world, peer, item, "stop_demo")
    assert not task.done()
    actor.x = 30
    actor.permissions = set()
    await action(world, actor, item, "stop_demo")
    await asyncio.wait_for(task, 1)
    notes = world.transport.packets_of_type(peer, ItemPianoNoteBroadcastPacket)
    assert [note.on for note in notes] == [True, False]
    assert not runtime.playback_tasks_by_item


@pytest.mark.asyncio
async def test_replacement_and_disconnect_release_each_distinct_run(world, monkeypatch):
    actor, peer, item = await setup(world)
    runtime = world.server.item_runtime.piano
    monkeypatch.setattr("app.items.types.piano.runtime.demo_song", lambda: song(30000))
    await action(world, actor, item, "demo")
    first = runtime.playback_tasks_by_item[item.id]
    await wait_for_notes(world, actor, 1)
    await action(world, peer, item, "demo")
    second = runtime.playback_tasks_by_item[item.id]
    await wait_for_notes(world, actor, 2)
    await asyncio.wait_for(first, 1)
    await runtime.client_disconnected(actor)
    assert runtime.playback_tasks_by_item[item.id] is second
    await runtime.client_disconnected(peer)
    await asyncio.wait_for(second, 1)
    notes = world.transport.packets_of_type(actor, ItemPianoNoteBroadcastPacket)
    starts = {note.senderId for note in notes if note.on}
    stops = {note.senderId for note in notes if not note.on}
    assert len(starts) == 2 and starts == stops


@pytest.mark.asyncio
async def test_live_release_survives_movement_and_permission_loss_but_cannot_release_another_item(
    world,
):
    actor, peer, item = await setup(world)

    async def note(item_id, on):
        await world.server._handle_message(
            actor,
            json.dumps(
                dict(
                    type="item_piano_note",
                    sessionId=actor.item_session.id,
                    itemId=item_id,
                    keyId="KeyA",
                    midi=60,
                    on=on,
                )
            ),
        )

    await note(item.id, True)
    actor.x = 30
    actor.permissions = set()
    other = world.server.item_service.default_item(actor, "piano")
    world.server.item_service.add_item(other)
    await note(other.id, False)
    assert (
        item.id,
        actor.item_session.id,
        "KeyA",
    ) in world.server.item_runtime.piano.active_keys_by_client[actor.id]
    await note(item.id, False)
    notes = world.transport.packets_of_type(peer, ItemPianoNoteBroadcastPacket)
    assert [packet.on for packet in notes] == [True, False]
    await note(item.id, True)
    assert len(world.transport.packets_of_type(peer, ItemPianoNoteBroadcastPacket)) == 2


@pytest.mark.asyncio
async def test_recording_policy_is_shared_and_reenter_uses_actual_state(world):
    actor, peer, item = await setup(world)
    await action(world, actor, item, "toggle_record")
    assert world.server.item_runtime.piano.recording_state_for(item.id) == "recording"
    prior_session = actor.item_session.id
    await world.server._handle_message(
        actor, json.dumps(dict(type="item_use", itemId=item.id))
    )
    status = world.transport.last_packet_of_type(actor, ItemPianoStatusPacket)
    assert status.event == "use_mode_entered" and status.recordingState == "idle"
    assert actor.item_session.id != prior_session
    await action(world, actor, item, "toggle_record")
    await action(world, actor, item, "demo")
    assert not world.server.item_runtime.piano.playback_tasks_by_item
    await action(world, actor, item, "toggle_record")
    assert world.server.item_runtime.piano.recording_state_for(item.id) == "paused"
    await action(world, actor, item, "demo")
    assert not world.server.item_runtime.piano.playback_tasks_by_item
    await action(world, actor, item, "stop_record")


@pytest.mark.asyncio
async def test_deleting_piano_cancels_demo_and_releases_its_active_source(
    world, monkeypatch
):
    actor, peer, item = await setup(world)
    runtime = world.server.item_runtime.piano
    monkeypatch.setattr("app.items.types.piano.runtime.demo_song", lambda: song(30000))
    await action(world, actor, item, "demo")
    task = runtime.playback_tasks_by_item[item.id]
    await wait_for_notes(world, peer, 1)
    runtime.remove_item(item)
    world.server.item_service.items.pop(item.id)
    await asyncio.wait_for(task, 1)
    notes = world.transport.packets_of_type(peer, ItemPianoNoteBroadcastPacket)
    assert [note.on for note in notes] == [True, False]
    assert not runtime.demo_owner_by_item


@pytest.mark.asyncio
async def test_projected_denial_matches_raw_policy_and_recipient_permissions(world):
    from pathlib import Path
    from app.models import ItemActionResultPacket

    actor, peer, item = await setup(world)
    runtime = world.server.item_runtime.piano
    expected = json.loads(
        (
            Path(__file__).parents[2]
            / "client/src/items/types/piano/denied-controls.fixture.json"
        ).read_text()
    )
    await action(world, actor, item, "toggle_record")
    try:
        for state in ("recording", "paused"):
            assert runtime.recording_state_for(item.id) == state
            for viewer in (actor, peer):
                status = world.transport.last_packet_of_type(
                    viewer, ItemPianoStatusPacket
                )
                assert [
                    row for row in status.controls if "unavailableMessage" in row
                ] == expected
                ids = {row["id"] for row in status.controls}
                assert ("toggleRecord" in ids) == (viewer is actor)
                for command in ("demo", "playback"):
                    await action(world, viewer, item, command)
                    result = world.transport.last_packet_of_type(
                        viewer, ItemActionResultPacket
                    )
                    assert (
                        not result.ok
                        and result.message == expected[0]["unavailableMessage"]
                    )
                    assert runtime.recording_state_for(item.id) == state
                    assert not runtime.playback_tasks_by_item
            await action(world, actor, item, "toggle_record")
        peer.permissions.clear()
        await runtime.refresh_controls(peer, item.id)
        status = world.transport.last_packet_of_type(peer, ItemPianoStatusPacket)
        assert {row["id"] for row in status.controls} == {"openHelp", "stopUseMode"}
        await action(world, peer, item, "demo")
        assert (
            "Not authorized"
            in world.transport.last_packet_of_type(peer, ItemActionResultPacket).message
        )
    finally:
        await action(world, actor, item, "stop_record")


@pytest.mark.asyncio
async def test_controls_allow_later_recording_playback_demo_and_owned_stop(world):
    actor, peer, item = await setup(world)
    runtime = world.server.item_runtime.piano
    await action(world, actor, item, "toggle_record")
    for on in (True, False):
        await world.server._handle_message(
            actor,
            json.dumps(
                dict(
                    type="item_piano_note",
                    sessionId=actor.item_session.id,
                    itemId=item.id,
                    keyId="KeyA",
                    midi=60,
                    on=on,
                )
            ),
        )
    await action(world, actor, item, "toggle_record")
    assert runtime.recording_state_for(item.id) == "paused"
    await action(world, actor, item, "toggle_record")
    assert runtime.recording_state_for(item.id) == "recording"
    controls = {row["id"]: row for row in runtime.controls(actor, item)}
    for command in controls["stopPlaybackAndRecording"]["recordingActions"]:
        await action(world, actor, item, command)
    assert runtime.recording_state_for(item.id) == "idle"
    controls = {row["id"]: row for row in runtime.controls(actor, item)}
    assert not any("unavailableMessage" in row for row in controls.values())
    for command in controls["playbackRecording"]["recordingActions"]:
        await action(world, actor, item, command)
    await wait_for_notes(world, peer, 2)
    for command in controls["playDemo"]["recordingActions"]:
        await action(world, actor, item, command)
    try:
        await wait_for_notes(world, peer, 3)
        assert runtime.demo_owner_by_item[item.id] == (actor.id, actor.item_session.id)
        await runtime.release_client_item(actor, item.id, actor.item_session.id)
        assert item.id not in runtime.demo_owner_by_item
    finally:
        await runtime.shutdown()
