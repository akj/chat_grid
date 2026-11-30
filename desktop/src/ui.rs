//! Native accessible windows and input presentation for ChatGrid.

mod forms;

use chatgrid::chat::{ChatAcknowledgement, ChatComposer};
use chatgrid::session::{SavedServers, Session, SessionEvent, SessionState};
use chatgrid::world_audio::{AudioSettings, WorldAudioRuntime};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::{cell::RefCell, path::PathBuf, rc::Rc, sync::mpsc};
use wxdragon::prelude::*;

const CONNECT: i32 = 6010;
const LOGIN: i32 = 6011;
const REGISTER: i32 = 6012;
const DISCONNECT: i32 = 6013;
const SETTINGS: i32 = 6014;
const QUIT: i32 = 6015;
const ABOUT: i32 = 6020;
const COMMANDS: i32 = 6021;
const CHANGELOG: i32 = 6022;
const UPDATES: i32 = 6023;

struct App {
    input: crate::input_audio::InputAudio,
    calibration: Option<crate::input_audio::Calibration>,
    monitor: Option<crate::input_audio::Monitor>,
    frame: Frame,
    grid: TextCtrl,
    chat: TextCtrl,
    chat_composer: ChatComposer,
    history: TextCtrl,
    status: StaticText,
    session: Option<Session>,
    disconnect_armed: bool,
    state: SessionState,
    world_audio: WorldAudioRuntime,
    pressed_audio_keys: HashSet<i32>,
    speech: Option<prismer::Backend<'static>>,
    sounds: Option<crate::sound::SoundPlayer>,
    voice: Option<crate::voice::Voice>,
    servers: SavedServers,
    servers_path: PathBuf,
    preferences: Preferences,
    update_check: Option<mpsc::Receiver<Result<Option<crate::updates::Release>, String>>>,
    update_install: Option<mpsc::Receiver<Result<(), String>>>,
}

impl App {
    fn can_send_voice(&self) -> bool {
        self.state.permitted("voice.send")
    }

    fn start_calibration(&mut self) {
        if !self.can_send_voice() {
            self.say("Voice send is disabled for this account.", true);
        } else if self.calibration.is_some() {
            self.say("Mic calibration already running.", true);
        } else {
            match crate::input_audio::Calibration::start(self.input.clone()) {
                Ok(calibration) => {
                    self.calibration = Some(calibration);
                    self.say("Speak for 5 seconds to calibrate your audio.", true);
                }
                Err(error) => self.say(&error, true),
            }
        }
    }

    fn finish_calibration(&mut self) {
        if !self.can_send_voice() {
            self.calibration = None;
            self.monitor = None;
            return;
        }
        if self.monitor.as_ref().is_some_and(|m| m.interrupted()) {
            self.monitor = None;
            self.say("Microphone device interrupted. Loopback off.", true);
        }
        let Some(result) = self.calibration.as_ref().and_then(|c| c.result()) else {
            return;
        };
        self.calibration = None;
        match result {
            Ok(gain) => {
                self.input.set_gain(gain);
                self.preferences.microphone_gain = gain;
                self.say(&format!("Mic calibration set to {gain}x."), true);
                if let Err(error) = self.preferences.save() {
                    self.say(&error, true);
                }
            }
            Err(error) => self.say(&error, true),
        }
    }

    fn say(&self, text: &str, interrupt: bool) {
        self.history.append_text(&format!("{text}\n"));
        if self.preferences.speech_enabled
            && let Some(speech) = &self.speech
        {
            let _ = speech.speak(text, interrupt);
        }
    }

    fn sound(&self, name: &str) {
        if self.preferences.sounds_enabled
            && let Some(sounds) = &self.sounds
        {
            let _ = sounds.play(name, self.preferences.master_gain);
        }
    }

    fn send(&self, packet: Value) {
        if let Some(session) = &self.session {
            if let Err(error) = session.send(packet) {
                self.say(&error, true);
            }
        } else {
            self.say("Connect to a grid first.", true);
        }
    }

    fn connect(&mut self) {
        let Some(url) = forms::server(&self.frame, &self.servers) else {
            return;
        };
        match Session::connect(&url) {
            Ok(session) => {
                self.voice = None;
                if let Some(previous) = self.session.take() {
                    previous.disconnect();
                }
                self.state = SessionState::default();
                self.monitor = None;
                self.calibration = None;
                self.chat_composer.reset();
                self.session = Some(session);
                if let Err(error) = self
                    .servers
                    .remember(&url)
                    .and_then(|()| self.servers.save(&self.servers_path))
                {
                    self.say(&format!("Could not save this grid. {error}"), true);
                }
                self.status.set_label(&format!("Connecting to {url}"));
                self.say("Connecting.", false);
            }
            Err(error) => self.say(&error, true),
        }
    }

