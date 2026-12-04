//! Shared grid command metadata and one native semantic action dispatcher.
use super::{App, ItemPurpose, Screen, browser, dialogs, epoch_millis};
use serde_json::json;
use wxdragon::prelude::{WXK_ESCAPE, WXK_F10, WXK_MENU, WXK_RETURN, WXK_WINDOWS_MENU};

pub(super) fn resolve(code: i32, letter: char, shift: bool) -> Option<&'static str> {
    Some(match (code, letter, shift) {
        (_, ',', false) => "chatPrev",
        (_, '.', false) => "chatNext",
        (_, '<', _) | (_, ',', true) => "chatFirst",
        (_, '>', _) | (_, '.', true) => "chatLast",
        (_, 'v', true) => "calibrateMicrophone",
        (_, 'v', false) => "openMicGainEdit",
        (_, 'm', false) => "toggleMute",
        (_, 'c', false) => "speakCoordinates",
        (_, 'p', false) => "pingServer",
        (_, 'l', true) => "listUsers",
        (_, 'i', true) => "listItems",
        (_, 'a', true) => "addItem",
        (_, 'w', true) => "openWorldBuilder",
        (_, 'o', false) => "editItem",
        (_, 'o', true) => "inspectItem",
        (_, 'z', true) => "openAdminMenu",
        (_, 'z', false) => "openItemManagement",
        (_, 'd', true) => "pickupDropItem",
        (_, 'h', false) => "speakHeldItems",
        (WXK_RETURN, _, false) => "useItem",
        (WXK_RETURN, _, true) => "secondaryUseItem",
        (_, 'f', false) => "speakFacing",
        (_, 'u', false) => "speakUsers",
        (_, 'n', false) => "editNickname",
        (_, '?', _) => "openHelp",
        (WXK_ESCAPE, _, false) => "escape",
        (_, 'q', false) => "turnLeft",
        (_, 'e', false) => "turnRight",
        (_, '/', _) => "openChat",
        (_, '\'', _) => "openPrivateChat",
        (_, 'e', true) => "openEffectSelect",
        (_, '+' | '=', true) => "effectValueUp",
        (_, '_' | '-', true) => "effectValueDown",
        (_, 'i', false) => "locateNearestItem",
        (_, 'l', false) => "locateNearestUser",
        _ => return None,
    })
}

impl App {
    pub(super) fn open_grid_commands(&mut self) {
        self.disconnect_armed = false;
        self.grid_commands.clear();
        let request_id = self.next_request_id("command-menu");
        self.grid_command_request = Some(PendingMenu {
            id: request_id.clone(),
            generation: self.world_generation,
        });
        self.open_screen(Screen::GridCommands);
        if !self.send(json!({"type":"command_menu","requestId":request_id,"supportedIds":catalog(),"localFacts":{"mainHelpAvailable":true,"chatMessageCount":!self.messages.is_empty()}})) {
            self.grid_command_request = None;
            self.close_screen();
        }
    }

