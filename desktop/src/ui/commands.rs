//! Shared grid command metadata and one native semantic action dispatcher.
use super::{App, ItemPurpose, Screen, admin, browser, dialogs, epoch_millis};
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
        self.open_screen(Screen::GridCommands);
    }

    pub(super) fn execute_grid_command(&mut self, command: &str) {
        if command != "escape" {
            self.disconnect_armed = false;
        }
        match command {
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

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Command {
    id: String,
    label: String,
    shortcut: String,
    tooltip: String,
    when_any: Vec<String>,
}

fn catalog() -> &'static [Command] {
    static CATALOG: std::sync::OnceLock<Vec<Command>> = std::sync::OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../../../client/src/input/mainCommands.json"))
            .expect("checked-in command catalog")
    })
}

impl App {
    pub(super) fn grid_command_rows(&self) -> Vec<browser::Row> {
        palette_rows(&self.state, |key| self.command_context(key))
    }

    pub(super) fn command_context(&self, key: &str) -> bool {
        let has = |screen| !self.navigation_rows(&screen).is_empty();
        match key {
            "voiceSendAllowed" => self.can_send_voice(),
            "mainHelpAvailable" => true,
            "hasAdminActions" => !admin::Page::Home.rows(&self.state).is_empty(),
            "hasWorldBuilder" => has(Screen::Builder),
            "itemTypeCount" => has(Screen::AddItems),
            "visibleItemCount" => has(Screen::Items),
            "userCount" => !self.state.users.is_empty(),
            "chatMessageCount" => !self.messages.is_empty(),
            "hasCarriedItem" => self
                .state
                .items
                .values()
                .any(|item| browser::held(&self.state, item)),
            "squareItemCount" => has(Screen::SelectItem {
                purpose: ItemPurpose::Pickup,
            }),
            "usableItemCount" => {
                has(Screen::SelectItem {
                    purpose: ItemPurpose::Use,
                }) || browser::occupied_elevator(&self.state).is_some()
            }
            "nearbyDoorCount" => !self.state.door_actions.is_empty(),
            "nearbyKeypad" => !browser::projected_doors(&self.state, true).is_empty(),
            "manageableItemCount" => has(Screen::SelectItem {
                purpose: ItemPurpose::Manage,
            }),
            "hasEditableItemTarget" => has(Screen::SelectItem {
                purpose: ItemPurpose::Edit,
            }),
            "hasInspectableItemTarget" => has(Screen::SelectItem {
                purpose: ItemPurpose::Inspect,
            }),
            _ => false,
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

fn palette_rows(state: &SessionState, available: impl Fn(&str) -> bool) -> Vec<browser::Row> {
    catalog()
        .iter()
        .filter(|command| {
            command.when_any.is_empty() || command.when_any.iter().any(|key| available(key))
        })
        .map(|command| {
            let metadata = state
                .welcome
                .as_ref()
                .and_then(|welcome| welcome["uiDefinitions"]["mainModeActions"].as_array())
                .and_then(|entries| entries.iter().find(|entry| entry["id"] == command.id));
            let label = metadata
                .and_then(|entry| entry["label"].as_str())
                .unwrap_or(&command.label);
            let tooltip = metadata
                .and_then(|entry| entry["tooltip"].as_str())
                .unwrap_or(&command.tooltip);
            browser::row(
                &command.id,
                format!(
                    "{label}: {}",
                    chatgrid::shortcut::format_shortcut(&command.shortcut)
                ),
                tooltip,
            )
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn shared_catalog_is_complete_unique_and_permissions_hide_unavailable_actions() {
        let rows = palette_rows(&SessionState::default(), |_| false);
        let ids: BTreeSet<_> = rows.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(ids.len(), rows.len());
        assert!(ids.contains("speakCoordinates"));
        for hidden in [
            "addItem",
            "openWorldBuilder",
            "openAdminMenu",
            "useItem",
            "editItem",
            "chatPrev",
        ] {
            assert!(!ids.contains(hidden), "{hidden}");
        }
        assert_eq!(
            catalog()
                .iter()
                .map(|entry| entry.id.as_str())
                .collect::<BTreeSet<_>>()
                .len(),
            catalog().len()
        );
        assert!(
            catalog()
                .iter()
                .all(|entry| !entry.label.is_empty() && !entry.tooltip.is_empty())
        );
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

    #[test]
    fn server_overrides_keep_the_shared_shortcut_and_menu_order() {
        let state = SessionState {
            welcome: Some(
                json!({"uiDefinitions":{"mainModeActions":[{"id":"addItem","label":"Create object","tooltip":"Grid-specific creation help."}]}}),
            ),
            ..SessionState::default()
        };
        let rows = palette_rows(&state, |_| true);
        let add = rows.iter().find(|row| row.id == "addItem").unwrap();
        assert_eq!(add.label, "Create object: Shift+A");
        assert_eq!(add.tooltip, "Grid-specific creation help.");
        assert_eq!(rows.first().unwrap().id, "editNickname");
        assert_eq!(rows.last().unwrap().id, "escape");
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