    fn authenticate(&self, register: bool) {
        let Some(session) = &self.session else {
            self.say("Connect to a grid first.", true);
            return;
        };
        let Some(credentials) = forms::credentials(&self.frame, register) else {
            return;
        };
        let result = if register {
            session.register(
                &credentials.username,
                &credentials.password,
                credentials.email.as_deref(),
            )
        } else {
            session.login(&credentials.username, &credentials.password)
        };
        if let Err(error) = result {
            self.say(&error, true);
        }
    }

    fn disconnect(&mut self) {
        self.monitor = None;
        self.calibration = None;
        self.voice = None;
        if let Some(session) = self.session.take() {
            session.disconnect();
        }
        self.state = SessionState::default();
        self.chat_composer.reset();
        self.update_audio_scene();
        self.status.set_label("Disconnected");
        self.grid.change_value("Connect to a grid to begin.");
        self.say("Disconnected.", true);
    }

    fn poll(&mut self) {
        if let Some(sounds) = &self.sounds {
            sounds.recover_output();
        }
        if let Some(voice) = &self.voice {
            for message in voice.messages() {
                self.say(&message, false);
            }
            if voice.disconnected() {
                self.voice = None;
                self.say("Voice disconnected. Press M to reconnect.", false);
            }
        }
        while let Some(event) = self.session.as_ref().and_then(Session::try_recv) {
            match event {
                SessionEvent::Connected => {
                    self.status.set_label("Connected. Log in or register.");
                    self.say("Connected. Choose Log in or Register.", true);
                }
                SessionEvent::Disconnected(reason) => {
                    self.monitor = None;
                    self.calibration = None;
                    self.voice = None;
                    self.status.set_label("Disconnected");
                    self.state = SessionState::default();
                    self.chat_composer.reset();
                    self.session = None;
                    self.update_audio_scene();
                    self.say(&format!("Disconnected. {reason}"), true);
                }
                SessionEvent::Packet(packet) => {
                    let could_send_voice = self.can_send_voice();
                    let cues = self.world_audio.handle_packet(&self.state, &packet);
                    if let Err(error) = self.state.apply(&packet) {
                        self.say(&error, false);
                        continue;
                    }
                    self.update_audio_scene();
                    if packet["type"] == "auth_permissions"
                        && could_send_voice != self.can_send_voice()
                    {
                        // Publish permission belongs to the token. Rejoin with the server's current grants.
                        if let Some(voice) = self.voice.take() {
                            voice.mute();
                        }
                        self.send(json!({"type":"livekit_token_request"}));
                        self.say(
                            if self.can_send_voice() {
                                "Voice send permission granted."
                            } else {
                                "Voice send permission revoked."
                            },
                            true,
                        );
                    }
                    if let Some(sounds) = &self.sounds {
                        for cue in &cues {
                            let _ = sounds.play_world(cue);
                        }
                    }
                    self.present(&packet);
                }
            }
        }
        if let Some(error) = self.chat_composer.expire(&self.chat.get_value()) {
            self.say(&error, true);
        }
        self.finish_calibration();
        if let Some(result) = self
            .update_install
            .as_ref()
            .and_then(|rx| rx.try_recv().ok())
        {
            self.update_install = None;
            match result {
                Ok(()) => {
                    self.say("Starting the installer.", false);
                    self.frame.close(false);
                }
                Err(error) => self.say(&format!("Could not install the update. {error}"), true),
            }
        }
        let result = self.update_check.as_ref().and_then(|rx| rx.try_recv().ok());
        if let Some(result) = result {
            self.update_check = None;
            match result {
                Err(error) => self.say(&format!("Could not check for updates. {error}"), true),
                Ok(None) => self.say("ChatGrid is up to date.", true),
                Ok(Some(release)) => {
                    let prompt = format!(
                        "Version {} is available. Download and install it?",
                        release.version
                    );
                    let dialog = MessageDialog::builder(&self.frame, &prompt, "ChatGrid update")
                        .with_style(MessageDialogStyle::YesNo | MessageDialogStyle::IconQuestion)
                        .build();
                    let accepted = dialog.show_modal() == ID_YES;
                    dialog.destroy();
                    if accepted {
                        self.say("Downloading update.", false);
                        let (tx, rx) = mpsc::channel();
                        self.update_install = Some(rx);
                        std::thread::spawn(move || {
                            let _ = tx.send(release.install());
                        });
                    }
                }
            }
        }
    }

