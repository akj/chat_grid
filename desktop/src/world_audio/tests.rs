use super::*;
use serde_json::json;
use std::time::Duration;

#[test]
fn switching_grids_replaces_the_standard_hearing_range() {
    let mut state = world();
    state.welcome.as_mut().unwrap()["worldConfig"]["hearingRadius"] = json!(9.5);
    let mut scene = AudioScene::default();
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.hearing_radius(), 9.5);
    scene.update(&world(), AudioSettings::default());
    assert_eq!(scene.hearing_radius(), DEFAULT_HEARING_RADIUS);
}

fn world() -> SessionState {
    let mut state = SessionState::default();
    state.apply(&json!({"type":"welcome", "player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"}, "users":[{"id":"peer","x":2,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"}], "platforms":[{"id":"bridge","startX":0,"startY":0,"endX":10,"endY":10,"z":0,"footstepSet":"bridge"}], "worldConfig":{"footstepSets":[{"id":"default","urls":["/sounds/steps/default/step-1.ogg"]},{"id":"bridge","urls":["/sounds/steps/bridge/step-1.ogg"]}]}})).unwrap();
    state
}

fn source(x: f64, y: f64, z: f64, zone: &str) -> AudioPosition {
    AudioPosition {
        x,
        y,
        z,
        acoustic_zone_id: zone.into(),
    }
}

#[test]
fn personal_voice_controls_keep_the_same_users_world_sounds_audible() {
    let mut scene = AudioScene::default();
    scene.update(&world(), AudioSettings::default());
    let voice = |scene: &AudioScene| scene.mix_user("peer", 20.0, 1.0, AudioLayer::Voice).gain;
    let normal = voice(&scene);
    assert!(normal > 0.0);
    scene.set_voice_gains(BTreeMap::from([("peer".into(), 2.0)]));
    assert_eq!(voice(&scene), normal * 2.0);
    scene.set_voice_gains(BTreeMap::from([("peer".into(), 0.0)]));
    assert_eq!(voice(&scene), 0.0);
    assert!(scene.mix_user("peer", 20.0, 1.0, AudioLayer::World).gain > 0.0);
}

#[test]
fn shared_voice_near_field_gain_applies_only_to_adjacent_voice() {
    let mut scene = AudioScene::default();
    scene.update(&world(), AudioSettings::default());
    let adjacent = source(1.0, 0.0, 0.0, "floor:0");
    let far = source(3.0, 0.0, 0.0, "floor:0");
    let adjacent_voice = scene.mix(&adjacent, 10.0, 1.0, AudioLayer::Voice);
    let far_voice = scene.mix(&far, 10.0, 1.0, AudioLayer::Voice);
    let adjacent_world = scene.mix(&adjacent, 10.0, 1.0, AudioLayer::World);
    let definition: serde_json::Value = serde_json::from_str(include_str!(
        "../../../client/src/audio/voicePresentation.json"
    ))
    .unwrap();
    assert_eq!(
        adjacent_voice.gain,
        definition["nearFieldGain"].as_f64().unwrap() as f32
    );
    assert!(far_voice.gain < adjacent_voice.gain);
    assert!(adjacent_world.gain < adjacent_voice.gain);
}

#[test]
fn diagonal_vertical_and_horizontal_distance_have_the_same_falloff() {
    let mut scene = AudioScene::default();
    scene.update(&world(), AudioSettings::default());
    let diagonal = scene.mix(
        &source(3.0, 4.0, 12.0, "floor:12"),
        20.0,
        1.0,
        AudioLayer::World,
    );
    let horizontal = scene.mix(
        &source(13.0, 0.0, 0.0, "floor:0"),
        20.0,
        1.0,
        AudioLayer::World,
    );
    assert!((diagonal.gain - horizontal.gain).abs() < 0.00001);
    assert!((diagonal.gain - 0.28175).abs() < 0.00001);
    let left = scene.mix(
        &source(-3.0, 4.0, 12.0, "floor:12"),
        20.0,
        1.0,
        AudioLayer::World,
    );
    assert!((left.pan + diagonal.pan).abs() < 0.00001);
    assert_eq!(
        scene
            .mix(
                &source(0.0, 0.0, 21.0, "floor:21"),
                20.0,
                1.0,
                AudioLayer::World
            )
            .gain,
        0.0
    );
}

#[test]
fn cabin_transmission_follows_real_open_close_timing_and_never_leaks_in_transit() {
    let mut state = world();
    state.items.insert(
        "car".into(),
        json!({"id":"car","type":"elevator","params":{"state":"moving"}}),
    );
    state.player.as_mut().unwrap().acoustic_zone_id = "elevator:car".into();
    let now = Instant::now();
    let mut scene = AudioScene::default();
    scene.update_at(&state, AudioSettings::default(), now);
    let outside = source(0.0, 0.0, 0.0, "floor:0");
    let inside = source(0.0, 0.0, 0.0, "elevator:car");
    assert_eq!(
        scene
            .mix_at(&outside, 20.0, 1.0, AudioLayer::Voice, now)
            .gain,
        0.0
    );
    assert_eq!(
        scene
            .mix_at(&inside, 20.0, 1.0, AudioLayer::Voice, now)
            .gain,
        1.0
    );
    state.items.get_mut("car").unwrap()["params"]["state"] = json!("opening");
    scene.update_at(&state, AudioSettings::default(), now);
    state.items.get_mut("car").unwrap()["elevatorAcousticPhase"] =
        json!({"id":1,"state":"opening","elapsedMs":0,"durationMs":2600});
    scene.update_at(&state, AudioSettings::default(), now);
    let halfway = now + Duration::from_millis(1300);
    assert!(
        (scene
            .mix_at(&outside, 20.0, 1.0, AudioLayer::Voice, halfway)
            .gain
            - 0.5)
            .abs()
            < 0.001
    );
    state.items.get_mut("car").unwrap()["params"]["state"] = json!("closing");
    state.items.get_mut("car").unwrap()["elevatorAcousticPhase"] =
        json!({"id":2,"state":"closing","elapsedMs":0,"durationMs":3700});
    scene.update_at(&state, AudioSettings::default(), halfway);
    assert_eq!(
        scene
            .mix_at(&outside, 20.0, 1.0, AudioLayer::Voice, halfway)
            .gain,
        1.0
    );
    assert_eq!(
        scene
            .mix_at(
                &outside,
                20.0,
                1.0,
                AudioLayer::Voice,
                halfway + Duration::from_secs(4)
            )
            .gain,
        0.0
    );
    state.items.clear();
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.mix(&outside, 20.0, 1.0, AudioLayer::World).gain, 0.0);
}

#[test]
fn layers_master_and_disconnect_apply_to_every_mix() {
    let mut scene = AudioScene::default();
    let state = world();
    scene.update(
        &state,
        AudioSettings {
            world_enabled: false,
            master_gain: 0.25,
            ..Default::default()
        },
    );
    let position = source(0.0, 0.0, 0.0, "floor:0");
    assert_eq!(scene.mix(&position, 20.0, 1.0, AudioLayer::World).gain, 0.0);
    assert_eq!(scene.mix(&position, 20.0, 1.0, AudioLayer::Item).gain, 0.25);
    scene.update(
        &state,
        AudioSettings {
            enabled: false,
            ..Default::default()
        },
    );
    assert_eq!(scene.mix(&position, 20.0, 1.0, AudioLayer::Voice).gain, 0.0);
    scene.update(&SessionState::default(), AudioSettings::default());
    assert_eq!(scene.mix(&position, 20.0, 1.0, AudioLayer::Voice).gain, 0.0);
}

#[test]
fn only_real_confirmed_steps_play_and_platform_selects_the_recording() {
    let mut runtime = WorldAudioRuntime::default();
    let mut state = world();
    let packet = json!({"type":"update_position","id":"self","x":1,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0","movement":"walk"});
    let cues = runtime.handle_packet(&state, &packet);
    assert_eq!(cues.len(), 1);
    assert_eq!(cues[0].sound, "/sounds/steps/bridge/step-1.ogg");
    assert!(cues[0].source.is_none());
    assert_eq!(cues[0].layer, AudioLayer::Feedback);
    state.apply(&packet).unwrap();
    assert!(runtime.handle_packet(&state, &packet).is_empty());
    for changed in [
        json!({"facingDeg":45}),
        json!({"x":7}),
        json!({"x":2,"z":40}),
        json!({"x":2,"travelatorId":"belt"}),
        json!({"x":2,"movement":null}),
    ] {
        let mut next = packet.clone();
        for (key, value) in changed.as_object().unwrap() {
            next[key] = value.clone();
        }
        assert!(runtime.handle_packet(&state, &next).is_empty(), "{next}");
    }
}

#[test]
fn known_remote_steps_are_positional_and_unknown_users_do_not_spawn_steps() {
    let mut runtime = WorldAudioRuntime::default();
    let state = world();
    let mut packet = json!({"type":"update_position","id":"peer","x":3,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0","movement":"walk"});
    let cues = runtime.handle_packet(&state, &packet);
    assert_eq!(cues.len(), 1);
    assert_eq!(cues[0].source.as_ref().unwrap().x, 3.0);
    packet["id"] = json!("new");
    assert!(runtime.handle_packet(&state, &packet).is_empty());
}

#[test]
fn travelator_entry_replaces_a_step_and_unavailable_surface_falls_back() {
    let mut runtime = WorldAudioRuntime::default();
    let mut state = world();
    state
        .travelators
        .insert("belt".into(), json!({"startX":1,"startY":0,"floorZ":0}));
    let packet = json!({"type":"update_position","id":"self","x":1,"y":0,"z":0,"acousticZoneId":"floor:0","movement":"walk"});
    assert_eq!(
        runtime.handle_packet(&state, &packet)[0].sound,
        "/sounds/travelator_entrance.ogg"
    );
    state.travelators.clear();
    state.platforms.get_mut("bridge").unwrap()["footstepSet"] = json!("missing");
    assert_eq!(
        runtime.handle_packet(&state, &packet)[0].sound,
        "/sounds/steps/default/step-1.ogg"
    );
}

#[test]
fn canonical_contact_sources_use_listener_side_and_the_shared_world_layer() {
    let mut runtime = WorldAudioRuntime::default();
    let state = world();
    let mut packet = json!({"type":"world_sound","sound":"/sounds/door_open.ogg","x":0,"y":1,"z":0,"acousticZoneId":"floor:0","doorOrientation":"horizontal","range":8});
    let cue = runtime.handle_packet(&state, &packet).pop().unwrap();
    assert_eq!(cue.source.unwrap().y, 0.0);
    assert_eq!(cue.range, 8.0);
    packet["type"] = json!("item_use_sound");
    assert_eq!(
        runtime.handle_packet(&state, &packet)[0].layer,
        AudioLayer::World
    );
    packet["x"] = json!("bad");
    assert!(runtime.handle_packet(&state, &packet).is_empty());
}

#[test]
fn walls_and_open_doors_share_transmission_and_corner_graze_rules() {
    let mut state = world();
    state.structures.insert("wall".into(),json!({"id":"wall","floorZ":0,"startX":1,"startY":0,"orientation":"vertical","length":1,"soundTransmission":0.5,"occlusionLowpassHz":800,"doors":[]}));
    let mut scene = AudioScene::default();
    scene.update(&state, AudioSettings::default());
    let straight = source(2.0, 0.0, 0.0, "floor:0");
    let open_gain = {
        let mut clear = AudioScene::default();
        clear.update(&world(), AudioSettings::default());
        clear.mix(&straight, 20.0, 1.0, AudioLayer::World).gain
    };
    let mix = scene.mix(&straight, 20.0, 1.0, AudioLayer::World);
    assert!((mix.gain - open_gain * 0.5).abs() < 0.0001);
    assert_eq!(mix.lowpass_hz, 800.0);
    let corner = source(1.0, 1.0, 0.0, "floor:0");
    assert!((scene.mix(&corner, 20.0, 1.0, AudioLayer::World).lowpass_hz - 4000.0).abs() < 0.1);
    state.player.as_mut().unwrap().x = 2;
    scene.update(&state, AudioSettings::default());
    assert_eq!(
        scene.mix(
            &source(0.0, 0.0, 0.0, "floor:0"),
            20.0,
            1.0,
            AudioLayer::World
        ),
        SpatialMix {
            output: super::OutputMode::Stereo,
            pan: -mix.pan,
            ..mix
        }
    );
    state.structures.get_mut("wall").unwrap()["doors"] = json!([{"offset":0,"isOpen":true}]);
    scene.update(&state, AudioSettings::default());
    assert_eq!(
        scene
            .mix(
                &source(0.0, 0.0, 0.0, "floor:0"),
                20.0,
                1.0,
                AudioLayer::World
            )
            .gain,
        open_gain
    );
}

#[test]
fn a_voice_source_tracks_canonical_positions_and_leaving_the_world() {
    let mut state = world();
    let mut scene = AudioScene::default();
    scene.update(&state, AudioSettings::default());
    let first = scene.mix_user("peer", 20.0, 1.0, AudioLayer::Voice);
    state.users.get_mut("peer").unwrap()["z"] = json!(15);
    state.users.get_mut("peer").unwrap()["acousticZoneId"] = json!("floor:15");
    scene.update(&state, AudioSettings::default());
    assert!(scene.mix_user("peer", 20.0, 1.0, AudioLayer::Voice).gain < first.gain);
    state.users.clear();
    scene.update(&state, AudioSettings::default());
    assert_eq!(
        scene.mix_user("peer", 20.0, 1.0, AudioLayer::Voice).gain,
        0.0
    );
}

#[test]
fn teleporting_to_an_entrance_plays_its_edge_without_an_extra_step() {
    let mut state = world();
    state
        .travelators
        .insert("belt".into(), json!({"startX":7,"startY":8,"floorZ":40}));
    let packet = json!({"type":"update_position","id":"self","x":7,"y":8,"z":40,"acousticZoneId":"floor:40"});
    let mut runtime = WorldAudioRuntime::default();
    let cues = runtime.handle_packet(&state, &packet);
    assert_eq!(cues.len(), 1);
    assert_eq!(cues[0].sound, "/sounds/travelator_entrance.ogg");
}

#[test]
fn bounded_item_use_plays_at_the_nearest_square_and_teleport_cues_are_explicit() {
    let mut state = world();
    state.items.insert(
        "widget".into(),
        json!({"id":"widget","type":"widget","x":-2,"y":-2,"z":0,"endX":2,"endY":2,"endZ":3}),
    );
    let mut runtime = WorldAudioRuntime::default();
    let use_packet = json!({"type":"item_use_sound","itemId":"widget","sound":"/sounds/chat.ogg","x":-2,"y":-2,"z":0,"acousticZoneId":"floor:0"});
    let cue = runtime.handle_packet(&state, &use_packet).pop().unwrap();
    let position = cue.source.unwrap();
    assert_eq!((position.x, position.y, position.z), (0.0, 0.0, 0.0));
    let cue = runtime.handle_packet(&state,&json!({"type":"teleport_complete","id":"peer","x":4,"y":5,"z":40,"acousticZoneId":"floor:40"})).pop().unwrap();
    assert_eq!(cue.sound, "/sounds/teleport.ogg");
}

#[test]
fn presentation_listener_moves_hearing_without_mutating_canonical_coordinates() {
    let mut state = world();
    let mut scene = AudioScene::default();
    scene.update(&state, AudioSettings::default());
    let initial = scene.mix_user("peer", 20.0, 1.0, AudioLayer::Voice);
    scene.set_presentation_listener(Some(source(10.0, 0.0, 0.0, "floor:0")));
    let moved = scene.mix_user("peer", 20.0, 1.0, AudioLayer::Voice);
    assert!(moved.gain < initial.gain && moved.pan < 0.0);
    assert_eq!(state.player.as_ref().unwrap().x, 0);
    state.player.as_mut().unwrap().x = 1;
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.mix_user("peer", 20.0, 1.0, AudioLayer::Voice), moved);
    scene.set_presentation_listener(None);
    assert!(scene.mix_user("peer", 20.0, 1.0, AudioLayer::Voice).gain > initial.gain);
    scene.set_presentation_listener(Some(source(10.0, 0.0, 0.0, "floor:0")));
    scene.update(&SessionState::default(), AudioSettings::default());
    assert!(scene.presentation_listener.is_none());
}

#[test]
fn transition_envelope_uses_linear_time_and_bypasses_interface_feedback() {
    let mut scene = AudioScene::default();
    scene.update(&world(), AudioSettings::default());
    let now = Instant::now();
    scene.set_transition_gain_at(0.0, Duration::from_secs(1), now);
    assert_eq!(scene.transition_gain_at(AudioLayer::World, now), 1.0);
    let half = now + Duration::from_millis(500);
    assert_eq!(scene.transition_gain_at(AudioLayer::Item, half), 0.5);
    assert_eq!(
        scene.transition_gain_at(AudioLayer::Voice, now + Duration::from_secs(1)),
        0.0
    );
    assert_eq!(
        scene.transition_gain_at(AudioLayer::Feedback, now + Duration::from_secs(1)),
        1.0
    );
    scene.set_transition_gain_at(1.0, Duration::from_secs(1), half);
    assert_eq!(
        scene.transition_gain_at(AudioLayer::World, now + Duration::from_secs(1)),
        0.75
    );
    scene.reset_presentation();
    assert_eq!(scene.transition_gain(AudioLayer::World), 1.0);
}

#[test]
fn boarding_starts_once_forced_steps_are_silent_and_manual_steps_remain() {
    let mut state = world();
    let mut runtime = WorldAudioRuntime::default();
    let mut packet = json!({"type":"update_position","id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0","ridingTravelatorId":"belt"});
    let cues = runtime.handle_packet(&state, &packet);
    assert_eq!(cues.len(), 1);
    assert_eq!(cues[0].sound, "/sounds/travelator_start.ogg");
    assert!(cues[0].source.is_none());
    state.apply(&packet).unwrap();
    packet["x"] = json!(1);
    packet["travelatorId"] = json!("belt");
    assert!(runtime.handle_packet(&state, &packet).is_empty());
    state.apply(&packet).unwrap();
    packet["x"] = json!(2);
    packet["travelatorId"] = Value::Null;
    packet["movement"] = json!("walk");
    let cues = runtime.handle_packet(&state, &packet);
    assert_eq!(cues.len(), 1);
    assert!(cues[0].sound.contains("steps/bridge/"));
    state.apply(&packet).unwrap();
    packet["ridingTravelatorId"] = Value::Null;
    assert!(runtime.handle_packet(&state, &packet).is_empty());
}

#[test]
fn late_join_and_reconnect_continue_the_server_door_timeline() {
    let mut state = world();
    state.player.as_mut().unwrap().acoustic_zone_id = "elevator:car".into();
    state.items.insert("car".into(), json!({"id":"car","type":"elevator","params":{"state":"arriving"},"elevatorAcousticPhase":{"id":10,"state":"arriving","elapsedMs":1500,"durationMs":3000}}));
    let now = Instant::now();
    let outside = source(0.0, 0.0, 0.0, "floor:0");
    let mut scene = AudioScene::default();
    scene.update_at(&state, AudioSettings::default(), now);
    assert_eq!(
        scene
            .mix_at(&outside, 20.0, 1.0, AudioLayer::Voice, now)
            .gain,
        0.5
    );
    scene.update_at(
        &state,
        AudioSettings::default(),
        now + Duration::from_millis(500),
    );
    assert!(
        (scene
            .mix_at(
                &outside,
                20.0,
                1.0,
                AudioLayer::Voice,
                now + Duration::from_millis(500)
            )
            .gain
            - 2.0 / 3.0)
            .abs()
            < 0.001
    );
    state.items.get_mut("car").unwrap()["elevatorAcousticPhase"]["elapsedMs"] = json!(2250);
    let mut reconnected = AudioScene::default();
    reconnected.update_at(&state, AudioSettings::default(), now);
    assert_eq!(
        reconnected
            .mix_at(&outside, 20.0, 1.0, AudioLayer::Voice, now)
            .gain,
        0.75
    );
}
