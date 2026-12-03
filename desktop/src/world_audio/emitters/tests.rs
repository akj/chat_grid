use super::*;
use crate::world_audio::{AudioSettings, OutputMode, SharedAudioScene};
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
fn radio_and_widget_select_their_own_effect_properties() {
    use crate::effects::{Effect, EffectId};
    let mut state = world();
    let widget = state.items.get_mut("box").unwrap();
    widget["params"]["emitEffect"] = json!("echo");
    widget["params"]["emitEffectValue"] = json!(32.5);
    let mut station = widget.clone();
    station["id"] = json!("station");
    station["type"] = json!("radio_station");
    station["params"]["streamUrl"] = json!("https://example.org/radio");
    station["params"]["mediaEffect"] = json!(" flanger ");
    state.items.insert("station".into(), station);
    let plan = scene(&state).playback_specs(&BTreeSet::new());
    assert_eq!(
        plan.iter().find(|s| s.id == "item:box").unwrap().effect,
        Effect {
            id: EffectId::Echo,
            level: 32.5
        }
    );
    assert_eq!(
        plan.iter().find(|s| s.id == "item:station").unwrap().effect,
        Effect {
            id: EffectId::Flanger,
            level: 50.0
        }
    );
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
    let settings = AudioSettings {
        hrtf: true,
        ..Default::default()
    };
    let mut scene = scene(&state);
    scene.update(&state, settings);
    assert_eq!(
        scene.mix_emitter("ambiance:room").output,
        OutputMode::Binaural(None)
    );
    assert_eq!(scene.mix_emitter("ambiance:room").gain, 0.25);
    state.player.as_mut().unwrap().x = 4;
    scene.update(&state, settings);
    assert!((scene.mix_emitter("ambiance:room").gain - 0.0625).abs() < 0.00001);
    assert!(
        matches!(scene.mix_emitter("ambiance:room").output,OutputMode::Binaural(Some(bearing)) if bearing.azimuth == -90.0)
    );
    state.player.as_mut().unwrap().z = 1;
    state.player.as_mut().unwrap().acoustic_zone_id = "floor:1".into();
    scene.update(&state, settings);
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

#[test]
fn hrtf_tracks_the_nearest_footprint_and_preserves_inside_stereo_pcm() {
    use crate::audio_render::StandardSource;
    use rodio::buffer::SamplesBuffer;
    use std::num::NonZero;
    let mut state = world();
    let settings = AudioSettings {
        hrtf: true,
        ..Default::default()
    };
    let shared: SharedAudioScene = Arc::new(RwLock::new(AudioScene::default()));
    shared.write().unwrap().update(&state, settings);
    assert_eq!(
        shared.read().unwrap().mix_emitter("item:box").output,
        OutputMode::Binaural(None)
    );
    let samples: Vec<f32> = (0..48_000)
        .flat_map(|frame| {
            let time = frame as f32 / 48_000.0;
            let sample = 0.5 * (2.0 * std::f32::consts::PI * 440.0 * time).sin()
                + 0.25 * (2.0 * std::f32::consts::PI * 2500.0 * time).sin()
                + 0.125 * (2.0 * std::f32::consts::PI * 8000.0 * time).sin();
            [sample, 0.0]
        })
        .collect();
    let input = SamplesBuffer::new(
        NonZero::new(2).unwrap(),
        NonZero::new(48_000).unwrap(),
        samples,
    );
    let mut output =
        StandardSource::for_emitter(input, shared.clone(), "item:box".into(), AudioLayer::Item);
    let inside: Vec<_> = output.by_ref().take(9_600).collect();
    let inside_left: f32 = inside.iter().step_by(2).map(|sample| sample * sample).sum();
    let inside_right: f32 = inside
        .iter()
        .skip(1)
        .step_by(2)
        .map(|sample| sample * sample)
        .sum();
    assert!(inside_left > 10.0 && inside_right < 0.000001);
    state.player.as_mut().unwrap().x = 4;
    shared.write().unwrap().update(&state, settings);
    let source = shared.read().unwrap().emitter_position("item:box").unwrap();
    assert_eq!((source.x, source.y, source.z), (2.0, 1.0, 1.0));
    let mix = shared.read().unwrap().mix_emitter("item:box");
    assert!(
        matches!(mix.output,OutputMode::Binaural(Some(bearing)) if bearing.azimuth == -90.0 && bearing.elevation == 0.0)
    );
    output.by_ref().take(9_600).last();
    let outside: Vec<_> = output.by_ref().take(9_600).collect();
    let left: f32 = outside
        .iter()
        .step_by(2)
        .map(|sample| sample * sample)
        .sum();
    let right: f32 = outside
        .iter()
        .skip(1)
        .step_by(2)
        .map(|sample| sample * sample)
        .sum();
    assert!(
        left > right && right > 0.000001,
        "left={left} right={right}"
    );
    shared.write().unwrap().update(
        &state,
        AudioSettings {
            mono: true,
            ..settings
        },
    );
    output.by_ref().take(9_600).last();
    let mono: Vec<_> = output.take(4_800).collect();
    let (frames, remainder) = mono.as_chunks::<2>();
    assert!(remainder.is_empty());
    assert!(
        frames
            .iter()
            .all(|frame| (frame[0] - frame[1]).abs() < 0.00001)
    );
}

#[test]
fn radios_use_media_volume_and_layer_with_the_shared_three_dimensional_range() {
    let mut state = world();
    state.items.clear();
    state.items.insert("radio".into(),json!({"id":"radio","type":"radio_station","x":1,"y":1,"z":1,"params":{"streamUrl":"https://example.test/live","mediaVolume":60,"mediaChannel":"left","emitRange":10}}));
    let mut scene = scene(&state);
    let plan = scene.playback_specs(&BTreeSet::new());
    assert_eq!(plan.len(), 1);
    assert!(plan[0].stream);
    assert_eq!(plan[0].channel, "left");
    assert_eq!(plan[0].layer, AudioLayer::Media);
    assert_eq!(scene.mix_emitter("item:radio").gain, 0.6);
    state.player.as_mut().unwrap().z = 11;
    state.player.as_mut().unwrap().acoustic_zone_id = "floor:11".into();
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.mix_emitter("item:radio").gain, 0.0);
    state.player.as_mut().unwrap().z = 1;
    scene.update(
        &state,
        AudioSettings {
            media_enabled: false,
            ..Default::default()
        },
    );
    assert!(scene.playback_specs(&BTreeSet::new()).is_empty());
}