    fn present(&mut self, packet: &Value) {
        let kind = packet["type"].as_str().unwrap_or_default();
        match kind {
            "chat_submit_result" => match self
                .chat_composer
                .acknowledge(packet, &self.chat.get_value())
            {
                ChatAcknowledgement::Confirmed => {
                    self.chat.change_value("");
                    if self.chat.has_focus() {
                        self.grid.set_focus();
                    }
                }
                ChatAcknowledgement::Failed(message) => self.say(&message, true),
                ChatAcknowledgement::Ignored => {}
            },
            "auth_required" => {
                self.voice = None;
            }
            "livekit_token" => {
                if self.state.player.is_some()
                    && self.voice.is_none()
                    && let (Some(sounds), Some(url), Some(token)) = (
                        &self.sounds,
                        packet["url"].as_str(),
                        packet["token"].as_str(),
                    )
                {
                    match crate::voice::Voice::connect(
                        url,
                        token,
                        sounds.mixer(),
                        sounds.scene(),
                        self.input.clone(),
                    ) {
                        Ok(voice) => self.voice = Some(voice),
                        Err(e) => self.say(&e, true),
                    }
                }
            }

            "chat_message" => {
                let nickname = packet["senderNickname"].as_str().unwrap_or("Unknown");
                let message = packet["message"].as_str().unwrap_or_default();
                if packet["system"] == true || packet["action"] == true {
                    self.say(message, false);
                } else {
                    self.say(&format!("{nickname}: {message}"), false);
                    self.sound("chat.ogg");
                }
            }
            "private_message" => {
                let direction = if packet["direction"] == "incoming" {
                    "from"
                } else {
                    "to"
                };
                self.say(
                    &format!(
                        "Private {direction} {}: {}",
                        packet["peerNickname"].as_str().unwrap_or_default(),
                        packet["message"].as_str().unwrap_or_default()
                    ),
                    false,
                );
                self.sound("private.ogg");
            }
            "auth_result" => {
                if let Some(message) = packet["message"].as_str() {
                    self.say(message, true);
                }
            }
            "welcome" => {
                self.send(json!({ "type": "welcome_ready" }));
                self.status.set_label("Logged in");
                self.say("Logged in.", true);
                self.grid.set_focus();
            }
            _ => {
                if let Some(message) = packet["message"].as_str() {
                    self.say(message, false);
                }
            }
        }
        if let Some(player) = &self.state.player {
            self.grid
                .change_value(&format!("{}, {}, {}", player.x, player.y, player.z));
        }
    }

    fn settings(&mut self) {
        if let Some(preferences) = forms::settings(&self.frame, &self.preferences) {
            let prepared = (|| {
                let output = if self.sounds.as_ref().is_some_and(|sounds| {
                    sounds.output_matches(preferences.output_device.as_deref())
                }) {
                    None
                } else {
                    Some(crate::sound::OutputCandidate::prepare(
                        preferences.output_device.as_deref(),
                    )?)
                };
                let input = self
                    .input
                    .prepare_device(preferences.input_device.as_deref())?;
                Ok::<_, String>((input, output))
            })();
            let (input, output) = match prepared {
                Ok(prepared) => prepared,
                Err(error) => {
                    self.say(&format!("Could not change audio devices. {error}"), true);
                    return;
                }
            };
            let input_changed = input.changed;
            let fallback = input.fallback || output.as_ref().is_some_and(|output| output.fallback);
            let _input_handoff = match self.input.apply_device(input) {
                Ok(handoff) => handoff,
                Err(error) => {
                    self.say(&error, true);
                    return;
                }
            };
            if let Some(output) = output {
                if let Some(sounds) = &self.sounds {
                    sounds.apply_output(output);
                } else {
                    self.sounds = Some(crate::sound::SoundPlayer::from_output(output));
                }
            }
            if input_changed {
                self.calibration = None;
                if self.monitor.take().is_some()
                    && let Some(sounds) = &self.sounds
                {
                    match crate::input_audio::Monitor::start(
                        self.input.clone(),
                        sounds.mixer(),
                        preferences.master_gain,
                    ) {
                        Ok(monitor) => self.monitor = Some(monitor),
                        Err(error) => self.say(
                            &format!("Microphone loopback could not restart. {error}"),
                            true,
                        ),
                    }
                }
            }
            self.preferences = preferences;
            if fallback {
                self.say(
                    "Selected audio device is unavailable. Using system default.",
                    true,
                );
            }
            self.update_audio_scene();
            if let Err(error) = self.preferences.save() {
                self.say(&format!("Could not save settings. {error}"), true);
            }
        }
    }

