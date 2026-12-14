"""Exercise shared radio controls and finite playback through live item packets."""

import asyncio
from contextlib import contextmanager
from io import BytesIO
import json
import wave

import pytest

from app import sound_sources
from app.items import registry
from app.items.types.radio_station import runtime as radio_runtime
from app.models import (
    ItemActionResultPacket,
    ItemActionsResultPacket,
    ItemUpsertPacket,
)
from app.sound_library import SoundResource
from app.sound_sources import PlaylistEntry, SoundSourceUnavailable


def playlist(world, *, resource_id="station-list", finite=False):
    """Publish an in-memory resource without making external requests."""

    kind = "recording" if finite else "stream"
    world.server.sound_library.resources[resource_id] = SoundResource(
        id=resource_id,
        name="Station list",
        source="upload",
        kind="playlist",
        entries=[
            PlaylistEntry(
                title=f"Entry {index}",
                url=f"https://audio.example/track{index}",
                kind=kind,
                duration=2 if finite and index == 1 else None,
            )
            for index in (1, 2, 3)
        ],
    )
    return f"sound:{resource_id}"


@pytest.mark.asyncio
async def test_radio_actions_recheck_location_permission_and_selection(world):
    actor = world.join("Operator", permissions={"item.use"})
    observer = world.join("Listener", permissions={"item.use"})
    server = world.server
    radio = server.item_service.default_item(actor, "radio_station")
    radio.params["emitSound"] = playlist(world)
    server.item_service.add_item(radio)
    selected = server.item_runtime.sound_playback(radio)
    assert selected is not None and selected.entryName == "Entry 1"
    original = selected.actionRevision

    async def send(client, **fields):
        await server._handle_message(client, json.dumps({"itemId": radio.id, **fields}))

    async def perform(client, action, revision):
        await send(
            client,
            type="item_playback_action",
            action=action,
            expectedRevision=revision,
        )
        return world.transport.last_packet_of_type(client, ItemActionResultPacket)

    await send(actor, type="item_actions", requestId="sound-actions")
    menu = world.transport.last_packet_of_type(actor, ItemActionsResultPacket).items[
        radio.id
    ]
    assert {
        "playback_next",
        "playback_previous",
        "playback_repeat",
        "playback_shuffle",
    } <= {row.id for row in menu}
    assert (await perform(actor, "next", original)).ok
    heard = world.transport.last_packet_of_type(
        observer, ItemUpsertPacket
    ).item.soundPlayback
    assert heard is not None and heard.entryName == "Entry 2"
    assert not (await perform(observer, "previous", original)).ok
    actor.x += 5
    assert not (await perform(actor, "next", heard.actionRevision)).ok
    assert (
        await perform(observer, "repeat", heard.actionRevision)
    ).message == "Repeat one."
    assert not (await perform(observer, "repeat", heard.actionRevision)).ok
    current = server.item_runtime.sound_playback(radio)
    assert current.sequence == heard.sequence
    assert (
        await perform(observer, "shuffle", current.actionRevision)
    ).message == "Shuffle on."
    current = server.item_runtime.sound_playback(radio)
    assert (
        await perform(observer, "previous", current.actionRevision)
    ).message == "Selected Entry 1."

    outsider = world.join("Visitor", permissions=set())
    current = server.item_runtime.sound_playback(radio)
    assert current is not None
    assert not (await perform(outsider, "next", current.actionRevision)).ok


@pytest.fixture
async def radio_playback(world):
    playback = world.server.item_runtime.playback
    playback.start_owner("radio_station")
    try:
        yield playback
    finally:
        await playback.stop_owner("radio_station")


