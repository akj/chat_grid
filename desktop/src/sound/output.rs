//! Keep one application mixer while physical output devices are replaced.
mod drain;
use crate::audio_devices::{self, Flow};
use drain::NullDrain;
use rodio::{
    DeviceSinkBuilder, MixerDeviceSink, Source,
    mixer::{Mixer, MixerSource},
};
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

pub(super) const CHANNELS: NonZeroU16 = NonZeroU16::new(2).unwrap();
pub(super) const SAMPLE_RATE: NonZeroU32 = NonZeroU32::new(48_000).unwrap();

pub(super) struct Output {
    pub mixer: Mixer,
    source: Arc<Mutex<MixerSource>>,
    sink: Option<MixerDeviceSink>,
    preferred: Option<String>,
    effective_id: String,
    lost: Arc<AtomicBool>,
    mono: Arc<AtomicBool>,
    retry: Instant,
    drain: Option<NullDrain>,
    consumers: Arc<AtomicUsize>,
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
    pub fn silent() -> Result<Self, String> {
        let mut output = Self::detached();
        output.drain = Some(NullDrain::start(output.shared_source())?);
        // This drain is the selected output. Device recovery has nothing to reopen.
        output.lost.store(false, Ordering::Release);
        Ok(output)
    }
    pub fn from_candidate(candidate: OutputCandidate) -> Self {
        let mut output = Self::detached();
        output.apply(candidate);
        output
    }
    fn detached() -> Self {
        let (mixer, source) = rodio::mixer::mixer(CHANNELS, SAMPLE_RATE);
        Self {
            mixer,
            source: Arc::new(Mutex::new(source)),
            sink: None,
            preferred: None,
            effective_id: String::new(),
            lost: Arc::new(AtomicBool::new(true)),
            mono: Default::default(),
            retry: Instant::now(),
            drain: None,
            consumers: Default::default(),
        }
    }
    pub fn apply(&mut self, candidate: OutputCandidate) {
        // Stop the old callback before the replacement consumes the shared source.
        drop(self.sink.take());
        drop(self.drain.take());
        candidate.sink.mixer().add(self.shared_source());
        self.preferred = candidate.preferred;
        self.effective_id = candidate.effective_id;
        self.lost = candidate.lost;
        self.sink = Some(candidate.sink);
    }
    fn shared_source(&self) -> SharedOutput {
        SharedOutput::new(
            self.source.clone(),
            self.mono.clone(),
            self.consumers.clone(),
        )
    }
    pub fn available(&self) -> bool {
        !self.lost.load(Ordering::Acquire)
    }
    pub fn set_mono(&self, mono: bool) {
        self.mono.store(mono, Ordering::Release);
    }
    pub fn matches(&self, preferred: Option<&str>) -> bool {
        // A deliberate silent sink stays selected across Settings changes.
        (self.drain.is_some() && self.available())
            || (self.preferred.as_deref() == preferred
                && preferred.is_none_or(|id| id == self.effective_id))
    }
    pub fn recover(&mut self) {
        let now = Instant::now();
        if !self.lost.load(Ordering::Acquire) {
            return;
        }
        if self.drain.is_none() {
            // WASAPI Stream::drop joins its callback thread before a new consumer starts.
            drop(self.sink.take());
            self.drain = NullDrain::start(self.shared_source()).ok();
        }
        if now < self.retry {
            return;
        }
        self.retry = now + Duration::from_secs(2);
        if let Ok(candidate) = OutputCandidate::prepare(self.preferred.as_deref()) {
            self.apply(candidate);
        }
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        drop(self.sink.take());
        drop(self.drain.take());
    }
}

