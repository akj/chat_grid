use super::*;
use crate::{
    session::SessionState,
    world_audio::{AudioScene, AudioSettings},
};
use serde_json::json;
use std::sync::RwLock;

pub(in crate::sound::loops) fn wav(
    frames: usize,
    channels: u16,
    signal: impl Fn(usize, usize) -> f32,
) -> Vec<u8> {
    let bytes = (frames * channels as usize * 2) as u32;
    let mut data = Vec::new();
    data.extend(b"RIFF");
    data.extend((36 + bytes).to_le_bytes());
    data.extend(b"WAVEfmt ");
    data.extend(16u32.to_le_bytes());
    data.extend(1u16.to_le_bytes());
    data.extend(channels.to_le_bytes());
    data.extend(48000u32.to_le_bytes());
    data.extend((48000 * u32::from(channels) * 2).to_le_bytes());
    data.extend((channels * 2).to_le_bytes());
    data.extend(16u16.to_le_bytes());
    data.extend(b"data");
    data.extend(bytes.to_le_bytes());
    for i in 0..frames {
        for channel in 0..channels as usize {
            data.extend(
                ((signal(i, channel).clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes(),
            );
        }
    }
    data
}
pub(in crate::sound::loops) fn tone(i: usize, hz: f64) -> f32 {
    (i as f64 * hz * std::f64::consts::TAU / 48000.0).sin() as f32 * 0.2
}
fn setup(
    speed: f64,
    tempo: f64,
    initial: f64,
    gap: f64,
    data: Vec<u8>,
) -> (ItemLoop, SessionState, SharedAudioScene) {
    let mut state = SessionState::default();
    state.apply(&json!({"type":"welcome","player":{"id":"me","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"},"items":[{"id":"box","type":"widget","x":0,"y":0,"z":0,"emitSound":"/sounds/test.wav","params":{"emitSoundSpeed":speed,"emitSoundTempo":tempo,"emitInitialDelay":initial,"emitLoopDelay":gap}}]})).unwrap();
    let scene = Arc::new(RwLock::new(AudioScene::default()));
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    let rates = scene.read().unwrap().emitter_rates("item:box").unwrap();
    // Hold presentation time still while testing exact sample counts.
    let timeline = Arc::new(Mutex::new(Timeline::new(
        Instant::now() + Duration::from_secs(60),
        rates,
        Duration::from_secs_f64(initial),
        Duration::from_secs_f64(gap),
    )));
    let source = ItemLoop::new(
        SoundData::Cached(data.into()),
        scene.clone(),
        "item:box".into(),
        timeline,
    )
    .unwrap();
    (source, state, scene)
}
fn frequency(samples: &[f32], channels: usize, channel: usize) -> f64 {
    let frames = samples.len() / channels;
    let start = frames / 5;
    let end = frames * 4 / 5;
    let count = (start + 1..end)
        .filter(|&i| {
            samples[(i - 1) * channels + channel] <= 0.0 && samples[i * channels + channel] > 0.0
        })
        .count();
    count as f64 * 48000.0 / (end - start) as f64
}
#[test]
fn continuous_rate_and_pitch_match_the_browser_without_changing_stereo_or_clip_duration() {
    for (speed, tempo, rate, pitch) in [
        (50.0, 0.0, 0.5, 1.0),
        (0.0, 50.0, 0.5, 0.5),
        (50.0, 100.0, 2.0, 1.0),
        (100.0, 100.0, 4.0, 4.0),
        (0.0, 0.0, 0.25, 0.25),
    ] {
        let data = wav(48000, 2, |i, c| tone(i, if c == 0 { 440.0 } else { 880.0 }));
        let (mut source, _, _) = setup(speed, tempo, 0.0, 1.0, data);
        let frames = (48000.0_f64 / rate).ceil() as usize;
        let output: Vec<_> = source.by_ref().take((frames + 1024) * 2).collect();
        assert!(
            (frequency(&output[..frames * 2], 2, 0) - 440.0 * pitch).abs() < 5.0,
            "speed{speed} tempo{tempo}"
        );
        assert!(
            (frequency(&output[..frames * 2], 2, 1) - 880.0 * pitch).abs() < 5.0,
            "right channel speed{speed} tempo{tempo}"
        );
        assert!(
            output[frames * 2..].iter().all(|sample| *sample == 0.0),
            "rate{rate} did not finish at the expected duration"
        );
    }
}
#[test]
fn initial_and_loop_pauses_are_wall_time_and_the_neutral_path_is_exact() {
    let data = wav(24000, 1, |i, _| tone(i, 440.0));
    let original: Vec<_> = decoder(SoundData::Cached(data.clone().into()))
        .unwrap()
        .collect();
    let (mut neutral, _, _) = setup(50.0, 50.0, 0.0, 0.0, data.clone());
    assert_eq!(
        neutral
            .by_ref()
            .take(original.len() * 2)
            .collect::<Vec<_>>(),
        [original.clone(), original.clone()].concat()
    );
    let (mut source, _, _) = setup(50.0, 100.0, 0.1, 0.15, data);
    let initial: Vec<_> = source.by_ref().take(4800).collect();
    assert!(initial.iter().all(|x| *x == 0.0));
    let first: Vec<_> = source.by_ref().take(12000).collect();
    assert!((frequency(&first, 1, 0) - 440.0).abs() < 5.0);
    let gap: Vec<_> = source.by_ref().take(7200).collect();
    assert!(gap.iter().all(|x| *x == 0.0));
    let second: Vec<_> = source.by_ref().take(12000).collect();
    assert!((frequency(&second, 1, 0) - 440.0).abs() < 5.0);
}
#[test]
fn changing_rates_preserves_recording_position_and_a_silent_stereo_channel() {
    let data = wav(96000, 2, |i, c| {
        if c == 1 {
            0.0
        } else {
            tone(i, if i < 48000 { 440.0 } else { 660.0 })
        }
    });
    let (mut source, mut state, scene) = setup(50.0, 50.0, 0.0, 0.25, data);
    source.by_ref().take(24000 * 2).for_each(drop);
    state.items.get_mut("box").unwrap()["params"]["emitSoundSpeed"] = json!(100);
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    let changed: Vec<_> = source.by_ref().take(21000 * 2).collect();
    assert!(
        (frequency(&changed[16000 * 2..21000 * 2], 2, 0) - 1320.0).abs() < 12.0,
        "speed update restarted the recording"
    );
    assert!(
        changed
            .as_chunks::<2>()
            .0
            .iter()
            .all(|frame| frame[1].abs() < 1e-6)
    );
    state.items.get_mut("box").unwrap()["params"]["emitSoundSpeed"] = json!(50);
    state.items.get_mut("box").unwrap()["params"]["emitSoundTempo"] = json!(100);
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    let pitch_locked: Vec<_> = source.by_ref().take(12000 * 2).collect();
    // A live preserve-pitch change keeps the current media playhead, with a short DSP transition.
    assert!(pitch_locked.iter().all(|sample| sample.is_finite()));
    assert!(
        (frequency(&pitch_locked[6000 * 2..11000 * 2], 2, 0) - 660.0).abs() < 12.0,
        "live tempo did not restore pitch preservation"
    );
}
#[test]
fn retained_timeline_integrates_rate_changes_and_keeps_pauses_unscaled() {
    let now = Instant::now();
    let mut timeline = Timeline::new(
        now,
        EmitRates::default(),
        Duration::from_secs(1),
        Duration::from_secs(1),
    );
    timeline.set_length(4.0);
    let (media, wait, gap) = timeline.position(now + Duration::from_millis(500));
    assert_eq!(media, 0.0);
    assert_eq!(wait, 0.5);
    assert!(!gap);
    timeline.update(
        now + Duration::from_secs(2),
        EmitRates {
            rate: 2.0,
            preserve_pitch: true,
        },
        Duration::from_secs(1),
    );
    let (media, wait, _) = timeline.position(now + Duration::from_secs(3));
    assert_eq!((media, wait), (3.0, 0.0));
    let (media, wait, gap) = timeline.position(now + Duration::from_secs(4));
    assert_eq!((media, wait, gap), (0.0, 0.5, true));
    timeline.update(
        now + Duration::from_secs(4),
        EmitRates {
            rate: 0.5,
            preserve_pitch: true,
        },
        Duration::ZERO,
    );
    assert_eq!(timeline.position(now + Duration::from_secs(5)).0, 0.5);
}

#[test]
fn item_use_cues_keep_original_duration_and_pitch_with_fast_emit_settings() {
    let data = wav(48000, 2, |i, _| tone(i, 440.0));
    let (_, state, scene) = setup(100.0, 100.0, 0.0, 0.0, data.clone());
    let cue=crate::world_audio::WorldAudioRuntime::default().handle_packet(&state,&json!({"type":"item_use_sound","itemId":"box","sound":"/sounds/test.wav","x":0,"y":0,"z":0,"acousticZoneId":"floor:0","range":15})).pop().unwrap();
    let clip = decoder(SoundData::Cached(data.into())).unwrap();
    let output: Vec<_> = crate::audio_render::StandardSource::new(
        clip, scene, cue.source, cue.range, cue.gain, cue.layer,
    )
    .collect();
    assert_eq!(output.len(), 48000 * 2);
    assert!((frequency(&output, 2, 0) - 440.0).abs() < 5.0);
}