@pytest.mark.asyncio
async def test_recorded_playlist_uses_grid_clock_and_rejects_client_completion(
    world, monkeypatch, radio_playback
):
    builder = world.join("Builder")
    server = world.server
    now = 1_000_000
    monkeypatch.setattr(server.item_service, "now_ms", lambda: now)
    radio = server.item_service.default_item(builder, "radio_station")
    radio.params["emitSound"] = playlist(world, finite=True)
    server.item_service.add_item(radio)
    initial = server.item_runtime.sound_playback(radio)
    assert initial is not None
    now += 1_999
    await radio_playback.tick()
    assert server.item_runtime.sound_playback(radio).sequence == initial.sequence
    now += 1
    await radio_playback.tick()
    second = world.transport.last_packet_of_type(
        builder, ItemUpsertPacket
    ).item.soundPlayback
    assert second is not None and second.entryName == "Entry 2"
    now += 2_000
    packet = json.dumps(
        {"type": "item_playback_ended", "itemId": radio.id, "sequence": second.sequence}
    )
    await server._handle_message(builder, packet)
    assert server.item_runtime.sound_playback(radio).entryName == "Entry 2"
    await server.item_runtime.playback_duration_verified(radio, initial.sequence, 1.0)
    assert server.item_runtime.sound_playback(radio).duration is None
    await server.item_runtime.playback_duration_verified(radio, second.sequence, 2.1)
    assert server.item_runtime.sound_playback(radio).entryName == "Entry 2"
    now += 100
    await radio_playback.tick()
    assert server.item_runtime.sound_playback(radio).entryName == "Entry 3"


async def test_emitters_share_one_clock_without_radio_and_release_deleted_playhead(
    make_world, monkeypatch
):
    monkeypatch.setattr(
        registry,
        "ITEM_PLUGINS",
        tuple(
            plugin
            for plugin in registry.ITEM_PLUGINS
            if plugin.type in ("widget", "widget")
        ),
    )
    world = make_world()
    server = world.server
    runtime = server.item_runtime
    actor = world.join("Builder")
    now = 1000
    monkeypatch.setattr(server.item_service, "now_ms", lambda: now)
    reference = playlist(world, finite=True)
    items = [
        server.item_service.default_item(actor, kind) for kind in ("widget", "widget")
    ]
    for item in items:
        item.params["emitSound"] = reference
        server.item_service.add_item(item)
        assert runtime.sound_playback(item).entryName == "Entry 1"

    waits: asyncio.Queue[asyncio.Future] = asyncio.Queue()

    async def sleep(seconds):
        assert seconds == 0.25
        wake = asyncio.get_running_loop().create_future()
        waits.put_nowait(wake)
        await wake

    monkeypatch.setattr(runtime.playback._work, "sleep", sleep)
    try:
        await runtime.start()
        wake = await asyncio.wait_for(waits.get(), 2)
        assert waits.empty()
        now += 2000
        wake.set_result(None)
        wake = await asyncio.wait_for(waits.get(), 2)
        assert [runtime.sound_playback(item).entryName for item in items] == [
            "Entry 2",
            "Entry 2",
        ]
        await server._handle_message(
            actor, json.dumps({"type": "item_delete", "itemId": items[0].id})
        )
        assert items[0].id not in runtime.items
        assert items[0].id not in runtime.playback._states
        assert runtime.sound_playback(items[1]).entryName == "Entry 2"
        await runtime.shutdown()
        assert wake.cancelled() and not runtime.playback._states
        await runtime.start()
        await asyncio.wait_for(waits.get(), 2)
        assert runtime.sound_playback(items[1]).entryName == "Entry 1"
    finally:
        await runtime.shutdown()


