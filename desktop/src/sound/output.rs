//! Keep one application mixer while physical output devices are replaced.
use crate::audio_devices::{self, Flow};
use rodio::{
    DeviceSinkBuilder, MixerDeviceSink, Source,
    mixer::{Mixer, MixerSource},
};
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

pub(super) struct Output {
    pub mixer: Mixer,
    source: Arc<Mutex<MixerSource>>,
    sink: Option<MixerDeviceSink>,
    preferred: Option<String>,
    effective_id: String,
    lost: Arc<AtomicBool>,
    mono: Arc<AtomicBool>,
    retry: Instant,
}
pub struct OutputCandidate {
    sink: MixerDeviceSink,
    preferred: Option<String>,
    effective_id: String,
    lost: Arc<AtomicBool>,
    pub fallback: bool,
}
impl OutputCandidate {
    pub fn prepare(preferred: Option<&str>) -> Result<Self, String> {
        match Self::open(preferred) {
            Ok(candidate) => Ok(candidate),
            Err(_) if preferred.is_some() => {
                let mut candidate = Self::open(None)?;
                candidate.preferred = preferred.map(str::to_owned);
                candidate.fallback = true;
                Ok(candidate)
            }
            Err(error) => Err(error),
        }
    }
    fn open(preferred: Option<&str>) -> Result<Self, String> {
        let (device, fallback) = audio_devices::resolve(Flow::Output, preferred)?;
        use rodio::cpal::traits::DeviceTrait;
        let effective_id = device.id().map_err(|error| error.to_string())?.to_string();
        let lost = Arc::new(AtomicBool::new(false));
        let errors = lost.clone();
        let mut sink = DeviceSinkBuilder::from_device(device)
            .map_err(|error| error.to_string())?
            .with_error_callback(move |error| {
                if audio_devices::stream_needs_reopen(error.kind()) {
                    errors.store(true, Ordering::Release);
                }
            })
            .open_sink_or_fallback()
            .map_err(|error| error.to_string())?;
        sink.log_on_drop(false);
        Ok(Self {
            sink,
            preferred: preferred.map(str::to_owned),
            effective_id,
            lost,
            fallback,
        })
    }
}
impl Output {
    pub fn new(preferred: Option<&str>) -> Result<Self, String> {
        Ok(Self::from_candidate(OutputCandidate::prepare(preferred)?))
    }
    pub fn from_candidate(candidate: OutputCandidate) -> Self {
        let (mixer, source) =
            rodio::mixer::mixer(NonZeroU16::new(2).unwrap(), NonZeroU32::new(48000).unwrap());
        let mut output = Self {
            mixer,
            source: Arc::new(Mutex::new(source)),
            sink: None,
            preferred: None,
            effective_id: String::new(),
            lost: Default::default(),
            mono: Default::default(),
            retry: Instant::now(),
        };
        output.apply(candidate);
        output
    }
    pub fn apply(&mut self, candidate: OutputCandidate) {
        // Stop the old callback before the replacement consumes the shared source.
        self.sink.take();
        candidate.sink.mixer().add(SharedOutput {
            source: self.source.clone(),
            mono: self.mono.clone(),
            right: None,
        });
        self.preferred = candidate.preferred;
        self.effective_id = candidate.effective_id;
        self.lost = candidate.lost;
        self.sink = Some(candidate.sink);
    }
    pub fn set_mono(&self, mono: bool) {
        self.mono.store(mono, Ordering::Release);
    }
    pub fn matches(&self, preferred: Option<&str>) -> bool {
        self.preferred.as_deref() == preferred && preferred.is_none_or(|id| id == self.effective_id)
    }
    pub fn recover(&mut self) {
        let now = Instant::now();
        if !self.lost.load(Ordering::Acquire) || now < self.retry {
            return;
        }
        self.retry = now + Duration::from_secs(2);
        if let Ok(candidate) = OutputCandidate::prepare(self.preferred.as_deref()) {
            self.apply(candidate);
        }
    }
}

