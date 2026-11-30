//! Bounded custom-event preparation and short-lived item-use requests.
use super::{SoundData, asset};
use crate::media::AssetCache;
use crate::session::SessionState;
use crate::world_audio::{
    AudioPosition, AudioScene, HEARING_RADIUS, WorldSoundCue, platform_distance,
};
use rodio::{Decoder, Source, buffer::SamplesBuffer};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    io::Cursor,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

const CACHE_BYTES: usize = 64 * 1024 * 1024;
const CACHE_ENTRIES: usize = 256;
const MAX_EVENT_SAMPLES: usize = 2_097_152;
const MAX_WARM: usize = 128;
const MAX_PENDING_USES: usize = 32;
const USE_MAX_AGE: Duration = Duration::from_secs(1);
static WORKERS: AtomicUsize = AtomicUsize::new(0);

type Clip = (SamplesBuffer, bool);
struct Cached {
    clip: Clip,
    touched: u64,
}
struct Job {
    ready: mpsc::Receiver<Result<Clip, String>>,
    cancelled: Arc<AtomicBool>,
}
impl Drop for Job {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}
struct Slot;
impl Drop for Slot {
    fn drop(&mut self) {
        WORKERS.fetch_sub(1, Ordering::AcqRel);
    }
}
struct Request {
    name: String,
    urgent: bool,
    warm: bool,
}
pub(super) struct ReadyEvent {
    pub cue: WorldSoundCue,
    pub scope: Option<(u64, u64)>,
}

struct PendingUse {
    scope: Option<(u64, u64)>,
    cue: WorldSoundCue,
    started: Instant,
    world: u64,
    item: u64,
}

#[derive(Default)]
pub(super) struct Events {
    scope: Option<(u64, u64)>,
    clips: BTreeMap<String, Cached>,
    jobs: BTreeMap<String, Job>,
    failed: BTreeSet<String>,
    queue: VecDeque<Request>,
    warm: Vec<String>,
    pending: VecDeque<PendingUse>,
    clock: u64,
}

pub(super) fn decode(data: SoundData, cancelled: &AtomicBool) -> Result<Clip, String> {
    // Cached/bundled bytes are seekable, including MP4 files with trailing metadata.
    let length = data.as_ref().len() as u64;
    let decoder = Decoder::builder()
        .with_data(Cursor::new(data))
        .with_byte_len(length)
        .with_seekable(true)
        .build()
        .map_err(|error| error.to_string())?;
    decode_source(decoder, cancelled)
}

fn decode_source(decoder: impl Source, cancelled: &AtomicBool) -> Result<Clip, String> {
    let rate = decoder.sample_rate();
    let channels = decoder.channels().get();
    if channels > 2 || !(8000..=192000).contains(&rate.get()) {
        return Err("World recordings must be mono or stereo at a supported sample rate.".into());
    }
    let mono = channels == 1;
    let mut samples = Vec::new();
    for (index, sample) in decoder.enumerate() {
        if index.is_multiple_of(8192) && cancelled.load(Ordering::Acquire) {
            return Err("Audio preparation ended.".into());
        }
        if samples.len() + if mono { 2 } else { 1 } > MAX_EVENT_SAMPLES {
            return Err("This recording is too long for an event cue.".into());
        }
        if mono {
            samples.extend([sample * std::f32::consts::FRAC_1_SQRT_2; 2]);
        } else {
            samples.push(sample);
        }
    }
    Ok((
        SamplesBuffer::new(2.try_into().unwrap(), rate, samples),
        mono,
    ))
}

impl Events {
    pub fn bind_scope(&mut self, scope: Option<(u64, u64)>) {
        if self.scope != scope {
            *self = Self {
                scope,
                ..Self::default()
            };
        }
    }