    fn update_audio_scene(&self) {
        if let Some(monitor) = &self.monitor {
            monitor.set_master(self.preferences.master_gain);
        }
        if let Some(sounds) = &self.sounds {
            sounds.update_world(
                &self.state,
                AudioSettings {
                    enabled: true,
                    hrtf: self.preferences.hrtf,
                    mono: self.preferences.mono,
                    world_enabled: self.preferences.world_enabled,
                    item_enabled: self.preferences.item_enabled,
                    voice_enabled: self.preferences.voice_enabled,
                    master_gain: self.preferences.master_gain,
                },
            );
        }
    }

    fn audio_key(&mut self, letter: char, code: i32) -> bool {
        if matches!(letter, '1' | '2' | '4') {
            if !self.pressed_audio_keys.insert(code) {
                return true;
            }
            let (name, enabled) = match letter {
                '1' => {
                    self.preferences.voice_enabled = !self.preferences.voice_enabled;
                    ("Voice", self.preferences.voice_enabled)
                }
                '2' => {
                    self.preferences.item_enabled = !self.preferences.item_enabled;
                    ("Item sounds", self.preferences.item_enabled)
                }
                _ => {
                    self.preferences.world_enabled = !self.preferences.world_enabled;
                    ("World sounds", self.preferences.world_enabled)
                }
            };
            self.update_audio_scene();
            self.say(
                &format!("{name} {}", if enabled { "on" } else { "off" }),
                true,
            );
        } else if matches!(letter, '-' | '=') {
            self.preferences.master_gain = (self.preferences.master_gain
                + if letter == '-' { -0.05 } else { 0.05 })
            .clamp(0.0, 1.0);
            self.update_audio_scene();
            self.say(
                &format!("{}%", (self.preferences.master_gain * 100.0).round() as u32),
                true,
            );
        } else {
            return false;
        }
        if let Err(error) = self.preferences.save() {
            self.say(&format!("Could not save audio settings. {error}"), true);
        }
        true
    }

    fn coordinates(&self) {
        if let Some(player) = &self.state.player {
            self.say(&format!("{}, {}, {}", player.x, player.y, player.z), true);
        }
    }

