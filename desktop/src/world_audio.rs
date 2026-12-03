//! Positional audio presentation derived from confirmed server state.

mod acoustics;
mod emitters;

use crate::session::{Player, SessionState};
use acoustics::{AcousticWall, wall_mix};
pub(crate) use emitters::PlaybackSpec;
use emitters::{EmitterSpec, collect_emitters};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::LazyLock;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

pub const DEFAULT_HEARING_RADIUS: f64 = include!("../../server/app/default_hearing_radius.json");

/// Standard range for world sounds and speech, measured in grid squares.
pub fn grid_hearing_radius(state: &SessionState) -> f64 {
    state
        .welcome
        .as_ref()
        .and_then(|packet| packet["worldConfig"]["hearingRadius"].as_f64())
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(DEFAULT_HEARING_RADIUS)
}
pub const FOOTSTEP_GAIN: f32 = 0.7;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoicePresentation {
    near_field_distance: f64,
    near_field_gain: f32,
}

static VOICE_PRESENTATION: LazyLock<VoicePresentation> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../client/src/audio/voicePresentation.json"
    ))
    .expect("valid shared voice presentation definition")
});

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioPosition {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub acoustic_zone_id: String,
}

impl From<&Player> for AudioPosition {
    fn from(player: &Player) -> Self {
        Self {
            x: player.x.into(),
            y: player.y.into(),
            z: player.z.into(),
            acoustic_zone_id: player.acoustic_zone_id.clone(),
        }
    }
}

