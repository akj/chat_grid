use super::*;
use crate::{
    media::test_grid::{Grid, NETWORK},
    sound::events::Events,
    world_audio::{AudioLayer, AudioPosition, AudioScene, AudioSettings, WorldSoundCue},
};
use serde_json::json;
use std::sync::{Arc, RwLock};
fn runtime(
    state: &crate::session::SessionState,
) -> (EmitterPlayback, SharedAudioScene, rodio::mixer::MixerSource) {
    let scene = Arc::new(RwLock::new(AudioScene::default()));
    scene
        .write()
        .unwrap()
        .update(state, AudioSettings::default());
    let (mixer, output) = rodio::mixer::mixer(2.try_into().unwrap(), 48000.try_into().unwrap());
    (EmitterPlayback::new(mixer, scene.clone()), scene, output)
}
fn wait_for(
    runtime: &mut EmitterPlayback,
    cache: &mut AssetCache,
    output: &mut rodio::mixer::MixerSource,
    condition: impl Fn(&EmitterPlayback) -> bool,
) {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        runtime.sync(cache);
        output.by_ref().take(2048).for_each(drop);
        if condition(runtime) {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "custom loops did not become ready"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}
fn stopped() {
    let deadline = Instant::now() + Duration::from_secs(2);
    while worker::active_workers() != 0 {
        assert!(
            Instant::now() < deadline,
            "custom decoder survived cancellation"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}
#[test]
fn custom_ambiances_share_one_real_pcm_clock_and_world_mute_cancels_it() {
    let _lock = NETWORK.lock().unwrap_or_else(|error| error.into_inner());
    let grid = Grid::new(asset("whiteboard.ogg").unwrap(), Duration::ZERO);
    let mut cache = AssetCache::default();
    cache.set_context(Some(grid.context()));
    let mut state = tests::state();
    state.items.clear();
    state.welcome.as_mut().unwrap()["worldConfig"] =
        json!({"ambianceTypes":[{"id":"custom","url":"/sounds/custom/ambiance.ogg"}]});
    for id in ["a", "b"] {
        state.ambiances.insert(id.into(),json!({"id":id,"soundId":"custom","floorZ":0,"startX":0,"startY":0,"endX":2,"endY":2,"volume":25,"fadeDistance":5}));
    }
    let (mut runtime, scene, mut output) = runtime(&state);
    wait_for(&mut runtime, &mut cache, &mut output, |r| {
        r.active.len() == 2
    });
    assert_eq!(runtime.feeds.len(), 1);
    assert_eq!(worker::active_workers(), 1);
    assert_eq!(grid.files(), 1);
    let pcm = runtime.feeds.values().next().unwrap().pcm.as_ref().unwrap();
    let first = pcm.subscribe();
    let second = pcm.subscribe();
    let a: Vec<_> = first.take(12000).collect();
    let b: Vec<_> = second.take(12000).collect();
    assert_eq!(a, b);
    assert_eq!(a.len(), 12000);
    scene.write().unwrap().update(
        &state,
        AudioSettings {
            world_enabled: false,
            ..AudioSettings::default()
        },
    );
    runtime.sync(&mut cache);
    assert!(runtime.active.is_empty() && runtime.feeds.is_empty());
    stopped();
}

#[test]
fn eight_custom_loops_leave_event_capacity_and_release_slots_out_of_range() {
    let _lock = NETWORK.lock().unwrap_or_else(|error| error.into_inner());
    let grid = Grid::new(asset("whiteboard.ogg").unwrap(), Duration::ZERO);
    let mut cache = AssetCache::default();
    cache.set_context(Some(grid.context()));
    let mut state = tests::state();
    state.items.clear();
    for index in 0..8 {
        let id = format!("p{index}");
        state.items.insert(id.clone(), json!({"id":id,"type":"widget","x":19,"y":0,"z":0,"emitSound":format!("/sounds/custom/{index}.ogg"),"params":{}}));
    }
    let (mut runtime, scene, mut output) = runtime(&state);
    wait_for(&mut runtime, &mut cache, &mut output, |r| {
        r.active.len() == 8
    });
    assert_eq!(worker::active_workers(), 8);
    state.items.insert("near".into(), json!({"id":"near","type":"widget","x":0,"y":0,"z":0,"emitSound":"/sounds/custom/near.ogg","params":{}}));
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    wait_for(&mut runtime, &mut cache, &mut output, |r| {
        r.active.contains_key("item:near")
    });
    assert_eq!(runtime.feeds.len(), 8);
    let mut energy = 0.0;
    for _ in 0..20 {
        energy += output.by_ref().take(2048).map(f32::abs).sum::<f32>();
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(energy > 0.001, "near custom emitter was not audible");
    let mut events = Events::default();
    let cue = WorldSoundCue {
        item_id: Some("near".into()),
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
    };
    let started = Instant::now();
    assert!(
        events
            .prepare(&cue.sound, &mut cache, true)
            .unwrap()
            .is_none()
    );
    events.defer(&cue, &scene.read().unwrap());
    let mut ready = vec![];
    while ready.is_empty() && started.elapsed() < Duration::from_secs(1) {
        std::thread::sleep(Duration::from_millis(20));
        ready = events.ready_events(&scene.read().unwrap(), &mut cache);
    }
    assert_eq!(ready.len(), 1);
    assert_eq!(worker::active_workers(), 8);
    eprintln!(
        "custom item use while eight loop decoders active: {:?}",
        started.elapsed()
    );
    state.player.as_mut().unwrap().x = 100;
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    runtime.sync(&mut cache);
    assert!(runtime.active.is_empty() && runtime.feeds.is_empty());
    stopped();
    state.items.insert("return".into(), json!({"id":"return","type":"widget","x":100,"y":0,"z":0,"emitSound":"/sounds/custom/return.ogg","params":{}}));
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    wait_for(&mut runtime, &mut cache, &mut output, |r| {
        r.active.contains_key("item:return")
    });
    assert_eq!(worker::active_workers(), 1);
    runtime.reset();
    stopped();
}
