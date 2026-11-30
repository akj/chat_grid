//! Capture on the selected Windows default device only during an explicitly unmuted session.
use livekit::{
    options::TrackPublishOptions,
    prelude::*,
    webrtc::{
        audio_frame::AudioFrame,
        audio_source::{AudioSourceOptions, RtcAudioSource, native::NativeAudioSource},
    },
};
use rodio::cpal::{
    self,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::borrow::Cow;
use tokio::{sync::mpsc, task::JoinHandle};

pub(super) struct Microphone {
    _stream: cpal::Stream,
    sender: JoinHandle<()>,
    pub sid: TrackSid,
}

impl Drop for Microphone {
    fn drop(&mut self) {
        self.sender.abort();
    }
}

// Downmix each interleaved frame once, retaining the input device's actual sample rate.
fn packet<T: cpal::Sample>(samples: &[T], channels: usize) -> Vec<i16>
where
    f32: cpal::FromSample<T>,
{
    samples
        .chunks_exact(channels)
        .map(|s| {
            let sum: f32 = s.iter().map(|v| v.to_sample::<f32>()).sum();
            ((sum / channels as f32).clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16
        })
        .collect()
}

fn stream<T: cpal::SizedSample>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    tx: mpsc::Sender<Vec<i16>>,
    errors: std::sync::mpsc::Sender<String>,
) -> Result<cpal::Stream, String>
where
    f32: cpal::FromSample<T>,
{
    let channels = usize::from(config.channels);
    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                let _ = tx.try_send(packet(data, channels));
            },
            move |_| {
                let _ = errors.send("Microphone device interrupted.".into());
            },
            None,
        )
        .map_err(|e| e.to_string())
}

impl Microphone {
    pub async fn start(
        room: &Room,
        errors: std::sync::mpsc::Sender<String>,
        permission: tokio::sync::watch::Receiver<bool>,
    ) -> Result<Self, String> {
        let device = cpal::default_host()
            .default_input_device()
            .ok_or("No microphone is available.")?;
        let config = device.default_input_config().map_err(|e| e.to_string())?;
        let rate = config.sample_rate();
        let (tx, mut rx) = mpsc::channel(8);
        let stream = match config.sample_format() {
            cpal::SampleFormat::F32 => stream::<f32>(&device, config.into(), tx, errors.clone()),
            cpal::SampleFormat::I16 => stream::<i16>(&device, config.into(), tx, errors.clone()),
            cpal::SampleFormat::I32 => stream::<i32>(&device, config.into(), tx, errors.clone()),
            cpal::SampleFormat::U16 => stream::<u16>(&device, config.into(), tx, errors.clone()),
            format => Err(format!("Unsupported microphone format: {format}")),
        }?;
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
        if let Err(e) = stream.play() {
            let _ = room
                .local_participant()
                .unpublish_track(&publication.sid())
                .await;
            return Err(e.to_string());
        }
        let sender = tokio::spawn(async move {
            while let Some(samples) = rx.recv().await {
                if permission.has_changed().is_err() || !*permission.borrow() {
                    break;
                }
                let frame = AudioFrame {
                    samples_per_channel: samples.len() as u32,
                    data: Cow::Owned(samples),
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
            _stream: stream,
            sender,
            sid: publication.sid(),
        })
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn stereo_capture_is_downmixed_per_frame() {
        assert_eq!(super::packet(&[1f32, -1.0, 0.5, 0.5], 2), [0, 16384]);
    }
}