def test_ordinary_emitter_projects_one_grid_timeline_for_all_listeners(
    world, monkeypatch
):
    server = world.server
    now = 10_000
    monkeypatch.setattr(server.item_service, "now_ms", lambda: now)
    item = server.item_service.default_item(world.join("Builder"), "widget")
    item.params.update(emitSound="/sounds/clock.ogg", enabled=True)
    server.item_service.add_item(item)

    first_listener = server.item_runtime.sound_playback(item)
    assert first_listener is not None
    assert first_listener.kind == "recording"
    assert first_listener.url == "/sounds/clock.ogg"
    assert first_listener.sequence is not None
    assert first_listener.elapsedMs == 0

    now += 12_000
    second_listener = server.item_runtime.sound_playback(item)
    assert second_listener is not None
    assert second_listener.sequence == first_listener.sequence
    assert second_listener.elapsedMs == 12_000

    item.params["emitVolume"] = 40
    item.params["emitSoundSpeed"] = 75
    preserved = server.item_runtime.sound_playback(item)
    assert preserved is not None
    assert preserved.sequence == first_listener.sequence
    assert preserved.elapsedMs == 12_000

    item.params["emitSound"] = "sound:builtin-clock"
    replaced = server.item_runtime.sound_playback(item)
    assert replaced is not None
    assert replaced.url == "/sounds/clock.ogg"
    assert replaced.sequence != first_listener.sequence
    assert replaced.elapsedMs == 0

    item.params["enabled"] = False
    disabled = server.item_runtime.sound_playback(item)
    assert disabled is not None and disabled.sequence != replaced.sequence
    item.params["enabled"] = True
    enabled = server.item_runtime.sound_playback(item)
    assert enabled is not None and enabled.sequence != disabled.sequence
    assert enabled.elapsedMs == 0

    now += 5000
    resource = server.item_runtime.playback.library.find("builtin-clock")
    monkeypatch.setattr(resource, "url", "/sounds/roll.ogg")
    updated = server.item_runtime.sound_playback(item)
    assert updated.url == "/sounds/roll.ogg"
    assert updated.sequence != enabled.sequence and updated.elapsedMs == 0


@pytest.mark.asyncio
async def test_ordinary_emitter_clock_adds_no_periodic_broadcasts(world, monkeypatch):
    server = world.server
    runtime = server.item_runtime.playback
    builder = world.join("Builder")
    listener = world.join("Listener")
    item = server.item_service.default_item(builder, "widget")
    item.params["emitSound"] = "/sounds/clock.ogg"
    server.item_service.add_item(item)
    server.item_runtime.sound_playback(item)

    before = sum(
        len(world.transport.packets_to(client)) for client in (builder, listener)
    )
    monkeypatch.setattr(server.item_service, "now_ms", lambda: 20_000)
    await runtime.tick()
    after = sum(
        len(world.transport.packets_to(client)) for client in (builder, listener)
    )
    assert after == before


def test_disabling_shuffle_preserves_previously_selected_entries(world, monkeypatch):
    server = world.server
    actor = world.join("Listener")
    radio = server.item_service.default_item(actor, "radio_station")
    radio.params["emitSound"] = playlist(world)
    playback = server.item_runtime.playback
    monkeypatch.setattr(
        "app.item_playback.random.shuffle", lambda values: values.reverse()
    )
    now = server.item_service.now_ms()
    initial = playback.source(radio, now)
    playback.operate(radio, "shuffle", initial.actionRevision, now)
    shuffled = playback.source(radio, now)
    assert (
        playback.operate(radio, "next", shuffled.actionRevision, now)
        == "Selected Entry 3."
    )
    advanced = playback.source(radio, now)
    playback.operate(radio, "shuffle", advanced.actionRevision, now)
    unshuffled = playback.source(radio, now)
    assert (
        playback.operate(radio, "previous", unshuffled.actionRevision, now)
        == "Selected Entry 1."
    )


def test_recording_duration_comes_from_bounded_audio_bytes(monkeypatch):
    samples = BytesIO()
    with wave.open(samples, "wb") as recording:
        recording.setnchannels(1)
        recording.setsampwidth(2)
        recording.setframerate(8000)
        recording.writeframes(b"\x00\x00" * 2000)

    @contextmanager
    def source(url, **_options):
        response = BytesIO(samples.getvalue())
        response.status = 200
        response.headers = {"Content-Length": str(len(samples.getvalue()))}
        yield url, response

    monkeypatch.setattr(sound_sources, "open_validated_public_url", source)
    assert sound_sources.recording_duration(
        "https://audio.example/track"
    ) == pytest.approx(0.25)
    monkeypatch.setattr(sound_sources, "RECORDING_INSPECTION_MAX_BYTES", 20)
    assert sound_sources.recording_duration("https://audio.example/track") is None