    fn grid_key(&mut self, event: &WindowEventData) {
        let WindowEventData::Keyboard(key) = event else {
            return;
        };
        if key.alt_down() || key.control_down() || key.meta_down() {
            event.skip(true);
            return;
        }
        let code = key.get_key_code().unwrap_or_default();
        let letter = char::from_u32(key.get_unicode_key().unwrap_or_default() as u32)
            .unwrap_or_default()
            .to_ascii_lowercase();
        if code != WXK_ESCAPE {
            self.disconnect_armed = false;
        }
        if key.shift_down() && (code == i32::from(b'1') || letter == '!') {
            if !self.pressed_audio_keys.insert(code) {
                return;
            }
            if self.monitor.take().is_some() {
                self.say("Loopback off.", true);
            } else if !self.can_send_voice() {
                self.say("Voice send is disabled for this account.", true);
            } else if let Some(sounds) = &self.sounds {
                match crate::input_audio::Monitor::start(
                    self.input.clone(),
                    sounds.mixer(),
                    self.preferences.master_gain,
                ) {
                    Ok(monitor) => {
                        self.monitor = Some(monitor);
                        self.say("Loopback on.", true);
                    }
                    Err(error) => self.say(&error, true),
                }
            } else {
                self.say("Audio output unavailable.", true);
            }
            return;
        }
        if key.shift_down() && (code == i32::from(b'4') || matches!(letter, '$' | 'm')) {
            if !self.pressed_audio_keys.insert(code) {
                return;
            }
            let status = if letter == 'm' {
                self.preferences.mono = !self.preferences.mono;
                if self.preferences.mono {
                    "Mono"
                } else {
                    "Stereo"
                }
            } else {
                self.preferences.hrtf = !self.preferences.hrtf;
                if self.preferences.hrtf {
                    "HRTF on"
                } else {
                    "HRTF off"
                }
            };
            self.update_audio_scene();
            self.say(status, true);
            if let Err(error) = self.preferences.save() {
                self.say(&error, true);
            }
            return;
        }
        if !key.shift_down() && self.audio_key(letter, code) {
            return;
        }
        let direction = if !key.shift_down() {
            match (code, letter) {
                (WXK_UP, _) | (_, 'w') => Some((0, 1, 0)),
                (WXK_DOWN, _) | (_, 's') => Some((0, -1, 0)),
                (WXK_LEFT, _) | (_, 'a') => Some((-1, 0, 0)),
                (WXK_RIGHT, _) | (_, 'd') => Some((1, 0, 0)),
                _ => None,
            }
        } else {
            None
        };
        if let Some((dx, dy, dz)) = direction {
            if let Some(session) = &self.session
                && let Err(error) = session.walk(dx, dy, dz, self.preferences.hrtf, &self.state)
            {
                self.say(&error, true);
            }
            return;
        }
        match (code, letter, key.shift_down()) {
            (_, 'v', true) => self.start_calibration(),
            (_, 'm', false) => {
                if !self.can_send_voice() {
                    self.say("Voice send is disabled for this account.", true);
                } else if let Some(voice) = &self.voice {
                    voice.toggle_microphone();
                } else {
                    self.send(json!({"type":"livekit_token_request"}));
                    self.say("Connecting to voice.", true);
                }
            }
            (_, 'c', false) => self.coordinates(),
            (_, 'f', false) => {
                if let Some(player) = &self.state.player {
                    let names = [
                        "North",
                        "Northeast",
                        "East",
                        "Southeast",
                        "South",
                        "Southwest",
                        "West",
                        "Northwest",
                    ];
                    self.say(
                        names[(player.facing_deg.rem_euclid(360) / 45) as usize],
                        true,
                    );
                }
            }
            (_, 'u', false) => {
                let mut names: Vec<&str> = self
                    .state
                    .users
                    .values()
                    .filter_map(|user| user["nickname"].as_str())
                    .collect();
                names.sort_by_key(|name| name.to_lowercase());
                if names.is_empty() {
                    self.say("No other users.", true);
                } else {
                    self.say(&names.join(", "), true);
                }
            }
            (_, 'n', false) => {
                if let Some(player) = &self.state.player
                    && let Some(value) =
                        forms::text(&self.frame, "Nickname", "Nickname", &player.nickname, 32)
                {
                    self.send(json!({ "type": "update_nickname", "nickname": value }));
                }
            }
            (_, 'q', false) | (_, 'e', false) => {
                if let Some(session) = &self.session
                    && let Err(error) = session.turn(if letter == 'q' { "left" } else { "right" })
                {
                    self.say(&error, true);
                }
            }
            (_, '/', _) | (_, '\'', _) => {
                self.chat
                    .change_value(if letter == '\'' { "/msg " } else { "" });
                self.chat.set_focus();
                self.chat.set_insertion_point_end();
            }
            (_, '?', _) => forms::document(&self.frame, "Commands", &crate::resources::commands()),
            (WXK_ESCAPE, _, _) => {
                if self.disconnect_armed {
                    self.disconnect();
                    self.disconnect_armed = false;
                } else {
                    self.disconnect_armed = true;
                    self.say("Press Escape again to disconnect.", true);
                }
            }
            _ => event.skip(true),
        }
    }
}

