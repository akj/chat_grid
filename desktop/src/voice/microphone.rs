//! Capture on the selected Windows default device only during an explicitly unmuted session.
use crate::input_audio::{Capture, InputAudio, InputEvent};
use livekit::{
    options::TrackPublishOptions,
    prelude::*,
    webrtc::{
        audio_frame::AudioFrame,
        audio_source::{AudioSourceOptions, RtcAudioSource, native::NativeAudioSource},
    },
};
use std::{borrow::Cow, sync::Arc};
use tokio::{sync::broadcast::error::RecvError, task::JoinHandle};

pub(super) struct Microphone {
    capture: Arc<Capture>,
    sender: JoinHandle<()>,
    pub sid: TrackSid,
}

impl Drop for Microphone {
    fn drop(&mut self) {
        self.sender.abort();
    }
}

impl Microphone {
    pub fn device_lost(&self) -> bool {
        self.capture.lost()
    }

    pub async fn start(
        room: &Room,
        input: InputAudio,
        errors: std::sync::mpsc::Sender<String>,
        permission: tokio::sync::watch::Receiver<bool>,
    ) -> Result<Self, String> {
        let capture = input.capture()?;
        let rate = capture.rate;
        let source = NativeAudioSource::new(AudioSourceOptions::default(), rate, 1, 100);
        let track = LocalAudioTrack::create_audio_track(
            "microphone",
            RtcAudioSource::Native(source.clone()),
        );
        let publication = room
            .local_participant()
            .publish_track(
                LocalTrack::Audio(track),
                TrackPublishOptions {
                    source: TrackSource::Microphone,
                    ..Default::default()
                },
            )
            .await
            .map_err(|_| "Could not publish the microphone.")?;
        // Subscribe after publishing so calibration or monitor samples from before
        // the unmute cannot enter the outgoing track.
        let mut rx = match input.processed(&capture) {
            Ok(receiver) => receiver,
            Err(error) => {
                let _ = room
                    .local_participant()
                    .unpublish_track(&publication.sid())
                    .await;
                return Err(error);
            }
        };
        let sender = tokio::spawn(async move {
            loop {
                let raw = match rx.recv().await {
                    Ok(InputEvent::Samples(samples)) => samples,
                    Err(RecvError::Lagged(_)) => continue,
                    Ok(InputEvent::DeviceLost) | Err(RecvError::Closed) => break,
                };
                if permission.has_changed().is_err() || !*permission.borrow() {
                    break;
                }
                let frame = AudioFrame {
                    samples_per_channel: raw.len() as u32,
                    data: Cow::Borrowed(&raw),
                    sample_rate: rate,
                    num_channels: 1,
                };
                if source.capture_frame(&frame).await.is_err() {
                    let _ = errors.send("Microphone transmission interrupted.".into());
                    break;
                }
            }
        });
        Ok(Self {
            capture,
            sender,
            sid: publication.sid(),
        })
    }
}
