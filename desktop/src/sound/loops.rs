//! Compressed bundled loops and bounded custom PCM feeds for shared emitters.
mod budget;
mod item_worker;
mod rate_loop;
mod worker;
use super::{SoundData, asset};
use crate::{
    audio_render::StandardSource,
    media::AssetCache,
    pcm::PcmBroadcast,
    world_audio::{PlaybackSpec, SharedAudioScene},
};
use rodio::{Decoder, Player, Source, mixer::Mixer};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Cursor,
    num::{NonZeroU16, NonZeroU32},
    time::{Duration, Instant},
};

struct ActiveLoop {
    effect: super::effect_stream::Control,
    spec: PlaybackSpec,
    player: Player,
}
struct Clock {
    started: Instant,
    item: Option<String>,
    sound: String,
    timeline: Option<rate_loop::SharedTimeline>,
}
struct Feed {
    worker: Producer,
    pcm: Option<PcmBroadcast>,
    encoded_bytes: usize,
    sound: String,
}
enum Producer {
    Custom(worker::Worker),
    Item(item_worker::Handle),
}
impl Producer {
    fn poll(&self) -> Option<Result<crate::pcm::PcmSource, String>> {
        match self {
            Self::Custom(worker) => worker.poll(),
            Self::Item(worker) => worker.poll(),
        }
    }
}
fn clock_key(spec: &PlaybackSpec) -> String {
    if spec.id.starts_with("ambiance:") {
        format!("ambiance\0{}", spec.sound)
    } else {
        format!("{}\0{}", spec.id, spec.sound)
    }
}

