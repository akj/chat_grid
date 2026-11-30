//! Local monitoring reads the same capture frames as the uplink without publishing a track.
use super::{Capture, InputAudio, InputEvent};
use rodio::{Source, mixer::Mixer};
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    time::Duration,
};
use tokio::sync::broadcast::{Receiver, error::TryRecvError};

struct Control {
    master: AtomicU32,
    interrupted: AtomicBool,
}

pub struct Monitor {
    _capture: Arc<Capture>,
    control: Arc<Control>,
}

impl Monitor {
    pub fn start(input: InputAudio, mixer: Mixer, master: f32) -> Result<Self, String> {
        let capture = input.capture()?;
        let control = Arc::new(Control {
            master: AtomicU32::new(master.to_bits()),
            interrupted: AtomicBool::new(false),
        });
        mixer.add(Playback {
            frames: capture.subscribe(),
            rate: NonZeroU32::new(capture.rate).ok_or("Invalid microphone sample rate.")?,
            input,
            control: Arc::downgrade(&control),
            frame: Arc::from([]),
            index: 0,
        });
        Ok(Self {
            _capture: capture,
            control,
        })
    }
    pub fn set_master(&self, master: f32) {
        self.control
            .master
            .store(master.to_bits(), Ordering::Relaxed);
    }
    pub fn interrupted(&self) -> bool {
        self.control.interrupted.load(Ordering::Relaxed)
    }
}

struct Playback {
    frames: Receiver<InputEvent>,
    rate: NonZeroU32,
    input: InputAudio,
    control: Weak<Control>,
    frame: Arc<[i16]>,
    index: usize,
}

impl Iterator for Playback {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        let control = self.control.upgrade()?;
        while self.index >= self.frame.len() {
            match self.frames.try_recv() {
                Ok(InputEvent::Samples(frame)) => {
                    self.frame = frame;
                    self.index = 0;
                }
                Err(TryRecvError::Lagged(_)) => continue,
                Err(TryRecvError::Empty) => return Some(0.0),
                Ok(InputEvent::DeviceLost) | Err(TryRecvError::Closed) => {
                    control.interrupted.store(true, Ordering::Relaxed);
                    return None;
                }
            }
        }
        let s = f32::from(self.frame[self.index]) / 32768.0;
        self.index += 1;
        Some(
            (s * self.input.gain()).clamp(-1.0, 1.0)
                * f32::from_bits(control.master.load(Ordering::Relaxed)),
        )
    }
}
impl Source for Playback {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> NonZeroU16 {
        NonZeroU16::MIN
    }
    fn sample_rate(&self) -> NonZeroU32 {
        self.rate
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn monitor_applies_both_gains_and_stops_even_if_the_input_is_still_active() {
        let (frames, receiver) = tokio::sync::broadcast::channel(2);
        let control = Arc::new(Control {
            master: AtomicU32::new(0.5f32.to_bits()),
            interrupted: AtomicBool::new(false),
        });
        let mut output = Playback {
            frames: receiver,
            rate: NonZeroU32::new(44100).unwrap(),
            input: InputAudio::new(2.0),
            control: Arc::downgrade(&control),
            frame: Arc::from([]),
            index: 0,
        };
        assert_eq!(output.next(), Some(0.0));
        assert!(
            frames
                .send(InputEvent::Samples(Arc::from([8192, 16384])))
                .is_ok()
        );
        assert_eq!(output.next(), Some(0.25));
        drop(control);
        assert_eq!(output.next(), None);
    }
}