    pub(super) fn execute_grid_command(&mut self, command: &str) {
        if let Some(reason) = self.state.command_denial(command) {
            self.say(reason, true);
            self.ui_cue(crate::sound::UiCue::Cancel);
            return;
        }
        if command != "escape" {
            self.disconnect_armed = false;
        }
        match command {
            "chooseElevatorFloor" => self.choose_floor(),
            "editNickname" | "openChat" | "openPrivateChat" => {
                self.request_command_text(command, None)
            }
            "openEffectSelect" => self.open_screen(Screen::VoiceEffects),
            "effectValueUp" | "effectValueDown" => {
                let mut effect = self.input.effect();
                if effect.id != chatgrid::effects::EffectId::Off {
                    let adjustment = if command == "effectValueUp" {
                        5.0
                    } else {
                        -5.0
                    };
                    effect.level = (effect.level + adjustment).clamp(0.0, 100.0);
                    self.preferences
                        .effect_levels
                        .insert(effect.id, effect.level);
                    self.input.set_effect(effect);
                    if let Some(preset) = chatgrid::effects::PRESETS
                        .iter()
                        .find(|p| p.id == effect.id)
                    {
                        self.say(&format!("{} {}", preset.label, effect.level), true);
                        self.ui_cue(crate::sound::UiCue::EffectLevel {
                            at_default: effect.level == preset.default_value,
                        });
                    }
                    if let Err(error) = self.preferences.save() {
                        self.say(&error, true);
                    }
                }
            }
            "locateNearestItem" | "locateNearestUser" => {
                self.send(json!({"type":"locate","kind":if command == "locateNearestUser" {"user"} else {"item"}}));
            }

            "toggleLoopback" => {
                let ok = self.toggle_loopback();
                self.ui_cue(if ok {
                    crate::sound::UiCue::Blip
                } else {
                    crate::sound::UiCue::Cancel
                });
            }
            "toggleOutputMode" | "toggleHrtf" => {
                self.toggle_spatial_output(command == "toggleHrtf")
            }
            "toggleVoiceLayer" | "toggleItemLayer" | "toggleMediaLayer" | "toggleWorldLayer"
            | "masterVolumeUp" | "masterVolumeDown" => {
                let letter = match command {
                    "toggleVoiceLayer" => '1',
                    "toggleItemLayer" => '2',
                    "toggleMediaLayer" => '3',
                    "toggleWorldLayer" => '4',
                    "masterVolumeUp" => '=',
                    _ => '-',
                };
                self.audio_key(letter);
            }
            "chatPrev" => self.review_chat(super::history::Review::Previous),
            "chatNext" => self.review_chat(super::history::Review::Next),
            "chatFirst" => self.review_chat(super::history::Review::First),
            "chatLast" => self.review_chat(super::history::Review::Last),
            "calibrateMicrophone" => self.start_calibration(),
            "openMicGainEdit" => {
                if self.calibration.is_some() {
                    self.say("Mic calibration already running.", true);
                } else {
                    self.request_dialog(dialogs::Request::MicrophoneGain);
                }
            }
            "toggleMute" => {
                if let Some(voice) = &self.voice {
                    voice.toggle_microphone();
                } else {
                    self.send(json!({"type":"livekit_token_request"}));
                    self.say("Connecting to voice.", true);
                }
            }
            "speakCoordinates" => self.request_readout("location"),
            "pingServer" => {
                self.send(json!({"type":"ping", "clientSentAt":epoch_millis()}));
            }
            "listUsers" => self.request_readout("users"),
            "listItems" => self.request_readout("items"),
            "addItem" => self.open_screen(Screen::AddItems),
            "openWorldBuilder" => self.open_builder(),
            "editItem" => self.select_here(ItemPurpose::Edit),
            "inspectItem" => self.select_here(ItemPurpose::Inspect),
            "openAdminMenu" => self.open_admin(),
            "openItemManagement" => self.select_here(ItemPurpose::Manage),
            "pickupDropItem" => self.select_here(ItemPurpose::Pickup),
            "speakHeldItems" => self.request_readout("held"),
            "useItem" => self.select_here(ItemPurpose::Use),
            "secondaryUseItem" => self.select_here(ItemPurpose::SecondaryUse),

            "speakFacing" => {
                if let Some(label) = self.state.facing_label() {
                    self.say(&format!("Facing {label}."), true);
                }
            }
            "speakUsers" => self.request_readout("people"),
            "turnLeft" | "turnRight" => {
                if let Some(session) = &self.session
                    && let Err(error) = session.turn(if command == "turnLeft" {
                        "left"
                    } else {
                        "right"
                    })
                {
                    self.say(&error, true);
                }
            }
            "openHelp" => self.show_help(crate::resources::HelpDocument::Commands),
            "escape" => {
                if self.disconnect_armed {
                    self.disconnect();
                    self.disconnect_armed = false;
                } else {
                    self.disconnect_armed = true;
                    self.say("Press Escape again to disconnect.", true);
                }
            }
            _ => {}
        }
        if let Some(cue) = command_cue(command, self.preferences.master_gain) {
            self.ui_cue(cue);
        }
    }
}

