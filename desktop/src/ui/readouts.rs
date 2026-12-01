//! Render grid-authored opening-time readouts and targeted arrival discovery.

use super::{App, Screen, browser};
use crate::sound::UiCue;
use serde_json::{Value, json};

pub(super) struct Pending {
    request_id: String,
    generation: u64,
    screen: Screen,
}

impl App {
    pub(super) fn request_readout(&mut self, kind: &str) {
        let request_id = self.next_request_id("readout");
        if self.send(json!({"type":"world_readout","requestId":request_id,"kind":kind})) {
            self.readout_request = Some(Pending {
                request_id,
                generation: self.world_generation,
                screen: self.screen.clone(),
            });
        }
    }

    pub(super) fn readout_result(&mut self, packet: &Value) {
        if !self.readout_request.as_ref().is_some_and(|request| {
            packet["requestId"] == request.request_id
                && request.generation == self.world_generation
                && request.screen == self.screen
        }) {
            return;
        }
        self.readout_request = None;
        if let (Some(kind), Some(entries)) = (packet["kind"].as_str(), packet["entries"].as_array())
        {
            self.state.readouts.insert(kind.into(), entries.clone());
        }
        match packet["kind"].as_str() {
            Some("users") => self.open_screen(Screen::Users),
            Some("items") => self.open_screen(Screen::Items),
            Some("location") => {
                self.say(browser::text(packet, "text"), true);
                self.ui_cue(UiCue::Coordinates {
                    near_structure: packet["hasStructures"] == true,
                });
            }
            _ => {
                self.say(browser::text(packet, "text"), true);
                self.ui_cue(UiCue::Blip);
            }
        }
    }

    pub(super) fn arrival(&mut self, packet: &Value) {
        let Some(player) = &self.state.player else {
            return;
        };
        if packet["x"] != player.x
            || packet["y"] != player.y
            || packet["z"] != player.z
            || packet["acousticZoneId"] != player.acoustic_zone_id
        {
            return;
        }
        let labels = packet["labels"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>();
        if !labels.is_empty() {
            if packet["hasItem"] == true || packet["hasDoor"] == true {
                self.ui_cue(UiCue::TileDiscovery {
                    has_item: packet["hasItem"] == true,
                    has_door: packet["hasDoor"] == true,
                });
            }
            if packet["hasUser"] == true {
                self.ui_cue(UiCue::TileUser);
            }
            self.say(&labels.join(", "), false);
        }
    }
}
