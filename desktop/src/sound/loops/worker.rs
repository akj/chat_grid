//! Eight cancellable custom-loop decoders; the render thread consumes bounded PCM only.
use super::{StreamingLoop, budget::Reservation};
use crate::{
    pcm::{PcmSource, send_cancellable},
    sound::SoundData,
    world_audio::{PlaybackSpec, SharedAudioScene},
};
use rodio::Source;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
    time::Instant,
};
static WORKERS: AtomicUsize = AtomicUsize::new(0);
pub(super) struct Slot;
impl Drop for Slot {
    fn drop(&mut self) {
        WORKERS.fetch_sub(1, Ordering::AcqRel);
    }
}
pub(super) fn claim_slot() -> Option<Slot> {
    WORKERS
        .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
            (count < 8).then_some(count + 1)
        })
        .ok()?;
    Some(Slot)
}
pub(super) struct Worker {
    ready: mpsc::Receiver<Result<PcmSource, String>>,
    cancelled: Arc<AtomicBool>,
}
impl Worker {
    pub fn start(
        data: SoundData,
        spec: &PlaybackSpec,
        origin: Instant,
        scene: SharedAudioScene,
        reservation: Reservation,
    ) -> Option<Self> {
        let slot = claim_slot()?;
        let spec = spec.clone();
        let cancelled = Arc::new(AtomicBool::new(false));
        let stop = cancelled.clone();
        let (sender, ready) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("grid-loop-decode".into())
            .spawn(move || {
                let _slot = slot;
                let mut source = match StreamingLoop::new(
                    data,
                    spec.initial_delay,
                    spec.loop_delay,
                    origin.elapsed(),
                ) {
                    Ok(source) => source,
                    Err(error) => {
                        let _ = sender.send(Err(error));
                        return;
                    }
                };
                source._reservation = Some(reservation);
                if !(8000..=192000).contains(&source.sample_rate().get()) {
                    let _ = sender.send(Err("Unsupported custom loop sample rate.".into()));
                    return;
                }
                if spec.id.starts_with("cabin:") {
                    source.start_at_random_offset();
                }
                source.timing = Some((scene, spec.id));
                let (frames, pcm) = PcmSource::bounded(source.channels(), source.sample_rate(), 6);
                // Publish only after the first PCM block is available.
                let first: Vec<_> = source.by_ref().take(2048).collect();
                if first.is_empty() {
                    let _ = sender.send(Err("Custom recording is empty.".into()));
                    return;
                }
                if !send_cancellable(&frames, first, || stop.load(Ordering::Acquire))
                    || sender.send(Ok(pcm)).is_err()
                {
                    return;
                }
                while !stop.load(Ordering::Acquire) {
                    let chunk: Vec<_> = source.by_ref().take(2048).collect();
                    if chunk.is_empty()
                        || !send_cancellable(&frames, chunk, || stop.load(Ordering::Acquire))
                    {
                        return;
                    }
                }
            })
            .ok()?;
        Some(Self { ready, cancelled })
    }
    pub fn poll(&self) -> Option<Result<PcmSource, String>> {
        match self.ready.try_recv() {
            Ok(result) => Some(result),
            Err(mpsc::TryRecvError::Disconnected) => {
                Some(Err("Custom loop preparation ended.".into()))
            }
            Err(mpsc::TryRecvError::Empty) => None,
        }
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}

#[cfg(test)]
pub(super) fn active_workers() -> usize {
    WORKERS.load(Ordering::Acquire)
}
