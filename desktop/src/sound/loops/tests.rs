use super::*;
use crate::session::SessionState;
use crate::world_audio::{AudioScene, AudioSettings};
use serde_json::json;
use std::sync::{Arc, RwLock};

pub(super) fn state() -> SessionState {
    let mut state = SessionState::default();
    state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"},"items":[{"id":"box","type":"widget","x":0,"y":0,"z":0,"emitSound":"sounds/chat.ogg","params":{}}]})).unwrap();
    state
}

#[test]
fn compressed_loop_preserves_samples_and_inserts_only_the_requested_delays() {
    let data = asset("/sounds/chat.ogg").unwrap();
    let original: Vec<_> = decoder(data).unwrap().collect();
    assert!(!original.is_empty());
    let input = decoder(data).unwrap();
    let rate = input.sample_rate().get() as u64 * input.channels().get() as u64;
    let initial = Duration::from_millis(10);
    let gap = Duration::from_millis(20);
    let initial_count = (initial.as_secs_f64() * rate as f64).round() as usize;
    let gap_count = (gap.as_secs_f64() * rate as f64).round() as usize;
    let mut source = StreamingLoop::new(data, initial, gap, Duration::ZERO).unwrap();
    assert!(
        source
            .by_ref()
            .take(initial_count)
            .all(|sample| sample == 0.0)
    );
    let first: Vec<_> = source.by_ref().take(original.len()).collect();
    assert_eq!(first, original);
    assert!(source.by_ref().take(gap_count).all(|sample| sample == 0.0));
    let repeat: Vec<_> = source.take(128).collect();
    assert_eq!(repeat, original[..128]);
}

#[test]
fn retained_emitters_do_not_restart_when_volume_changes_and_stop_on_auth_or_restore() {
    let mut state = state();
    let scene = Arc::new(RwLock::new(AudioScene::default()));
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    let (mixer, mut output) = rodio::mixer::mixer(
        NonZeroU16::new(2).unwrap(),
        NonZeroU32::new(48_000).unwrap(),
    );
    let mut runtime = EmitterPlayback::new(mixer, scene.clone());
    ready(&mut runtime, &mut AssetCache::default(), 1);
    assert_eq!(runtime.active.len(), 1);
    let before = runtime.clocks.values().next().unwrap().started;
    output.by_ref().take(48_000).last();
    let position = runtime.active["item:box"].player.get_pos();
    state.items.get_mut("box").unwrap()["params"]["emitVolume"] = json!(25);
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    runtime.sync(&mut AssetCache::default());
    assert_eq!(runtime.clocks.values().next().unwrap().started, before);
    assert_eq!(runtime.active["item:box"].player.get_pos(), position);
    state.items.get_mut("box").unwrap()["params"]["emitLoopDelay"] = json!(1);
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    runtime.sync(&mut AssetCache::default());
    assert_eq!(runtime.active["item:box"].player.get_pos(), position);
    state.player.as_mut().unwrap().x = 100;
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    runtime.sync(&mut AssetCache::default());
    assert!(runtime.active.is_empty());
    assert_eq!(runtime.clocks.len(), 1);
    state.player.as_mut().unwrap().x = 0;
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    ready(&mut runtime, &mut AssetCache::default(), 1);
    assert_eq!(runtime.active.len(), 1);
    state.apply(&json!({"type":"world_restored","items":[],"platforms":[],"structures":[],"regions":[],"ambiances":[],"travelators":[]})).unwrap();
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    runtime.sync(&mut AssetCache::default());
    assert!(runtime.active.is_empty() && runtime.clocks.is_empty());
    state.apply(&json!({"type":"auth_required"})).unwrap();
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    runtime.sync(&mut AssetCache::default());
    assert!(runtime.active.is_empty() && runtime.clocks.is_empty());
}

#[test]
fn identical_ambiance_assets_share_a_clock_and_world_mute_stops_both() {
    let mut state = state();
    state.items.clear();
    state.welcome.as_mut().unwrap()["worldConfig"] =
        json!({"ambianceTypes":[{"id":"room","url":"/sounds/chat.ogg"}]});
    for id in ["a", "b"] {
        state.ambiances.insert(id.into(),json!({"id":id,"soundId":"room","floorZ":0,"startX":0,"startY":0,"endX":2,"endY":2,"volume":25,"fadeDistance":5}));
    }
    let scene = Arc::new(RwLock::new(AudioScene::default()));
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    let (mixer, _output) = rodio::mixer::mixer(
        NonZeroU16::new(2).unwrap(),
        NonZeroU32::new(48_000).unwrap(),
    );
    let mut runtime = EmitterPlayback::new(mixer, scene.clone());
    runtime.sync(&mut AssetCache::default());
    assert_eq!(runtime.active.len(), 2);
    assert_eq!(runtime.clocks.len(), 1);
    scene.write().unwrap().update(
        &state,
        AudioSettings {
            world_enabled: false,
            ..Default::default()
        },
    );
    runtime.sync(&mut AssetCache::default());
    assert!(runtime.active.is_empty() && runtime.clocks.is_empty());
}