pub(super) struct EmitterPlayback {
    mixer: Mixer,
    scene: SharedAudioScene,
    active: BTreeMap<String, ActiveLoop>,
    clocks: BTreeMap<String, Clock>,
    failed_assets: BTreeSet<String>,
    feeds: BTreeMap<String, Feed>,
    budget: budget::Budget,
    item_pool: Option<item_worker::Pool>,
}
impl EmitterPlayback {
    pub fn new(mixer: Mixer, scene: SharedAudioScene) -> Self {
        Self {
            mixer,
            scene,
            active: BTreeMap::new(),
            clocks: BTreeMap::new(),
            failed_assets: BTreeSet::new(),
            feeds: BTreeMap::new(),
            budget: budget::Budget::default(),
            item_pool: None,
        }
    }
    pub fn sync(&mut self, cache: &mut AssetCache) {
        let active_ids = self.active.keys().cloned().collect();
        let specs = self
            .scene
            .read()
            .map(|scene| scene.playback_specs(&active_ids))
            .unwrap_or_default();
        let mut ordered = Vec::new();
        let mut custom_keys = BTreeSet::new();
        let mut background_keys = BTreeSet::new();
        let mut budget_keys = BTreeSet::new();
        let mut encoded_bytes = 0;
        // Select available sources in frozen audibility order before reserving decoders.
        for spec in specs.into_iter().filter(|spec| !spec.stream) {
            if self.failed_assets.contains(&spec.sound) {
                continue;
            }
            let key = clock_key(&spec);
            let bundled = asset(&spec.sound);
            let custom = bundled.is_none();
            if custom && !custom_keys.contains(&key) && custom_keys.len() >= 8 {
                continue;
            }
            let (data, size) = if let Some(bytes) = bundled {
                (Some(SoundData::Bundled(bytes)), bytes.len())
            } else if let Some(feed) = self.feeds.get(&key) {
                (None, feed.encoded_bytes)
            } else if let Some(bytes) = cache.get_or_request(&spec.sound) {
                let size = bytes.len();
                (Some(SoundData::Cached(bytes)), size)
            } else {
                continue;
            };
            let budget_key = if custom { key.clone() } else { spec.id.clone() };
            if !budget_keys.contains(&budget_key) {
                if size > 128 * 1024 * 1024 - encoded_bytes {
                    continue;
                }
                encoded_bytes += size;
                budget_keys.insert(budget_key);
            }
            if custom {
                custom_keys.insert(key);
            }
            if custom || spec.id.starts_with("item:") {
                background_keys.insert(clock_key(&spec));
            }
            ordered.push((spec, data));
            if ordered.len() == 64 {
                break;
            }
        }
        let now = Instant::now();
        for (spec, _) in &ordered {
            if let Some(timeline) = self
                .clocks
                .get(&clock_key(spec))
                .and_then(|clock| clock.timeline.as_ref())
                && let Ok(mut timeline) = timeline.lock()
            {
                timeline.update(now, spec.rates, spec.loop_delay);
            }
        }
        let desired: BTreeMap<_, _> = ordered
            .iter()
            .map(|(spec, _)| (spec.id.clone(), spec.clone()))
            .collect();
        self.active.retain(|id, active| {
            if let Some(next) = desired.get(id)
                && next.sound == active.spec.sound
                && next.layer == active.spec.layer
                && !active.player.empty()
            {
                active.effect.set(next.effect);
                active.spec = next.clone();
                true
            } else {
                active.player.stop();
                false
            }
        });
        self.feeds.retain(|key, _| background_keys.contains(key));
        let mut ambiance_clocks = BTreeSet::new();
        for (spec, data) in ordered {
            let id = spec.id.clone();
            let ambiance = id.starts_with("ambiance:");
            let key = clock_key(&spec);
            if ambiance {
                ambiance_clocks.insert(key.clone());
            }
            if self.active.contains_key(&id) {
                continue;
            }
            let origin = self
                .clocks
                .entry(key.clone())
                .or_insert_with(|| Clock {
                    started: now,
                    item: (!ambiance).then_some(id.clone()),
                    sound: spec.sound.clone(),
                    timeline: id.starts_with("item:").then(|| {
                        std::sync::Arc::new(std::sync::Mutex::new(rate_loop::Timeline::new(
                            now,
                            spec.rates,
                            spec.initial_delay,
                            spec.loop_delay,
                        )))
                    }),
                })
                .started;
            let source: Box<dyn Source + Send> = if asset(&spec.sound).is_some()
                && !id.starts_with("item:")
            {
                let Some(data) = data else {
                    continue;
                };
                let Some(reservation) = self.budget.reserve(data.as_ref().len()) else {
                    continue;
                };
                let mut source = match StreamingLoop::new(
                    data,
                    spec.initial_delay,
                    spec.loop_delay,
                    now.saturating_duration_since(origin),
                ) {
                    Ok(source) => source,
                    Err(_) => {
                        self.mark_failed(spec.sound);
                        continue;
                    }
                };
                source._reservation = Some(reservation);
                if id.starts_with("cabin:") {
                    source.start_at_random_offset();
                }
                source.timing = Some((self.scene.clone(), id.clone()));
                Box::new(source)
            } else {
                if !self.feeds.contains_key(&key) {
                    let Some(data) = data else {
                        continue;
                    };
                    let bytes = data.as_ref().len();
                    let Some(reservation) = self.budget.reserve(bytes) else {
                        continue;
                    };
                    let worker = if id.starts_with("item:") {
                        let timeline = self.clocks[&key].timeline.as_ref().unwrap().clone();
                        self.item_pool
                            .get_or_insert_with(item_worker::Pool::new)
                            .start(data, &spec, self.scene.clone(), timeline, reservation)
                            .map(Producer::Item)
                    } else {
                        worker::Worker::start(data, &spec, origin, self.scene.clone(), reservation)
                            .map(Producer::Custom)
                    };
                    let Some(worker) = worker else {
                        continue;
                    };
                    self.feeds.insert(
                        key.clone(),
                        Feed {
                            worker,
                            pcm: None,
                            encoded_bytes: bytes,
                            sound: spec.sound.clone(),
                        },
                    );
                }
                let feed = self.feeds.get_mut(&key).unwrap();
                if feed.pcm.is_none()
                    && let Some(result) = feed.worker.poll()
                {
                    match result {
                        Ok(source) => feed.pcm = Some(PcmBroadcast::new(source)),
                        Err(_) => {
                            let failed = feed.sound.clone();
                            self.feeds.remove(&key);
                            self.mark_failed(failed);
                            continue;
                        }
                    }
                }
                let Some(pcm) = &feed.pcm else {
                    continue;
                };
                if pcm.ended() {
                    let failed = feed.sound.clone();
                    self.feeds.remove(&key);
                    self.mark_failed(failed);
                    continue;
                }
                Box::new(pcm.subscribe())
            };
            let (source, effect) = super::effect_stream::Stream::new(source, spec.effect);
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
                    effect,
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
    fn mark_failed(&mut self, sound: String) {
        if self.failed_assets.len() >= 256 {
            self.failed_assets.pop_first();
        }
        self.failed_assets.insert(sound);
    }

    pub fn reset(&mut self) {
        for active in self.active.values() {
            active.player.stop();
        }
        self.active.clear();
        self.feeds.clear();
        self.item_pool = None;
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
    _reservation: Option<budget::Reservation>,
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
            _reservation: None,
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

#[cfg(test)]
mod custom_tests;