@pytest.mark.asyncio
async def test_radio_skips_only_a_server_confirmed_failure(world, monkeypatch):
    actor = world.join("Listener")
    server = world.server
    radio = server.item_service.default_item(actor, "radio_station")
    radio.params["emitSound"] = playlist(world)
    server.item_service.add_item(radio)
    initial = server.item_runtime.sound_playback(radio)
    assert initial is not None

    async def unavailable_metadata(_url):
        return None

    monkeypatch.setattr(
        server.item_runtime.runtimes["radio_station"],
        "fetch_metadata_safely",
        unavailable_metadata,
    )
    monkeypatch.setattr(radio_runtime, "probe_sound", lambda _url, _kind: (None, []))
    await server.item_runtime.runtimes["radio_station"].refresh_once()
    assert server.item_runtime.sound_playback(radio).sequence == initial.sequence

    def unavailable_source(_url, _kind):
        raise SoundSourceUnavailable("The audio host is temporarily unavailable.")

    monkeypatch.setattr(radio_runtime, "probe_sound", unavailable_source)
    await server.item_runtime.runtimes["radio_station"].refresh_once()
    assert server.item_runtime.sound_playback(radio).entryName == "Entry 2"


@pytest.mark.asyncio
async def test_radio_source_picker_retires_direct_url_writes(world):
    """The normal item-edit path cannot create a resource or save a stale choice."""

    builder = world.join("Builder")
    server = world.server
    radio = server.item_service.default_item(builder, "radio_station")
    server.item_service.add_item(radio)
    reference = playlist(world)

    async def set_source(field, value):
        await server._handle_message(
            builder,
            json.dumps(
                {
                    "type": "item_update",
                    "itemId": radio.id,
                    "fieldEdit": {
                        "field": field,
                        "operation": "set",
                        "value": value,
                        "expectedVersion": radio.version,
                    },
                }
            ),
        )
        return world.transport.last_packet_of_type(builder, ItemActionResultPacket)

    assert not (await set_source("streamUrl", "https://audio.example/old")).ok
    assert not (await set_source("emitSound", "https://audio.example/raw")).ok
    assert not (await set_source("emitSound", "sound:missing")).ok
    server.sound_library.resources["empty-linked"] = SoundResource(
        id="empty-linked",
        name="Empty linked playlist",
        kind="playlist",
        source="link",
        url="https://audio.example/empty.m3u",
    )
    rejected = await set_source("emitSound", "sound:empty-linked")
    assert not rejected.ok
    assert "playable entries" in rejected.message
    assert radio.params["emitSound"] == ""
    result = await set_source("emitSound", reference)
    assert result.ok
    assert result.acceptedField["displayValue"] == "Station list"


def test_ordinary_emitter_wraps_playlist_independently_of_radio(world):
    actor = world.join("Builder")
    reference = playlist(world, finite=True)
    playback = world.server.item_runtime.playback
    for kind in ("widget", "radio_station"):
        item = world.server.item_service.default_item(actor, kind)
        item.params["emitSound"] = reference
        assert playback.source(item, 0).entryName == "Entry 1"
        for now in (100, 200, 300):
            source = playback.source(item, now)
            assert playback.verify_duration(item, source.sequence, 0.1, now)
            assert playback.advance_if_due(item, now)
        current = playback.source(item, 300)
        if kind == "widget":
            assert current.entryName == "Entry 1" and current.url
            item.params["enabled"] = False
            assert not playback.source(item, 400).url
        else:
            assert not current.url


