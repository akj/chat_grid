//! Bounded nonblocking PCM bridge shared by live voice and decoded media workers.

use rodio::Source;
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::mpsc,
    time::Duration,
};

/// Backpressure for background decoders only; cancellation never depends on a mixer consumer.
pub(crate) fn send_cancellable(
    sender: &mpsc::SyncSender<Vec<f32>>,
    mut samples: Vec<f32>,
    cancelled: impl Fn() -> bool,
) -> bool {
    loop {
        if cancelled() {
            return false;
        }
        match sender.try_send(samples) {
            Ok(()) => return true,
            Err(mpsc::TrySendError::Disconnected(_)) => return false,
            Err(mpsc::TrySendError::Full(frame)) => {
                samples = frame;
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    }
}

/// The render thread never waits for producers: temporary starvation yields silence.
pub struct PcmSource {
    frames: mpsc::Receiver<Vec<f32>>,
    current: std::vec::IntoIter<f32>,
    channels: NonZeroU16,
    rate: NonZeroU32,
    silence_remaining: u16,
}

impl PcmSource {
    pub fn bounded(
        channels: NonZeroU16,
        rate: NonZeroU32,
        capacity: usize,
    ) -> (mpsc::SyncSender<Vec<f32>>, Self) {
        let (sender, frames) = mpsc::sync_channel(capacity);
        (
            sender,
            Self {
                frames,
                current: Vec::new().into_iter(),
                channels,
                rate,
                silence_remaining: 0,
            },
        )
    }
}

impl Iterator for PcmSource {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if self.silence_remaining > 0 {
            self.silence_remaining -= 1;
            return Some(0.0);
        }
        loop {
            if let Some(sample) = self.current.next() {
                return Some(sample);
            }
            match self.frames.try_recv() {
                Ok(frame) => self.current = frame.into_iter(),
                Err(mpsc::TryRecvError::Empty) => {
                    self.silence_remaining = self.channels.get() - 1;
                    return Some(0.0);
                }
                Err(mpsc::TryRecvError::Disconnected) => return None,
            }
        }
    }
}
impl Source for PcmSource {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> NonZeroU16 {
        self.channels
    }
    fn sample_rate(&self) -> NonZeroU32 {
        self.rate
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

/// One decode clock can feed several positional outputs without duplicate network streams.
#[derive(Clone)]
pub struct PcmBroadcast {
    state: std::sync::Arc<std::sync::Mutex<BroadcastState>>,
    channels: NonZeroU16,
    rate: NonZeroU32,
}
struct BroadcastState {
    source: PcmSource,
    history: std::collections::VecDeque<f32>,
    end: u64,
    ended: bool,
}
pub struct PcmSubscriber {
    broadcast: PcmBroadcast,
    cursor: u64,
}
impl PcmBroadcast {
    pub fn new(source: PcmSource) -> Self {
        Self {
            channels: source.channels(),
            rate: source.sample_rate(),
            state: std::sync::Arc::new(std::sync::Mutex::new(BroadcastState {
                source,
                history: std::collections::VecDeque::new(),
                end: 0,
                ended: false,
            })),
        }
    }
    pub fn ended(&self) -> bool {
        self.state.lock().is_ok_and(|state| state.ended)
    }
    pub fn subscribe(&self) -> PcmSubscriber {
        let cursor = self.state.lock().map_or(0, |state| {
            state.end - state.end % u64::from(self.channels.get())
        });
        PcmSubscriber {
            broadcast: self.clone(),
            cursor,
        }
    }
}
impl Iterator for PcmSubscriber {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        let mut state = self.broadcast.state.lock().ok()?;
        let start = state.end - state.history.len() as u64;
        if self.cursor < start {
            self.cursor = start + self.cursor % u64::from(self.broadcast.channels.get());
        }
        if self.cursor < state.end {
            let sample = state.history[(self.cursor - start) as usize];
            self.cursor += 1;
            return Some(sample);
        }
        let Some(sample) = state.source.next() else {
            state.ended = true;
            return None;
        };
        state.history.push_back(sample);
        state.end += 1;
        self.cursor += 1;
        // Discard complete frames so a slow/new output never swaps left and right.
        if state.history.len() > 32768 {
            for _ in 0..self.broadcast.channels.get() {
                state.history.pop_front();
            }
        }
        Some(sample)
    }
}
impl Source for PcmSubscriber {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> NonZeroU16 {
        self.broadcast.channels
    }
    fn sample_rate(&self) -> NonZeroU32 {
        self.broadcast.rate
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_render_never_blocks_and_drains_before_disconnect() {
        let (tx, mut source) = PcmSource::bounded(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(48000).unwrap(),
            1,
        );
        assert_eq!(source.next(), Some(0.0));
        tx.try_send(vec![0.25, -0.5]).unwrap();
        assert_eq!(source.next(), Some(0.0));
        assert!(matches!(
            tx.try_send(vec![1.0]),
            Err(mpsc::TrySendError::Full(_))
        ));
        drop(tx);
        assert_eq!(source.collect::<Vec<_>>(), [0.25, -0.5]);
    }
    #[test]
    fn broadcast_outputs_share_one_clock_and_preserve_channel_order() {
        let (sender, source) = PcmSource::bounded(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(48000).unwrap(),
            1,
        );
        sender.send(vec![0.1, 0.2, 0.3, 0.4]).unwrap();
        drop(sender);
        let broadcast = PcmBroadcast::new(source);
        let mut a = broadcast.subscribe();
        let mut b = broadcast.subscribe();
        assert_eq!(a.by_ref().take(2).collect::<Vec<_>>(), [0.1, 0.2]);
        assert_eq!(b.by_ref().take(2).collect::<Vec<_>>(), [0.1, 0.2]);
        let c = broadcast.subscribe();
        assert_eq!(a.collect::<Vec<_>>(), [0.3, 0.4]);
        assert_eq!(b.collect::<Vec<_>>(), [0.3, 0.4]);
        assert_eq!(c.collect::<Vec<_>>(), [0.3, 0.4]);
    }
    #[test]
    fn broadcast_join_during_a_frame_starts_with_its_left_channel() {
        let (sender, source) = PcmSource::bounded(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(48000).unwrap(),
            1,
        );
        sender.send(vec![0.1, 0.2]).unwrap();
        drop(sender);
        let broadcast = PcmBroadcast::new(source);
        let mut a = broadcast.subscribe();
        assert_eq!(a.next(), Some(0.1));
        let b = broadcast.subscribe();
        assert_eq!(b.collect::<Vec<_>>(), [0.1, 0.2]);
        assert_eq!(a.collect::<Vec<_>>(), [0.2]);
    }
    #[test]
    fn a_full_decoder_queue_cancels_without_a_render_consumer() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        };
        let (sender, mut source) =
            PcmSource::bounded(2.try_into().unwrap(), 48000.try_into().unwrap(), 1);
        sender.send(vec![0.1, 0.2]).unwrap();
        let cancelled = Arc::new(AtomicBool::new(false));
        let stop = cancelled.clone();
        let (started, waiting) = mpsc::sync_channel(1);
        let (done, finished) = mpsc::sync_channel(1);
        let worker = std::thread::spawn(move || {
            started.send(()).unwrap();
            done.send(send_cancellable(&sender, vec![0.3, 0.4], || {
                stop.load(Ordering::Acquire)
            }))
            .unwrap();
        });
        waiting.recv_timeout(Duration::from_secs(1)).unwrap();
        std::thread::sleep(Duration::from_millis(10));
        cancelled.store(true, Ordering::Release);
        assert!(!finished.recv_timeout(Duration::from_secs(1)).unwrap());
        worker.join().unwrap();
        assert_eq!(source.by_ref().take(2).collect::<Vec<_>>(), [0.1, 0.2]);
        assert_eq!(source.next(), None);
    }
}
