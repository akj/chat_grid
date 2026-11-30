//! Streaming compressed recordings and lifecycle reconciliation for shared emitters.

#[cfg(test)]
use super::asset;
use super::{SoundData, load_asset};
use crate::audio_render::StandardSource;
use crate::media::AssetCache;
use crate::world_audio::{PlaybackSpec, SharedAudioScene};
use rodio::{Decoder, Player, Source, mixer::Mixer};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Cursor;
use std::num::{NonZeroU16, NonZeroU32};
use std::time::{Duration, Instant};

struct ActiveLoop {
    spec: PlaybackSpec,
    player: Player,
    encoded_bytes: usize,
}
struct Clock {
    started: Instant,
    item: Option<String>,
    sound: String,
}

pub(super) struct EmitterPlayback {
    mixer: Mixer,
    scene: SharedAudioScene,
    active: BTreeMap<String, ActiveLoop>,
    clocks: BTreeMap<String, Clock>,
    failed_assets: BTreeSet<String>,
}

impl EmitterPlayback {
    pub fn new(mixer: Mixer, scene: SharedAudioScene) -> Self {
        Self {
            mixer,
            scene,
            active: BTreeMap::new(),
            clocks: BTreeMap::new(),
            failed_assets: BTreeSet::new(),
        }
    }

    pub fn sync(&mut self, cache: &mut AssetCache) {
        let active_ids = self.active.keys().cloned().collect();
        let desired: BTreeMap<_, _> = self
            .scene
            .read()
            .map(|scene| scene.playback_specs(&active_ids))
            .unwrap_or_default()
            .into_iter()
            .filter(|spec| !spec.stream)
            .map(|spec| (spec.id.clone(), spec))
            .collect();
        self.active.retain(|id, active| {
            if let Some(next) = desired.get(id)
                && next.sound == active.spec.sound
                && next.layer == active.spec.layer
                && !active.player.empty()
            {
                active.spec = next.clone();
                return true;
            }
            active.player.stop();
            false
        });
        let now = Instant::now();
        let mut ambiance_clocks = BTreeSet::new();
        for (id, spec) in desired {
            let ambiance = id.starts_with("ambiance:");
            let clock_key = if ambiance {
                format!("ambiance\0{}", spec.sound)
            } else {
                format!("{id}\0{}", spec.sound)
            };
            if ambiance {
                ambiance_clocks.insert(clock_key.clone());
            }
            if self.active.contains_key(&id) || self.failed_assets.contains(&spec.sound) {
                continue;
            }
            let Some(data) = load_asset(&spec.sound, cache) else {
                continue;
            };
            if self.active.len() >= 64
                || self
                    .active
                    .values()
                    .map(|active| active.encoded_bytes)
                    .sum::<usize>()
                    + data.as_ref().len()
                    > 128 * 1024 * 1024
            {
                continue;
            }
            let encoded_bytes = data.as_ref().len();
            let origin = self.clocks.entry(clock_key).or_insert_with(|| Clock {
                started: now,
                item: (!ambiance).then_some(id.clone()),
                sound: spec.sound.clone(),
            });
            let mut source = match StreamingLoop::new(
                data,
                spec.initial_delay,
                spec.loop_delay,
                now.saturating_duration_since(origin.started),
            ) {
                Ok(source) => source,
                Err(_) => {
                    self.failed_assets.insert(spec.sound);
                    continue;
                }
            };
            if id.starts_with("cabin:") {
                source.start_at_random_offset();
            }
            source.timing = Some((self.scene.clone(), id.clone()));
            let player = Player::connect_new(&self.mixer);
            player.append(StandardSource::for_emitter(
                source,
                self.scene.clone(),
                id.clone(),
                spec.layer,
            ));
            self.active.insert(
                id,
                ActiveLoop {
                    spec,
                    player,
                    encoded_bytes,
                },
            );
        }
        if let Ok(scene) = self.scene.read() {
            self.clocks.retain(|key, clock| match &clock.item {
                Some(item) => scene.emitter_exists(item, &clock.sound),
                None => ambiance_clocks.contains(key),
            });
        }
    }

    pub fn reset(&mut self) {
        for active in self.active.values() {
            active.player.stop();
        }
        self.active.clear();
        self.clocks.clear();
        self.failed_assets.clear();
    }
}

