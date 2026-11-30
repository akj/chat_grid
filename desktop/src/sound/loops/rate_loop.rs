//! Worker-owned item playback: stretch only recording frames, leaving pauses in wall time.
use super::{Decoder, SoundData, decoder};
use crate::{emit_rates::EmitRates, world_audio::SharedAudioScene};
use rodio::Source;
use signalsmith_stretch::Stretch;
use std::{
    io::Cursor,
    num::{NonZeroU16, NonZeroU32},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

pub(super) type SharedTimeline = Arc<Mutex<Timeline>>;

/// Retained wall-clock position survives inaudibility and rate edits without resetting a recording.
pub(super) struct Timeline {
    last: Instant,
    initial: f64,
    gap: f64,
    media: f64,
    length: Option<f64>,
    rates: EmitRates,
    loop_delay: f64,
}
impl Timeline {
    pub fn new(now: Instant, rates: EmitRates, initial: Duration, gap: Duration) -> Self {
        Self {
            last: now,
            initial: initial.as_secs_f64(),
            gap: 0.0,
            media: 0.0,
            length: None,
            rates,
            loop_delay: gap.as_secs_f64(),
        }
    }
    fn advance(&mut self, now: Instant) {
        let mut elapsed = now.saturating_duration_since(self.last).as_secs_f64();
        self.last = now;
        let initial = elapsed.min(self.initial);
        self.initial -= initial;
        elapsed -= initial;
        let gap = elapsed.min(self.gap);
        self.gap -= gap;
        elapsed -= gap;
        if self.initial > 0.0 || self.gap > 0.0 {
            return;
        }
        if let Some(length) = self.length {
            let audio = length / self.rates.rate;
            let phase = (self.media / self.rates.rate + elapsed) % (audio + self.loop_delay);
            if phase < audio {
                self.media = phase * self.rates.rate;
            } else {
                self.media = 0.0;
                self.gap = audio + self.loop_delay - phase;
            }
        } else {
            self.media += elapsed * self.rates.rate;
        }
    }
    pub fn update(&mut self, now: Instant, rates: EmitRates, gap: Duration) {
        self.advance(now);
        self.rates = rates;
        self.loop_delay = gap.as_secs_f64();
        if gap.is_zero() {
            self.gap = 0.0;
        }
    }
    fn set_length(&mut self, seconds: f64) {
        if seconds.is_finite() && seconds > 0.0 {
            self.length = Some(seconds);
        }
    }
    fn position(&mut self, now: Instant) -> (f64, f64, bool) {
        self.advance(now);
        (
            self.media,
            self.initial + self.gap,
            self.initial == 0.0 && self.gap > 0.0,
        )
    }
}

const OUTPUT_FRAMES: usize = 1024;
struct Processor {
    stretch: Stretch,
    input: Vec<f32>,
    output: Vec<f32>,
    cursor: usize,
    carry: f64,
    skip: usize,
    rates: EmitRates,
}
impl Processor {
    fn new(channels: usize, sample_rate: u32, rates: EmitRates) -> Self {
        let mut stretch = Stretch::preset_default(channels as u32, sample_rate);
        stretch.set_transpose_factor(rates.pitch() as f32, None);
        let skip = ((stretch.input_latency() as f64 / rates.rate) + stretch.output_latency() as f64)
            .ceil() as usize;
        Self {
            stretch,
            input: Vec::with_capacity(OUTPUT_FRAMES * 4 * channels),
            output: vec![0.0; OUTPUT_FRAMES * channels],
            cursor: OUTPUT_FRAMES * channels,
            carry: 0.0,
            skip,
            rates,
        }
    }
}

pub(super) struct ItemLoop {
    data: SoundData,
    decoder: Decoder<Cursor<SoundData>>,
    channels: NonZeroU16,
    sample_rate: NonZeroU32,
    read_frames: f64,
    clip_frames: f64,
    cache: Option<Vec<f32>>,
    cache_complete: bool,
    cache_cursor: usize,
    position: f64,
    end: Option<f64>,
    processor: Option<Processor>,
    frame: [f32; 2],
    channel: usize,
    waiting: u64,
    gap: bool,
    timeline: SharedTimeline,
    scene: SharedAudioScene,
    id: String,
    rates: EmitRates,
    check_remaining: usize,
}
impl ItemLoop {
    pub fn new(
        data: SoundData,
        scene: SharedAudioScene,
        id: String,
        timeline: SharedTimeline,
    ) -> Result<Self, String> {
        let mut decoder = decoder(data.clone()).map_err(|error| error.to_string())?;
        let channels = decoder.channels();
        let sample_rate = decoder.sample_rate();
        if channels.get() > 2 || !(8000..=192000).contains(&sample_rate.get()) {
            return Err("Unsupported item recording channel count or sample rate.".into());
        }
        let now = Instant::now();
        let rates = scene
            .read()
            .ok()
            .and_then(|scene| scene.emitter_rates(&id))
            .unwrap_or_default();
        let (position, waiting, gap) = if let Ok(mut clock) = timeline.lock() {
            if let Some(duration) = decoder.total_duration() {
                clock.set_length(duration.as_secs_f64());
            }
            clock.position(now)
        } else {
            (0.0, 0.0, false)
        };
        let position =
            if position > 0.0 && decoder.try_seek(Duration::from_secs_f64(position)).is_ok() {
                position * sample_rate.get() as f64
            } else {
                0.0
            };
        Ok(Self {
            data,
            decoder,
            channels,
            sample_rate,
            read_frames: position,
            clip_frames: position,
            cache: (position == 0.0).then(Vec::new),
            cache_complete: false,
            cache_cursor: 0,
            position,
            end: None,
            processor: None,
            frame: [0.0; 2],
            channel: channels.get() as usize,
            waiting: (waiting * sample_rate.get() as f64).round() as u64,
            gap,
            timeline,
            scene,
            id,
            rates,
            check_remaining: 0,
        })
    }
    fn settings(&self) -> (EmitRates, Duration) {
        self.scene
            .read()
            .ok()
            .map(|scene| {
                (
                    scene.emitter_rates(&self.id).unwrap_or(self.rates),
                    scene.emitter_loop_delay(&self.id).unwrap_or_default(),
                )
            })
            .unwrap_or((self.rates, Duration::ZERO))
    }
    fn boundary(&mut self) -> bool {
        if self.clip_frames == 0.0 {
            self.end = Some(self.read_frames);
            return false;
        }
        if let Ok(mut clock) = self.timeline.lock() {
            clock.set_length(self.clip_frames / self.sample_rate.get() as f64);
        }
        if self.cache.is_some() {
            self.cache_complete = true;
        }
        if !self.settings().1.is_zero() {
            self.end = Some(self.read_frames);
            return false;
        }
        if !self.cache_complete {
            let Ok(next) = decoder(self.data.clone()) else {
                self.end = Some(self.read_frames);
                return false;
            };
            self.decoder = next;
        }
        self.clip_frames = 0.0;
        self.cache_cursor = 0;
        true
    }
    fn raw_frame(&mut self) -> Option<[f32; 2]> {
        if self.end.is_some() {
            return None;
        }
        loop {
            let mut frame = [0.0; 2];
            if self.cache_complete {
                let cache = self.cache.as_ref().unwrap();
                if self.cache_cursor >= cache.len() {
                    if self.boundary() {
                        continue;
                    }
                    return None;
                }
                let count = self.channels.get() as usize;
                frame[..count]
                    .copy_from_slice(&cache[self.cache_cursor..self.cache_cursor + count]);
                self.cache_cursor += count;
            } else {
                let Some(first) = self.decoder.next() else {
                    if self.boundary() {
                        continue;
                    }
                    return None;
                };
                frame[0] = first;
                if self.channels.get() == 2 {
                    frame[1] = self.decoder.next().unwrap_or_default();
                }
                if let Some(cache) = &mut self.cache {
                    if cache.len() + self.channels.get() as usize <= 65536 {
                        cache.extend_from_slice(&frame[..self.channels.get() as usize]);
                    } else {
                        self.cache = None;
                    }
                }
            }
            self.read_frames += 1.0;
            self.clip_frames += 1.0;
            return Some(frame);
        }
    }
    fn finish_clip(&mut self) -> Option<()> {
        if self.read_frames == 0.0 {
            return None;
        }
        if !self.cache_complete {
            self.decoder = decoder(self.data.clone()).ok()?;
        }
        self.position = 0.0;
        self.read_frames = 0.0;
        self.clip_frames = 0.0;
        self.cache_cursor = 0;
        self.end = None;
        self.processor = None;
        self.check_remaining = 0;
        self.waiting =
            (self.settings().1.as_secs_f64() * self.sample_rate.get() as f64).round() as u64;
        self.gap = true;
        Some(())
    }
    fn stretched_frame(&mut self) -> Option<[f32; 2]> {
        let channels = self.channels.get() as usize;
        if self.end.is_some_and(|end| self.position >= end) {
            return None;
        }
        let mut processor = self.processor.take()?;
        loop {
            if processor.cursor >= processor.output.len() {
                if processor.skip == 0 {
                    processor.rates = self.settings().0;
                }
                self.rates = processor.rates;
                processor
                    .stretch
                    .set_transpose_factor(self.rates.pitch() as f32, None);
                let requested = OUTPUT_FRAMES as f64 * self.rates.rate + processor.carry;
                let frames = requested.floor() as usize;
                processor.carry = requested - frames as f64;
                processor.input.clear();
                for _ in 0..frames {
                    let frame = self.raw_frame().unwrap_or([0.0; 2]);
                    processor.input.extend_from_slice(&frame[..channels]);
                }
                processor
                    .stretch
                    .process(&processor.input, &mut processor.output);
                processor.cursor = 0;
            }
            if self.end.is_some_and(|end| self.position >= end) {
                return None;
            }
            if processor.skip > 0 {
                let frames = processor
                    .skip
                    .min((processor.output.len() - processor.cursor) / channels);
                processor.skip -= frames;
                processor.cursor += frames * channels;
                continue;
            }
            let mut frame = [0.0; 2];
            frame[..channels]
                .copy_from_slice(&processor.output[processor.cursor..processor.cursor + channels]);
            processor.cursor += channels;
            self.position += processor.rates.rate;
            self.processor = Some(processor);
            return Some(frame);
        }
    }
    fn next_frame(&mut self) -> Option<[f32; 2]> {
        loop {
            if self.waiting > 0 {
                if self.gap && self.waiting.is_multiple_of(128) && self.settings().1.is_zero() {
                    self.waiting = 0;
                } else {
                    self.waiting -= 1;
                    return Some([0.0; 2]);
                }
            }
            self.gap = false;
            if self.processor.is_none() {
                if self.check_remaining == 0 {
                    self.rates = self.settings().0;
                    self.check_remaining = OUTPUT_FRAMES;
                }
                self.check_remaining -= 1;
            }
            if self.processor.is_none() && self.rates.rate != 1.0 {
                self.processor = Some(Processor::new(
                    self.channels.get() as usize,
                    self.sample_rate.get(),
                    self.rates,
                ));
            }
            if self.processor.is_some() {
                if let Some(frame) = self.stretched_frame() {
                    return Some(frame);
                }
            } else if let Some(frame) = self.raw_frame() {
                self.position += 1.0;
                return Some(frame);
            }
            self.finish_clip()?;
        }
    }
}
impl Iterator for ItemLoop {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if self.channel >= self.channels.get() as usize {
            self.frame = self.next_frame()?;
            self.channel = 0;
        }
        let sample = self.frame[self.channel];
        self.channel += 1;
        Some(sample)
    }
}
impl Source for ItemLoop {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> NonZeroU16 {
        self.channels
    }
    fn sample_rate(&self) -> NonZeroU32 {
        self.sample_rate
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

#[cfg(test)]
pub(super) mod tests;
