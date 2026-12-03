//! Piano mode adapts the shared keymap and confirmed server item/status packets.
use super::*;
use chatgrid::piano::{self as input, Binding, KeyEvent, KeyboardState, PianoNote};
use chatgrid::world_audio::AudioPosition;

pub(super) struct ActivePiano {
    item_id: String,
    session_id: String,
    sender_id: String,
    keyboard: KeyboardState,
    controls: Vec<Value>,
}

fn supported_control(row: &Value) -> bool {
    let known_operation = row
        .get("operation")
        .is_none_or(|operation| matches!(operation.as_str(), Some("next" | "previous")));
    let known_actions = row.get("recordingActions").is_none_or(|actions| {
        actions.as_array().is_some_and(|actions| {
            actions.iter().all(|action| {
                matches!(
                    action.as_str(),
                    Some(
                        "demo"
                            | "stop_demo"
                            | "toggle_record"
                            | "playback"
                            | "stop_playback"
                            | "stop_record"
                    )
                )
            })
        })
    });
    let known_value = row
        .get("value")
        .is_none_or(|value| value.is_string() || value.is_number() || value.is_boolean());
    known_operation
        && known_actions
        && known_value
        && row.get("unavailableMessage").is_none_or(Value::is_string)
}

fn preview_pitch(item: &Value, base: u8) -> Option<u8> {
    item["pianoPitchMap"][usize::from(base)]
        .as_u64()
        .and_then(|pitch| u8::try_from(pitch).ok())
        .filter(|pitch| *pitch <= 127)
}

impl App {
    pub(super) fn release_piano_keys(&mut self) {
        let Some(piano) = self.piano.as_mut() else {
            return;
        };
        let events = piano.keyboard.release_all();
        let sender = piano.sender_id.clone();
        let item = piano.item_id.clone();
        let session = piano.session_id.clone();
        self.piano_events(&sender, &item, &session, events, true);
    }

    pub(super) fn stop_piano(&mut self, send: bool, announce: bool) {
        let Some(mut piano) = self.piano.take() else {
            return;
        };
        self.piano_events(
            &piano.sender_id,
            &piano.item_id,
            &piano.session_id,
            piano.keyboard.release_all(),
            send,
        );
        if send && !piano.session_id.is_empty() {
            self.send(json!({"type":"item_session_exit","itemId":piano.item_id,"sessionId":piano.session_id}));
        }
        if let Some(sounds) = &self.sounds {
            sounds.piano_stop_source(&piano.sender_id, &piano.item_id);
        }
        if announce {
            self.say("Stopped piano.", true);
        }
    }

    fn piano_position(&self, item_id: &str) -> Option<AudioPosition> {
        self.sounds
            .as_ref()
            .and_then(|sounds| {
                sounds
                    .scene()
                    .read()
                    .ok()?
                    .instrument_position(item_id)
                    .cloned()
            })
            .or_else(|| self.state.player.as_ref().map(AudioPosition::from))
    }

    fn piano_events(
        &self,
        sender: &str,
        item_id: &str,
        session_id: &str,
        events: Vec<KeyEvent>,
        send: bool,
    ) {
        for event in events {
            if let Some(sounds) = &self.sounds {
                if event.on {
                    if let Some(item) = self.state.items.get(item_id)
                        && let Some(pitch) = preview_pitch(item, event.midi)
                        && let Some(position) = self.piano_position(item_id)
                        && let Some(note) = PianoNote::from_values(
                            sender,
                            item_id,
                            &event.key_id,
                            pitch,
                            &item["params"],
                            position,
                        )
                    {
                        sounds.piano_note_on(&note);
                    }
                } else {
                    sounds.piano_note_off(sender, item_id, &event.key_id);
                }
            }
            if send {
                self.send(json!({"type":"item_piano_note","sessionId":session_id,"itemId":item_id,"keyId":event.key_id,"midi":event.midi,"on":event.on}));
            }
        }
    }

    pub(super) fn piano_key_up(&mut self, code: i32, unicode: i32) {
        let Some(code) = input::native_code(code, unicode) else {
            return;
        };
        let Some(piano) = self.piano.as_mut() else {
            return;
        };
        let mono = self
            .state
            .items
            .get(&piano.item_id)
            .is_some_and(|item| item["params"]["voiceMode"] == "mono");
        let events = piano.keyboard.release(code, mono);
        let item = piano.item_id.clone();
        let sender = piano.sender_id.clone();
        let session = piano.session_id.clone();
        self.piano_events(&sender, &item, &session, events, true);
    }

    pub(super) fn open_piano_commands(&mut self) {
        if matches!(self.screen, Screen::PianoCommands { .. }) {
            return;
        }
        let Some(piano) = &self.piano else {
            return;
        };
        let screen = Screen::PianoCommands {
            item_id: piano.item_id.clone(),
            controls: piano.controls.clone(),
        };
        let id = piano.item_id.clone();
        let session_id = piano.session_id.clone();
        self.release_piano_keys();
        self.open_screen(screen);
        self.send(json!({"type":"item_piano_recording","itemId":id,"sessionId":session_id,"action":"controls"}));
    }

