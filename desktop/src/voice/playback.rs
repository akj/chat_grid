use chatgrid::{
    audio_render::StandardSource,
    world_audio::{HEARING_RADIUS, SharedAudioScene},
};
use futures_util::StreamExt;
use livekit::{prelude::RemoteAudioTrack, webrtc::audio_stream::native::NativeAudioStream};
use rodio::{Source, mixer::Mixer};
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::mpsc,
    time::Duration,
};

const RATE: u32 = 48_000;

/// Short bounded bridge from WebRTC's playout clock to the application's audio device.
struct Pcm {
    frames: mpsc::Receiver<Vec<i16>>,
    current: std::vec::IntoIter<i16>,
    right: Option<f32>,
}

impl Iterator for Pcm {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if let Some(r) = self.right.take() {
            return Some(r);
        }
        let sample = if let Some(sample) = self.current.next() {
            sample
        } else {
            match self.frames.try_recv() {
                Ok(frame) => {
                    self.current = frame.into_iter();
                    self.current.next().unwrap_or(0)
                }
                Err(mpsc::TryRecvError::Empty) => 0,
                Err(mpsc::TryRecvError::Disconnected) => return None,
            }
        };
        let sample = f32::from(sample) / 32768.0;
        self.right = Some(sample);
        Some(sample)
    }
}
impl Source for Pcm {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> NonZeroU16 {
        NonZeroU16::new(2).unwrap()
    }
    fn sample_rate(&self) -> NonZeroU32 {
        NonZeroU32::new(RATE).unwrap()
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

pub async fn receive(track: RemoteAudioTrack, id: String, mixer: Mixer, scene: SharedAudioScene) {
    let (tx, frames) = mpsc::sync_channel(6);
    let source = Pcm {
        frames,
        current: Vec::new().into_iter(),
        right: None,
    };
    mixer.add(StandardSource::for_user(
        source,
        scene,
        id,
        HEARING_RADIUS,
        1.0,
    ));
    let mut stream = NativeAudioStream::new(track.rtc_track(), RATE as i32, 1);
    while let Some(frame) = stream.next().await {
        if let Err(mpsc::TrySendError::Disconnected(_)) = tx.try_send(frame.data.into_owned()) {
            break;
        }
    }
}