async def test_world_playlist_tracks_have_independent_clocks_and_late_join_offsets(
    world, monkeypatch
):
    from app.world_restore import public_world
    from app.protocol_models.builder import AmbianceUpsertPacket
    from .conftest import make_elevator

    server = world.server
    builder = world.join("Builder")
    now = 0
    monkeypatch.setattr(server.item_service, "now_ms", lambda: now)
    reference = playlist(world, finite=True)
    service = server.ambiance_service
    region = service.add_ambiance(builder)
    service.update_ambiance(region.id, sound_id=reference)
    assert (
        public_world(server)["ambiances"][0]["soundPlayback"]["entryName"] == "Entry 1"
    )
    now = 1500
    make_elevator(server, emitSound=reference, outsideEmitSound=reference)
    joined = public_world(server)
    assert joined["ambiances"][0]["soundPlayback"]["elapsedMs"] == 1500
    assert joined["elevators"][0]["outsideSoundPlayback"]["elapsedMs"] == 0
    now = 2000
    await server.item_runtime.playback.tick()
    changed = world.transport.last_packet_of_type(builder, AmbianceUpsertPacket)
    assert changed.ambiance.soundPlayback.entryName == "Entry 2"
    assert (
        public_world(server)["elevators"][0]["soundPlayback"]["entryName"] == "Entry 1"
    )
    assert not service.ambiances[region.id].soundPlayback


async def test_world_playlist_measures_shared_unknown_recording_once(
    world, monkeypatch
):
    from app.world_restore import public_world
    from .conftest import make_elevator

    server = world.server
    reference = playlist(world, finite=True)
    server.sound_library.find(reference[6:]).entries[0].duration = None
    now = 1000
    monkeypatch.setattr(server.item_service, "now_ms", lambda: now)
    measured = []

    def measure(url):
        measured.append(url)
        return 3.0

    monkeypatch.setattr(sound_sources, "recording_duration", measure)
    make_elevator(server, emitSound=reference, outsideEmitSound=reference)
    public_world(server)
    await server.item_runtime.playback.tick()
    async with asyncio.timeout(2):
        while (
            public_world(server)["elevators"][0]["soundPlayback"].get("duration") != 3
        ):
            await asyncio.sleep(0.01)
    assert measured == ["https://audio.example/track1"]
    now += 3000
    await server.item_runtime.playback.tick()
    car = public_world(server)["elevators"][0]
    assert (
        car["soundPlayback"]["entryName"]
        == car["outsideSoundPlayback"]["entryName"]
        == "Entry 2"
    )


async def test_wall_playlist_resolves_one_recording_for_walker_and_listener(make_world):
    from app.models import WorldSoundPacket

    world = make_world(
        structure_presets={
            "wall": {
                "title": "Wall",
                "movementBlocked": True,
                "soundTransmission": 0.5,
                "height": 40,
                "contactSound": "/sounds/wall.ogg",
            }
        }
    )
    walker = world.join("Walker", x=5, y=5)
    listener = world.join("Listener", x=6, y=5)
    wall = world.server.structure_service.add_wall(
        walker, preset_id="wall", direction="east"
    )
    reference = playlist(world, finite=True)
    wall.contactSound = reference
    source = world.server.sound_library.find(reference[6:])
    source.volume = 50
    source.entries[0].kind = "stream"
    source.entries[0].duration = None
    for entry in source.entries[1:]:
        entry.duration = 3
    await world.server._handle_message(
        walker, json.dumps({"type": "move", "dx": 1, "dy": 0})
    )
    heard = [
        world.transport.last_packet_of_type(actor, WorldSoundPacket)
        for actor in (walker, listener)
    ]
    assert heard[0].sound == heard[1].sound
    assert heard[0].sound in {entry.url for entry in source.entries[1:]}
    assert all(packet.gain == 0.5 for packet in heard)
