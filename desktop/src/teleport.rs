//! Present server teleport phases without changing retained player coordinates.

use crate::world_audio::AudioPosition;
use serde_json::Value;
use std::time::{Duration, Instant};

pub enum TeleportAction {
    Ignored,
    Started { fade: Option<Duration> },
    Arrived { fade: Option<Duration> },
    Completed { message: Option<String> },
    Cancelled { message: Option<String> },
}

#[derive(Default)]
pub struct TeleportPresentation {
    phase: Option<Phase>,
}

enum Phase {
    FadingOut,
    FadingIn,
    Travelling(Travel),
    Arrived,
}

struct Travel {
    origin: AudioPosition,
    destination: AudioPosition,
    started: Instant,
    duration: Duration,
}

impl TeleportPresentation {
    pub fn is_active(&self) -> bool {
        self.phase.is_some()
    }

    pub fn reset(&mut self) {
        self.phase = None;
    }

    pub fn handle(&mut self, packet: &Value, listener: Option<&AudioPosition>) -> TeleportAction {
        self.handle_at(packet, listener, Instant::now())
    }

    fn handle_at(
        &mut self,
        packet: &Value,
        listener: Option<&AudioPosition>,
        now: Instant,
    ) -> TeleportAction {
        if packet["type"] != "teleport_transition" {
            return TeleportAction::Ignored;
        }
        let Some(duration_ms) = packet["durationMs"].as_u64().filter(|value| *value > 0) else {
            return TeleportAction::Ignored;
        };
        let half = Duration::from_millis(duration_ms) / 2;
        match packet["phase"].as_str() {
            Some("start") => {
                let fade = match packet["style"].as_str().unwrap_or("fade") {
                    "travel" => {
                        let Some(listener) = listener else {
                            return TeleportAction::Ignored;
                        };
                        let origin = if packet["origin"].is_object() {
                            position(&packet["origin"], &listener.acoustic_zone_id)
                        } else {
                            Some(listener.clone())
                        };
                        let destination = position(packet, &listener.acoustic_zone_id);
                        let (Some(origin), Some(destination)) = (origin, destination) else {
                            return TeleportAction::Ignored;
                        };
                        self.phase = Some(Phase::Travelling(Travel {
                            origin,
                            destination,
                            started: now,
                            duration: Duration::from_millis(duration_ms),
                        }));
                        None
                    }
                    "fade" => {
                        self.phase = Some(Phase::FadingOut);
                        Some(half)
                    }
                    _ => return TeleportAction::Ignored,
                };
                TeleportAction::Started { fade }
            }
            Some("arrive") => match &self.phase {
                Some(Phase::Travelling(_)) => {
                    self.phase = Some(Phase::Arrived);
                    TeleportAction::Arrived { fade: None }
                }
                Some(Phase::FadingOut) => {
                    self.phase = Some(Phase::FadingIn);
                    TeleportAction::Arrived { fade: Some(half) }
                }
                _ => TeleportAction::Ignored,
            },
            Some("complete") if self.is_active() => {
                self.reset();
                TeleportAction::Completed {
                    message: message(packet),
                }
            }
            Some("cancel") if self.is_active() => {
                self.reset();
                TeleportAction::Cancelled {
                    message: message(packet),
                }
            }
            _ => TeleportAction::Ignored,
        }
    }

    pub fn listener(&self) -> Option<AudioPosition> {
        self.listener_at(Instant::now())
    }

    fn listener_at(&self, now: Instant) -> Option<AudioPosition> {
        let Some(Phase::Travelling(travel)) = &self.phase else {
            return None;
        };
        let progress = (now.saturating_duration_since(travel.started).as_secs_f64()
            / travel.duration.as_secs_f64())
        .clamp(0.0, 1.0);
        Some(AudioPosition {
            x: travel.origin.x + (travel.destination.x - travel.origin.x) * progress,
            y: travel.origin.y + (travel.destination.y - travel.origin.y) * progress,
            // Match web list travel, which changes elevation on authoritative arrival.
            z: travel.origin.z,
            acoustic_zone_id: travel.origin.acoustic_zone_id.clone(),
        })
    }
}

fn position(value: &Value, zone: &str) -> Option<AudioPosition> {
    let position = AudioPosition {
        x: value["x"].as_f64()?,
        y: value["y"].as_f64()?,
        z: value["z"].as_f64()?,
        acoustic_zone_id: zone.into(),
    };
    (position.x.is_finite() && position.y.is_finite() && position.z.is_finite()).then_some(position)
}

fn message(packet: &Value) -> Option<String> {
    packet["message"]
        .as_str()
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn travel_interpolates_hearing_until_server_arrival_without_mutating_player() {
        let now = Instant::now();
        let player = AudioPosition {
            x: 0.0,
            y: 0.0,
            z: 0.0,
            acoustic_zone_id: "floor:0".into(),
        };
        let mut presentation = TeleportPresentation::default();
        let start = json!({"type":"teleport_transition","phase":"start","style":"travel","durationMs":1000,"x":10,"y":4,"z":40,"origin":{"x":0,"y":0,"z":0}});
        assert!(matches!(
            presentation.handle_at(&start, Some(&player), now),
            TeleportAction::Started { fade: None }
        ));
        let halfway = presentation
            .listener_at(now + Duration::from_millis(500))
            .unwrap();
        assert_eq!((halfway.x, halfway.y, halfway.z), (5.0, 2.0, 0.0));
        assert_eq!((player.x, player.y, player.z), (0.0, 0.0, 0.0));
        let mut arrive = start.clone();
        arrive["phase"] = json!("arrive");
        assert!(matches!(
            presentation.handle_at(&arrive, Some(&player), now),
            TeleportAction::Arrived { fade: None }
        ));
        assert!(presentation.listener().is_none() && presentation.is_active());
        arrive["phase"] = json!("complete");
        arrive["message"] = json!("Moved to Alex.");
        assert!(
            matches!(presentation.handle(&arrive, Some(&player)), TeleportAction::Completed { message: Some(message) } if message == "Moved to Alex.")
        );
        assert!(!presentation.is_active());
        assert!(matches!(
            presentation.handle(&arrive, Some(&player)),
            TeleportAction::Ignored
        ));
    }

    #[test]
    fn fades_remain_server_phased_and_cancel_clears_activity() {
        let mut presentation = TeleportPresentation::default();
        let mut packet = json!({"type":"teleport_transition","phase":"arrive","durationMs":2000,"x":1,"y":2,"z":0});
        assert!(matches!(
            presentation.handle(&packet, None),
            TeleportAction::Ignored
        ));
        packet["phase"] = json!("start");
        assert!(
            matches!(presentation.handle(&packet, None), TeleportAction::Started { fade: Some(duration) } if duration == Duration::from_secs(1))
        );
        packet["phase"] = json!("arrive");
        assert!(matches!(
            presentation.handle(&packet, None),
            TeleportAction::Arrived { fade: Some(_) }
        ));
        packet["phase"] = json!("cancel");
        assert!(matches!(
            presentation.handle(&packet, None),
            TeleportAction::Cancelled { .. }
        ));
        assert!(presentation.listener().is_none() && !presentation.is_active());
    }

    #[test]
    fn malformed_start_cannot_leave_movement_blocked() {
        let mut presentation = TeleportPresentation::default();
        assert!(matches!(presentation.handle(&json!({"type":"teleport_transition","phase":"start","style":"travel","durationMs":0}), None), TeleportAction::Ignored));
        assert!(!presentation.is_active());
    }
}
