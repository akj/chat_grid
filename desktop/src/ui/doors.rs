//! Native door controls use the shared server intent and private input session.
use super::{App, browser};
use chatgrid::door_input::{DoorEffect, DoorTarget};
use std::time::Duration;

impl App {
    pub(super) fn interact_door(&mut self, target: DoorTarget, manual_lock: bool) {
        let supported = self
            .state
            .welcome
            .as_ref()
            .and_then(|welcome| welcome["serverInfo"]["capabilities"].as_array())
            .is_some_and(|values| values.iter().any(|value| value == "door_interact"));
        if !supported {
            self.say(
                "This grid needs an update to support door controls from Windows.",
                true,
            );
            return;
        }
        self.close_screen();
        let effects = self.door_input.interact(target, manual_lock);
        self.apply_door_effects(effects);
    }

    pub(super) fn apply_door_effects(&mut self, effects: Vec<DoorEffect>) {
        for effect in effects {
            match effect {
                DoorEffect::Send(packet) => {
                    self.send(packet);
                }
                DoorEffect::Speak(message) => {
                    if !message.trim().is_empty() {
                        self.say(&message, true);
                    }
                }
                DoorEffect::FocusGrid => self.close_screen(),
                DoorEffect::BeginAudio => {
                    if let Some(previous) = self.keypad_audio.take() {
                        previous.stop();
                    }
                    self.keypad_audio = self.sounds.as_ref().map(|sounds| sounds.ui_queue());
                    self.update_keypad_volume();
                }
                DoorEffect::StopAudio => {
                    if let Some(player) = self.keypad_audio.take() {
                        player.stop();
                    }
                }
                DoorEffect::Sample(name) => {
                    if let (Some(sounds), Some(player)) = (&self.sounds, &self.keypad_audio) {
                        let _ = sounds.append_ui_sample(player, name);
                    }
                }
                DoorEffect::Pause => {
                    if let (Some(sounds), Some(player)) = (&self.sounds, &self.keypad_audio) {
                        sounds.append_ui_pause(player, Duration::from_millis(300));
                    }
                }
            }
        }
    }

    pub(super) fn reset_door_context(&mut self) {
        let effects = self.door_input.reset();
        self.apply_door_effects(effects);
    }

    pub(super) fn cancel_door_context(&mut self) {
        let effects = self.door_input.cancel();
        self.apply_door_effects(effects);
    }

    pub(super) fn update_keypad_volume(&self) {
        if let Some(player) = &self.keypad_audio {
            player.set_volume(if self.preferences.sounds_enabled {
                self.preferences.master_gain
            } else {
                0.0
            });
        }
    }

    pub(super) fn perform_selection_row(
        &mut self,
        row: &browser::Row,
        purpose: browser::ItemPurpose,
    ) {
        match &row.target {
            Some(browser::SelectionTarget::Door(target)) => self.interact_door(
                target.clone(),
                purpose == browser::ItemPurpose::SecondaryUse,
            ),
            Some(browser::SelectionTarget::Item(item_id)) => self.perform_item(item_id, purpose),
            None => self.perform_item(&row.id, purpose),
        }
    }
}