pub(super) struct RetryText {
    pub action: dialogs::TextAction,
    pub draft: String,
    pub generation: u64,
    pub failed: bool,
}

impl App {
    pub(super) fn reset_command_text(&mut self) {
        self.chat_composer.reset();
        self.command_text_request = None;
        self.command_text_retry = None;
    }

    pub(super) fn retry_command_text(&mut self) {
        if self
            .command_text_retry
            .as_ref()
            .is_some_and(|retry| retry.generation != self.world_generation)
        {
            self.reset_command_text();
            return;
        }
        if self.dialog_active
            || self.command_text_request.is_some()
            || !self
                .command_text_retry
                .as_ref()
                .is_some_and(|retry| retry.failed)
        {
            return;
        }
        let retry = self
            .command_text_retry
            .take()
            .expect("failed command draft");
        let dialogs::TextAction::CommandText {
            title,
            label,
            maximum,
            ..
        } = &retry.action
        else {
            return;
        };
        self.request_dialog(dialogs::Request::Text {
            title: title.clone(),
            label: label.clone(),
            maximum: *maximum,
            initial: retry.draft,
            controls: None,
            action: retry.action,
        });
    }

    pub(super) fn request_command_text(&mut self, command_id: &str, target_id: Option<&str>) {
        if !browser::server_supports(&self.state, "command_text_request") {
            self.say("This grid needs an update to support text commands.", true);
            return;
        }
        let request_id = self.next_request_id("command-text");
        self.command_text_request = Some(PendingText {
            id: request_id.clone(),
            command_id: command_id.into(),
            generation: self.world_generation,
            target_id: target_id.map(str::to_owned),
            screen: self.screen.clone(),
        });
        let mut packet = json!({
            "type": "command_text_request",
            "requestId": request_id,
            "commandId": command_id,
        });
        if let Some(target_id) = target_id {
            packet["targetId"] = json!(target_id);
        }
        if !self.send(packet) {
            self.command_text_request = None;
            self.say("The text prompt could not be requested.", true);
        }
    }

    pub(super) fn command_text_result(&mut self, packet: &serde_json::Value) {
        let Some(command_id) = packet["commandId"].as_str() else {
            return;
        };
        let Some(pending) = self.command_text_request.as_ref() else {
            return;
        };
        if packet["requestId"] != pending.id
            || command_id != pending.command_id
            || pending.generation != self.world_generation
            || self.screen != pending.screen
        {
            return;
        }
        let target_id = self
            .command_text_request
            .take()
            .and_then(|pending| pending.target_id);
        if packet["ok"] != true {
            if let Some(message) = packet["message"].as_str() {
                self.say(message, true);
            }
            return;
        }
        let prompt = &packet["prompt"];
        let (Some(title), Some(label), Some(initial), Some(maximum), Some(submit_label)) = (
            prompt["title"].as_str(),
            prompt["label"].as_str(),
            prompt["initial"].as_str(),
            prompt["maxLength"]
                .as_u64()
                .and_then(|n| usize::try_from(n).ok()),
            prompt["submitLabel"].as_str(),
        ) else {
            self.say("The grid sent an incomplete text prompt.", true);
            return;
        };
        self.request_dialog(dialogs::Request::Text {
            title: title.into(),
            label: label.into(),
            initial: initial.into(),
            maximum,
            controls: None,
            action: dialogs::TextAction::CommandText {
                command_id: command_id.into(),
                title: title.into(),
                label: label.into(),
                maximum,
                submit_label: submit_label.into(),
                target_id,
            },
        });
    }
}

