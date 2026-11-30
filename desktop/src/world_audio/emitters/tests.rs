use super::*;
use crate::world_audio::{AudioSettings, SharedAudioScene};
use serde_json::json;
use std::sync::{Arc, RwLock};

fn world() -> SessionState {
    let mut state = SessionState::default();
    state.apply(&json!({"type":"welcome","player":{"id":"self","x":1,"y":1,"z":1,"facingDeg":0,"acousticZoneId":"floor:1"},"items":[{"id":"box","type":"widget","x":0,"y":0,"z":0,"endX":2,"endY":2,"endZ":2,"emitSound":"/sounds/chat.ogg","params":{"emitVolume":40}}],"uiDefinitions":{"itemTypes":[{"type":"widget","globalProperties":{"emitRange":10,"directional":false}}]},"worldConfig":{"ambianceTypes":[{"id":"room","url":"/sounds/chat.ogg"}]}})).unwrap();
    state
}

fn scene(state: &SessionState) -> AudioScene {
    let mut scene = AudioScene::default();
    scene.update(state, AudioSettings::default());
    scene
}

#[test]
fn every_point_in_a_three_dimensional_footprint_has_full_volume_and_centered_stereo() {
    let mut state = world();
    let mut scene = scene(&state);
    assert_eq!(scene.mix_emitter("item:box").gain, 0.4);
    state.player.as_mut().unwrap().x = 2;
    state.player.as_mut().unwrap().y = 2;
    state.player.as_mut().unwrap().z = 2;
    state.player.as_mut().unwrap().acoustic_zone_id = "floor:2".into();
    scene.update(&state, AudioSettings::default());
    let mix = scene.mix_emitter("item:box");
    assert_eq!((mix.gain, mix.pan), (0.4, 0.0));
    let position = scene.emitter_position("item:box").unwrap();
    assert_eq!((position.x, position.y, position.z), (2.0, 2.0, 2.0));
    state.player.as_mut().unwrap().x = 3;
    scene.update(&state, AudioSettings::default());
    let mix = scene.mix_emitter("item:box");
    assert!((mix.gain - 0.3888).abs() < 0.00001);
    assert!(mix.pan < 0.0);
}

#[test]
fn item_range_includes_diagonal_height_and_direction_remains_horizontal() {
    let mut state = world();
    state.items.insert("box".into(),json!({"id":"box","type":"widget","x":0,"y":0,"z":0,"emitSound":"/sounds/chat.ogg","params":{"directional":true,"facing":0,"emitVolume":100}}));
    let player = state.player.as_mut().unwrap();
    player.x = 0;
    player.y = 8;
    player.z = 0;
    player.acoustic_zone_id = "floor:0".into();
    let mut scene = scene(&state);
    let front = scene.mix_emitter("item:box").gain;
    assert!(front > 0.0);
    state.player.as_mut().unwrap().y = -8;
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.mix_emitter("item:box").gain, 0.0);
    let player = state.player.as_mut().unwrap();
    player.y = 0;
    player.z = 8;
    player.acoustic_zone_id = "floor:8".into();
    scene.update(&state, AudioSettings::default());
    assert!((scene.mix_emitter("item:box").gain - front).abs() < 0.00001);
    state.player.as_mut().unwrap().x = 8;
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.mix_emitter("item:box").gain, 0.0);
}

