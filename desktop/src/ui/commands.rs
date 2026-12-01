//! Shared grid command metadata and one native semantic action dispatcher.
use super::{App, ItemPurpose, Screen, browser, dialogs, epoch_millis};
use chatgrid::session::SessionState;
use serde_json::json;
use wxdragon::WxWidget;
use wxdragon::prelude::{WXK_ESCAPE, WXK_F10, WXK_MENU, WXK_RETURN, WXK_WINDOWS_MENU};

pub(super) fn resolve(code: i32, letter: char, shift: bool) -> Option<&'static str> {
    Some(match (code, letter, shift) {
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
        if command != "escape" {
            self.disconnect_armed = false;
        }
        match command {
            "chooseElevatorFloor" => self.choose_floor(),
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
                if !self.can_send_voice() {
                    self.say("Voice send is disabled for this account.", true);
                    self.ui_cue(crate::sound::UiCue::Cancel);
                } else if self.calibration.is_some() {
                    self.say("Mic calibration already running.", true);
                } else {
                    self.request_dialog(dialogs::Request::MicrophoneGain);
                }
            }
            "toggleMute" => {
                if !self.can_send_voice() {
                    self.say("Voice send is disabled for this account.", true);
                    self.ui_cue(crate::sound::UiCue::Cancel);
                } else if let Some(voice) = &self.voice {
                    voice.toggle_microphone();
                } else {
                    self.send(json!({"type":"livekit_token_request"}));
                    self.say("Connecting to voice.", true);
                }
            }
            "speakCoordinates" => self.coordinates(),
            "pingServer" => {
                self.send(json!({"type":"ping", "clientSentAt":epoch_millis()}));
            }
            "listUsers" => self.open_screen(Screen::Users),
            "listItems" => self.open_screen(Screen::Items),
            "addItem" => self.open_screen(Screen::AddItems),
            "openWorldBuilder" => self.open_builder(),
            "editItem" => self.select_here(ItemPurpose::Edit),
            "inspectItem" => self.select_here(ItemPurpose::Inspect),
            "openAdminMenu" => self.open_admin(),
            "openItemManagement" => self.select_here(ItemPurpose::Manage),
            "pickupDropItem" => self.select_here(ItemPurpose::Pickup),
            "speakHeldItems" => self.say(&held_readout(&self.state), true),
            "useItem" => self.select_here(ItemPurpose::Use),
            "secondaryUseItem" => self.select_here(ItemPurpose::SecondaryUse),

            "speakFacing" => {
                if let Some(player) = &self.state.player {
                    self.say(&format!("Facing {}.", player.facing_direction()), true);
                }
            }
            "speakUsers" => self.say(&connected_users(&self.state), true),
            "editNickname" => {
                if let Some(player) = &self.state.player {
                    self.request_dialog(dialogs::Request::Text {
                        title: "Nickname".into(),
                        label: "Nickname".into(),
                        initial: player.nickname.clone(),
                        maximum: chatgrid::chat::text_control_limit(
                            &self.state,
                            "nicknameInputMaxLength",
                        ),
                        controls: None,
                        action: dialogs::TextAction::Nickname,
                    });
                }
            }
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
            "openChat" | "openPrivateChat" => {
                self.chat_composer.reset();
                self.chat_target = None;
                self.chat.set_max_length(chatgrid::chat::text_control_limit(
                    &self.state,
                    "composeMaxLength",
                ));
                self.chat.set_name("Chat");
                self.chat.change_value(if command == "openPrivateChat" {
                    "/msg "
                } else {
                    ""
                });
                self.chat.set_focus();
                self.chat.set_insertion_point_end();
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

fn catalog() -> &'static [String] {
    static CATALOG: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../../../client/src/input/mainCommands.json"))
            .expect("checked-in supported command IDs")
    })
}

pub(super) struct PendingMenu {
    id: String,
    generation: u64,
}

impl App {
    pub(super) fn grid_command_rows(&self) -> Vec<browser::Row> {
        palette_rows(&self.grid_commands)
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

fn held_readout(state: &SessionState) -> String {
    let titles = state
        .items
        .values()
        .filter(|item| browser::held(state, item))
        .filter_map(|item| item["title"].as_str())
        .collect::<Vec<_>>();
    if titles.is_empty() {
        "You are holding nothing.".into()
    } else {
        format!("You are holding {}.", browser::format_titles(&titles))
    }
}

fn connected_users(state: &SessionState) -> String {
    let mut peers: Vec<&str> = state
        .users
        .values()
        .filter_map(|user| user["nickname"].as_str())
        .collect();
    peers.sort_by_key(|name| name.to_lowercase());
    let names: Vec<&str> = state
        .player
        .as_ref()
        .map(|player| player.nickname.as_str())
        .into_iter()
        .chain(peers)
        .collect();
    format!(
        "{} {}: {}",
        names.len(),
        if names.len() == 1 { "user" } else { "users" },
        names.join(", ")
    )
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
    fn held_item_readout_uses_the_same_conjunction_as_other_item_readouts() {
        let mut state = SessionState {
            player: Some(chatgrid::session::Player {
                id: "self".into(),
                ..Default::default()
            }),
            ..Default::default()
        };
        assert_eq!(held_readout(&state), "You are holding nothing.");
        for (id, title) in [("1", "Lantern"), ("2", "Map"), ("3", "Key")] {
            state
                .items
                .insert(id.into(), json!({"title":title,"carrierId":"self"}));
        }
        assert_eq!(
            held_readout(&state),
            "You are holding Lantern, Map, and Key."
        );
    }

    #[test]
    fn connected_user_readout_includes_the_local_player_and_canonical_peer_count() {
        let mut state = SessionState {
            player: Some(chatgrid::session::Player {
                nickname: "Native".into(),
                ..Default::default()
            }),
            ..Default::default()
        };
        assert_eq!(connected_users(&state), "1 user: Native");
        state
            .users
            .insert("peer".into(), json!({"nickname":"Scout"}));
        assert_eq!(connected_users(&state), "2 users: Native, Scout");
        assert_eq!(resolve(WXK_ESCAPE, '\0', true), None);
        assert_eq!(resolve(WXK_ESCAPE, '\0', false), Some("escape"));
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
