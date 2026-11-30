//! Four execution workers serve up to 64 item sources; full PCM queues never block a neighbor.
use super::{
    SoundData, budget,
    rate_loop::{ItemLoop, SharedTimeline},
    worker,
};
use crate::{
    pcm::PcmSource,
    world_audio::{PlaybackSpec, SharedAudioScene},
};
use rodio::Source;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};

pub(super) struct Pool {
    senders: Vec<mpsc::SyncSender<Task>>,
    next: usize,
}
pub(super) struct Handle {
    ready: mpsc::Receiver<Result<PcmSource, String>>,
    cancelled: Arc<AtomicBool>,
}
impl Handle {
    pub fn poll(&self) -> Option<Result<PcmSource, String>> {
        match self.ready.try_recv() {
            Ok(result) => Some(result),
            Err(mpsc::TryRecvError::Empty) => None,
            Err(mpsc::TryRecvError::Disconnected) => {
                Some(Err("Item loop preparation ended.".into()))
            }
        }
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}
struct Task {
    data: Option<SoundData>,
    source: Option<ItemLoop>,
    scene: SharedAudioScene,
    id: String,
    timeline: SharedTimeline,
    ready: Option<mpsc::SyncSender<Result<PcmSource, String>>>,
    sender: Option<mpsc::SyncSender<Vec<f32>>>,
    pcm: Option<PcmSource>,
    pending: Option<Vec<f32>>,
    cancelled: Arc<AtomicBool>,
    _reservation: budget::Reservation,
    _custom_slot: Option<worker::Slot>,
}
enum Progress {
    Full,
    Sent,
    Ended,
}
impl Task {
    fn pump(&mut self) -> Progress {
        if self.cancelled.load(Ordering::Acquire) {
            return Progress::Ended;
        }
        if self.source.is_none() {
            let source = match ItemLoop::new(
                self.data.take().unwrap(),
                self.scene.clone(),
                self.id.clone(),
                self.timeline.clone(),
            ) {
                Ok(source) => source,
                Err(error) => {
                    if let Some(ready) = self.ready.take() {
                        let _ = ready.try_send(Err(error));
                    }
                    return Progress::Ended;
                }
            };
            let (sender, pcm) = PcmSource::bounded(source.channels(), source.sample_rate(), 6);
            self.source = Some(source);
            self.sender = Some(sender);
            self.pcm = Some(pcm);
        }
        if self.pending.is_none() {
            let chunk: Vec<_> = self.source.as_mut().unwrap().by_ref().take(2048).collect();
            if chunk.is_empty() {
                return Progress::Ended;
            }
            self.pending = Some(chunk);
        }
        let result = self
            .sender
            .as_ref()
            .unwrap()
            .try_send(self.pending.take().unwrap());
        match result {
            Ok(()) => {
                if let Some(pcm) = self.pcm.take()
                    && self.ready.take().unwrap().try_send(Ok(pcm)).is_err()
                {
                    return Progress::Ended;
                }
                Progress::Sent
            }
            Err(mpsc::TrySendError::Full(chunk)) => {
                self.pending = Some(chunk);
                Progress::Full
            }
            Err(mpsc::TrySendError::Disconnected(_)) => Progress::Ended,
        }
    }
}
impl Pool {
    pub fn new() -> Self {
        let senders = (0..4)
            .map(|index| {
                let (sender, receiver) = mpsc::sync_channel::<Task>(64);
                let _ = std::thread::Builder::new()
                    .name(format!("item-loop-{index}"))
                    .spawn(move || run(receiver));
                sender
            })
            .collect();
        Self { senders, next: 0 }
    }
    pub fn start(
        &mut self,
        data: SoundData,
        spec: &PlaybackSpec,
        scene: SharedAudioScene,
        timeline: SharedTimeline,
        reservation: budget::Reservation,
    ) -> Option<Handle> {
        let custom_slot = if matches!(&data, SoundData::Cached(_)) {
            Some(worker::claim_slot()?)
        } else {
            None
        };
        let cancelled = Arc::new(AtomicBool::new(false));
        let (ready, receiver) = mpsc::sync_channel(1);
        let task = Task {
            data: Some(data),
            source: None,
            scene,
            id: spec.id.clone(),
            timeline,
            ready: Some(ready),
            sender: None,
            pcm: None,
            pending: None,
            cancelled: cancelled.clone(),
            _reservation: reservation,
            _custom_slot: custom_slot,
        };
        let worker = self.next % self.senders.len();
        self.next = self.next.wrapping_add(1);
        self.senders[worker].try_send(task).ok()?;
        Some(Handle {
            ready: receiver,
            cancelled,
        })
    }
}
fn run(receiver: mpsc::Receiver<Task>) {
    let mut tasks = Vec::new();
    loop {
        loop {
            match receiver.try_recv() {
                Ok(task) => {
                    if !task.cancelled.load(Ordering::Acquire) {
                        tasks.push(task);
                    }
                }
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => return,
            }
        }
        let mut progress = false;
        tasks.retain_mut(|task| match task.pump() {
            Progress::Ended => false,
            Progress::Full => true,
            Progress::Sent => {
                progress = true;
                true
            }
        });
        if tasks.is_empty() {
            match receiver.recv() {
                Ok(task) => tasks.push(task),
                Err(_) => return,
            }
        } else if !progress {
            match receiver.recv_timeout(Duration::from_millis(2)) {
                Ok(task) => tasks.push(task),
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        media::test_grid::NETWORK,
        session::SessionState,
        world_audio::{AudioScene, AudioSettings},
    };
    use serde_json::json;
    use std::{sync::RwLock, time::Instant};
    #[test]
    fn eight_sources_keep_playing_when_one_is_backpressured_and_cancel_without_a_consumer() {
        let _lock = NETWORK.lock().unwrap_or_else(|error| error.into_inner());
        let data: Arc<[u8]> = super::super::rate_loop::tests::wav(48000, 2, |i, c| {
            super::super::rate_loop::tests::tone(i, if c == 0 { 440.0 } else { 880.0 })
        })
        .into();
        let mut state = SessionState::default();
        let items:Vec<_>=(0..8).map(|i|json!({"id":format!("box{i}"),"type":"widget","x":0,"y":0,"z":0,"emitSound":"/sounds/test.wav","params":{"emitSoundTempo":100}})).collect();
        state.apply(&json!({"type":"welcome","player":{"id":"me","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"},"items":items})).unwrap();
        let scene = Arc::new(RwLock::new(AudioScene::default()));
        scene
            .write()
            .unwrap()
            .update(&state, AudioSettings::default());
        let specs = scene.read().unwrap().playback_specs(&Default::default());
        assert_eq!(specs.len(), 8);
        let mut pool = Pool::new();
        assert_eq!(pool.senders.len(), 4);
        let budget = budget::Budget::default();
        let handles: Vec<_> = specs
            .iter()
            .map(|spec| {
                pool.start(
                    SoundData::Cached(data.clone()),
                    spec,
                    scene.clone(),
                    Arc::new(std::sync::Mutex::new(
                        super::super::rate_loop::Timeline::new(
                            Instant::now(),
                            spec.rates,
                            Duration::ZERO,
                            Duration::ZERO,
                        ),
                    )),
                    budget.reserve(data.len()).unwrap(),
                )
                .unwrap()
            })
            .collect();
        let mut outputs: Vec<Option<PcmSource>> = (0..8).map(|_| None).collect();
        let deadline = Instant::now() + Duration::from_secs(4);
        while outputs.iter().any(Option::is_none) {
            for (handle, output) in handles.iter().zip(&mut outputs) {
                if output.is_none()
                    && let Some(result) = handle.poll()
                {
                    *output = Some(result.unwrap());
                }
            }
            assert!(
                Instant::now() < deadline,
                "more than four sources did not become ready"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        let mut energy = [0.0_f32; 8];
        for _ in 0..80 {
            for (index, source) in outputs.iter_mut().enumerate().skip(1) {
                energy[index] += source
                    .as_mut()
                    .unwrap()
                    .by_ref()
                    .take(512)
                    .map(|sample| sample.abs())
                    .sum::<f32>();
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(
            energy[1..].iter().all(|energy| *energy > 100.0),
            "a full neighboring queue stalled another source: {energy:?}"
        );
        drop(handles);
        drop(pool);
        let deadline = Instant::now() + Duration::from_secs(2);
        while worker::active_workers() != 0 {
            assert!(
                Instant::now() < deadline,
                "decoder cancellation waited for the backpressured consumer"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
