//! Piano mode adapts the shared keymap and confirmed server item/status packets.
use super::*;
use chatgrid::piano::{self as input, Binding, KeyEvent, KeyboardState, PianoNote};
use chatgrid::world_audio::AudioPosition;

pub(super) struct ActivePiano {
    item_id: String,
    sender_id: String,
    keyboard: KeyboardState,
    recording_state: String,
}

impl App {
    pub(super) fn release_piano_keys(&mut self) {
        let Some(piano) = self.piano.as_mut() else {
            return;
        };
        let events = piano.keyboard.release_all();
        let sender = piano.sender_id.clone();
        let item = piano.item_id.clone();
        self.piano_events(&sender, &item, events, true);
    }

    pub(super) fn stop_piano(&mut self, send: bool, announce: bool) {
        let Some(mut piano) = self.piano.take() else {
            return;
        };
        self.piano_events(
            &piano.sender_id,
            &piano.item_id,
            piano.keyboard.release_all(),
            send,
        );
        if send && self.piano_demo_supported() {
            self.send(json!({"type":"item_piano_recording", "itemId":piano.item_id, "action":"stop_demo"}));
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

    fn piano_events(&self, sender: &str, item_id: &str, events: Vec<KeyEvent>, send: bool) {
        for event in events {
            if let Some(sounds) = &self.sounds {
                if event.on {
                    if let Some(item) = self.state.items.get(item_id)
                        && let Some(position) = self.piano_position(item_id)
                        && let Some(note) = PianoNote::from_values(
                            sender,
                            item_id,
                            &event.key_id,
                            event.midi,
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
                self.send(json!({"type":"item_piano_note","itemId":item_id,"keyId":event.key_id,"midi":event.midi,"on":event.on}));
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
        self.piano_events(&sender, &item, events, true);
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
            recording_state: piano.recording_state.clone(),
        };
        self.release_piano_keys();
        self.open_screen(screen);
    }

    pub(super) fn grid_context(&mut self) {
        if self.piano.is_some() {
            self.open_piano_commands();
        } else if self.screen == Screen::Grid {
            self.select_here(ItemPurpose::Manage);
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
        match binding {
            Some(Binding::Note(midi)) => {
                let Some(item) = self.state.items.get(&item_id) else {
                    self.stop_piano(false, false);
                    return true;
                };
                let octave = item["params"]["octave"].as_i64().unwrap_or(0);
                let midi = (i64::from(midi) + octave * 12).clamp(0, 127) as u8;
                let events =
                    piano
                        .keyboard
                        .press(code, midi, item["params"]["voiceMode"] == "mono");
                self.piano_events(&sender, &item_id, events, true);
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

    fn piano_demo_supported(&self) -> bool {
        self.state
            .welcome
            .as_ref()
            .and_then(|welcome| welcome["serverInfo"]["capabilities"].as_array())
            .is_some_and(|capabilities| capabilities.iter().any(|value| value == "piano_demo"))
    }

    pub(super) fn piano_command(&mut self, command: &str) {
        let Some(piano) = &self.piano else {
            return;
        };
        let item_id = piano.item_id.clone();
        match command {
            "stopUseMode" => self.stop_piano(true, true),
            "openHelp" => {
                self.release_piano_keys();
                self.request_dialog(dialogs::Request::Document {
                    title: "Piano commands".into(),
                    body: crate::resources::piano_commands(),
                });
            }
            "playDemo" | "toggleRecord" | "playbackRecording" | "stopPlaybackAndRecording" => {
                let actions: &[&str] = match command {
                    "playDemo" => &["demo"],
                    "toggleRecord" => &["toggle_record"],
                    "playbackRecording" => &["playback"],
                    _ => &["stop_playback", "stop_record"],
                };
                if !input::command_available(command, &piano.recording_state) {
                    self.say("Stop recording before playback.", true);
                    return;
                }
                if command == "playDemo" && !self.piano_demo_supported() {
                    self.say("Update this server to play piano demos.", true);
                    return;
                }
                for action in actions {
                    self.send(
                        json!({"type":"item_piano_recording","itemId":item_id,"action":action}),
                    );
                }
            }
            "octaveDown" | "octaveUp" => {
                let Some(item) = self.state.items.get(&item_id) else {
                    return;
                };
                if !browser::can_edit_item(&self.state, item) {
                    self.say("Item editing permission required.", true);
                    return;
                }
                let Some(definition) = browser::item_type(&self.state, item) else {
                    return;
                };
                let current = self
                    .property_requests
                    .values()
                    .rev()
                    .find(|request| request.item_id == item_id && request.key == "octave")
                    .map(|request| request.value.clone())
                    .unwrap_or_else(|| item["params"]["octave"].clone());
                if let Some(value) = browser::adjust(
                    &current,
                    &definition["propertyMetadata"]["octave"],
                    if command == "octaveUp" {
                        browser::PropertyKey::Right
                    } else {
                        browser::PropertyKey::Left
                    },
                ) {
                    if value.hit_boundary {
                        self.ui_cue(crate::sound::UiCue::Cancel);
                    } else {
                        self.queue_property(&item_id, "octave", value.value);
                    }
                }
            }
            _ if command.starts_with("instrumentPreset") => {
                let Some(item) = self.state.items.get(&item_id) else {
                    return;
                };
                if !browser::can_edit_item(&self.state, item) {
                    self.say("Item editing permission required.", true);
                    return;
                }
                let Some(slot) = command
                    .strip_prefix("instrumentPreset")
                    .and_then(|value| value.parse::<usize>().ok())
                    .and_then(|value| value.checked_sub(1))
                else {
                    return;
                };
                let value = browser::item_type(&self.state, item)
                    .and_then(|definition| {
                        definition["propertyMetadata"]["instrument"]["options"].as_array()
                    })
                    .and_then(|options| options.get(slot))
                    .cloned();
                if let Some(value) = value {
                    self.queue_property(&item_id, "instrument", value);
                }
            }
            _ => {}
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
        self.preview_piano_setting(&request.item_id, &request.key, None);
    }

    pub(super) fn preview_piano_numeric(&self, item_id: &str, key: &str, value: &Value) {
        if self
            .state
            .items
            .get(item_id)
            .is_some_and(|item| browser::can_edit_item(&self.state, item))
        {
            self.preview_piano_setting(item_id, key, Some(value));
        }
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
                && let Some(player) = &self.state.player
            {
                let sender_id = player.id.clone();
                self.stop_piano(true, false);
                self.walking_keys.clear();
                self.close_screen();
                self.piano = Some(ActivePiano {
                    item_id: item_id.into(),
                    sender_id,
                    keyboard: KeyboardState::default(),
                    recording_state: "idle".into(),
                });
            }
            if let Some(piano) = self.piano.as_mut()
                && piano.item_id == item_id
            {
                piano.recording_state = packet["recordingState"].as_str().unwrap_or("idle").into();
                if let Screen::PianoCommands {
                    item_id: selected,
                    recording_state,
                } = &mut self.screen
                    && selected == item_id
                {
                    *recording_state = piano.recording_state.clone();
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
        if self.piano.as_ref().is_some_and(|piano| {
            !self
                .state
                .items
                .get(&piano.item_id)
                .is_some_and(|item| browser::available_here(&self.state, item))
                || !self.state.permitted("item.use")
        }) {
            self.stop_piano(true, false);
        }
    }
}
