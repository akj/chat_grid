//! Server catalog defaults and geometry for generic item and ambiance emitters.

use super::{AudioLayer, AudioPosition, AudioScene, SpatialMix, grid_hearing_radius};
use crate::{effects::Effect, emit_rates::EmitRates, session::SessionState};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

#[derive(Clone)]
pub(super) struct EmitterSpec {
    effect: Effect,
    rates: EmitRates,
    stream: bool,
    channel: String,
    pub sound: String,
    pub layer: AudioLayer,
    pub initial_delay: Duration,
    pub loop_delay: Duration,
    geometry: Geometry,
    volume: f32,
    range: f64,
    directional: bool,
    facing: f64,
}

#[derive(Clone)]
enum Geometry {
    Cabin(AudioPosition),
    Item {
        min: [f64; 3],
        max: [f64; 3],
        carrier: Option<String>,
        floors: Vec<f64>,
    },
    Ambiance {
        min: [f64; 2],
        max: [f64; 2],
        z: f64,
        fade: f64,
    },
}

#[derive(Clone, PartialEq)]
pub(crate) struct PlaybackSpec {
    pub effect: Effect,
    pub rates: EmitRates,
    pub stream: bool,
    pub channel: String,
    pub id: String,
    pub sound: String,
    pub layer: AudioLayer,
    pub initial_delay: Duration,
    pub loop_delay: Duration,
}

fn number(value: &Value) -> Option<f64> {
    let number = value
        .as_f64()
        .or_else(|| value.as_str().and_then(|text| text.parse().ok()))?;
    number.is_finite().then_some(number)
}

fn parameter(params: &Value, defaults: &Value, key: &str, fallback: f64) -> f64 {
    number(&params[key])
        .or_else(|| number(&defaults[key]))
        .unwrap_or(fallback)
}

fn delay(params: &Value, defaults: &Value, key: &str) -> Duration {
    Duration::from_secs_f64(parameter(params, defaults, key, 0.0).clamp(0.0, 300.0))
}