    pub(super) fn grid_context(&mut self) {
        if self.piano.is_some() {
            self.open_piano_commands();
        } else if self.screen == Screen::Grid {
            self.open_grid_commands();
        }
    }

    pub(super) fn piano_key(&mut self, key: &wxdragon::event::KeyboardEvent) -> bool {
        if self.piano.is_none() {
            return false;
        }
        if self.teleport.is_active() {
            return true;
        }
        let native = key.get_key_code().unwrap_or_default();
        if matches!(native, WXK_WINDOWS_MENU | WXK_MENU)
            || (key.shift_down() && matches!(native, 75 | WXK_F10))
        {
            self.open_piano_commands();
            return true;
        }
        let Some(code) = input::native_code(
            key.get_key_code().unwrap_or_default(),
            key.get_unicode_key().unwrap_or_default(),
        ) else {
            return true;
        };
        let binding = input::binding(code, key.shift_down());
        let Some(piano) = self.piano.as_mut() else {
            return true;
        };
        let item_id = piano.item_id.clone();
        let sender = piano.sender_id.clone();
        let session_id = piano.session_id.clone();
        match binding {
            Some(Binding::Note(midi)) => {
                let Some(item) = self.state.items.get(&item_id) else {
                    self.stop_piano(false, false);
                    return true;
                };
                let events =
                    piano
                        .keyboard
                        .press(code, midi, item["params"]["voiceMode"] == "mono");
                self.piano_events(&sender, &item_id, &session_id, events, true);
            }
            Some(Binding::Command(command))
                if input::command_repeats(command) || piano.keyboard.press_command(code) =>
            {
                self.piano_command(command);
            }
            Some(Binding::Command(_)) | None => {}
        }
        true
    }

    pub(super) fn piano_command(&mut self, command: &str) {
        let Some(piano) = &self.piano else {
            return;
        };
        let item_id = piano.item_id.clone();
        let session_id = piano.session_id.clone();
        match command {
            "stopUseMode" => self.stop_piano(true, true),
            "openHelp" => {
                self.release_piano_keys();
                self.show_help(crate::resources::HelpDocument::Piano);
            }
            _ => {
                let Some(control) = piano
                    .controls
                    .iter()
                    .find(|row| row["id"] == command)
                    .cloned()
                else {
                    self.say("This piano action is unavailable.", true);
                    return;
                };
                if let Some(reason) = control["unavailableMessage"]
                    .as_str()
                    .filter(|reason| !reason.is_empty())
                {
                    self.say(reason, true);
                    self.ui_cue(crate::sound::UiCue::Cancel);
                    return;
                }
                if let Some(actions) = control["recordingActions"].as_array() {
                    for action in actions {
                        self.send(
                            json!({"type":"item_piano_recording","itemId":item_id,"sessionId":session_id,"action":action}),
                        );
                    }
                } else if let Some(field) = control["field"].as_str() {
                    if let Some(operation) = control["operation"].as_str() {
                        self.step_item_field(
                            &item_id,
                            field,
                            if operation == "next" {
                                browser::PropertyKey::Right
                            } else {
                                browser::PropertyKey::Left
                            },
                            crate::sound::UiCue::Confirm,
                        );
                    } else if let Some(value) = control.get("value") {
                        self.queue_property(&item_id, field, value.clone());
                    }
                }
            }
        }
    }

    fn preview_piano_property(&self, packet: &Value) {
        if packet["ok"] != true {
            return;
        }
        let Some(request) = self
            .property_requests
            .values()
            .find(|request| packet["requestId"] == request.request_id)
        else {
            return;
        };
        self.preview_piano_setting(
            &request.item_id,
            &request.key,
            packet["acceptedField"].get("value"),
        );
    }

    /// Preview a draft within an active piano or an already-authorized item editor.
    pub(super) fn preview_piano_numeric(&self, item_id: &str, key: &str, value: &Value) {
        self.preview_piano_setting(item_id, key, Some(value));
    }

    fn preview_piano_setting(&self, item_id: &str, key: &str, draft: Option<&Value>) {
        if !matches!(
            key,
            "instrument" | "octave" | "attack" | "decay" | "release" | "brightness"
        ) {
            return;
        }
        let playing = self
            .piano
            .as_ref()
            .is_some_and(|piano| piano.item_id == item_id);
        let selected = matches!(&self.screen, Screen::Properties { item_id: selected_id, inspect: false } if selected_id == item_id)
            && self.menu.selected().as_deref() == Some(key);
        if !playing && !selected {
            return;
        }
        let Some(item) = self
            .state
            .items
            .get(item_id)
            .filter(|item| item["type"] == "piano")
        else {
            return;
        };
        let Some(player) = &self.state.player else {
            return;
        };
        let Some(position) = self.piano_position(item_id) else {
            return;
        };
        let Some(mut params) = item["params"].as_object().cloned() else {
            return;
        };
        if let Some(value) = draft {
            params.insert(key.to_owned(), value.clone());
        }
        let params = Value::Object(params);
        let midi = (60 + params["octave"].as_i64().unwrap_or(0) * 12).clamp(0, 127) as u8;
        if let Some(note) = PianoNote::from_values(
            &format!("preview:{}", player.id),
            item_id,
            "__piano_preview_c4__",
            midi,
            &params,
            position,
        ) && let Some(sounds) = &self.sounds
        {
            sounds.piano_preview(&note);
        }
    }