#[test]
fn rider_and_cabin_loops_render_and_end_when_canonical_sources_disappear() {
    let mut state = state();
    state.items.clear();
    state.travelators.insert(
        "belt".into(),
        json!({"id":"belt","startX":0,"startY":0,"endX":5,"endY":0,"floorZ":0,"direction":"east"}),
    );
    state.player.as_mut().unwrap().riding_travelator_id = Some("belt".into());
    state.users.insert("peer".into(),json!({"id":"peer","x":2,"y":0,"z":0,"acousticZoneId":"floor:0","ridingTravelatorId":"belt"}));
    state.items.insert("lift".into(),json!({"id":"lift","type":"elevator","x":0,"y":1,"z":0,"params":{"state":"door_open","currentZ":0}}));
    let scene = Arc::new(RwLock::new(AudioScene::default()));
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    let (mixer, mut output) =
        rodio::mixer::mixer(NonZeroU16::new(2).unwrap(), NonZeroU32::new(48000).unwrap());
    let mut runtime = EmitterPlayback::new(mixer, scene.clone());
    runtime.sync(&mut AssetCache::default());
    assert_eq!(runtime.active.len(), 3);
    assert!(runtime.active.contains_key("rider:self"));
    assert!(runtime.active.contains_key("rider:peer"));
    assert!(runtime.active.contains_key("cabin:lift"));
    assert!(
        output
            .by_ref()
            .take(48000)
            .any(|sample| sample.abs() > 0.001)
    );
    state.player.as_mut().unwrap().riding_travelator_id = None;
    state.users.clear();
    state.items.clear();
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    runtime.sync(&mut AssetCache::default());
    assert!(runtime.active.is_empty());
}

#[test]
fn audible_loops_replace_silent_preload_and_departing_riders_release_slots() {
    let mut state = state();
    state.items.clear();
    for index in 0..65 {
        let id = format!("preload-{index:03}");
        state.items.insert(id.clone(),json!({"id":id,"type":"widget","x":24,"y":0,"z":0,"emitSound":"sounds/chat.ogg","params":{"emitRange":20}}));
    }
    let scene = Arc::new(RwLock::new(AudioScene::default()));
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    let (mixer, _output) =
        rodio::mixer::mixer(NonZeroU16::new(2).unwrap(), NonZeroU32::new(48000).unwrap());
    let mut runtime = EmitterPlayback::new(mixer, scene.clone());
    let mut cache = AssetCache::default();
    ready(&mut runtime, &mut cache, 64);
    assert_eq!(runtime.active.len(), 64);
    state.items.insert("zz-audible".into(),json!({"id":"zz-audible","type":"widget","x":0,"y":0,"z":0,"emitSound":"sounds/chat.ogg","params":{"emitRange":20}}));
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    ready(&mut runtime, &mut cache, 64);
    assert_eq!(runtime.active.len(), 64);
    assert!(runtime.active.contains_key("item:zz-audible"));
    state.items.clear();
    state.travelators.insert("belt".into(),json!({"id":"belt","startX":0,"startY":0,"endX":200,"endY":0,"floorZ":0,"direction":"east"}));
    state.users.insert("peer".into(),json!({"id":"peer","x":2,"y":0,"z":0,"acousticZoneId":"floor:0","ridingTravelatorId":"belt"}));
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    ready(&mut runtime, &mut cache, 1);
    assert_eq!(runtime.active.len(), 1);
    assert!(runtime.active.contains_key("rider:peer"));
    state.users.get_mut("peer").unwrap()["x"] = json!(100);
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    runtime.sync(&mut cache);
    assert!(runtime.active.is_empty());
    state.users.clear();
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    runtime.sync(&mut cache);
    assert!(runtime.clocks.is_empty());
}

#[test]
fn encoded_media_codecs_loop_from_cached_compressed_data() {
    use crate::media::codec_fixtures::{SUPPORTED, assert_pcm};
    for &(name, bytes) in SUPPORTED {
        let data = SoundData::Cached(Arc::from(bytes));
        assert_pcm(
            decoder(data.clone()).unwrap_or_else(|e| panic!("{name}: {e}")),
            name,
        );
        let expected: Vec<_> = decoder(data.clone()).unwrap().collect();
        let mut source =
            StreamingLoop::new(data, Duration::ZERO, Duration::ZERO, Duration::ZERO).unwrap();
        let first: Vec<_> = source.by_ref().take(expected.len()).collect();
        let repeat: Vec<_> = source.take(expected.len()).collect();
        // AAC priming/PNS and seek-to-zero need not be bit-identical between
        // decoder instances. Both complete cycles must produce actual tone PCM.
        for cycle in [first, repeat] {
            assert_pcm(
                rodio::buffer::SamplesBuffer::new(
                    2.try_into().unwrap(),
                    48_000.try_into().unwrap(),
                    cycle,
                ),
                name,
            );
        }
    }
}

fn ready(runtime: &mut EmitterPlayback, cache: &mut AssetCache, count: usize) {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        runtime.sync(cache);
        if runtime.active.len() == count {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "background item loops did not become ready"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}