fn decoder(
    data: impl Into<SoundData>,
) -> Result<Decoder<Cursor<SoundData>>, rodio::decoder::DecoderError> {
    let data = data.into();
    let length = data.as_ref().len() as u64;
    Decoder::builder()
        .with_data(Cursor::new(data))
        .with_byte_len(length)
        .with_seekable(true)
        .build()
}

/// Rewinds compressed data at the end instead of retaining decoded ambiance PCM.
struct StreamingLoop {
    data: SoundData,
    decoder: Decoder<Cursor<SoundData>>,
    channels: NonZeroU16,
    sample_rate: NonZeroU32,
    waiting: u64,
    waiting_for_loop: bool,
    timing: Option<(SharedAudioScene, String)>,
    loop_delay_samples: u64,
}

impl StreamingLoop {
    fn new(
        data: impl Into<SoundData>,
        initial_delay: Duration,
        loop_delay: Duration,
        elapsed: Duration,
    ) -> Result<Self, String> {
        let data = data.into();
        let mut decoder = decoder(data.clone()).map_err(|error| error.to_string())?;
        let channels = decoder.channels();
        if channels.get() > 2 {
            return Err("Emitter recordings must be mono or stereo.".into());
        }
        let sample_rate = decoder.sample_rate();
        let samples_per_second = sample_rate.get() as f64 * channels.get() as f64;
        let mut waiting = initial_delay.saturating_sub(elapsed);
        let mut waiting_for_loop = false;
        if elapsed >= initial_delay
            && let Some(duration) = decoder
                .total_duration()
                .filter(|duration| !duration.is_zero())
        {
            let cycle = duration.as_secs_f64() + loop_delay.as_secs_f64();
            let phase = elapsed.saturating_sub(initial_delay).as_secs_f64() % cycle;
            if phase < duration.as_secs_f64() {
                let _ = decoder.try_seek(Duration::from_secs_f64(phase));
            } else {
                waiting = Duration::from_secs_f64(cycle - phase);
                waiting_for_loop = true;
            }
        }
        Ok(Self {
            data,
            decoder,
            channels,
            sample_rate,
            waiting: (waiting.as_secs_f64() * samples_per_second).round() as u64,
            waiting_for_loop,
            timing: None,
            loop_delay_samples: (loop_delay.as_secs_f64() * samples_per_second).round() as u64,
        })
    }

    fn start_at_random_offset(&mut self) {
        if let Some(duration) = self
            .decoder
            .total_duration()
            .filter(|duration| !duration.is_zero())
        {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .subsec_nanos();
            let minimum = 0.01_f64.min(duration.as_secs_f64() / 2.0);
            let offset =
                minimum + (duration.as_secs_f64() - minimum) * (f64::from(nanos) / 1_000_000_000.0);
            let _ = self.decoder.try_seek(Duration::from_secs_f64(offset));
        }
    }

    fn current_loop_delay(&self) -> u64 {
        self.timing
            .as_ref()
            .and_then(|(scene, id)| {
                scene
                    .read()
                    .ok()
                    .and_then(|scene| scene.emitter_loop_delay(id))
            })
            .map(|delay| {
                (delay.as_secs_f64() * self.sample_rate.get() as f64 * self.channels.get() as f64)
                    .round() as u64
            })
            .unwrap_or(self.loop_delay_samples)
    }
}

impl Iterator for StreamingLoop {
    type Item = f32;
    fn next(&mut self) -> Option<Self::Item> {
        if self.waiting > 0
            && self.waiting_for_loop
            && self.waiting.is_multiple_of(128)
            && self.current_loop_delay() == 0
        {
            self.waiting = 0;
        }
        if self.waiting > 0 {
            self.waiting -= 1;
            return Some(0.0);
        }
        self.waiting_for_loop = false;
        if let Some(sample) = self.decoder.next() {
            return Some(sample);
        }
        self.decoder = decoder(self.data.clone()).ok()?;
        self.waiting = self.current_loop_delay();
        self.waiting_for_loop = true;
        if self.waiting > 0 {
            self.waiting -= 1;
            Some(0.0)
        } else {
            self.decoder.next()
        }
    }
}

impl Source for StreamingLoop {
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
mod tests;