// Pull complete stereo frames so swapping a physical sink mid-frame cannot exchange ears.
struct SharedOutput {
    source: Arc<Mutex<MixerSource>>,
    mono: Arc<AtomicBool>,
    right: Option<f32>,
    consumers: Arc<AtomicUsize>,
}
impl SharedOutput {
    fn new(
        source: Arc<Mutex<MixerSource>>,
        mono: Arc<AtomicBool>,
        consumers: Arc<AtomicUsize>,
    ) -> Self {
        let previous = consumers.fetch_add(1, Ordering::AcqRel);
        #[cfg(test)]
        assert_eq!(previous, 0, "output mixer must have one consumer");
        #[cfg(not(test))]
        debug_assert_eq!(previous, 0, "output mixer must have one consumer");
        Self {
            source,
            mono,
            right: None,
            consumers,
        }
    }
}
impl Drop for SharedOutput {
    fn drop(&mut self) {
        self.consumers.fetch_sub(1, Ordering::AcqRel);
    }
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
        let (mixer, source) = rodio::mixer::mixer(CHANNELS, SAMPLE_RATE);
        let source = Arc::new(Mutex::new(source));
        let mut old = SharedOutput::new(source.clone(), Default::default(), Default::default());
        assert_eq!(old.next(), Some(0.0));
        assert_eq!(old.next(), Some(0.0));
        mixer.add(rodio::buffer::SamplesBuffer::new(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(48000).unwrap(),
            vec![0.1, 0.2, 0.3, 0.4],
        ));
        assert_eq!(old.next(), Some(0.1));
        drop(old);
        let mut replacement = SharedOutput::new(source, Default::default(), Default::default());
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
        // Simulate the backend loss notification without changing OS device settings.
        output.lost.store(true, Ordering::Release);
        output.retry = Instant::now() + Duration::from_secs(60);
        output.recover();
        assert!(output.drain.is_some());
        assert_eq!(output.consumers.load(Ordering::Acquire), 1);
        output.apply(OutputCandidate::prepare(Some(selected)).unwrap());
        assert!(output.drain.is_none());
        assert_eq!(output.consumers.load(Ordering::Acquire), 1);
        assert!(Arc::ptr_eq(&source, &output.source));
    }
    #[test]
    fn mono_folds_the_complete_application_mix_and_survives_a_sink_swap() {
        let (mixer, source) = rodio::mixer::mixer(CHANNELS, SAMPLE_RATE);
        let source = Arc::new(Mutex::new(source));
        let mono = Arc::new(AtomicBool::new(true));
        mixer.add(rodio::buffer::SamplesBuffer::new(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(48000).unwrap(),
            vec![0.25, 0.75, 0.2, 0.6],
        ));
        let mut old = SharedOutput::new(source.clone(), mono.clone(), Default::default());
        assert_eq!(old.next(), Some(0.5));
        assert_eq!(old.next(), Some(0.5));
        drop(old);
        let mut replacement = SharedOutput::new(source, mono, Default::default());
        assert_eq!(replacement.next(), Some(0.4));
        assert_eq!(replacement.next(), Some(0.4));
    }
    #[test]
    fn null_output_drains_old_cues_then_hands_back_one_consumer_without_replay() {
        struct Finished {
            samples: std::vec::IntoIter<f32>,
            done: std::sync::mpsc::SyncSender<()>,
        }
        impl Iterator for Finished {
            type Item = f32;
            fn next(&mut self) -> Option<f32> {
                self.samples.next()
            }
        }
        impl Drop for Finished {
            fn drop(&mut self) {
                let _ = self.done.try_send(());
            }
        }
        impl Source for Finished {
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
        let output = Output::detached();
        let (done, finished) = std::sync::mpsc::sync_channel(1);
        output.mixer.add(Finished {
            samples: vec![0.75; 960].into_iter(),
            done,
        });
        let drain = NullDrain::start(output.shared_source()).unwrap();
        assert_eq!(output.consumers.load(Ordering::Acquire), 1);
        finished.recv_timeout(Duration::from_secs(2)).unwrap();
        drop(drain);
        assert_eq!(output.consumers.load(Ordering::Acquire), 0);
        let mut recovered = output.shared_source();
        assert_eq!(output.consumers.load(Ordering::Acquire), 1);
        assert_eq!(recovered.next(), Some(0.0));
        assert_eq!(recovered.next(), Some(0.0));
        output.mixer.add(rodio::buffer::SamplesBuffer::new(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(48000).unwrap(),
            vec![0.1, 0.2],
        ));
        assert_eq!(recovered.next(), Some(0.1));
        assert_eq!(recovered.next(), Some(0.2));
        drop(recovered);
        assert_eq!(output.consumers.load(Ordering::Acquire), 0);
    }
    #[test]
    fn silent_output_accepts_device_changes_without_reopening_hardware() {
        let mut output = Output::silent().unwrap();
        assert!(output.available());
        assert!(output.matches(None));
        assert!(output.matches(Some("another device")));
        output.recover();
        assert!(output.sink.is_none());
        let consumers = output.consumers.clone();
        assert_eq!(consumers.load(Ordering::Acquire), 1);
        drop(output);
        assert_eq!(consumers.load(Ordering::Acquire), 0);
    }

    #[test]
    fn shutdown_joins_the_null_consumer_even_if_the_device_never_recovers() {
        let mut output = Output::detached();
        let consumers = output.consumers.clone();
        output.drain = Some(NullDrain::start(output.shared_source()).unwrap());
        assert_eq!(consumers.load(Ordering::Acquire), 1);
        drop(output);
        assert_eq!(consumers.load(Ordering::Acquire), 0);
    }
}
