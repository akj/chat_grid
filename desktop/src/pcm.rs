//! Bounded nonblocking PCM bridge shared by live voice and decoded media workers.

use rodio::Source;
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::mpsc,
    time::Duration,
};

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
}