    pub(super) fn present_piano(&mut self, packet: &Value) {
        let kind = packet["type"].as_str().unwrap_or_default();
        if kind == "item_action_result" {
            self.preview_piano_property(packet);
        }
        if kind == "item_piano_status" {
            let item_id = packet["itemId"].as_str().unwrap_or_default();
            if packet["event"] == "use_mode_entered"
                && packet["sessionId"]
                    .as_str()
                    .is_some_and(|id| !id.is_empty())
                && let Some(player) = &self.state.player
            {
                let sender_id = player.id.clone();
                self.stop_piano(true, false);
                self.walking_keys.clear();
                self.close_screen();
                self.piano = Some(ActivePiano {
                    item_id: item_id.into(),
                    session_id: browser::text(packet, "sessionId").into(),
                    sender_id,
                    keyboard: KeyboardState::default(),
                    controls: Vec::new(),
                });
            }
            if let Some(piano) = self.piano.as_mut()
                && piano.item_id == item_id
                && packet["sessionId"] == piano.session_id
            {
                piano.controls = packet["controls"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|row| supported_control(row))
                    .cloned()
                    .collect();
                if let Screen::PianoCommands {
                    item_id: selected,
                    controls,
                } = &mut self.screen
                    && selected == item_id
                {
                    *controls = piano.controls.clone();
                }
            }
        }
        if kind == "item_piano_note" {
            let sender = packet["senderId"].as_str().unwrap_or_default();
            let item = packet["itemId"].as_str().unwrap_or_default();
            let key = packet["keyId"].as_str().unwrap_or_default();
            if let Some(sounds) = &self.sounds {
                if packet["on"] == false {
                    sounds.piano_note_off(sender, item, key);
                } else if self
                    .state
                    .items
                    .get(item)
                    .is_some_and(|value| value["type"] == "piano")
                    && let Some(position) = self.piano_position(item)
                    && let Some(midi) = packet["midi"].as_u64().filter(|value| *value <= 127)
                    && let Some(note) =
                        PianoNote::from_values(sender, item, key, midi as u8, packet, position)
                {
                    sounds.piano_note_on(&note);
                }
            }
        }
        if kind == "user_left"
            && let Some(sender) = packet["id"].as_str()
            && let Some(sounds) = &self.sounds
        {
            for (id, item) in &self.state.items {
                if item["type"] == "piano" {
                    sounds.piano_stop_source(sender, id);
                }
            }
        }
        if kind == "item_session_closed"
            && packet["kind"] == "piano"
            && self.piano.as_ref().is_some_and(|piano| {
                packet["itemId"] == piano.item_id && packet["sessionId"] == piano.session_id
            })
        {
            self.stop_piano(false, false);
            if matches!(self.screen, Screen::PianoCommands { .. }) {
                self.close_screen();
            }
            if let Some(reason) = packet["reason"]
                .as_str()
                .filter(|reason| !reason.is_empty())
            {
                self.say(reason, true);
            }
        }
    }
}

#[cfg(test)]
mod control_tests {
    use super::*;
    #[test]
    fn local_preview_uses_grid_pitches_even_with_a_stale_octave() {
        let pitches: Value = serde_json::from_str(include_str!(
            "../../../client/src/items/types/piano/pitch-map.fixture.json"
        ))
        .unwrap();
        let item = json!({"params":{"octave":-1},"pianoPitchMap":pitches});
        assert_eq!(preview_pitch(&item, 60), Some(72));
        assert_eq!(preview_pitch(&item, 127), Some(127));
        assert_eq!(preview_pitch(&json!({"params":{"octave":1}}), 60), None);
    }

    #[test]
    fn future_controls_cannot_submit_an_unrecognized_edit() {
        let controls: Vec<Value> = serde_json::from_str(include_str!(
            "../../../client/src/items/types/piano/controls.fixture.json"
        ))
        .unwrap();
        assert!(controls.iter().all(supported_control));
        assert!(!supported_control(&json!({"operation":"future"})));
        assert!(!supported_control(&json!({"recordingActions":["future"]})));
        assert!(!supported_control(&json!({"unavailableMessage":false})));
        assert!(!supported_control(&json!({"value":{"future":true}})));
    }
}
