use super::*;
use crate::media::test_grid::{Grid, NETWORK};
use crate::session::Player;
use crate::world_audio::{AudioLayer, AudioSettings};
use serde_json::json;

fn state() -> SessionState {
    let mut state = SessionState {
        player: Some(Player {
            id: "self".into(),
            acoustic_zone_id: "floor:0".into(),
            ..Player::default()
        }),
        ..SessionState::default()
    };
    state.items.insert(
        "sign".into(),
        json!({"id":"sign","type":"widget","x":0,"y":0,"z":0,"params":{}}),
    );
    state
}
fn cue() -> WorldSoundCue {
    WorldSoundCue {
        item_id: Some("sign".into()),
        sound: "/sounds/custom/use.ogg".into(),
        source: Some(AudioPosition {
            x: 0.0,
            y: 0.0,
            z: 0.0,
            acoustic_zone_id: "floor:0".into(),
        }),
        preserve_stereo_at_source: true,
        gain: 1.0,
        range: 20.0,
        layer: AudioLayer::World,
    }
}
fn wait_clip(events: &mut Events, cache: &mut AssetCache, name: &str) -> Clip {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Some(clip) = events.prepare(name, cache, true).unwrap() {
            return clip;
        }
        assert!(Instant::now() < deadline, "custom cue did not prepare");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn all_nine_custom_footsteps_prepare_without_another_world_packet() {
    let _lock = NETWORK.lock().unwrap_or_else(|error| error.into_inner());
    let grid = Grid::new(asset("whiteboard.ogg").unwrap(), Duration::ZERO);
    let mut cache = AssetCache::default();
    cache.set_context(Some(grid.context()));
    let urls: Vec<_> = (1..=9)
        .map(|i| format!("/sounds/steps/new-grid/step-{i}.ogg"))
        .collect();
    let mut state = state();
    state.platforms.insert("new".into(), json!({"id":"new","startX":0,"endX":10,"startY":0,"endY":10,"z":0,"footstepSet":"new-grid"}));
    state.welcome = Some(json!({"worldConfig":{"footstepSets":[{"id":"new-grid","urls":urls}]}}));
    let mut events = Events::default();
    events.update_warm(&state, &cache);
    let deadline = Instant::now() + Duration::from_secs(3);
    while events.clips.len() < 9 {
        events.pump(&mut cache);
        assert!(
            Instant::now() < deadline,
            "remaining warmup: {}",
            events.queue.len()
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(grid.files(), 9);
    assert!(events.queue.is_empty());
    assert!(
        events.clips.values().all(|cached| cached
            .clip
            .0
            .clone()
            .any(|sample| sample.abs() > 0.001))
    );
}

#[test]
fn cold_use_plays_promptly_cache_hit_is_immediate_and_scope_switch_reloads() {
    let _lock = NETWORK.lock().unwrap_or_else(|error| error.into_inner());
    let first = Grid::new(asset("whiteboard.ogg").unwrap(), Duration::from_millis(40));
    let second = Grid::new(asset("chat.ogg").unwrap(), Duration::ZERO);
    let mut cache = AssetCache::default();
    cache.set_context(Some(first.context()));
    let mut events = Events::default();
    let mut scene = AudioScene::default();
    scene.update(&state(), AudioSettings::default());
    let cue = cue();
    let started = Instant::now();
    assert!(
        events
            .prepare(&cue.sound, &mut cache, true)
            .unwrap()
            .is_none()
    );
    events.defer(&cue, &scene);
    let mut played = vec![];
    while played.is_empty() && started.elapsed() < Duration::from_secs(1) {
        std::thread::sleep(Duration::from_millis(20));
        played = events.ready_events(&scene, &mut cache);
    }
    let cold = started.elapsed();
    assert_eq!(played.len(), 1);
    assert!(cold >= Duration::from_millis(40));
    let old_len = events.cached(&cue.sound).unwrap().0.len();
    let hit = Instant::now();
    assert!(
        events
            .prepare(&cue.sound, &mut cache, true)
            .unwrap()
            .is_some()
    );
    eprintln!(
        "native delayed HTTP first-use={cold:?}, cache-hit={:?}",
        hit.elapsed()
    );
    assert_eq!(first.files(), 1);
    assert!(events.ready_events(&scene, &mut cache).is_empty());
    cache.set_context(Some(second.context()));
    assert!(
        events
            .prepare(&cue.sound, &mut cache, true)
            .unwrap()
            .is_none()
    );
    assert!(events.clips.is_empty());
    assert_ne!(
        wait_clip(&mut events, &mut cache, &cue.sound).0.len(),
        old_len
    );
    assert_eq!(second.files(), 1);
    cache.set_context(None);
    events.pump(&mut cache);
    assert!(events.clips.is_empty());
    assert!(events.pending.is_empty());
}

#[test]
fn pending_use_drops_on_expiry_world_restore_removal_and_layer_mute() {
    let _lock = NETWORK.lock().unwrap_or_else(|error| error.into_inner());
    let mut events = Events::default();
    let mut cache = AssetCache::default();
    let mut state = state();
    let mut scene = AudioScene::default();
    scene.update(&state, AudioSettings::default());
    let cue = cue();
    // A normal position/property update does not change this logical item lifetime.
    let generation = scene.item_generation("sign").unwrap();
    state.items.get_mut("sign").unwrap()["title"] = json!("new title");
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.item_generation("sign"), Some(generation));
    for reason in 0..4 {
        scene.update(&state, AudioSettings::default());
        events.defer(&cue, &scene);
        assert_eq!(events.pending.len(), 1);
        match reason {
            0 => {
                events.pending.front_mut().unwrap().started -=
                    USE_MAX_AGE + Duration::from_millis(1)
            }
            1 => scene.reset_world(),
            2 => {
                let item = state.items.remove("sign").unwrap();
                scene.update(&state, AudioSettings::default());
                state.items.insert("sign".into(), item);
                scene.update(&state, AudioSettings::default());
            }
            _ => scene.update(
                &state,
                AudioSettings {
                    world_enabled: false,
                    ..AudioSettings::default()
                },
            ),
        }
        assert!(events.ready_events(&scene, &mut cache).is_empty());
        assert!(events.pending.is_empty());
    }
    let mut anonymous = cue;
    anonymous.item_id = None;
    events.defer(&anonymous, &scene);
    assert!(events.pending.is_empty());
}

#[test]
fn unbounded_recordings_cannot_expand_past_the_finite_event_budget() {
    let source = rodio::source::Zero::new(1.try_into().unwrap(), 48000.try_into().unwrap());
    assert!(decode_source(source, &AtomicBool::new(false)).is_err());
}

#[test]
fn empty_event_cues_still_consume_a_bounded_cache_entry() {
    let mut events = Events::default();
    for index in 0..512 {
        let clip = SamplesBuffer::new(2.try_into().unwrap(), 48000.try_into().unwrap(), Vec::new());
        events.insert(format!("/sounds/empty-{index}.ogg"), (clip, false));
    }
    assert_eq!(events.clips.len(), CACHE_ENTRIES);
    assert!(events.clips.contains_key("/sounds/empty-511.ogg"));
}

#[test]
fn a_detached_pending_use_cannot_migrate_to_a_new_login_with_the_same_world() {
    fn context(host: &str) -> crate::session::HttpContext {
        let context = crate::session::HttpContext::new(host).unwrap();
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"test-token"}));
        context
    }
    let mut cache = AssetCache::default();
    cache.set_context(Some(context("https://first.example/grid/")));
    let mut events = Events::default();
    events.bind_scope(cache.live_scope());
    let mut scene = AudioScene::default();
    scene.update(&state(), AudioSettings::default());
    let cue = cue();
    events.defer(&cue, &scene);
    let old = events.pending.pop_front().unwrap();
    cache.set_context(Some(context("https://second.example/grid/")));
    events.bind_scope(cache.live_scope());
    events.insert(
        cue.sound.clone(),
        decode(
            SoundData::Bundled(asset("chat.ogg").unwrap()),
            &AtomicBool::new(false),
        )
        .unwrap(),
    );
    // Model an event temporarily removed from the queue when authentication changed.
    events.pending.push_back(old);
    assert!(events.ready_events(&scene, &mut cache).is_empty());
    assert!(events.pending.is_empty());
}

#[test]
fn encoded_media_codecs_prepare_bundled_and_cached_event_pcm() {
    use crate::media::codec_fixtures::{SUPPORTED, assert_pcm};
    for &(name, bytes) in SUPPORTED {
        for data in [
            SoundData::Bundled(bytes),
            SoundData::Cached(Arc::from(bytes)),
        ] {
            let (clip, mono) =
                decode(data, &AtomicBool::new(false)).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert!(!mono, "{name}");
            assert_pcm(clip, name);
        }
    }
    for bytes in [
        include_bytes!("../../../tests/fixtures/media/opus.ogg").as_slice(),
        include_bytes!("../../../tests/fixtures/media/opus.webm").as_slice(),
    ] {
        assert!(decode(SoundData::Bundled(bytes), &AtomicBool::new(false)).is_err());
    }
}