/// Runs the Windows message loop and native application window.
pub fn run() {
    let speech = prismer::Prism::new()
        .and_then(|prism| Box::leak(Box::new(prism)).create_best())
        .ok();
    let _ = wxdragon::main(move |_| {
        let frame = Frame::builder()
            .with_title("ChatGrid")
            .with_size(Size::new(900, 700))
            .build();
        let grid_menu = wxdragon::menus::Menu::builder()
            .append_item(CONNECT, "&Connect to server...", "Choose a ChatGrid server")
            .append_item(LOGIN, "&Log in...", "Log in to this grid")
            .append_item(REGISTER, "&Register...", "Create an account on this grid")
            .append_item(DISCONNECT, "&Disconnect", "Leave this grid")
            .append_separator()
            .append_item(SETTINGS, "&Settings\tAlt+S", "Open settings")
            .append_item(QUIT, "E&xit", "Close ChatGrid")
            .build();
        let help_menu = wxdragon::menus::Menu::builder()
            .append_item(ABOUT, "&About", "About ChatGrid")
            .append_item(COMMANDS, "&Commands", "Read keyboard commands")
            .append_item(UPDATES, "Check for &updates", "Check for Windows updates")
            .append_item(CHANGELOG, "&Changelog", "Read recent changes")
            .build();
        frame.set_menu_bar(
            wxdragon::menus::MenuBar::builder()
                .append(grid_menu, "&Grid")
                .append(help_menu, "&Help")
                .build(),
        );
        let panel = Panel::builder(&frame).build();
        let layout = BoxSizer::builder(Orientation::Vertical).build();
        let connect = Button::builder(&panel)
            .with_label("Connect to server...")
            .build();
        layout.add(&connect, 0, SizerFlag::All, 8);
        let status = StaticText::builder(&panel)
            .with_label("Disconnected")
            .build();
        layout.add(&status, 0, SizerFlag::All, 8);
        let grid_label = StaticText::builder(&panel).with_label("ChatGrid").build();
        layout.add(&grid_label, 0, SizerFlag::All, 8);
        let grid = TextCtrl::builder(&panel)
            .with_style(TextCtrlStyle::ReadOnly | TextCtrlStyle::ProcessTab)
            .build();
        grid.set_name("ChatGrid");
        grid.change_value("Connect to a grid to begin.");
        layout.add(&grid, 0, SizerFlag::Expand | SizerFlag::All, 8);
        let history_label = StaticText::builder(&panel).with_label("History").build();
        layout.add(&history_label, 0, SizerFlag::All, 8);
        let history = TextCtrl::builder(&panel)
            .with_style(TextCtrlStyle::ReadOnly | TextCtrlStyle::MultiLine)
            .build();
        history.set_name("History");
        layout.add(&history, 1, SizerFlag::Expand | SizerFlag::All, 8);
        let chat_label = StaticText::builder(&panel).with_label("Chat").build();
        layout.add(&chat_label, 0, SizerFlag::All, 8);
        let chat = TextCtrl::builder(&panel).build();
        chat.set_name("Chat");
        chat.set_max_length(1000);
        layout.add(&chat, 0, SizerFlag::Expand | SizerFlag::All, 8);
        panel.set_sizer(layout, true);
        let outer = BoxSizer::builder(Orientation::Vertical).build();
        outer.add(&panel, 1, SizerFlag::Expand, 0);
        frame.set_sizer(outer, true);
        let servers_path = profile_path().join("servers.json");
        let servers = SavedServers::load(&servers_path).unwrap_or_default();
        let preferences = Preferences::load();
        let input = crate::input_audio::InputAudio::new(preferences.microphone_gain);
        input.set_initial_device(preferences.input_device.clone());
        let sounds =
            crate::sound::SoundPlayer::with_output(preferences.output_device.as_deref()).ok();
        let app = Rc::new(RefCell::new(App {
            input,
            calibration: None,
            monitor: None,
            frame,
            grid,
            chat,
            chat_composer: ChatComposer::default(),
            history,
            status,
            session: None,
            disconnect_armed: false,
            state: SessionState::default(),
            world_audio: WorldAudioRuntime::default(),
            pressed_audio_keys: HashSet::new(),
            speech,
            sounds,
            voice: None,
            servers,
            servers_path,
            preferences,
            update_check: None,
            update_install: None,
        }));
        let state = app.clone();
        connect.on_click(move |_| state.borrow_mut().connect());
        let state = app.clone();
        grid.on_key_down(move |event| {
            if let Ok(mut app) = state.try_borrow_mut() {
                app.grid_key(&event);
            }
        });
        let state = app.clone();
        grid.on_key_up(move |event| {
            if let WindowEventData::Keyboard(key) = &event
                && let Ok(mut app) = state.try_borrow_mut()
            {
                app.pressed_audio_keys
                    .remove(&key.get_key_code().unwrap_or_default());
            }
            event.skip(true);
        });
        let state = app.clone();
        grid.on_kill_focus(move |event| {
            if let Ok(mut app) = state.try_borrow_mut() {
                app.pressed_audio_keys.clear();
            }
            event.skip(true);
        });
        let state = app.clone();
        chat.on_key_down(move |event| {
            let WindowEventData::Keyboard(key) = &event else {
                return;
            };
            if key.get_key_code() == Some(WXK_RETURN) && !key.shift_down() {
                let mut app = state.borrow_mut();
                let message = app.chat.get_value();
                if !message.trim().is_empty() && !app.chat_composer.is_pending(&message) {
                    if let Some(session) = &app.session {
                        match session.chat(&message) {
                            Ok(request_id) => app.chat_composer.submitted(request_id, message),
                            Err(error) => app.say(&error, true),
                        }
                    } else {
                        app.say("Connect to a grid first.", true);
                    }
                }
            } else if key.get_key_code() == Some(WXK_ESCAPE) {
                state.borrow().grid.set_focus();
            } else {
                event.skip(true);
            }
        });
        let state = app.clone();
        frame.on_char_hook(move |event| {
            let WindowEventData::Keyboard(key) = &event else {
                return;
            };
            if key.alt_down() && !key.control_down() && !key.shift_down() {
                match key.get_key_code() {
                    Some(49) => state.borrow().grid.set_focus(),
                    Some(83) => {
                        if let Ok(mut app) = state.try_borrow_mut() {
                            app.settings();
                        }
                    }
                    _ => event.skip(true),
                }
            } else {
                event.skip(true);
            }
        });
        let state = app.clone();
        frame.on_menu(move |event| {
            match event.get_id() {
                ABOUT => {
                    forms::document(&frame, "About ChatGrid", &format!("ChatGrid\nAn Audio-first, Multiplayer Interactive Playground\nWindows version {}\nBy jage9\nBridge footsteps by Zapsplat (www.zapsplat.com). See Third-party notices.txt in the installation folder for credits.", env!("CARGO_PKG_VERSION")));
                }
                COMMANDS => forms::document(&frame, "Commands", &crate::resources::commands()),
                CHANGELOG => forms::document(&frame, "Changelog", &crate::resources::changelog()),
                QUIT => { frame.close(false); }
                command => {
                    let mut app = state.borrow_mut();
                    match command {
                        CONNECT => app.connect(), LOGIN => app.authenticate(false), REGISTER => app.authenticate(true),
                        DISCONNECT => app.disconnect(), SETTINGS => app.settings(),
                        UPDATES if app.update_check.is_none() => {
                            let (tx, rx) = mpsc::channel(); app.update_check = Some(rx);
                            app.say("Checking for updates.", false);
                            std::thread::spawn(move || { let _ = tx.send(crate::updates::check()); });
                        }
                        _ => {}
                    }
                }
            }
        });
        let state = app.clone();
        let timer = Rc::new(Timer::new(&frame));
        timer.on_tick(move |_| {
            if let Ok(mut app) = state.try_borrow_mut() {
                app.poll();
            }
        });
        timer.start(20, false);
        frame.on_close(move |event| {
            timer.stop();
            if let Ok(mut app) = app.try_borrow_mut() {
                app.disconnect();
            }
            event.skip(true);
        });
        frame.centre();
        frame.show(true);
        connect.set_focus();
    });
}

