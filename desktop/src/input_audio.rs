//! One capture device shared by transmission, monitoring and microphone calibration.
mod monitor;
pub use monitor::Monitor;
use rodio::cpal::{
    self,
    traits::{DeviceTrait, StreamTrait},
};
use std::sync::{
    Arc, Mutex, Weak,
    atomic::{AtomicBool, AtomicU32, Ordering},
};
use tokio::sync::broadcast;

#[derive(Clone)]
pub struct InputAudio {
    device: Arc<Mutex<InputState>>,
    gain: Arc<AtomicU32>,
    effect: tokio::sync::watch::Sender<chatgrid::effects::Effect>,
}

#[derive(Default)]
struct InputState {
    capture: Weak<Capture>,
    preferred: Option<String>,
    revision: u64,
}
pub struct InputCandidate {
    preferred: Option<String>,
    capture: Option<Arc<Capture>>,
    revision: u64,
    pub changed: bool,
    pub fallback: bool,
}

#[derive(Clone)]
pub enum InputEvent {
    Samples(Arc<[i16]>),
    DeviceLost,
}

pub struct Capture {
    _stream: Option<cpal::Stream>,
    lost: Arc<AtomicBool>,
    pub rate: u32,
    device_id: String,
    frames: broadcast::Sender<InputEvent>,
}

impl InputAudio {
    pub fn new(gain: f32) -> Self {
        Self {
            device: Default::default(),
            gain: Arc::new(AtomicU32::new(gain.clamp(0.5, 4.0).to_bits())),
            effect: tokio::sync::watch::channel(Default::default()).0,
        }
    }

    pub fn gain(&self) -> f32 {
        f32::from_bits(self.gain.load(Ordering::Relaxed))
    }

    pub fn set_gain(&self, gain: f32) {
        self.gain
            .store(gain.clamp(0.5, 4.0).to_bits(), Ordering::Relaxed);
    }

    pub fn effect(&self) -> chatgrid::effects::Effect {
        *self.effect.borrow()
    }

    pub fn set_effect(&self, effect: chatgrid::effects::Effect) {
        self.effect.send_replace(effect);
    }

    /// Subscribe at the instant this consumer starts. Calibration independently reads raw PCM.
    pub fn processed(&self, capture: &Capture) -> Result<broadcast::Receiver<InputEvent>, String> {
        use chatgrid::effects::{EffectId, Processor};
        let mut raw = capture.subscribe();
        let (output, receiver) = broadcast::channel(16);
        let settings = self.clone();
        let rate = capture.rate;
        std::thread::Builder::new()
            .name("chatgrid-mic-effect".into())
            .spawn(move || {
                let mut current = Default::default();
                let mut processor: Option<Processor> = None;
                while output.receiver_count() > 0 {
                    let samples = match raw.blocking_recv() {
                        Ok(InputEvent::Samples(samples)) => samples,
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Ok(InputEvent::DeviceLost) | Err(broadcast::error::RecvError::Closed) => {
                            break;
                        }
                    };
                    let effect = settings.effect();
                    if current != effect {
                        processor = if effect.id == EffectId::Off {
                            None
                        } else {
                            Processor::new(effect, rate, 0).ok()
                        };
                        current = effect;
                    }
                    let gain = settings.gain();
                    let frame = if let Some(processor) = &mut processor {
                        let mut float: Vec<_> = samples
                            .iter()
                            .map(|&s| f32::from(s) * gain / 32768.0)
                            .collect();
                        processor.process(&mut float);
                        float
                            .into_iter()
                            .map(|s| (s * 32768.0).round() as i16)
                            .collect()
                    } else if gain == 1.0 {
                        samples
                    } else {
                        Arc::from(scale(&samples, gain))
                    };
                    if output.send(InputEvent::Samples(frame)).is_err() {
                        break;
                    }
                }
                let _ = output.send(InputEvent::DeviceLost);
            })
            .map_err(|error| error.to_string())?;
        Ok(receiver)
    }

    pub fn capture(&self) -> Result<Arc<Capture>, String> {
        let mut slot = self
            .device
            .lock()
            .map_err(|_| "Microphone is unavailable.")?;
        if let Some(capture) = slot.capture.upgrade().filter(|capture| !capture.lost()) {
            return Ok(capture);
        }
        let (device, _) = chatgrid::audio_devices::resolve(
            chatgrid::audio_devices::Flow::Input,
            slot.preferred.as_deref(),
        )?;
        let capture = open_capture(&device).or_else(|error| {
            if slot.preferred.is_none() {
                return Err(error);
            }
            let (fallback, _) =
                chatgrid::audio_devices::resolve(chatgrid::audio_devices::Flow::Input, None)?;
            open_capture(&fallback)
        })?;
        slot.capture = Arc::downgrade(&capture);
        Ok(capture)
    }