// Pull complete stereo frames so swapping a physical sink mid-frame cannot exchange ears.
struct SharedOutput {
    source: Arc<Mutex<MixerSource>>,
    mono: Arc<AtomicBool>,
    right: Option<f32>,
}
impl Iterator for SharedOutput {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if let Some(right) = self.right.take() {
            return Some(right);
        }
        let mut source = self.source.lock().ok()?;
        let left = source.next().unwrap_or(0.0);
        let right = source.next().unwrap_or(0.0);
        if self.mono.load(Ordering::Acquire) {
            let sample = (left + right) / 2.0;
            self.right = Some(sample);
            Some(sample)
        } else {
            self.right = Some(right);
            Some(left)
        }
    }
}
impl Source for SharedOutput {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> NonZeroU16 {
        NonZeroU16::new(2).unwrap()
    }
    fn sample_rate(&self) -> NonZeroU32 {
        NonZeroU32::new(48000).unwrap()
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn physical_sink_replacement_keeps_the_mixer_and_stereo_frame_boundary() {
        let (mixer, source) =
            rodio::mixer::mixer(NonZeroU16::new(2).unwrap(), NonZeroU32::new(48000).unwrap());
        let source = Arc::new(Mutex::new(source));
        let mut old = SharedOutput {
            source: source.clone(),
            mono: Default::default(),
            right: None,
        };
        assert_eq!(old.next(), Some(0.0));
        assert_eq!(old.next(), Some(0.0));
        mixer.add(rodio::buffer::SamplesBuffer::new(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(48000).unwrap(),
            vec![0.1, 0.2, 0.3, 0.4],
        ));
        assert_eq!(old.next(), Some(0.1));
        drop(old);
        let mut replacement = SharedOutput {
            source,
            mono: Default::default(),
            right: None,
        };
        assert_eq!(replacement.next(), Some(0.3));
        assert_eq!(replacement.next(), Some(0.4));
        assert_eq!(replacement.next(), Some(0.0));
        // Existing voice/media handles continue to add sources to this same mixer.
        mixer.add(rodio::buffer::SamplesBuffer::new(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(48000).unwrap(),
            vec![0.5, 0.6],
        ));
        assert_eq!(replacement.next(), Some(0.0));
        assert_eq!(replacement.next(), Some(0.5));
        assert_eq!(replacement.next(), Some(0.6));
    }
    #[test]
    #[ignore = "requires available Windows playback devices"]
    fn real_output_selection_and_unavailable_identity_fallback() {
        let choices = audio_devices::choices(Flow::Output, None);
        eprintln!("Playback devices: {:?}", choices);
        let selected = choices
            .iter()
            .find_map(|choice| choice.id.as_deref())
            .expect("test output required");
        let mut output = Output::new(None).unwrap();
        let source = output.source.clone();
        output.apply(OutputCandidate::prepare(Some(selected)).unwrap());
        assert!(output.matches(Some(selected)));
        assert!(Arc::ptr_eq(&source, &output.source));
        let unavailable = OutputCandidate::prepare(Some("missing-device-for-test")).unwrap();
        assert!(unavailable.fallback);
        output.apply(unavailable);
        assert!(Arc::ptr_eq(&source, &output.source));
        assert!(!output.matches(Some("missing-device-for-test")));
    }
    #[test]
    fn mono_folds_the_complete_application_mix_and_survives_a_sink_swap() {
        let (mixer, source) =
            rodio::mixer::mixer(NonZeroU16::new(2).unwrap(), NonZeroU32::new(48000).unwrap());
        let source = Arc::new(Mutex::new(source));
        let mono = Arc::new(AtomicBool::new(true));
        mixer.add(rodio::buffer::SamplesBuffer::new(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(48000).unwrap(),
            vec![0.25, 0.75, 0.2, 0.6],
        ));
        let mut old = SharedOutput {
            source: source.clone(),
            mono: mono.clone(),
            right: None,
        };
        assert_eq!(old.next(), Some(0.5));
        assert_eq!(old.next(), Some(0.5));
        drop(old);
        let mut replacement = SharedOutput {
            source,
            mono,
            right: None,
        };
        assert_eq!(replacement.next(), Some(0.4));
        assert_eq!(replacement.next(), Some(0.4));
    }
}