impl App {
    fn toggle_loopback(&mut self) -> bool {
        if self.monitor.take().is_some() {
            self.say("Loopback off.", true);
            true
        } else if !self.can_send_voice() {
            self.say("Voice send is disabled for this account.", true);
            false
        } else if let Some(sounds) = &self.sounds {
            match crate::input_audio::Monitor::start(
                self.input.clone(),
                sounds.mixer(),
                self.preferences.master_gain,
            ) {
                Ok(monitor) => {
                    self.monitor = Some(monitor);
                    self.say("Loopback on.", true);
                    true
                }
                Err(error) => {
                    self.say(&error, true);
                    false
                }
            }
        } else {
            self.say("Audio output unavailable.", true);
            false
        }
    }
    fn toggle_spatial_output(&mut self, hrtf: bool) {
        let status = if !hrtf {
            self.preferences.mono = !self.preferences.mono;
            if self.preferences.mono {
                "Mono output."
            } else {
                "Stereo output."
            }
        } else {
            self.preferences.hrtf = !self.preferences.hrtf;
            if self.preferences.hrtf {
                if self.preferences.mono {
                    "HRTF on. Mono output is active."
                } else {
                    "HRTF on."
                }
            } else {
                "HRTF off."
            }
        };
        self.update_audio_scene();
        self.say(status, true);
        if let Err(error) = self.preferences.save() {
            self.say(&error, true);
        }
    }
}

pub(super) fn catalog() -> &'static [String] {
    static CATALOG: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../../../client/src/input/mainCommands.json"))
            .expect("checked-in supported command IDs")
    })
}

pub(super) fn supported(command: &str) -> bool {
    catalog().iter().any(|id| id == command)
}

pub(super) struct PendingMenu {
    id: String,
    generation: u64,
}

pub(super) struct PendingText {
    pub id: String,
    pub command_id: String,
    pub generation: u64,
    pub target_id: Option<String>,
    pub screen: Screen,
}

impl App {
    pub(super) fn grid_command_rows(&self) -> Vec<browser::Row> {
        palette_rows(&self.grid_commands)
    }

    pub(super) fn awaiting_grid_commands(&self) -> bool {
        self.screen == Screen::GridCommands
            && self
                .grid_command_request
                .as_ref()
                .is_some_and(|request| request.generation == self.world_generation)
    }

    pub(super) fn command_menu_result(&mut self, packet: &serde_json::Value) {
        if !self
            .grid_command_request
            .as_ref()
            .is_some_and(|request| packet["requestId"] == request.id)
        {
            return;
        }
        let request = self
            .grid_command_request
            .take()
            .expect("Matching command request");
        if self.screen != Screen::GridCommands || request.generation != self.world_generation {
            return;
        }
        self.grid_commands = packet["actions"].as_array().cloned().unwrap_or_default();
        if self.grid_command_rows().is_empty() {
            self.close_screen();
            self.say("No commands available.", true);
        } else {
            self.open_screen(Screen::GridCommands);
        }
    }
}

// Feedback runs after changing the output/layer or master gain, as on the web.
fn command_cue(command: &str, master: f32) -> Option<crate::sound::UiCue> {
    use crate::sound::UiCue;
    match command {
        "editNickname" | "openChat" | "openPrivateChat" | "speakFacing" | "speakUsers"
        | "toggleVoiceLayer" | "toggleItemLayer" | "toggleMediaLayer" | "toggleWorldLayer"
        | "toggleOutputMode" | "toggleHrtf" => Some(UiCue::Blip),
        "masterVolumeUp" | "masterVolumeDown" => Some(UiCue::EffectLevel {
            at_default: (master * 100.0).round() == 50.0,
        }),
        _ => None,
    }
}