pub(super) fn collect_emitters(state: &SessionState) -> BTreeMap<String, EmitterSpec> {
    let definitions = state
        .welcome
        .as_ref()
        .and_then(|welcome| welcome["uiDefinitions"]["itemTypes"].as_array());
    let mut emitters = BTreeMap::new();
    for (id, item) in &state.items {
        if item["params"]["enabled"] == false {
            continue;
        }
        let radio = item["type"] == "radio_station";
        let raw = item["params"][if radio { "streamUrl" } else { "emitSound" }]
            .as_str()
            .or_else(|| {
                if radio {
                    None
                } else {
                    item["emitSound"].as_str()
                }
            })
            .unwrap_or_default()
            .trim();
        if raw.is_empty()
            || ["none", "off"]
                .iter()
                .any(|value| raw.eq_ignore_ascii_case(value))
        {
            continue;
        }
        let defaults = definitions
            .and_then(|types| types.iter().find(|entry| entry["type"] == item["type"]))
            .map(|entry| &entry["globalProperties"])
            .unwrap_or(&Value::Null);
        let params = &item["params"];
        let Some(min) = item_position(item) else {
            continue;
        };
        let max = [
            number(&item["endX"]).unwrap_or(min[0]).max(min[0]),
            number(&item["endY"]).unwrap_or(min[1]).max(min[1]),
            number(&item["endZ"]).unwrap_or(min[2]).max(min[2]),
        ];
        let floors = params["floorZs"]
            .as_array()
            .map(|floors| floors.iter().filter_map(number).collect())
            .unwrap_or_default();
        let range = number(&params["emitRange"])
            .filter(|range| *range > 0.0)
            .or_else(|| number(&defaults["emitRange"]).filter(|range| *range > 0.0))
            .unwrap_or(15.0);
        emitters.insert(
            format!("item:{id}"),
            EmitterSpec {
                effect: Effect::from_item(params, radio),
                rates: if radio {
                    EmitRates::default()
                } else {
                    EmitRates::from_item(params, defaults)
                },
                stream: radio,
                channel: item["params"]["mediaChannel"]
                    .as_str()
                    .unwrap_or("stereo")
                    .into(),
                sound: raw.into(),
                layer: if radio {
                    AudioLayer::Media
                } else {
                    AudioLayer::Item
                },
                initial_delay: delay(params, defaults, "emitInitialDelay"),
                loop_delay: delay(params, defaults, "emitLoopDelay"),
                geometry: Geometry::Item {
                    min,
                    max,
                    carrier: item["carrierId"].as_str().map(str::to_owned),
                    floors,
                },
                volume: (parameter(
                    params,
                    defaults,
                    if radio { "mediaVolume" } else { "emitVolume" },
                    if radio { 50.0 } else { 100.0 },
                )
                .clamp(0.0, 100.0)
                    / 100.0) as f32,
                range: if range > 0.0 { range } else { 15.0 },
                directional: params["directional"]
                    .as_bool()
                    .unwrap_or(defaults["directional"] == true),
                facing: parameter(params, defaults, "facing", 0.0).rem_euclid(360.0),
            },
        );
    }
    for (id, item) in &state.items {
        if item["type"] != "elevator" {
            continue;
        }
        let zone = format!("elevator:{id}");
        let inside = state
            .player
            .as_ref()
            .is_some_and(|player| player.acoustic_zone_id == zone);
        if !inside
            && !matches!(
                item["params"]["state"].as_str(),
                Some("opening" | "arriving" | "door_open" | "closing")
            )
        {
            continue;
        }
        let Some([x, y, _]) = item_position(item) else {
            continue;
        };
        let Some(z) = number(&item["params"]["currentZ"]) else {
            continue;
        };
        let defaults = definitions
            .and_then(|types| types.iter().find(|entry| entry["type"] == "elevator"))
            .map(|entry| &entry["globalProperties"])
            .unwrap_or(&Value::Null);
        let range = parameter(
            &item["params"],
            defaults,
            "emitRange",
            grid_hearing_radius(state),
        );
        let range = if range > 0.0 {
            range.max(1.0)
        } else {
            grid_hearing_radius(state)
        };
        emitters.insert(
            format!("cabin:{id}"),
            EmitterSpec {
                effect: Effect::default(),
                rates: EmitRates::default(),
                stream: false,
                channel: "stereo".into(),
                sound: "/sounds/elevator_inside.ogg".into(),
                layer: AudioLayer::Item,
                initial_delay: Duration::ZERO,
                loop_delay: Duration::ZERO,
                geometry: Geometry::Cabin(AudioPosition {
                    x,
                    y,
                    z,
                    acoustic_zone_id: zone,
                }),
                volume: 1.0,
                range,
                directional: false,
                facing: 0.0,
            },
        );
    }
    let local = state.player.as_ref().and_then(|player| {
        player.riding_travelator_id.as_deref().map(|belt| {
            (
                player.id.clone(),
                belt.to_owned(),
                player.acoustic_zone_id.clone(),
            )
        })
    });
    let peers = state.users.iter().filter_map(|(id, user)| {
        user["ridingTravelatorId"].as_str().map(|belt| {
            (
                id.clone(),
                belt.to_owned(),
                user["acousticZoneId"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned(),
            )
        })
    });
    for (id, belt, zone) in local.into_iter().chain(peers) {
        if !state.travelators.contains_key(&belt) || zone.starts_with("elevator:") {
            continue;
        }
        emitters.insert(
            format!("rider:{id}"),
            EmitterSpec {
                effect: Effect::default(),
                rates: EmitRates::default(),
                stream: false,
                channel: "stereo".into(),
                sound: "/sounds/travelator_slide.ogg".into(),
                layer: AudioLayer::World,
                initial_delay: Duration::ZERO,
                loop_delay: Duration::ZERO,
                geometry: Geometry::Item {
                    min: [0.0; 3],
                    max: [0.0; 3],
                    carrier: Some(id),
                    floors: Vec::new(),
                },
                volume: super::FOOTSTEP_GAIN,
                range: grid_hearing_radius(state),
                directional: false,
                facing: 0.0,
            },
        );
    }
    let catalog = state
        .welcome
        .as_ref()
        .and_then(|welcome| welcome["worldConfig"]["ambianceTypes"].as_array());
    for (id, region) in &state.ambiances {
        let Some(sound) = catalog
            .and_then(|catalog| {
                catalog
                    .iter()
                    .find(|entry| entry["id"] == region["soundId"])
            })
            .and_then(|entry| entry["url"].as_str())
            .filter(|url| !url.is_empty())
        else {
            continue;
        };
        let Some([start_x, start_y, end_x, end_y, z]) = coordinates(region) else {
            continue;
        };
        let fade = number(&region["fadeDistance"])
            .unwrap_or(5.0)
            .clamp(0.0, 100.0);
        emitters.insert(
            format!("ambiance:{id}"),
            EmitterSpec {
                effect: Effect::default(),
                rates: EmitRates::default(),
                stream: false,
                channel: "stereo".into(),
                sound: sound.into(),
                layer: AudioLayer::World,
                initial_delay: Duration::ZERO,
                loop_delay: Duration::ZERO,
                geometry: Geometry::Ambiance {
                    min: [start_x.min(end_x), start_y.min(end_y)],
                    max: [start_x.max(end_x), start_y.max(end_y)],
                    z,
                    fade,
                },
                volume: (number(&region["volume"]).unwrap_or(25.0).clamp(0.0, 100.0) / 100.0)
                    as f32,
                range: grid_hearing_radius(state).max(fade).max(1.0),
                directional: false,
                facing: 0.0,
            },
        );
    }
    emitters
}

fn item_position(item: &Value) -> Option<[f64; 3]> {
    Some([
        number(&item["x"])?,
        number(&item["y"])?,
        number(&item["z"])?,
    ])
}
fn coordinates(region: &Value) -> Option<[f64; 5]> {
    Some([
        number(&region["startX"])?,
        number(&region["startY"])?,
        number(&region["endX"])?,
        number(&region["endY"])?,
        number(&region["floorZ"])?,
    ])
}

impl EmitterSpec {
    fn source(&self, scene: &AudioScene) -> Option<AudioPosition> {
        let listener = scene.listener()?;
        match &self.geometry {
            Geometry::Cabin(position) => {
                Some(if position.acoustic_zone_id == listener.acoustic_zone_id {
                    listener.clone()
                } else {
                    position.clone()
                })
            }
            Geometry::Item {
                min,
                max,
                carrier,
                floors,
            } => {
                if let Some(carrier) = carrier {
                    return if scene.listener_id.as_deref() == Some(carrier) {
                        Some(listener.clone())
                    } else {
                        scene.users.get(carrier).cloned()
                    };
                }
                let z = floors
                    .iter()
                    .min_by(|a, b| (*a - listener.z).abs().total_cmp(&(*b - listener.z).abs()))
                    .copied()
                    .unwrap_or_else(|| listener.z.clamp(min[2], max[2]));
                Some(AudioPosition {
                    x: listener.x.clamp(min[0], max[0]),
                    y: listener.y.clamp(min[1], max[1]),
                    z,
                    acoustic_zone_id: format!("floor:{z}"),
                })
            }
            Geometry::Ambiance { min, max, z, .. } => (listener.z == *z).then(|| AudioPosition {
                x: listener.x.clamp(min[0], max[0]),
                y: listener.y.clamp(min[1], max[1]),
                z: *z,
                acoustic_zone_id: format!("floor:{z}"),
            }),
        }
    }

    fn relative(&self, scene: &AudioScene) -> Option<(AudioPosition, f64, f64, f64)> {
        let listener = scene.listener()?;
        let source = self.source(scene)?;
        let (dx, dy, dz) = (
            source.x - listener.x,
            source.y - listener.y,
            source.z - listener.z,
        );
        Some((source, dx, dy, dx.hypot(dy).hypot(dz)))
    }

    fn attenuation_range(&self, dx: f64, dy: f64) -> f64 {
        if !self.directional || (dx == 0.0 && dy == 0.0) {
            return self.range;
        }
        let bearing = (-dx).atan2(-dy).to_degrees().rem_euclid(360.0);
        let delta = (bearing - self.facing).abs();
        let angle = delta.min(360.0 - delta);
        let ratio = ((angle - 60.0) / 120.0).clamp(0.0, 1.0);
        self.range * (1.0 - ratio * ratio * (3.0 - 2.0 * ratio) * 0.6)
    }
}

impl AudioScene {
    pub(crate) fn emitter_rates(&self, id: &str) -> Option<EmitRates> {
        self.emitters.get(id).map(|spec| spec.rates)
    }

    pub fn emitter_position(&self, id: &str) -> Option<AudioPosition> {
        self.emitters.get(id)?.source(self)
    }

    pub(crate) fn emitter_loop_delay(&self, id: &str) -> Option<Duration> {
        self.emitters.get(id).map(|spec| spec.loop_delay)
    }

    pub(crate) fn emitter_exists(&self, id: &str, sound: &str) -> bool {
        self.listener().is_some()
            && self
                .emitters
                .get(id)
                .is_some_and(|spec| spec.sound == sound && self.layer_enabled(spec.layer))
    }

    pub fn mix_emitter(&self, id: &str) -> SpatialMix {
        let Some(spec) = self.emitters.get(id) else {
            return SpatialMix::default();
        };
        let Some((source, dx, dy, distance)) = spec.relative(self) else {
            return SpatialMix::default();
        };
        let falloff = match spec.geometry {
            Geometry::Ambiance { fade, .. } => {
                if distance == 0.0 {
                    1.0
                } else if fade > 0.0 {
                    (1.0 - distance / fade).clamp(0.0, 1.0).powi(2) as f32
                } else {
                    0.0
                }
            }
            Geometry::Item { .. } | Geometry::Cabin(_) => {
                let range = spec.attenuation_range(dx, dy);
                if distance > range {
                    return SpatialMix::default();
                }
                if distance < 1.0 {
                    1.0
                } else {
                    let ratio = (1.0 - distance / range) as f32;
                    ratio * ratio * (3.0 - 2.0 * ratio)
                }
            }
        };
        let pan = if matches!(spec.geometry, Geometry::Item { .. } | Geometry::Cabin(_))
            && distance < 1.0
        {
            0.0
        } else {
            ((dx / spec.range).clamp(-1.0, 1.0) * std::f64::consts::FRAC_PI_2).sin() as f32
        };
        self.apply_acoustics(
            &source,
            spec.volume * falloff,
            pan,
            spec.layer,
            Instant::now(),
        )
    }

    pub(crate) fn playback_specs(&self, active: &BTreeSet<String>) -> Vec<PlaybackSpec> {
        let mut specs: Vec<_> = self
            .emitters
            .iter()
            .filter_map(|(id, spec)| {
                if !self.layer_enabled(spec.layer) {
                    return None;
                }
                let (source, _, _, distance) = spec.relative(self)?;
                let threshold = match spec.geometry {
                    Geometry::Item { .. } | Geometry::Cabin(_) => {
                        spec.range + if active.contains(id) { 8.0 } else { 5.0 }
                    }
                    Geometry::Ambiance { fade, .. } => fade,
                };
                if distance > threshold {
                    return None;
                }
                let listener = self.listener()?;
                if source.acoustic_zone_id != listener.acoustic_zone_id
                    && (!self.zone_could_connect(&source.acoustic_zone_id)
                        || !self.zone_could_connect(&listener.acoustic_zone_id))
                {
                    return None;
                }
                Some(PlaybackSpec {
                    effect: spec.effect,
                    rates: spec.rates,
                    stream: spec.stream,
                    channel: spec.channel.clone(),
                    id: id.clone(),
                    sound: spec.sound.clone(),
                    layer: spec.layer,
                    initial_delay: spec.initial_delay,
                    loop_delay: spec.loop_delay,
                })
            })
            .map(|spec| (self.mix_emitter(&spec.id).gain, spec))
            .collect();
        // Freeze gains once per scene tick; door fades must not change sort comparisons.
        specs.sort_by(|a, b| b.0.total_cmp(&a.0));
        specs.into_iter().map(|(_, spec)| spec).collect()
    }

    fn zone_could_connect(&self, zone: &str) -> bool {
        zone.starts_with("floor:")
            || zone
                .strip_prefix("elevator:")
                .and_then(|id| self.cabins.get(id))
                .is_some_and(|cabin| cabin.state != "moving")
    }
}

#[cfg(test)]
mod tests;
