//! Native accessible windows and input presentation for ChatGrid.

mod forms;

use chatgrid::chat::{ChatAcknowledgement, ChatComposer};
use chatgrid::session::{SavedServers, Session, SessionEvent, SessionState};
use chatgrid::teleport::{TeleportAction, TeleportPresentation};
use chatgrid::world_audio::{
    AudioLayer, AudioPosition, AudioSettings, FOOTSTEP_GAIN, HEARING_RADIUS, WorldAudioRuntime,
    WorldSoundCue,
};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::time::Duration;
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
    teleport: TeleportPresentation,
    teleport_loop: Option<rodio::Player>,
    pressed_audio_keys: HashSet<i32>,
    speech: Option<prismer::Backend<'static>>,
    sounds: Option<crate::sound::SoundPlayer>,
    servers: SavedServers,
    servers_path: PathBuf,
    preferences: Preferences,
    update_check: Option<mpsc::Receiver<Result<Option<crate::updates::Release>, String>>>,
    update_install: Option<mpsc::Receiver<Result<(), String>>>,
}

impl App {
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
                if let Some(previous) = self.session.take() {
                    previous.disconnect();
                }
                self.state = SessionState::default();
                self.chat_composer.reset();
                self.reset_teleport();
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
        if let Some(session) = self.session.take() {
            session.disconnect();
        }
        self.state = SessionState::default();
        self.chat_composer.reset();
        self.reset_teleport();
        self.update_audio_scene();
        self.status.set_label("Disconnected");
        self.grid.change_value("Connect to a grid to begin.");
        self.say("Disconnected.", true);
    }

    fn poll(&mut self) {
        while let Some(event) = self.session.as_ref().and_then(Session::try_recv) {
            match event {
                SessionEvent::Connected => {
                    self.status.set_label("Connected. Log in or register.");
                    self.say("Connected. Choose Log in or Register.", true);
                }
                SessionEvent::Disconnected(reason) => {
                    self.status.set_label("Disconnected");
                    self.state = SessionState::default();
                    self.chat_composer.reset();
                    self.reset_teleport();
                    self.session = None;
                    self.update_audio_scene();
                    self.say(&format!("Disconnected. {reason}"), true);
                }
                SessionEvent::Packet(packet) => {
                    let cues = self.world_audio.handle_packet(&self.state, &packet);
                    if let Err(error) = self.state.apply(&packet) {
                        self.say(&error, false);
                        continue;
                    }
                    self.update_audio_scene();
                    if let Some(sounds) = &self.sounds {
                        for cue in &cues {
                            let _ = sounds.play_world(cue);
                        }
                    }
                    self.present(&packet);
                }
            }
        }
        self.tick_teleport();
        if let Some(error) = self.chat_composer.expire(&self.chat.get_value()) {
            self.say(&error, true);
        }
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
            "teleport_transition" => self.handle_teleport(packet),
            "auth_required" | "world_restored" => {
                self.reset_teleport();
                if let Some(message) = packet["message"].as_str() {
                    self.say(message, false);
                }
            }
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

    fn reset_teleport(&mut self) {
        self.teleport.reset();
        self.teleport_loop = None;
        if let Some(sounds) = &self.sounds {
            let scene = sounds.scene();
            if let Ok(mut scene) = scene.write() {
                scene.reset_presentation();
            }
        }
    }

    fn handle_teleport(&mut self, packet: &Value) {
        let listener = self.state.player.as_ref().map(AudioPosition::from);
        match self.teleport.handle(packet, listener.as_ref()) {
            TeleportAction::Started { fade } => {
                self.teleport_loop = self
                    .sounds
                    .as_ref()
                    .and_then(|sounds| sounds.loop_ui("teleport_start.ogg", 0.1).ok());
                if let Some(sounds) = &self.sounds {
                    let scene = sounds.scene();
                    if let Ok(mut scene) = scene.write() {
                        scene.reset_presentation();
                        if let Some(duration) = fade {
                            scene.set_transition_gain(0.0, duration);
                        }
                    }
                }
                self.tick_teleport();
            }
            TeleportAction::Arrived { fade } => {
                if let Some(sounds) = &self.sounds {
                    let scene = sounds.scene();
                    if let Ok(mut scene) = scene.write() {
                        scene.set_presentation_listener(None);
                        if let Some(duration) = fade {
                            scene.set_transition_gain(0.0, Duration::ZERO);
                            scene.set_transition_gain(1.0, duration);
                        }
                    }
                }
            }
            TeleportAction::Completed { message } => {
                self.reset_teleport();
                if self.preferences.sounds_enabled
                    && let Some(sounds) = &self.sounds
                {
                    let _ = sounds.play_world(&WorldSoundCue {
                        sound: "/sounds/teleport.ogg".into(),
                        source: None,
                        gain: FOOTSTEP_GAIN,
                        range: HEARING_RADIUS,
                        layer: AudioLayer::Feedback,
                    });
                }
                if let Some(message) = message {
                    self.say(&message, true);
                } else {
                    self.coordinates();
                }
            }
            TeleportAction::Cancelled { message } => {
                self.reset_teleport();
                self.say(message.as_deref().unwrap_or("Teleport cancelled."), true);
            }
            TeleportAction::Ignored => {}
        }
    }

    fn tick_teleport(&self) {
        if !self.teleport.is_active() {
            return;
        }
        if let Some(loop_player) = &self.teleport_loop {
            loop_player.set_volume(if self.preferences.sounds_enabled {
                1.0
            } else {
                0.0
            });
        }
        if let Some(sounds) = &self.sounds {
            let scene = sounds.scene();
            if let Ok(mut scene) = scene.write() {
                scene.set_presentation_listener(self.teleport.listener());
            }
        }
    }

    fn settings(&mut self) {
        if let Some(preferences) = forms::settings(&self.frame, &self.preferences) {
            self.preferences = preferences;
            self.update_audio_scene();
            if let Err(error) = self.preferences.save() {
                self.say(&format!("Could not save settings. {error}"), true);
            }
        }
    }

    fn update_audio_scene(&self) {
        if let Some(sounds) = &self.sounds {
            sounds.update_world(
                &self.state,
                AudioSettings {
                    enabled: true,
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
                && let Err(error) = session.move_by(dx, dy, dz, &self.state)
            {
                self.say(&error, true);
            }
            return;
        }
        match (code, letter, key.shift_down()) {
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
        let app = Rc::new(RefCell::new(App {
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
            teleport: TeleportPresentation::default(),
            teleport_loop: None,
            pressed_audio_keys: HashSet::new(),
            speech,
            sounds: crate::sound::SoundPlayer::new().ok(),
            servers,
            servers_path,
            preferences: Preferences::load(),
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
                    forms::document(&frame, "About ChatGrid", &format!("ChatGrid\nAn Audio-first, Multiplayer Interactive Playground\nWindows version {}\nBy jage9", env!("CARGO_PKG_VERSION")));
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
