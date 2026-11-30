use super::*;
use chatgrid::{
    session::SessionState,
    world_audio::{AudioScene, AudioSettings},
};
use livekit::webrtc::{
    audio_frame::AudioFrame,
    audio_source::{AudioSourceOptions, RtcAudioSource, native::NativeAudioSource},
};
use serde_json::json;
use std::sync::{Arc, RwLock};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires scripts/test_voice.py and a local LiveKit server"]
async fn real_room_positions_and_filters_remote_pcm() {
    let url = std::env::var("CHATGRID_TEST_VOICE_URL").unwrap();
    let sender_token = std::env::var("CHATGRID_TEST_VOICE_SENDER").unwrap();
    let receiver_token = std::env::var("CHATGRID_TEST_VOICE_RECEIVER").unwrap();
    let (sender, _events) = Room::connect(&url, &sender_token, RoomOptions::default())
        .await
        .unwrap();
    let source = NativeAudioSource::new(AudioSourceOptions::default(), 48000, 1, 50);
    let track = LocalAudioTrack::create_audio_track("tone", RtcAudioSource::Native(source.clone()));
    sender
        .local_participant()
        .publish_track(
            LocalTrack::Audio(track),
            TrackPublishOptions {
                source: TrackSource::Microphone,
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let tone = tokio::spawn(async move {
        let mut phase = 0usize;
        let mut tick = tokio::time::interval(Duration::from_millis(10));
        loop {
            tick.tick().await;
            let mut frame = AudioFrame::new(48000, 1, 480);
            for sample in frame.data.to_mut() {
                *sample = (9000.0 * (phase as f64 * std::f64::consts::TAU / 100.0).sin()) as i16;
                phase = (phase + 1) % 100;
            }
            source.capture_frame(&frame).await.unwrap();
        }
    });
    let (mixer, mut pcm) = rodio::mixer::mixer(2.try_into().unwrap(), 48000.try_into().unwrap());
    let scene = Arc::new(RwLock::new(AudioScene::default()));
    let mut state = SessionState::default();
    state.apply(&json!({"type":"welcome","player":{"id":"listener","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"},
        "users":[{"id":"speaker","x":8,"y":0,"z":0,"acousticZoneId":"floor:0"}]})).unwrap();
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    let voice = Voice::connect(&url, &receiver_token, mixer, scene.clone()).unwrap();
    assert!(
        hear_side(&mut pcm, true).await,
        "Expected right-positioned voice; {:?}",
        voice.messages().collect::<Vec<_>>()
    );
    scene
        .write()
        .unwrap()
        .set_voice_gains([("speaker".to_owned(), 0.0)].into());
    expect_silence(&mut pcm, "Personally muted voice").await;
    scene.write().unwrap().set_voice_gains(Default::default());
    assert!(
        hear_side(&mut pcm, true).await,
        "Unmuting should restore the speaker"
    );
    state.users.get_mut("speaker").unwrap()["z"] = json!(50);
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    expect_silence(&mut pcm, "Out-of-range voice").await;
    state.users.get_mut("speaker").unwrap()["z"] = json!(0);
    state.users.get_mut("speaker").unwrap()["x"] = json!(-8);
    scene
        .write()
        .unwrap()
        .update(&state, AudioSettings::default());
    assert!(
        hear_side(&mut pcm, false).await,
        "Returning voice should resubscribe on the left"
    );
    drop(voice);
    tone.abort();
    sender.close().await.unwrap();
}

async fn hear_side(pcm: &mut impl Iterator<Item = f32>, right: bool) -> bool {
    for _ in 0..1000 {
        tokio::time::sleep(Duration::from_millis(10)).await;
        let (l, r) = energy(pcm);
        let (near, far) = if right { (r, l) } else { (l, r) };
        if near > 0.2 && near > 1.5 * far {
            return true;
        }
    }
    false
}

async fn expect_silence(pcm: &mut impl Iterator<Item = f32>, context: &str) {
    for _ in 0..60 {
        tokio::time::sleep(Duration::from_millis(10)).await;
        energy(pcm);
    }
    let (l, r) = energy(pcm);
    assert!(l + r < 0.01, "{context} still audible: {l} {r}");
}

fn energy(pcm: &mut impl Iterator<Item = f32>) -> (f32, f32) {
    let mut energy = (0.0, 0.0);
    for _ in 0..480 {
        energy.0 += pcm.next().unwrap_or_default().abs();
        energy.1 += pcm.next().unwrap_or_default().abs();
    }
    energy
}
#[test]
fn revoking_voice_send_closes_the_existing_capture_gate() {
    let (tx, rx) = tokio::sync::watch::channel(false);
    let (_events, incoming) = std::sync::mpsc::channel();
    let voice = super::Voice {
        microphone: std::sync::Arc::new(tx),
        events: incoming,
    };
    let mut state = chatgrid::session::SessionState::default();
    state
        .apply(&serde_json::json!({"type":"auth_result","ok":true,"permissions":["voice.send"]}))
        .unwrap();
    assert!(state.permitted("voice.send"));
    voice.toggle_microphone();
    assert!(*rx.borrow());
    state
        .apply(&serde_json::json!({"type":"auth_permissions","permissions":["item.use"]}))
        .unwrap();
    assert!(!state.permitted("voice.send"));
    voice.mute();
    assert!(!*rx.borrow());
}
