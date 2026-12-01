use chatgrid::{audio_render::StandardSource, pcm::PcmSource, world_audio::SharedAudioScene};
use futures_util::StreamExt;
use livekit::{prelude::RemoteAudioTrack, webrtc::audio_stream::native::NativeAudioStream};
use rodio::mixer::Mixer;
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::mpsc,
};

const RATE: u32 = 48_000;

pub async fn receive(track: RemoteAudioTrack, id: String, mixer: Mixer, scene: SharedAudioScene) {
    let (tx, source) = PcmSource::bounded(
        NonZeroU16::new(2).unwrap(),
        NonZeroU32::new(RATE).unwrap(),
        6,
    );
    let Ok(range) = scene.read().map(|scene| scene.hearing_radius()) else {
        return;
    };
    mixer.add(StandardSource::for_user(source, scene, id, range, 1.0));
    let mut stream = NativeAudioStream::new(track.rtc_track(), RATE as i32, 1);
    while let Some(frame) = stream.next().await {
        if let Err(mpsc::TrySendError::Disconnected(_)) = tx.try_send(
            frame
                .data
                .iter()
                .flat_map(|sample| [f32::from(*sample) / 32768.0; 2])
                .collect(),
        ) {
            break;
        }
    }
}