fn profile_path() -> PathBuf {
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("ChatGrid")
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(default)]
struct Preferences {
    input_device: Option<String>,
    output_device: Option<String>,
    microphone_gain: f32,
    hrtf: bool,
    mono: bool,
    speech_enabled: bool,
    sounds_enabled: bool,
    world_enabled: bool,
    item_enabled: bool,
    voice_enabled: bool,
    master_gain: f32,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            input_device: None,
            output_device: None,
            microphone_gain: 1.0,
            hrtf: false,
            mono: false,
            speech_enabled: true,
            sounds_enabled: true,
            world_enabled: true,
            item_enabled: true,
            voice_enabled: true,
            master_gain: 0.5,
        }
    }
}

impl Preferences {
    fn load() -> Self {
        let mut preferences: Self = std::fs::read(profile_path().join("preferences.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        preferences.master_gain = if preferences.master_gain.is_finite() {
            preferences.master_gain.clamp(0.0, 1.0)
        } else {
            0.5
        };
        preferences
    }

    fn save(&self) -> Result<(), String> {
        let path = profile_path();
        std::fs::create_dir_all(&path).map_err(|error| error.to_string())?;
        let bytes = serde_json::to_vec_pretty(self).map_err(|error| error.to_string())?;
        std::fs::write(path.join("preferences.json"), bytes).map_err(|error| error.to_string())
    }
}