    pub fn set_initial_device(&self, preferred: Option<String>) {
        if let Ok(mut state) = self.device.lock() {
            state.preferred = preferred;
        }
    }
    pub fn prepare_device(&self, preferred: Option<&str>) -> Result<InputCandidate, String> {
        let state = self
            .device
            .lock()
            .map_err(|_| "Microphone is unavailable.")?;
        let capture = state.capture.upgrade().filter(|capture| !capture.lost());
        let changed = state.preferred.as_deref() != preferred
            || capture
                .as_ref()
                .is_some_and(|capture| preferred.is_some_and(|id| id != capture.device_id));
        let revision = state.revision;
        if !changed {
            return Ok(InputCandidate {
                preferred: preferred.map(str::to_owned),
                capture: None,
                revision,
                changed: false,
                fallback: false,
            });
        }
        drop(state);
        let (device, mut fallback) =
            chatgrid::audio_devices::resolve(chatgrid::audio_devices::Flow::Input, preferred)?;
        let replacement = if capture.is_some() {
            Some(open_capture(&device).or_else(|error| {
                if preferred.is_none() {
                    return Err(error);
                }
                let (device, _) =
                    chatgrid::audio_devices::resolve(chatgrid::audio_devices::Flow::Input, None)?;
                fallback = true;
                open_capture(&device)
            })?)
        } else {
            None
        };
        Ok(InputCandidate {
            preferred: preferred.map(str::to_owned),
            capture: replacement,
            revision,
            changed: true,
            fallback,
        })
    }
    pub fn apply_device(&self, candidate: InputCandidate) -> Result<Option<Arc<Capture>>, String> {
        if !candidate.changed {
            return Ok(None);
        }
        let mut state = self
            .device
            .lock()
            .map_err(|_| "Microphone is unavailable.")?;
        if state.revision != candidate.revision {
            return Err("The microphone selection changed. Try again.".into());
        }
        let previous = state.capture.upgrade();
        state.preferred = candidate.preferred;
        state.capture = candidate
            .capture
            .as_ref()
            .map_or_else(Weak::new, Arc::downgrade);
        state.revision = state.revision.wrapping_add(1);
        drop(state);
        if let Some(previous) = previous {
            previous.interrupt();
        }
        // The caller retains this short handoff only while restarting current consumers.
        // The hub itself remains weak so muted/unmonitored capture never stays open.
        Ok(candidate.capture)
    }

    #[cfg(test)]
    pub fn simulated(rate: u32) -> (Self, Arc<Capture>, broadcast::Sender<InputEvent>) {
        let audio = Self::new(1.0);
        let (capture, frames) = audio.simulate_device(rate);
        (audio, capture, frames)
    }

    #[cfg(test)]
    pub fn simulate_device(&self, rate: u32) -> (Arc<Capture>, broadcast::Sender<InputEvent>) {
        let (frames, _) = broadcast::channel(16);
        let capture = Arc::new(Capture {
            _stream: None,
            device_id: "simulated".into(),
            lost: Default::default(),
            rate,
            frames: frames.clone(),
        });
        self.device.lock().unwrap().capture = Arc::downgrade(&capture);
        (capture, frames)
    }
}

impl Capture {
    #[cfg(test)]
    pub fn disconnect_device(&self) {
        self.interrupt();
    }

    fn interrupt(&self) {
        self.lost.store(true, Ordering::Release);
        let _ = self.frames.send(InputEvent::DeviceLost);
    }

    pub fn lost(&self) -> bool {
        self.lost.load(Ordering::Acquire)
    }
    pub fn subscribe(&self) -> broadcast::Receiver<InputEvent> {
        self.frames.subscribe()
    }
}

fn open_capture(device: &cpal::Device) -> Result<Arc<Capture>, String> {
    let config = device
        .default_input_config()
        .map_err(|error| error.to_string())?;
    let rate = config.sample_rate();
    let (frames, _) = broadcast::channel(16);
    let lost = Arc::new(AtomicBool::new(false));
    let stream = match config.sample_format() {
        cpal::SampleFormat::F32 => open::<f32>(device, config.into(), &frames, lost.clone()),
        cpal::SampleFormat::I16 => open::<i16>(device, config.into(), &frames, lost.clone()),
        cpal::SampleFormat::I32 => open::<i32>(device, config.into(), &frames, lost.clone()),
        cpal::SampleFormat::U16 => open::<u16>(device, config.into(), &frames, lost.clone()),
        format => Err(format!("Unsupported microphone format: {format}")),
    }?;
    stream.play().map_err(|error| error.to_string())?;
    Ok(Arc::new(Capture {
        _stream: Some(stream),
        lost,
        rate,
        frames,
        device_id: device.id().map_err(|error| error.to_string())?.to_string(),
    }))
}

