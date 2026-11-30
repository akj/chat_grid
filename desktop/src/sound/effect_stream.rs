//! Change an emitter's processing without restarting its recording or radio decoder.
use crate::effects::{Effect, EffectId, Processor};
use rodio::Source;
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::{
        Arc, LazyLock, Mutex, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    time::Duration,
};

struct Prepared {
    generation: u64,
    processors: Vec<Processor>,
}
struct Slot {
    generation: AtomicU64,
    changed: AtomicBool,
    prepared: Mutex<Option<Prepared>>,
}
struct Job {
    slot: Weak<Slot>,
    generation: u64,
    effect: Effect,
    channels: u16,
    rate: u32,
}
// The UI retries a full queue on its next world refresh. A single worker bounds
// simultaneous impulse construction and skips obsolete edits before building them.
static WORKER: LazyLock<mpsc::SyncSender<Job>> = LazyLock::new(|| {
    let (sender, receiver) = mpsc::sync_channel::<Job>(128);
    std::thread::Builder::new()
        .name("chatgrid-emitter-effects".into())
        .spawn(move || {
            for job in receiver {
                let Some(slot) = job.slot.upgrade() else {
                    continue;
                };
                if slot.generation.load(Ordering::Acquire) != job.generation {
                    continue;
                }
                let processors = (0..job.channels)
                    .map(|channel| Processor::new(job.effect, job.rate, channel))
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap_or_default();
                if let Ok(mut ready) = slot.prepared.lock()
                    && slot.generation.load(Ordering::Acquire) == job.generation
                {
                    *ready = Some(Prepared {
                        generation: job.generation,
                        processors,
                    });
                    slot.changed.store(true, Ordering::Release);
                }
            }
        })
        .expect("start emitter effect worker");
    sender
});

pub(super) struct Control {
    slot: Arc<Slot>,
    desired: Effect,
    queued: bool,
    rate: u32,
    channels: u16,
}
impl Control {
    pub(super) fn set(&mut self, effect: Effect) {
        if self.desired != effect {
            self.slot.generation.fetch_add(1, Ordering::AcqRel);
            self.desired = effect;
            self.queued = false;
        }
        if self.queued {
            return;
        }
        let generation = self.slot.generation.load(Ordering::Acquire);
        if effect.id == EffectId::Off {
            if let Ok(mut ready) = self.slot.prepared.lock() {
                *ready = Some(Prepared {
                    generation,
                    processors: Vec::new(),
                });
                self.slot.changed.store(true, Ordering::Release);
                self.queued = true;
            }
        } else {
            self.queued = WORKER
                .try_send(Job {
                    slot: Arc::downgrade(&self.slot),
                    effect,
                    generation,
                    rate: self.rate,
                    channels: self.channels,
                })
                .is_ok();
        }
    }
}

const FRAMES: usize = 128;
pub(super) struct Stream<S> {
    source: S,
    slot: Arc<Slot>,
    processors: Vec<Processor>,
    samples: [[f32; FRAMES]; 2],
    index: usize,
    len: usize,
    channels: usize,
}
impl<S: Source> Stream<S> {
    pub(super) fn new(source: S, effect: Effect) -> (Self, Control) {
        let channels = source.channels().get();
        debug_assert!((1..=2).contains(&channels));
        let slot = Arc::new(Slot {
            generation: AtomicU64::new(0),
            changed: AtomicBool::new(false),
            prepared: Mutex::new(None),
        });
        let mut control = Control {
            slot: slot.clone(),
            desired: Effect::default(),
            queued: true,
            rate: source.sample_rate().get(),
            channels,
        };
        control.set(effect);
        (
            Self {
                source,
                slot,
                processors: Vec::new(),
                samples: [[0.0; FRAMES]; 2],
                index: 0,
                len: 0,
                channels: usize::from(channels),
            },
            control,
        )
    }
    fn refill(&mut self) {
        if self.slot.changed.load(Ordering::Acquire)
            && let Ok(mut slot) = self.slot.prepared.try_lock()
        {
            self.slot.changed.store(false, Ordering::Release);
            if let Some(ready) = slot.as_mut()
                && ready.generation == self.slot.generation.load(Ordering::Acquire)
            {
                // Leave retired convolution buffers for the control thread to reclaim.
                std::mem::swap(&mut self.processors, &mut ready.processors);
            }
        }
        self.index = 0;
        self.len = 0;
        for frame in 0..FRAMES {
            for channel in &mut self.samples[..self.channels] {
                let Some(sample) = self.source.next() else {
                    break;
                };
                channel[frame] = sample;
                self.len += 1;
            }
            if self.len != (frame + 1) * self.channels {
                break;
            }
        }
        for (channel, processor) in self.processors.iter_mut().enumerate() {
            let count = (self.len + self.channels - 1 - channel) / self.channels;
            processor.process(&mut self.samples[channel][..count]);
        }
    }
}
impl<S: Source> Iterator for Stream<S> {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if self.index == self.len {
            self.refill();
        }
        if self.len == 0 {
            return None;
        }
        let value = self.samples[self.index % self.channels][self.index / self.channels];
        self.index += 1;
        Some(value)
    }
}
impl<S: Source> Source for Stream<S> {
    fn channels(&self) -> NonZeroU16 {
        self.source.channels()
    }
    fn sample_rate(&self) -> NonZeroU32 {
        self.source.sample_rate()
    }
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn total_duration(&self) -> Option<Duration> {
        self.source.total_duration()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    use std::time::Instant;

    #[test]
    fn effect_changes_preserve_stereo_frames_and_the_running_decoder() {
        let input: Vec<_> = (0..16000)
            .flat_map(|i| {
                let tone = (i as f32 * std::f32::consts::TAU / 32.0).sin();
                [tone, -tone * 0.5]
            })
            .collect();
        let raw = SamplesBuffer::new(
            2.try_into().unwrap(),
            16000.try_into().unwrap(),
            input.clone(),
        );
        let (mut output, mut control) = Stream::new(raw, Effect::default());
        assert_eq!(output.by_ref().take(256).collect::<Vec<_>>(), input[..256]);
        control.set(Effect {
            id: EffectId::HighPass,
            level: 100.0,
        });
        let deadline = Instant::now() + Duration::from_secs(3);
        while !control.slot.changed.load(Ordering::Acquire) {
            assert!(Instant::now() < deadline, "effect preparation timed out");
            std::thread::sleep(Duration::from_millis(1));
        }
        let filtered: Vec<_> = output.by_ref().take(1024).collect();
        for pair in filtered[512..].as_chunks::<2>().0 {
            assert!(pair[0].abs() < 0.005);
            assert!((pair[0] + 2.0 * pair[1]).abs() < 1e-5);
        }
        // An obsolete reverb job must never overwrite the newer off setting.
        control.set(Effect {
            id: EffectId::Reverb,
            level: 100.0,
        });
        control.set(Effect::default());
        assert_eq!(output.collect::<Vec<_>>(), input[1280..]);
    }
}