#[test]
fn cabin_ambience_is_centered_for_riders_and_fades_through_real_door_phases() {
    let mut state = world();
    state.items.clear();
    state.items.insert("lift".into(),json!({"id":"lift","type":"elevator","x":0,"y":0,"z":0,"params":{"currentZ":1,"state":"idle","emitRange":20}}));
    let mut scene = scene(&state);
    assert!(scene.playback_specs(&BTreeSet::new()).is_empty());
    state.items.get_mut("lift").unwrap()["params"]["state"] = json!("opening");
    state.items.get_mut("lift").unwrap()["elevatorAcousticPhase"] =
        json!({"id":1,"state":"opening","elapsedMs":0,"durationMs":2600});
    let now = Instant::now();
    scene.update_at(&state, AudioSettings::default(), now);
    assert!(scene.mix_emitter("cabin:lift").gain < 0.001);
    let spec = &scene.emitters["cabin:lift"];
    let source = spec.source(&scene).unwrap();
    let halfway = scene.apply_acoustics(
        &source,
        1.0,
        0.0,
        AudioLayer::Item,
        now + Duration::from_millis(1300),
    );
    assert!((halfway.gain - 0.5).abs() < 0.001);
    state.items.get_mut("lift").unwrap()["params"]["state"] = json!("moving");
    state.player.as_mut().unwrap().acoustic_zone_id = "elevator:lift".into();
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.mix_emitter("cabin:lift").gain, 1.0);
    assert_eq!(scene.mix_emitter("cabin:lift").pan, 0.0);
    assert_eq!(
        scene.playback_specs(&BTreeSet::new())[0].sound,
        "/sounds/elevator_inside.ogg"
    );
    scene.update(
        &state,
        AudioSettings {
            item_enabled: false,
            ..Default::default()
        },
    );
    assert_eq!(scene.mix_emitter("cabin:lift").gain, 0.0);
    assert!(scene.playback_specs(&BTreeSet::new()).is_empty());
    state.player.as_mut().unwrap().acoustic_zone_id = "floor:1".into();
    scene.update(&state, AudioSettings::default());
    assert!(scene.playback_specs(&BTreeSet::new()).is_empty());
}

#[test]
fn canonical_riders_have_moving_shared_world_sources_and_stop_on_departure() {
    let mut state = world();
    state.items.clear();
    state.travelators.insert(
        "belt".into(),
        json!({"id":"belt","startX":0,"startY":1,"endX":5,"endY":1,"floorZ":1,"direction":"east"}),
    );
    state.player.as_mut().unwrap().riding_travelator_id = Some("belt".into());
    state.users.insert("peer".into(),json!({"id":"peer","x":3,"y":1,"z":1,"acousticZoneId":"floor:1","ridingTravelatorId":"belt"}));
    let mut scene = scene(&state);
    assert_eq!(
        scene.mix_emitter("rider:self").gain,
        super::MOTION_AUDIO["gain"].as_f64().unwrap() as f32
    );
    assert_eq!(scene.mix_emitter("rider:self").pan, 0.0);
    assert!(scene.mix_emitter("rider:peer").gain > 0.0);
    assert!(scene.mix_emitter("rider:peer").pan > 0.0);
    assert_eq!(scene.emitter_position("rider:peer").unwrap().x, 3.0);
    state.users.get_mut("peer").unwrap()["x"] = json!(4);
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.emitter_position("rider:peer").unwrap().x, 4.0);
    scene.update(
        &state,
        AudioSettings {
            world_enabled: false,
            ..Default::default()
        },
    );
    assert!(scene.playback_specs(&BTreeSet::new()).is_empty());
    state.player.as_mut().unwrap().riding_travelator_id = None;
    state.users.get_mut("peer").unwrap()["ridingTravelatorId"] = Value::Null;
    scene.update(&state, AudioSettings::default());
    assert!(scene.emitter_position("rider:self").is_none());
    assert!(scene.emitter_position("rider:peer").is_none());
}
