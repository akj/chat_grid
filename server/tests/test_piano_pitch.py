"""Live piano input resolves base pitches against the current grid octave."""

import json
from pathlib import Path

from app.models import ItemPianoNoteBroadcastPacket


async def test_live_pitch_and_release_use_grid_octave_and_accepted_key(world):
    actor = world.join("Player")
    peer = world.join("Listener")
    grid = world.server
    item = grid.item_service.default_item(actor, "piano")
    item.params["octave"] = 1
    grid.item_service.add_item(item)
    await grid._handle_message(
        actor, json.dumps({"type": "item_use", "itemId": item.id})
    )
    session_id = actor.item_session.id
    fixture = (
        Path(__file__).parents[2]
        / "client/src/items/types/piano/pitch-map.fixture.json"
    )
    assert grid.item_runtime.outbound_item(item).pianoPitchMap == json.loads(
        fixture.read_text()
    )
    await grid._handle_message(
        actor,
        json.dumps(
            {
                "type": "item_piano_recording",
                "itemId": item.id,
                "sessionId": session_id,
                "action": "toggle_record",
            }
        ),
    )

    async def note(base, on):
        await grid._handle_message(
            actor,
            json.dumps(
                {
                    "type": "item_piano_note",
                    "itemId": item.id,
                    "sessionId": session_id,
                    "keyId": "KeyA",
                    "midi": base,
                    "on": on,
                }
            ),
        )

    await note(60, True)
    item.params["octave"] = -1
    await note(99, True)
    await note(0, False)
    notes = world.transport.packets_of_type(peer, ItemPianoNoteBroadcastPacket)
    assert [(event.midi, event.on) for event in notes] == [(72, True), (72, False)]
    recorded = grid.item_runtime.piano.recording_state_by_item[item.id]["events"]
    assert [(event["midi"], event["on"]) for event in recorded] == [
        (72, True),
        (72, False),
    ]
    await note(60, True)
    notes = world.transport.packets_of_type(peer, ItemPianoNoteBroadcastPacket)
    assert notes[-1].midi == 48
    await note(0, False)
    await grid._handle_message(
        actor,
        json.dumps(
            {
                "type": "item_piano_recording",
                "itemId": item.id,
                "sessionId": session_id,
                "action": "stop_record",
            }
        ),
    )


async def test_old_piano_actions_and_cleanup_cannot_affect_same_item_reentry(
    world, monkeypatch
):
    actor = world.join("Player")
    grid = world.server
    now = grid.item_service.now_ms()
    monkeypatch.setattr(grid.item_service, "now_ms", lambda: now)
    item = grid.item_service.default_item(actor, "piano")
    grid.item_service.add_item(item)

    async def send(kind, session_id=None, **fields):
        await grid._handle_message(
            actor,
            json.dumps(
                {"type": kind, "itemId": item.id, "sessionId": session_id, **fields}
            ),
        )

    await send("item_use")
    old = actor.item_session.id
    await send("item_piano_note", old, keyId="KeyA", midi=60, on=True)
    await send("item_session_exit", old)
    now += 10_000
    await send("item_use")
    current = actor.item_session.id
    assert current != old
    await send("item_piano_note", current, keyId="KeyA", midi=62, on=True)
    await send("item_piano_recording", current, action="toggle_record")
    recording = grid.item_runtime.piano.recording_state_by_item[item.id]
    await send("item_piano_note", old, keyId="KeyA", midi=0, on=False)
    await send("item_piano_recording", old, action="toggle_record")
    await grid.item_runtime.piano.release_client_item(actor, item.id, old)
    assert (
        grid.item_runtime.piano.active_keys_by_client[actor.id][
            (item.id, current, "KeyA")
        ]
        == 62
    )
    assert grid.item_runtime.piano.recording_state_by_item[item.id] is recording
    assert not recording.get("paused")
    await send("item_session_exit", current)