fn palette_rows(commands: &[serde_json::Value]) -> Vec<browser::Row> {
    commands
        .iter()
        .filter(|row| {
            row["id"]
                .as_str()
                .is_some_and(|id| catalog().iter().any(|supported| supported == id))
        })
        .map(|entry| {
            browser::row(
                browser::text(entry, "id"),
                format!(
                    "{}: {}",
                    browser::text(entry, "label"),
                    chatgrid::shortcut::format_shortcut(browser::text(entry, "shortcut"))
                ),
                browser::text(entry, "tooltip"),
            )
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn server_projection_owns_the_rows_and_an_empty_list_stays_empty() {
        let commands = vec![
            json!({"id":"addItem","label":"Create object","shortcut":"Shift+A","tooltip":"Grid creation help."}),
            json!({"id":"future","label":"Future"}),
        ];
        let rows = palette_rows(&commands);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].label, "Create object: Shift+A");
        assert_eq!(rows[0].tooltip, "Grid creation help.");
        assert!(palette_rows(&[]).is_empty());
        assert_eq!(
            catalog().iter().collect::<BTreeSet<_>>().len(),
            catalog().len()
        );
    }

    #[test]
    fn shared_server_rows_supply_shortcut_labels_in_their_original_order() {
        let projection: Vec<serde_json::Value> = serde_json::from_str(include_str!(
            "../../../client/src/input/commandMenu.fixture.json"
        ))
        .unwrap();
        let rows = palette_rows(&projection);
        assert_eq!(rows[0].id, "openEffectSelect");
        assert_eq!(rows[0].label, "Open effect select: Shift+E");
        assert_eq!(rows[1].label, "Turn left 45 degrees: Q");
        assert_eq!(rows[2].tooltip, "Turn right 45 degrees.");
        assert_eq!(rows[3].id, "openMicGainEdit");
        assert_eq!(rows[3].label, "Set microphone gain: V");
    }

    #[test]
    fn command_feedback_follows_web_layer_and_mute_behavior() {
        use crate::sound::UiCue;
        for command in [
            "toggleVoiceLayer",
            "toggleItemLayer",
            "toggleMediaLayer",
            "toggleWorldLayer",
            "toggleOutputMode",
            "toggleHrtf",
            "speakUsers",
            "speakFacing",
            "editNickname",
            "openChat",
            "openPrivateChat",
        ] {
            assert_eq!(command_cue(command, 0.5), Some(UiCue::Blip), "{command}");
        }
        assert_eq!(command_cue("toggleMute", 0.5), None);
        assert_eq!(
            command_cue("masterVolumeUp", 0.5),
            Some(UiCue::EffectLevel { at_default: true })
        );
        assert_eq!(
            command_cue("masterVolumeDown", 0.45),
            Some(UiCue::EffectLevel { at_default: false })
        );
    }
    #[test]
    fn keyboard_shortcuts_keep_their_documented_modifiers() {
        assert_eq!(resolve(WXK_ESCAPE, '\0', true), None);
        assert_eq!(resolve(WXK_ESCAPE, '\0', false), Some("escape"));
        assert_eq!(resolve(0, 'a', false), None);
        assert_eq!(resolve(0, 'a', true), Some("addItem"));
        assert_eq!(resolve(WXK_RETURN, '\0', true), Some("secondaryUseItem"));
    }
}

pub(super) fn opens_palette(code: i32, letter: char, shift: bool) -> bool {
    code == WXK_WINDOWS_MENU || code == WXK_MENU || (shift && (code == WXK_F10 || letter == 'k'))
}

#[cfg(test)]
mod shortcut_tests {
    use super::*;
    #[test]
    fn palette_shortcuts_require_shift_for_k_and_f10_only() {
        assert!(opens_palette(WXK_WINDOWS_MENU, '\0', false));
        assert!(opens_palette(WXK_MENU, '\0', false));
        assert!(opens_palette(WXK_F10, '\0', true));
        assert!(opens_palette(0, 'k', true));
        assert!(!opens_palette(0, 'k', false));
        assert!(!opens_palette(WXK_F10, '\0', false));
    }
}