fn open<T: cpal::SizedSample>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    frames: &broadcast::Sender<InputEvent>,
    lost: Arc<AtomicBool>,
) -> Result<cpal::Stream, String>
where
    f32: cpal::FromSample<T>,
{
    let channels = config.channels as usize;
    let samples = frames.clone();
    let errors = frames.clone();
    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                if samples.receiver_count() > 0 {
                    let _ = samples.send(InputEvent::Samples(downmix(data, channels)));
                }
            },
            move |error| {
                if chatgrid::audio_devices::stream_needs_reopen(error.kind()) {
                    lost.store(true, Ordering::Release);
                    let _ = errors.send(InputEvent::DeviceLost);
                }
            },
            None,
        )
        .map_err(|e| e.to_string())
}

fn downmix<T: cpal::Sample>(samples: &[T], channels: usize) -> Arc<[i16]>
where
    f32: cpal::FromSample<T>,
{
    samples
        .chunks_exact(channels)
        .map(|frame| {
            let sum: f32 = frame.iter().map(|v| v.to_sample::<f32>()).sum();
            ((sum / channels as f32).clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16
        })
        .collect()
}

pub fn scale(frame: &[i16], gain: f32) -> Vec<i16> {
    frame
        .iter()
        .map(|s| (f32::from(*s) * gain).round() as i16)
        .collect()
}

pub struct Calibration {
    // Dropping this sender cancels local sampling on permission change or disconnect.
    _cancel: tokio::sync::oneshot::Sender<()>,
    result: std::sync::mpsc::Receiver<Result<f32, String>>,
}

impl Calibration {
    pub fn start(input: InputAudio) -> Result<Self, String> {
        let (cancel, cancelled) = tokio::sync::oneshot::channel();
        let (result, received) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("chatgrid-calibration".into())
            .spawn(move || {
                let outcome = (|| {
                    let capture = input.capture()?;
                    let runtime = tokio::runtime::Builder::new_current_thread()
                        .enable_time()
                        .build()
                        .map_err(|e| e.to_string())?;
                    runtime.block_on(async {
                        let mut frames = capture.subscribe();
                        let mut levels = Levels::new(capture.rate);
                        let timeout = tokio::time::sleep(std::time::Duration::from_secs(5));
                        tokio::pin!(cancelled, timeout);
                        loop {
                            tokio::select! {
                                _ = &mut cancelled => return Err("Calibration cancelled.".into()),
                                _ = &mut timeout => return levels.gain(),
                                frame = frames.recv() => match frame {
                                    Ok(InputEvent::Samples(samples)) => levels.push(&samples),
                                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                                    _ => return Err("Microphone device interrupted.".into()),
                                }
                            }
                        }
                    })
                })();
                let _ = result.send(outcome);
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            _cancel: cancel,
            result: received,
        })
    }

    pub fn result(&self) -> Option<Result<f32, String>> {
        self.result.try_recv().ok()
    }
}

struct Levels {
    window: usize,
    count: usize,
    energy: f64,
    active: Vec<f64>,
}

impl Levels {
    fn new(rate: u32) -> Self {
        Self {
            window: (rate as usize / 20).max(1),
            count: 0,
            energy: 0.0,
            active: Vec::with_capacity(100),
        }
    }
    fn push(&mut self, samples: &[i16]) {
        for &sample in samples {
            self.energy += (f64::from(sample) / 32768.0).powi(2);
            self.count += 1;
            if self.count == self.window {
                let rms = (self.energy / self.count as f64).sqrt();
                if rms >= 0.003 {
                    self.active.push(rms);
                }
                self.energy = 0.0;
                self.count = 0;
            }
        }
    }
    fn gain(mut self) -> Result<f32, String> {
        if self.active.len() < 10 {
            return Err("No audio detected, please try again.".into());
        }
        self.active.sort_by(f64::total_cmp);
        let rms = self.active[self.active.len() * 9 / 10];
        Ok(((0.12 / rms * 2.0 * 20.0).round() / 20.0).clamp(0.5, 4.0) as f32)
    }
}

#[cfg(test)]
mod tests {
    use super::{InputAudio, InputCandidate, InputEvent};
    use std::sync::Arc;

    #[tokio::test]
    async fn monitor_and_uplink_receive_effected_frames_while_calibration_keeps_raw_pcm() {
        use super::{InputAudio, InputEvent};
        use chatgrid::effects::{Effect, EffectId};
        use std::{sync::Arc, time::Duration};
        let (input, capture, frames) = InputAudio::simulated(16000);
        let mut raw = capture.subscribe();
        let mut monitor = input.processed(&capture).unwrap();
        let mut uplink = input.processed(&capture).unwrap();
        input.set_gain(2.0);
        input.set_effect(Effect {
            id: EffectId::Echo,
            level: 0.0,
        });
        let mut impulse = vec![0; 2048];
        impulse[0] = 8192;
        frames
            .send(InputEvent::Samples(Arc::from(impulse)))
            .unwrap_or_else(|_| panic!("no capture subscribers"));
        for receiver in [&mut monitor, &mut uplink] {
            let InputEvent::Samples(samples) =
                tokio::time::timeout(Duration::from_secs(2), receiver.recv())
                    .await
                    .unwrap()
                    .unwrap()
            else {
                panic!("device lost")
            };
            assert_eq!(samples[0], 16384);
            assert_eq!(samples[640], 1311);
        }
        let InputEvent::Samples(samples) = raw.recv().await.unwrap() else {
            panic!("device lost")
        };
        assert_eq!(samples[0], 8192);
        assert_eq!(samples[640], 0);
    }
    #[test]
    fn calibration_uses_active_speech_and_the_web_gain_step() {
        let mut levels = super::Levels::new(48000);
        levels.push(&vec![0; 48_000]);
        levels.push(&vec![4096; 24_000]);
        assert_eq!(levels.gain().unwrap(), 1.9);
        assert!(super::Levels::new(48000).gain().is_err());
    }
    #[test]
    fn downmix_before_gain_and_saturate_both_polarities() {
        assert_eq!(&*super::downmix(&[1f32, -1.0, 0.5, 0.5], 2), &[0, 16384]);
        assert_eq!(
            super::scale(&[-20000, 20000, 500], 2.0),
            [i16::MIN, i16::MAX, 1000]
        );
    }
    #[test]
    fn cancelling_a_prepared_input_keeps_capture_gain_and_subscriptions() {
        let (input, capture, _) = InputAudio::simulated(48000);
        input.set_gain(2.0);
        let candidate = InputCandidate {
            preferred: Some("another".into()),
            capture: None,
            revision: 0,
            changed: true,
            fallback: false,
        };
        drop(candidate);
        assert!(!capture.lost());
        assert_eq!(input.gain(), 2.0);
        assert!(Arc::ptr_eq(&input.capture().unwrap(), &capture));
    }
    #[test]
    fn input_handoff_notifies_old_consumers_then_shares_the_prepared_capture() {
        let (input, old, _) = InputAudio::simulated(44100);
        let mut events = old.subscribe();
        let (temporary, replacement, _) = InputAudio::simulated(48000);
        drop(temporary);
        input
            .apply_device(InputCandidate {
                preferred: Some("replacement".into()),
                capture: Some(replacement.clone()),
                revision: 0,
                changed: true,
                fallback: false,
            })
            .unwrap();
        assert!(old.lost());
        assert!(matches!(events.try_recv(), Ok(InputEvent::DeviceLost)));
        let voice = input.capture().unwrap();
        let monitor = input.capture().unwrap();
        assert!(Arc::ptr_eq(&voice, &replacement));
        assert!(Arc::ptr_eq(&monitor, &replacement));
        assert!(
            input
                .apply_device(InputCandidate {
                    preferred: None,
                    capture: None,
                    revision: 0,
                    changed: true,
                    fallback: false
                })
                .is_err()
        );
        assert!(!replacement.lost());
    }
    #[test]
    #[ignore = "requires available Windows capture devices"]
    fn real_input_selection_and_unavailable_identity_fallback() {
        let choices = chatgrid::audio_devices::choices(chatgrid::audio_devices::Flow::Input, None);
        eprintln!("Capture devices: {:?}", choices);
        let selected = choices
            .iter()
            .find_map(|choice| choice.id.as_deref())
            .expect("test input required");
        let input = InputAudio::new(1.0);
        input.set_initial_device(Some(selected.into()));
        let old = input.capture().unwrap();
        assert_eq!(old.device_id, selected);
        input
            .apply_device(
                input
                    .prepare_device(Some("missing-device-for-test"))
                    .unwrap(),
            )
            .unwrap();
        assert!(old.lost());
        let fallback = input.capture().unwrap();
        assert_ne!(fallback.device_id, "missing-device-for-test");
        input
            .apply_device(input.prepare_device(Some(selected)).unwrap())
            .unwrap();
        assert_eq!(input.capture().unwrap().device_id, selected);
    }
    #[test]
    fn dropping_the_short_handoff_does_not_retain_an_unused_microphone() {
        let (input, old, _) = InputAudio::simulated(44100);
        let (temporary, replacement, _) = InputAudio::simulated(48000);
        drop(temporary);
        let weak = Arc::downgrade(&replacement);
        let lease = input
            .apply_device(InputCandidate {
                preferred: Some("replacement".into()),
                capture: Some(replacement),
                revision: 0,
                changed: true,
                fallback: false,
            })
            .unwrap();
        assert!(old.lost());
        assert!(weak.upgrade().is_some());
        drop(lease);
        assert!(weak.upgrade().is_none());
    }
}