#[test]
fn carried_emitters_follow_the_carrier_and_disappear_when_the_carrier_leaves() {
    let mut state = world();
    state.items.get_mut("box").unwrap()["carrierId"] = json!("peer");
    state.users.insert(
        "peer".into(),
        json!({"id":"peer","x":5,"y":1,"z":1,"acousticZoneId":"elevator:car"}),
    );
    state.items.insert(
        "car".into(),
        json!({"id":"car","type":"elevator","params":{"state":"moving"}}),
    );
    let mut scene = scene(&state);
    let source = scene.emitter_position("item:box").unwrap();
    assert_eq!(
        (source.x, source.z, source.acoustic_zone_id.as_str()),
        (5.0, 1.0, "elevator:car")
    );
    assert_eq!(scene.mix_emitter("item:box").gain, 0.0);
    state.player.as_mut().unwrap().acoustic_zone_id = "elevator:car".into();
    scene.update(&state, AudioSettings::default());
    assert!(scene.mix_emitter("item:box").gain > 0.0);
    state.users.clear();
    scene.update(&state, AudioSettings::default());
    assert!(scene.emitter_position("item:box").is_none());
    assert_eq!(scene.mix_emitter("item:box").gain, 0.0);
    state.items.get_mut("box").unwrap()["carrierId"] = json!("self");
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.mix_emitter("item:box").gain, 0.4);
}

#[test]
fn ambiance_has_squared_edge_fade_and_retains_its_floor_contract() {
    let mut state = world();
    let player = state.player.as_mut().unwrap();
    player.x = 1;
    player.y = 1;
    player.z = 0;
    player.acoustic_zone_id = "floor:0".into();
    state.ambiances.insert("room".into(),json!({"id":"room","soundId":"room","startX":0,"startY":0,"endX":2,"endY":2,"floorZ":0,"volume":25,"fadeDistance":4}));
    let mut scene = scene(&state);
    assert_eq!(scene.mix_emitter("ambiance:room").gain, 0.25);
    state.player.as_mut().unwrap().x = 4;
    scene.update(&state, AudioSettings::default());
    assert!((scene.mix_emitter("ambiance:room").gain - 0.0625).abs() < 0.00001);
    state.player.as_mut().unwrap().z = 1;
    state.player.as_mut().unwrap().acoustic_zone_id = "floor:1".into();
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.mix_emitter("ambiance:room").gain, 0.0);
}

#[test]
fn catalog_defaults_and_disabled_sources_control_the_plan() {
    let mut state = world();
    let mut scene = scene(&state);
    let spec = scene.playback_specs(&BTreeSet::new()).pop().unwrap();
    assert_eq!(spec.id, "item:box");
    state.items.get_mut("box").unwrap()["params"]["enabled"] = json!(false);
    scene.update(&state, AudioSettings::default());
    assert!(scene.playback_specs(&BTreeSet::new()).is_empty());
    state.items.get_mut("box").unwrap()["params"]["enabled"] = json!(true);
    state.items.get_mut("box").unwrap()["type"] = json!("radio_station");
    scene.update(&state, AudioSettings::default());
    assert!(scene.playback_specs(&BTreeSet::new()).is_empty());
    state.items.get_mut("box").unwrap()["type"] = json!("widget");
    state.items.get_mut("box").unwrap()["params"]["emitSound"] = json!("off");
    scene.update(&state, AudioSettings::default());
    assert!(scene.playback_specs(&BTreeSet::new()).is_empty());
}

#[test]
fn rendered_emitter_pcm_is_audible_inside_and_silent_outside_its_range() {
    use crate::audio_render::StandardSource;
    use rodio::source::SineWave;
    let mut state = world();
    let shared: SharedAudioScene = Arc::new(RwLock::new(scene(&state)));
    let mut source = StandardSource::for_emitter(
        SineWave::new(440.0),
        shared.clone(),
        "item:box".into(),
        AudioLayer::Item,
    );
    let energy: f32 = source
        .by_ref()
        .take(48_000)
        .map(|sample| sample * sample)
        .sum();
    assert!(energy > 100.0, "{energy}");
    state.player.as_mut().unwrap().x = 100;
    shared
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    for _ in 0..96_000 {
        source.next().unwrap();
    }
    let energy: f32 = source
        .by_ref()
        .take(4_800)
        .map(|sample| sample * sample)
        .sum();
    assert!(energy < 0.00001, "{energy}");
}