impl AudioPosition {
    pub fn from_packet(packet: &Value) -> Option<Self> {
        let position: Self = serde_json::from_value(packet.clone()).ok()?;
        (position.x.is_finite() && position.y.is_finite() && position.z.is_finite())
            .then_some(position)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum AudioLayer {
    Feedback,
    World,
    Item,
    Media,
    Voice,
}

#[derive(Clone, Copy, Debug)]
pub struct AudioSettings {
    pub hrtf: bool,
    pub mono: bool,
    pub enabled: bool,
    pub world_enabled: bool,
    pub item_enabled: bool,
    pub media_enabled: bool,
    pub voice_enabled: bool,
    pub master_gain: f32,
}

impl Default for AudioSettings {
    fn default() -> Self {
        Self {
            hrtf: false,
            mono: false,
            enabled: true,
            world_enabled: true,
            item_enabled: true,
            media_enabled: true,
            voice_enabled: true,
            master_gain: 1.0,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum OutputMode {
    #[default]
    Stereo,
    Mono,
    Binaural(Option<crate::binaural::Bearing>),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SpatialMix {
    pub output: OutputMode,
    pub gain: f32,
    pub pan: f32,
    pub lowpass_hz: f32,
}

impl Default for SpatialMix {
    fn default() -> Self {
        Self {
            output: OutputMode::Stereo,
            gain: 0.0,
            pan: 0.0,
            lowpass_hz: 20_000.0,
        }
    }
}

struct TransitionGain {
    from: f32,
    target: f32,
    started: Instant,
    duration: Duration,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct DoorPhase {
    id: u64,
    state: String,
    elapsed_ms: f32,
    duration_ms: f32,
}

struct Cabin {
    state: String,
    phase: Option<DoorPhase>,
    received: Instant,
}

/// Reusable acoustic state for positional recordings and remote voice tracks.
#[derive(Default)]
pub struct AudioScene {
    hearing_radius: Option<f64>,
    voice_gains: BTreeMap<String, f32>,
    heading: f32,
    listener: Option<AudioPosition>,
    listener_id: Option<String>,
    presentation_listener: Option<AudioPosition>,
    transition: Option<TransitionGain>,
    world_generation: u64,
    item_generations: BTreeMap<String, u64>,
    next_item_generation: u64,
    settings: AudioSettings,
    cabins: BTreeMap<String, Cabin>,
    users: BTreeMap<String, AudioPosition>,
    instruments: BTreeMap<String, AudioPosition>,
    walls: Vec<AcousticWall>,
    emitters: BTreeMap<String, EmitterSpec>,
}

pub type SharedAudioScene = Arc<RwLock<AudioScene>>;

impl AudioScene {
    pub fn hearing_radius(&self) -> f64 {
        self.hearing_radius.unwrap_or(DEFAULT_HEARING_RADIUS)
    }
    pub fn update(&mut self, state: &SessionState, settings: AudioSettings) {
        self.update_at(state, settings, Instant::now());
    }

    pub fn update_at(&mut self, state: &SessionState, settings: AudioSettings, now: Instant) {
        let listener_id = state.player.as_ref().map(|player| player.id.clone());
        if listener_id != self.listener_id {
            self.reset_world();
        }
        self.hearing_radius = Some(grid_hearing_radius(state));
        self.listener_id = listener_id;
        self.heading = state.player.as_ref().map_or(0.0, |p| p.facing_deg as f32);
        self.listener = state.player.as_ref().map(AudioPosition::from);
        self.settings = settings;
        self.item_generations
            .retain(|id, _| state.items.contains_key(id));
        for id in state.items.keys() {
            if !self.item_generations.contains_key(id) {
                self.next_item_generation = self.next_item_generation.wrapping_add(1);
                self.item_generations
                    .insert(id.clone(), self.next_item_generation);
            }
        }
        self.emitters = collect_emitters(state);
        self.users = state
            .users
            .iter()
            .filter_map(|(id, user)| {
                AudioPosition::from_packet(user).map(|position| (id.clone(), position))
            })
            .collect();
        self.walls = state
            .structures
            .values()
            .filter_map(|wall| serde_json::from_value(wall.clone()).ok())
            .collect();
        self.cabins.retain(|id, _| {
            state
                .items
                .get(id)
                .is_some_and(|item| item["type"] == "elevator")
        });
        self.instruments.clear();
        for (id, item) in &state.items {
            if item["type"] == "piano" {
                let position = if let Some(carrier) = item["carrierId"].as_str() {
                    if Some(carrier) == self.listener_id.as_deref() {
                        self.listener.clone()
                    } else {
                        self.users.get(carrier).cloned()
                    }
                } else {
                    item["x"]
                        .as_f64()
                        .zip(item["y"].as_f64())
                        .zip(item["z"].as_f64())
                        .map(|((x, y), z)| AudioPosition {
                            x,
                            y,
                            z,
                            acoustic_zone_id: format!("floor:{z}"),
                        })
                };
                if let Some(pos) = position {
                    self.instruments.insert(id.clone(), pos);
                }
            }
            if item["type"] != "elevator" {
                continue;
            }
            let next = item["params"]["state"].as_str().unwrap_or("idle");
            let phase = serde_json::from_value(item["elevatorAcousticPhase"].clone()).ok();
            if self
                .cabins
                .get(id)
                .is_none_or(|cabin| cabin.state != next || cabin.phase != phase)
            {
                self.cabins.insert(
                    id.clone(),
                    Cabin {
                        state: next.into(),
                        phase,
                        received: now,
                    },
                );
            }
        }
    }

    pub fn mix(
        &self,
        source: &AudioPosition,
        range: f64,
        gain: f32,
        layer: AudioLayer,
    ) -> SpatialMix {
        self.mix_at(source, range, gain, layer, Instant::now())
    }

    pub fn mix_at(
        &self,
        source: &AudioPosition,
        range: f64,
        gain: f32,
        layer: AudioLayer,
        now: Instant,
    ) -> SpatialMix {
        let Some(listener) = self.listener() else {
            return SpatialMix::default();
        };
        if !range.is_finite() || range <= 0.0 {
            return SpatialMix::default();
        }
        let dx = source.x - listener.x;
        let dy = source.y - listener.y;
        let dz = source.z - listener.z;
        let distance = dx.hypot(dy).hypot(dz);
        if !distance.is_finite() || distance > range {
            return SpatialMix::default();
        }
        let ratio = (1.0 - distance / range) as f32;
        let falloff = ratio * ratio * (3.0 - 2.0 * ratio);
        let spatial_gain =
            if layer == AudioLayer::Voice && distance < VOICE_PRESENTATION.near_field_distance {
                VOICE_PRESENTATION.near_field_gain
            } else {
                falloff
            };
        let pan = ((dx / range).clamp(-1.0, 1.0) * std::f64::consts::FRAC_PI_2).sin() as f32;
        self.apply_acoustics(source, gain * spatial_gain, pan, layer, now)
    }

    fn layer_enabled(&self, layer: AudioLayer) -> bool {
        self.settings.enabled
            && match layer {
                AudioLayer::Feedback => true,
                AudioLayer::World => self.settings.world_enabled,
                AudioLayer::Item => self.settings.item_enabled,
                AudioLayer::Media => self.settings.media_enabled,
                AudioLayer::Voice => self.settings.voice_enabled,
            }
    }

    fn apply_acoustics(
        &self,
        source: &AudioPosition,
        gain: f32,
        pan: f32,
        layer: AudioLayer,
        now: Instant,
    ) -> SpatialMix {
        let Some(listener) = self.listener() else {
            return SpatialMix::default();
        };
        if !self.layer_enabled(layer) || !gain.is_finite() || !self.settings.master_gain.is_finite()
        {
            return SpatialMix::default();
        }
        let transmission = if source.acoustic_zone_id == listener.acoustic_zone_id {
            1.0
        } else {
            self.zone_gain(&source.acoustic_zone_id, now)
                * self.zone_gain(&listener.acoustic_zone_id, now)
        };
        let wall = wall_mix(&self.walls, listener, source);
        let (dx, dy, dz) = (
            source.x - listener.x,
            source.y - listener.y,
            source.z - listener.z,
        );
        let distance = dx.hypot(dy).hypot(dz);
        let output = if self.settings.mono {
            OutputMode::Mono
        } else if self.settings.hrtf {
            OutputMode::Binaural((distance > 0.0).then(|| crate::binaural::Bearing {
                azimuth: dx.atan2(dy).to_degrees() as f32 - self.heading,
                elevation: dz.atan2(dx.hypot(dy)).to_degrees() as f32,
            }))
        } else {
            OutputMode::Stereo
        };
        SpatialMix {
            output,
            gain: gain.max(0.0)
                * transmission
                * wall.gain
                * self.settings.master_gain.clamp(0.0, 1.0),
            pan,
            lowpass_hz: wall.lowpass_hz,
        }
    }

    pub fn set_voice_gains(&mut self, gains: BTreeMap<String, f32>) {
        self.voice_gains = gains;
    }

    pub(crate) fn cue_mix(&self, cue: &WorldSoundCue) -> SpatialMix {
        match &cue.source {
            Some(source) => self.mix(source, cue.range, cue.gain, cue.layer),
            None => self.local_mix(cue.gain, cue.layer),
        }
    }

    pub fn mix_user(&self, id: &str, range: f64, gain: f32, layer: AudioLayer) -> SpatialMix {
        let gain = if layer == AudioLayer::Voice {
            gain * self.voice_gains.get(id).copied().unwrap_or(1.0)
        } else {
            gain
        };
        self.users
            .get(id)
            .map(|source| self.mix(source, range, gain, layer))
            .unwrap_or_default()
    }

    pub fn local_mix(&self, gain: f32, layer: AudioLayer) -> SpatialMix {
        self.listener()
            .map(|listener| self.mix(listener, self.hearing_radius(), gain, layer))
            .unwrap_or_default()
    }

    pub fn listener_position(&self) -> Option<&AudioPosition> {
        self.listener()
    }

    pub fn user_position(&self, id: &str) -> Option<&AudioPosition> {
        self.users.get(id)
    }

    pub fn instrument_position(&self, id: &str) -> Option<&AudioPosition> {
        self.instruments.get(id)
    }

    fn listener(&self) -> Option<&AudioPosition> {
        self.presentation_listener
            .as_ref()
            .or(self.listener.as_ref())
    }

    /// Animate hearing independently from the retained server-owned player position.
    pub fn set_presentation_listener(&mut self, listener: Option<AudioPosition>) {
        self.presentation_listener = listener.filter(|position| {
            self.listener.is_some()
                && position.x.is_finite()
                && position.y.is_finite()
                && position.z.is_finite()
        });
    }

    /// Apply a timed world/item/voice envelope after each source's spatial smoothing.
    pub fn set_transition_gain(&mut self, target: f32, duration: Duration) {
        self.set_transition_gain_at(target, duration, Instant::now());
    }

    fn set_transition_gain_at(&mut self, target: f32, duration: Duration, now: Instant) {
        let from = self.transition_gain_at(AudioLayer::World, now);
        let target = if target.is_finite() {
            target.clamp(0.0, 1.0)
        } else {
            1.0
        };
        self.transition = Some(TransitionGain {
            from,
            target,
            started: now,
            duration,
        });
    }

    pub fn transition_gain(&self, layer: AudioLayer) -> f32 {
        self.transition_gain_at(layer, Instant::now())
    }

    fn transition_gain_at(&self, layer: AudioLayer, now: Instant) -> f32 {
        if layer == AudioLayer::Feedback {
            return 1.0;
        }
        let Some(transition) = &self.transition else {
            return 1.0;
        };
        let progress = if transition.duration.is_zero() {
            1.0
        } else {
            (now.saturating_duration_since(transition.started)
                .as_secs_f32()
                / transition.duration.as_secs_f32())
            .min(1.0)
        };
        transition.from + (transition.target - transition.from) * progress
    }

    pub(crate) fn world_generation(&self) -> u64 {
        self.world_generation
    }

    pub(crate) fn item_generation(&self, id: &str) -> Option<u64> {
        self.item_generations.get(id).copied()
    }

    pub fn reset_world(&mut self) {
        self.item_generations.clear();
        self.world_generation = self.world_generation.wrapping_add(1);
        self.reset_presentation();
    }

    pub fn reset_presentation(&mut self) {
        self.presentation_listener = None;
        self.transition = None;
    }

    fn zone_gain(&self, zone: &str, now: Instant) -> f32 {
        if zone.starts_with("floor:") {
            return 1.0;
        }
        let Some(cabin) = zone
            .strip_prefix("elevator:")
            .and_then(|id| self.cabins.get(id))
        else {
            return 0.0;
        };
        if cabin.state == "door_open" {
            return 1.0;
        }
        let Some(phase) = &cabin.phase else {
            return 0.0;
        };
        if phase.state != cabin.state || !phase.duration_ms.is_finite() || phase.duration_ms <= 0.0
        {
            return 0.0;
        }
        let elapsed =
            phase.elapsed_ms + now.saturating_duration_since(cabin.received).as_secs_f32() * 1000.0;
        let progress = (elapsed / phase.duration_ms).clamp(0.0, 1.0);
        match cabin.state.as_str() {
            "opening" | "arriving" => progress,
            "closing" => 1.0 - progress,
            _ => 0.0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct WorldSoundCue {
    /// Only identified item-use events may wait briefly for a cold custom asset.
    pub item_id: Option<String>,
    pub preserve_stereo_at_source: bool,
    pub sound: String,
    /// Local footsteps retain the web client's centered, unattenuated presentation.
    pub source: Option<AudioPosition>,
    pub gain: f32,
    pub range: f64,
    pub layer: AudioLayer,
}

/// Selects cues before applying a packet so rejected moves and first sightings stay silent.
pub struct WorldAudioRuntime {
    random_state: u64,
}

impl Default for WorldAudioRuntime {
    fn default() -> Self {
        use std::time::{SystemTime, UNIX_EPOCH};
        Self {
            random_state: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos() as u64
                | 1,
        }
    }
}

impl WorldAudioRuntime {
    pub fn handle_packet(&mut self, state: &SessionState, packet: &Value) -> Vec<WorldSoundCue> {
        match packet["type"].as_str().unwrap_or_default() {
            "update_position" => {
                let mut cues: Vec<_> = self.step(state, packet).into_iter().collect();
                let id = packet["id"].as_str().unwrap_or_default();
                let previous = if state.player.as_ref().is_some_and(|player| player.id == id) {
                    state
                        .player
                        .as_ref()
                        .and_then(|player| player.riding_travelator_id.as_deref())
                } else {
                    state
                        .users
                        .get(id)
                        .and_then(|user| user["ridingTravelatorId"].as_str())
                };
                if packet["ridingTravelatorId"]
                    .as_str()
                    .is_some_and(|belt| Some(belt) != previous)
                    && let Some(cue) = rider_start(state, packet)
                {
                    cues.push(cue);
                }
                cues
            }
            "welcome" => std::iter::once(&packet["player"])
                .chain(packet["users"].as_array().into_iter().flatten())
                .filter(|user| user["ridingTravelatorId"].is_string())
                .filter_map(|user| rider_start(state, user))
                .collect(),
            "teleport_complete" => AudioPosition::from_packet(packet)
                .map(|source| WorldSoundCue {
                    item_id: None,
                    preserve_stereo_at_source: false,
                    sound: "/sounds/teleport.ogg".into(),
                    source: Some(source),
                    gain: 1.0,
                    range: grid_hearing_radius(state),
                    layer: AudioLayer::World,
                })
                .into_iter()
                .collect(),
            "world_sound" | "item_use_sound" => {
                let Some(mut source) = AudioPosition::from_packet(packet) else {
                    return vec![];
                };
                if packet["type"] == "item_use_sound"
                    && let Some(item) = packet["itemId"].as_str().and_then(|id| state.items.get(id))
                    && item["carrierId"].is_null()
                    && item["type"] != "elevator"
                    && let Some(listener) = &state.player
                    && let (Some(x), Some(y), Some(z)) =
                        (item["x"].as_f64(), item["y"].as_f64(), item["z"].as_f64())
                {
                    source.x =
                        (listener.x as f64).clamp(x, item["endX"].as_f64().unwrap_or(x).max(x));
                    source.y =
                        (listener.y as f64).clamp(y, item["endY"].as_f64().unwrap_or(y).max(y));
                    source.z =
                        (listener.z as f64).clamp(z, item["endZ"].as_f64().unwrap_or(z).max(z));
                    source.acoustic_zone_id = format!("floor:{}", source.z);
                }
                if let Some(listener) = &state.player {
                    match packet["doorOrientation"].as_str() {
                        Some("horizontal") if (listener.y as f64) < source.y => source.y -= 1.0,
                        Some("vertical") if (listener.x as f64) < source.x => source.x -= 1.0,
                        _ => {}
                    }
                }
                let Some(sound) = packet["sound"].as_str().filter(|sound| !sound.is_empty()) else {
                    return vec![];
                };
                vec![WorldSoundCue {
                    item_id: (packet["type"] == "item_use_sound")
                        .then(|| packet["itemId"].as_str().map(str::to_owned))
                        .flatten(),
                    preserve_stereo_at_source: packet["type"] == "item_use_sound",
                    sound: sound.into(),
                    source: Some(source),
                    gain: packet["gain"].as_f64().unwrap_or(1.0) as f32,
                    range: packet["range"]
                        .as_f64()
                        .unwrap_or_else(|| grid_hearing_radius(state)),
                    layer: AudioLayer::World,
                }]
            }
            _ => vec![],
        }
    }

    fn step(&mut self, state: &SessionState, packet: &Value) -> Option<WorldSoundCue> {
        let id = packet["id"].as_str()?;
        let local = state.player.as_ref().is_some_and(|player| player.id == id);
        let previous = if local {
            state.player.as_ref().map(AudioPosition::from)
        } else {
            state.users.get(id).and_then(AudioPosition::from_packet)
        }?;
        let position = AudioPosition::from_packet(packet)?;
        let distance = (position.x - previous.x).hypot(position.y - previous.y);
        let entered = (distance > 0.0 || position.z != previous.z)
            && on_travelator_entrance(state, &position);
        if !entered
            && (distance == 0.0
                || distance > 1.5
                || position.z != previous.z
                || packet["movement"] != "walk"
                || packet["travelatorId"].is_string())
        {
            return None;
        }
        let sound = if entered {
            "/sounds/travelator_entrance.ogg".into()
        } else {
            self.footstep(state, &position)
        };
        Some(WorldSoundCue {
            item_id: None,
            preserve_stereo_at_source: false,
            sound,
            source: (!local).then_some(position),
            gain: FOOTSTEP_GAIN,
            range: grid_hearing_radius(state),
            layer: if local && !entered {
                AudioLayer::Feedback
            } else {
                AudioLayer::World
            },
        })
    }

    fn footstep(&mut self, state: &SessionState, position: &AudioPosition) -> String {
        let set = state
            .platforms
            .values()
            .find(|platform| platform_contains(platform, position))
            .and_then(|platform| platform["footstepSet"].as_str())
            .unwrap_or("default");
        let sets = state
            .welcome
            .as_ref()
            .and_then(|welcome| welcome["worldConfig"]["footstepSets"].as_array());
        let urls = sets
            .and_then(|sets| {
                sets.iter()
                    .find(|entry| {
                        entry["id"] == set
                            && entry["urls"]
                                .as_array()
                                .is_some_and(|urls| !urls.is_empty())
                    })
                    .or_else(|| sets.iter().find(|entry| entry["id"] == "default"))
            })
            .and_then(|entry| entry["urls"].as_array());
        self.random_state ^= self.random_state << 13;
        self.random_state ^= self.random_state >> 7;
        self.random_state ^= self.random_state << 17;
        urls.and_then(|urls| urls.get(self.random_state as usize % urls.len().max(1)))
            .and_then(Value::as_str)
            .unwrap_or("/sounds/steps/default/step-1.ogg")
            .into()
    }
}

fn rider_start(state: &SessionState, packet: &Value) -> Option<WorldSoundCue> {
    let position = AudioPosition::from_packet(packet)?;
    if position.acoustic_zone_id.starts_with("elevator:") {
        return None;
    }
    let local = state
        .player
        .as_ref()
        .is_some_and(|player| Some(player.id.as_str()) == packet["id"].as_str());
    Some(WorldSoundCue {
        item_id: None,
        sound: "/sounds/travelator_start.ogg".into(),
        source: (!local).then_some(position),
        preserve_stereo_at_source: false,
        gain: FOOTSTEP_GAIN,
        range: grid_hearing_radius(state),
        layer: AudioLayer::World,
    })
}

fn coordinate(value: &Value, key: &str) -> f64 {
    value[key].as_f64().unwrap_or(f64::NAN)
}

pub(crate) fn platform_distance(platform: &Value, position: &AudioPosition) -> f64 {
    let x0 = coordinate(platform, "startX");
    let x1 = coordinate(platform, "endX");
    let y0 = coordinate(platform, "startY");
    let y1 = coordinate(platform, "endY");
    let z = coordinate(platform, "z");
    if ![x0, x1, y0, y1, z].iter().all(|value| value.is_finite()) || x1 < x0 || y1 < y0 {
        return f64::INFINITY;
    }
    (position.x - position.x.clamp(x0, x1))
        .hypot(position.y - position.y.clamp(y0, y1))
        .hypot(position.z - z)
}

fn platform_contains(platform: &Value, position: &AudioPosition) -> bool {
    platform_distance(platform, position) == 0.0
}

fn on_travelator_entrance(state: &SessionState, position: &AudioPosition) -> bool {
    state.travelators.values().any(|belt| {
        coordinate(belt, "startX") == position.x
            && coordinate(belt, "startY") == position.y
            && coordinate(belt, "floorZ") == position.z
    })
}

#[cfg(test)]
mod tests;