    pub fn reset_world(&mut self) {
        self.jobs.clear();
        self.queue.clear();
        self.warm.clear();
        self.pending.clear();
    }
    fn insert(&mut self, name: String, clip: Clip) {
        let size = clip.0.len() * 4;
        while self
            .clips
            .values()
            .map(|value| value.clip.0.len() * 4)
            .sum::<usize>()
            + size
            > CACHE_BYTES
            || self.clips.len() >= CACHE_ENTRIES
        {
            let oldest = self
                .clips
                .iter()
                .min_by_key(|(_, value)| value.touched)
                .map(|(key, _)| key.clone());
            if let Some(oldest) = oldest {
                self.clips.remove(&oldest);
            } else {
                break;
            }
        }
        self.clock = self.clock.wrapping_add(1);
        self.clips.insert(
            name,
            Cached {
                clip,
                touched: self.clock,
            },
        );
    }
    fn cached(&mut self, name: &str) -> Option<Clip> {
        let clip = self.clips.get_mut(name)?;
        self.clock = self.clock.wrapping_add(1);
        clip.touched = self.clock;
        Some(clip.clip.clone())
    }
    fn enqueue(&mut self, name: &str, urgent: bool, warm: bool) {
        if self.clips.contains_key(name)
            || self.jobs.contains_key(name)
            || self.failed.contains(name)
        {
            return;
        }
        if let Some(index) = self.queue.iter().position(|request| request.name == name) {
            if urgent {
                let mut request = self.queue.remove(index).unwrap();
                request.urgent = true;
                request.warm = false;
                self.queue.push_front(request);
            }
            return;
        }
        if self.queue.len() >= MAX_WARM {
            if !urgent {
                return;
            }
            self.queue.pop_back();
        }
        let request = Request {
            name: name.into(),
            urgent,
            warm,
        };
        if urgent {
            self.queue.push_front(request);
        } else {
            self.queue.push_back(request);
        }
    }
    pub fn prepare(
        &mut self,
        name: &str,
        cache: &mut AssetCache,
        urgent: bool,
    ) -> Result<Option<Clip>, String> {
        self.bind_scope(cache.live_scope());
        if let Some(clip) = self.cached(name) {
            return Ok(Some(clip));
        }
        if let Some(bytes) = asset(name) {
            let clip = decode(SoundData::Bundled(bytes), &AtomicBool::new(false))?;
            self.insert(name.into(), clip.clone());
            return Ok(Some(clip));
        }
        self.enqueue(name, urgent, false);
        self.pump(cache);
        Ok(self.cached(name))
    }
    pub fn update_warm(&mut self, state: &SessionState, cache: &AssetCache) {
        self.bind_scope(cache.live_scope());
        let Some(player) = &state.player else {
            return;
        };
        let position = AudioPosition::from(player);
        let mut distances = BTreeMap::<String, f64>::new();
        for platform in state.platforms.values() {
            let distance = platform_distance(platform, &position);
            if distance <= HEARING_RADIUS + 1.0 {
                let id = platform["footstepSet"].as_str().unwrap_or("default");
                distances
                    .entry(id.into())
                    .and_modify(|old| *old = old.min(distance))
                    .or_insert(distance);
            }
        }
        let mut sets: Vec<_> = state
            .welcome
            .as_ref()
            .and_then(|welcome| welcome["worldConfig"]["footstepSets"].as_array())
            .into_iter()
            .flatten()
            .filter_map(|set| {
                let id = set["id"].as_str()?;
                distances.get(id).map(|distance| (*distance, set))
            })
            .collect();
        sets.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut seen = BTreeSet::new();
        let names: Vec<_> = sets
            .into_iter()
            .flat_map(|(_, set)| set["urls"].as_array().into_iter().flatten())
            .filter_map(|name| name.as_str())
            .filter(|name| asset(name).is_none())
            .filter(|name| seen.insert((*name).to_owned()))
            .take(MAX_WARM)
            .map(str::to_owned)
            .collect();
        if self.warm != names {
            self.queue.retain(|request| !request.warm);
            self.warm = names;
            for name in self.warm.clone() {
                self.enqueue(&name, false, true);
            }
        }
    }
    pub fn pump(&mut self, cache: &mut AssetCache) {
        self.bind_scope(cache.live_scope());
        let completed: Vec<_> = self
            .jobs
            .iter()
            .filter_map(|(name, job)| match job.ready.try_recv() {
                Ok(result) => Some((name.clone(), result)),
                Err(mpsc::TryRecvError::Disconnected) => {
                    Some((name.clone(), Err("Audio preparation ended.".into())))
                }
                Err(mpsc::TryRecvError::Empty) => None,
            })
            .collect();
        for (name, result) in completed {
            self.jobs.remove(&name);
            match result {
                Ok(clip) => self.insert(name, clip),
                Err(_) if self.failed.len() < 256 => {
                    self.failed.insert(name);
                }
                Err(_) => {}
            }
        }
        for _ in 0..self.queue.len() {
            let Some(request) = self.queue.pop_front() else {
                break;
            };
            if self.clips.contains_key(&request.name) || self.failed.contains(&request.name) {
                continue;
            }
            let Some(bytes) = cache.get_with_priority(&request.name, request.urgent) else {
                self.queue.push_back(request);
                continue;
            };
            if self.jobs.len() >= 2
                || WORKERS
                    .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                        (count < 2).then_some(count + 1)
                    })
                    .is_err()
            {
                self.queue.push_back(request);
                continue;
            }
            let slot = Slot;
            let cancelled = Arc::new(AtomicBool::new(false));
            let cancel = cancelled.clone();
            let (sender, ready) = mpsc::sync_channel(1);
            if std::thread::Builder::new()
                .name("grid-event-decode".into())
                .spawn(move || {
                    let _slot = slot;
                    let _ = sender.send(decode(SoundData::Cached(bytes), &cancel));
                })
                .is_ok()
            {
                self.jobs.insert(request.name, Job { ready, cancelled });
            } else {
                self.queue.push_back(request);
            }
        }
    }
    pub fn defer(&mut self, cue: &WorldSoundCue, scene: &AudioScene) {
        let Some(item) = cue
            .item_id
            .as_deref()
            .and_then(|id| scene.item_generation(id))
        else {
            return;
        };
        if self.pending.len() >= MAX_PENDING_USES {
            self.pending.pop_front();
        }
        self.pending.push_back(PendingUse {
            scope: self.scope,
            cue: cue.clone(),
            started: Instant::now(),
            world: scene.world_generation(),
            item,
        });
    }
    pub fn ready_events(&mut self, scene: &AudioScene, cache: &mut AssetCache) -> Vec<ReadyEvent> {
        self.pump(cache);
        let mut ready = Vec::new();
        for pending in std::mem::take(&mut self.pending) {
            if pending.scope != self.scope
                || pending.scope != cache.live_scope()
                || pending.started.elapsed() > USE_MAX_AGE
                || scene.cue_mix(&pending.cue).gain <= 0.0
                || pending.world != scene.world_generation()
                || pending
                    .cue
                    .item_id
                    .as_deref()
                    .and_then(|id| scene.item_generation(id))
                    != Some(pending.item)
            {
                continue;
            }
            let available = self
                .prepare(&pending.cue.sound, cache, true)
                .ok()
                .flatten()
                .is_some();
            // Authentication can rotate on the socket thread during preparation.
            if pending.scope != self.scope || pending.scope != cache.live_scope() {
                continue;
            }
            if available {
                ready.push(ReadyEvent {
                    cue: pending.cue,
                    scope: pending.scope,
                });
            } else {
                self.pending.push_back(pending);
            }
        }
        ready
    }
}

#[cfg(test)]
mod tests;
