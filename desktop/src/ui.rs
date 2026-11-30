//! Native accessible windows and input presentation for ChatGrid.

mod admin;
mod audio_settings;
mod browser;
mod builder;
mod checkpoints;
mod dialogs;
mod doors;
mod forms;
mod grid_map;
mod history;
mod listen;
mod locate;
mod mic_gain;
mod navigation;
mod piano;
mod teleport;

use browser::{ItemPurpose, Screen};
use quiet_list::QuietList;
use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};
mod reconnect;

use chatgrid::chat::{ChatAcknowledgement, ChatComposer};
use chatgrid::session::{SavedServers, Session, SessionEvent, SessionState};
use chatgrid::teleport::TeleportPresentation;
use chatgrid::world_audio::{AudioLayer, AudioSettings, WorldAudioRuntime};
use serde_json::{Value, json};
use std::collections::HashSet;

use std::{cell::RefCell, path::PathBuf, rc::Rc, sync::mpsc};
use wxdragon::prelude::*;

const CONNECT: i32 = 6010;
const LOGIN: i32 = 6011;
const REGISTER: i32 = 6012;
const DISCONNECT: i32 = 6013;
const SETTINGS: i32 = 6014;
const ADMIN: i32 = 6090;
const CHOOSE_FLOOR: i32 = 6016;
const QUIT: i32 = 6015;
const BUILDER: i32 = 6017;
const ABOUT: i32 = 6020;
const COMMANDS: i32 = 6021;
const CHANGELOG: i32 = 6022;
const UPDATES: i32 = 6023;

struct App {
    input: crate::input_audio::InputAudio,
    calibration: Option<crate::input_audio::Calibration>,
    monitor: Option<crate::input_audio::Monitor>,
    frame: Frame,
    panel: Panel,
    menu_label: StaticText,
    menu: Rc<QuietList<String>>,
    screen: Screen,
    admin_request: Option<admin::Pending>,
    menu_rows: Vec<browser::Row>,
    property_requests: BTreeMap<u64, navigation::PropertyRequest>,
    property_drafts: BTreeMap<(String, String), String>,
    board_requests: BTreeMap<String, navigation::BoardRequest>,
    board_drafts: BTreeMap<(String, String), String>,
    board_expected: BTreeMap<(String, String), String>,
    request_sequence: u64,
    walking_keys: BTreeSet<i32>,
    last_move_at: Option<Instant>,
    grid: TextCtrl,
    map: Panel,
    chat: TextCtrl,
    chat_composer: ChatComposer,
    chat_target: Option<String>,
    pending_dialog: Option<dialogs::Pending>,
    dialog_active: bool,
    world_generation: u64,
    builder: builder::Builder,
    checkpoint_request: Option<checkpoints::Pending>,
    builder_option_parent: Option<Option<String>>,
    history: TextCtrl,
    messages: history::Messages,
    status: StaticText,
    session: Option<Session>,
    reconnect: reconnect::Reconnect,
    disconnect_armed: bool,
    state: SessionState,
    world_audio: WorldAudioRuntime,
    piano: Option<piano::ActivePiano>,
    door_input: chatgrid::door_input::DoorInput,
    keypad_audio: Option<rodio::Player>,
    teleport: TeleportPresentation,
    teleport_loop: Option<rodio::Player>,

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

fn epoch_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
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
        self.speak(text, interrupt);
    }

    fn speak(&self, text: &str, interrupt: bool) {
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

    fn send(&self, packet: Value) -> bool {
        if let Some(session) = &self.session {
            if let Err(error) = session.send(packet) {
                self.say(&error, true);
                return false;
            }
            true
        } else {
            self.say("Connect to a grid first.", true);
            false
        }
    }

    fn chat_line(&mut self, text: &str) {
        self.messages.push(text);
        self.say(text, false);
    }

    fn review_chat(&mut self, target: history::Review) {
        let (text, cue) = match self.messages.review(target) {
            Some((line, boundary)) => (
                line.to_owned(),
                boundary.then_some(crate::sound::UiCue::Blip),
            ),
            None => (
                "No chat messages.".to_owned(),
                Some(crate::sound::UiCue::Cancel),
            ),
        };
        self.status.set_label(&text);
        self.speak(&text, true);
        if let Some(cue) = cue {
            self.ui_cue(cue);
        }
    }

    fn ui_cue(&self, cue: crate::sound::UiCue) {
        if self.preferences.sounds_enabled
            && let Some(sounds) = &self.sounds
        {
            sounds.play_ui_cue(cue, self.preferences.master_gain);
        }
    }

    fn clear_history(&mut self) {
        self.messages = history::Messages::default();
        self.history.change_value("");
    }

    fn connect(&mut self) {
        self.request_dialog(dialogs::Request::Server);
    }

    fn connect_to(&mut self, url: &str) {
        match Session::connect(url) {
            Ok(session) => {
                self.frame.set_title("ChatGrid");
                self.reconnect = Default::default();
                self.voice = None;
                self.stop_piano(true, false);
                if let Some(previous) = self.session.take() {
                    previous.disconnect();
                }
                self.admin_request = None;
                self.world_generation = self.world_generation.wrapping_add(1);
                self.checkpoint_request = None;
                self.builder = builder::Builder::default();
                self.builder_option_parent = None;
                self.clear_history();
                self.state = SessionState::default();
                self.reset_door_context();
                self.monitor = None;
                self.calibration = None;
                self.preferences.listen.clear_sessions();
                self.reset_teleport();
                self.property_requests.clear();
                self.property_drafts.clear();
                self.board_requests.clear();
                self.board_drafts.clear();
                self.board_expected.clear();
                self.close_screen();

                self.update_audio_scene();

                self.chat_composer.reset();
                self.chat_target = None;
                self.session = Some(session);
                if let Err(error) = self
                    .servers
                    .remember(url)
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

    fn authenticate(&mut self, register: bool) {
        if self.session.is_none() {
            self.say("Connect to a grid first.", true);
            return;
        }
        self.request_dialog(dialogs::Request::Credentials(register));
    }

    fn submit_credentials(&self, register: bool, credentials: forms::Credentials) {
        let Some(session) = &self.session else {
            self.say("Connect to a grid first.", true);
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
        self.frame.set_title("ChatGrid");
        self.stop_piano(true, false);
        self.monitor = None;
        self.calibration = None;
        self.reconnect = Default::default();
        self.voice = None;
        if let Some(session) = self.session.take() {
            session.disconnect();
        }
        self.admin_request = None;
        self.world_generation = self.world_generation.wrapping_add(1);
        self.checkpoint_request = None;
        self.builder = builder::Builder::default();
        self.builder_option_parent = None;
        self.clear_history();
        self.state = SessionState::default();
        self.reset_door_context();
        self.preferences.listen.clear_sessions();
        self.chat_composer.reset();
        self.reset_teleport();
        self.property_requests.clear();
        self.property_drafts.clear();
        self.board_requests.clear();
        self.board_drafts.clear();
        self.board_expected.clear();
        self.walking_keys.clear();
        self.close_screen();

        self.chat_composer.reset();
        self.chat_target = None;
        self.update_audio_scene();
        self.status.set_label("Disconnected");
        self.grid.change_value("Connect to a grid to begin.");
        self.say("Disconnected.", true);
    }

    fn poll(&mut self) {
        if let Some(sounds) = &self.sounds {
            sounds.recover_output();
        }
        if self.reconnect.due(std::time::Instant::now()) {
            match Session::connect(&self.reconnect.url) {
                Ok(session) => self.session = Some(session),
                Err(error) => self.connection_lost(&error),
            }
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
                    if self.reconnect.attempts > 0 {
                        self.send(
                            json!({"type":"auth_resume", "sessionToken": self.reconnect.token}),
                        );
                        continue;
                    }
                    self.status.set_label("Connected. Log in or register.");
                    self.say("Connected. Choose Log in or Register.", true);
                }
                SessionEvent::Disconnected(reason) => {
                    self.stop_piano(false, false);
                    self.monitor = None;
                    self.calibration = None;
                    self.voice = None;
                    self.status.set_label("Disconnected");
                    self.admin_request = None;
                    self.world_generation = self.world_generation.wrapping_add(1);
                    self.checkpoint_request = None;
                    self.builder = builder::Builder::default();
                    self.builder_option_parent = None;
                    self.clear_history();
                    self.state = SessionState::default();
                    self.preferences.listen.clear_sessions();
                    self.chat_composer.reset();
                    self.reset_teleport();
                    self.chat_target = None;
                    self.session = None;
                    self.reset_door_context();
                    self.walking_keys.clear();
                    self.property_requests.clear();
                    self.property_drafts.clear();
                    self.board_requests.clear();
                    self.board_drafts.clear();
                    self.board_expected.clear();
                    self.close_screen();
                    self.update_audio_scene();
                    self.connection_lost(&reason);
                }
                SessionEvent::Packet(packet) => {
                    let crossing = browser::elevator_notice(&self.state, &packet);
                    if matches!(
                        packet["type"].as_str(),
                        Some("welcome" | "world_restored" | "auth_required")
                    ) {
                        self.world_generation = self.world_generation.wrapping_add(1);
                        self.checkpoint_world_restored();
                        self.builder = builder::Builder::default();
                        self.builder_option_parent = None;
                    }
                    if matches!(
                        packet["type"].as_str(),
                        Some("welcome" | "world_restored" | "auth_required")
                    ) {
                        self.stop_piano(false, false);
                        self.reset_door_context();
                    }
                    if matches!(
                        packet["type"].as_str(),
                        Some("welcome" | "world_restored" | "auth_required")
                    ) && let Some(sounds) = &self.sounds
                    {
                        sounds.reset_world();
                    }
                    let could_send_voice = self.can_send_voice();
                    let mut cues = self.world_audio.handle_packet(&self.state, &packet);
                    if self.teleport.is_active()
                        && packet["type"] == "update_position"
                        && packet["id"].as_str()
                            == self.state.player.as_ref().map(|player| player.id.as_str())
                    {
                        cues.retain(|cue| cue.layer != AudioLayer::Feedback);
                    }
                    let previous_items = browser::tile_indicators(&self.state);
                    let previous_facing = self.state.player.as_ref().map(|p| p.facing_deg);

                    if let Err(error) = self.state.apply(&packet) {
                        self.say(&error, false);
                        continue;
                    }
                    let show_map = self.screen == Screen::Grid && self.state.player.is_some();
                    if self.map.is_shown() != show_map {
                        self.map.show(show_map);
                        self.panel.layout();
                    }
                    let kind = browser::text(&packet, "type");
                    if show_map
                        && (kind.ends_with("_upsert")
                            || kind.ends_with("_remove")
                            || matches!(
                                kind,
                                "welcome"
                                    | "world_restored"
                                    | "update_position"
                                    | "teleport_complete"
                                    | "update_nickname"
                                    | "nickname_result"
                                    | "user_left"
                            ))
                    {
                        self.map.refresh(false, None);
                    }
                    self.update_audio_scene();
                    if packet["type"] == "update_position"
                        && let Some(player) = &self.state.player
                        && packet["id"] == player.id
                        && previous_facing != Some(player.facing_deg)
                    {
                        self.say(player.facing_direction(), true);
                    }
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
                    self.present_piano(&packet);
                    if let Some(effects) = self.door_input.result(&packet) {
                        self.apply_door_effects(effects);
                    } else if !self.checkpoint_result(&packet) && !self.builder_result(&packet) {
                        self.present(&packet);
                    }
                    if let Some(notice) = crossing {
                        self.say(&notice, false);
                    }
                    self.present_navigation(&packet, &previous_items);
                }
            }
        }
        self.tick_teleport();

        if let Some(sounds) = &self.sounds {
            sounds.tick_world();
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
        self.advance_movement();
        let result = self.update_check.as_ref().and_then(|rx| rx.try_recv().ok());
        if let Some(result) = result {
            self.update_check = None;
            match result {
                Err(error) => self.say(&format!("Could not check for updates. {error}"), true),
                Ok(None) => self.say("ChatGrid is up to date.", true),
                Ok(Some(release)) => {
                    self.request_dialog(dialogs::Request::Update(release));
                }
            }
        }
    }

    fn connection_lost(&mut self, reason: &str) {
        if self.reconnect.schedule(std::time::Instant::now()) {
            self.status.set_label("Reconnecting");
            self.say(
                &format!(
                    "Connection lost. Reconnect attempt {} of 8.",
                    self.reconnect.attempts
                ),
                true,
            );
        } else {
            self.reconnect = Default::default();
            self.say(&format!("Disconnected. {reason}"), true);
            self.frame.set_title("ChatGrid");
        }
    }

    fn present(&mut self, packet: &Value) {
        self.admin_packet(packet);
        if packet["type"] == "item_elevator_status"
            && packet["event"] == "entered"
            && let Some(id) = browser::occupied_elevator(&self.state)
            && packet["itemId"] == id
            && self.state.items[id]["params"]["floorZs"]
                .as_array()
                .is_some_and(|stops| stops.len() > 2)
        {
            self.choose_floor();
        }
        let kind = packet["type"].as_str().unwrap_or_default();
        match kind {
            "locate_result" => self.locate_result(packet),
            "item_clock_announce" => {
                if let Some(sounds) = &self.sounds {
                    sounds.play_clock(packet);
                }
            }
            "pong" => {
                if let Some(sent_at) = packet["clientSentAt"].as_u64() {
                    let elapsed = epoch_millis().saturating_sub(sent_at);
                    let message = format!("Ping {elapsed} ms");
                    self.status.set_label(&message);
                    self.say(&message, true);
                    self.ui_cue(crate::sound::UiCue::Blip);
                }
            }
            "teleport_transition" => self.handle_teleport(packet),
            "auth_required" => {
                self.voice = None;
                self.reset_teleport();
                if let Some(name) = packet["gridName"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    self.frame.set_title(&format!("{name} | ChatGrid"));
                }
                if self.reconnect.attempts == 0
                    && let Some(greeting) = packet["welcomeMessage"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .or_else(|| packet["message"].as_str())
                {
                    self.say(greeting, false);
                }
            }
            "world_restored" => {
                self.reset_teleport();
                if let Some(message) = packet["message"].as_str() {
                    self.say(message, false);
                }
            }
            "nickname_result" if packet["accepted"] == false => {
                self.chat_line(packet["reason"].as_str().unwrap_or("Nickname unavailable."));
                self.ui_cue(crate::sound::UiCue::Cancel);
            }
            "teleport_target_result" if packet["ok"] == false => {
                if let Some(message) = packet["message"].as_str() {
                    self.status.set_label(message);
                    self.say(message, true);
                }
                self.ui_cue(crate::sound::UiCue::Cancel);
            }
            "chat_submit_result" => match self
                .chat_composer
                .acknowledge(packet, &self.chat.get_value())
            {
                ChatAcknowledgement::Confirmed => {
                    self.chat.change_value("");
                    self.chat_target = None;
                    self.chat.set_name("Chat");
                    if self.chat.has_focus() {
                        self.grid.set_focus();
                    }
                }
                ChatAcknowledgement::Failed(message) => self.say(&message, true),
                ChatAcknowledgement::Ignored => {}
            },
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
                    self.chat_line(message);
                } else {
                    self.chat_line(&format!("{nickname}: {message}"));
                    self.sound("chat.ogg");
                }
            }
            "private_message" => {
                let direction = if packet["direction"] == "incoming" {
                    "from"
                } else {
                    "to"
                };
                self.chat_line(&format!(
                    "Private {direction} {}: {}",
                    packet["peerNickname"].as_str().unwrap_or_default(),
                    packet["message"].as_str().unwrap_or_default()
                ));
                self.sound("private.ogg");
            }
            "item_action_result" => {
                let request_id = packet["requestId"].as_str().unwrap_or_default();
                let property = self
                    .property_requests
                    .values()
                    .any(|request| request.request_id == request_id);
                if !property && let Some(message) = packet["message"].as_str() {
                    self.say(message, true);
                }
            }
            "auth_result" => {
                if let (Some(session), Some(token)) =
                    (&self.session, packet["sessionToken"].as_str())
                    && packet["ok"] == true
                {
                    self.reconnect.remember(&session.server_url, token);
                } else {
                    if self.reconnect.attempts > 0 {
                        self.status.set_label("Connected. Log in again.");
                    }
                    self.reconnect = Default::default();
                }
                if let Some(message) = packet["message"].as_str() {
                    self.say(message, true);
                }
            }
            "welcome" => {
                let resumed = self.reconnect.attempts > 0;
                self.reconnect.joined();
                self.send(json!({ "type": "welcome_ready" }));
                self.status.set_label("Logged in");
                self.say(
                    if resumed {
                        "Reconnected."
                    } else {
                        "Logged in."
                    },
                    true,
                );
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
        self.cancel_door_context();
        self.request_dialog(dialogs::Request::Settings);
    }

    fn install_update(&mut self, release: crate::updates::Release) {
        self.say("Downloading update.", false);
        let (tx, rx) = mpsc::channel();
        self.update_install = Some(rx);
        std::thread::spawn(move || {
            let _ = tx.send(release.install());
        });
    }

    fn update_audio_scene(&self) {
        self.update_keypad_volume();
        if let Some(monitor) = &self.monitor {
            monitor.set_master(self.preferences.master_gain);
        }
        if let Some(sounds) = &self.sounds {
            let (grid, listener) = self.listen_scope();
            let volumes = self
                .state
                .users
                .iter()
                .filter_map(|(id, user)| {
                    let gain = if self.preferences.listen.muted(grid, listener, user) {
                        0.0
                    } else {
                        self.preferences.listen.gain(user)
                    };
                    (gain != 1.0).then(|| (id.clone(), gain))
                })
                .collect();
            sounds.set_http_context(self.session.as_ref().map(Session::http_context));
            sounds.update_world(
                &self.state,
                volumes,
                AudioSettings {
                    enabled: true,
                    hrtf: self.preferences.hrtf,
                    mono: self.preferences.mono,
                    world_enabled: self.preferences.world_enabled,
                    item_enabled: self.preferences.item_enabled,
                    media_enabled: self.preferences.media_enabled,
                    voice_enabled: self.preferences.voice_enabled,
                    master_gain: self.preferences.master_gain,
                },
            );
        }
    }

    fn audio_key(&mut self, letter: char, code: i32) -> bool {
        if matches!(letter, '1' | '2' | '3' | '4') {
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
                '3' => {
                    self.preferences.media_enabled = !self.preferences.media_enabled;
                    ("Media", self.preferences.media_enabled)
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
        if let Some(description) = browser::location_description(&self.state) {
            self.say(&description, true);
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
        let door_key = if code == WXK_ESCAPE {
            "Escape".to_owned()
        } else {
            char::from_u32(key.get_unicode_key().unwrap_or_default() as u32)
                .unwrap_or_default()
                .to_string()
        };
        if let Some(effects) = self.door_input.key(&door_key) {
            self.apply_door_effects(effects);
            return;
        }
        if self.piano_key(key) {
            return;
        }
        if let Some(target) = history::Review::from_key(letter, key.shift_down()) {
            self.review_chat(target);
            return;
        }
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
        let keypad_volume = match code {
            WXK_NUMPAD_ADD | WXK_ADD => Some('='),
            WXK_NUMPAD_SUBTRACT | WXK_SUBTRACT => Some('-'),
            _ => None,
        };
        if (keypad_volume.is_some() || !key.shift_down())
            && self.audio_key(keypad_volume.unwrap_or(letter), code)
        {
            return;
        }
        if !key.shift_down() && navigation::is_walking_key(code) {
            self.walking_keys.insert(code);
            self.advance_movement();

            return;
        }
        match (code, letter, key.shift_down()) {
            (_, 'e', true) => self.open_screen(Screen::VoiceEffects),
            (_, '+' | '=' | '_' | '-', true) => {
                let mut effect = self.input.effect();
                if effect.id != chatgrid::effects::EffectId::Off {
                    let adjustment = if matches!(letter, '+' | '=') {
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
            (_, 'v', true) => self.start_calibration(),
            (_, 'v', false) => {
                if !self.can_send_voice() {
                    self.say("Voice send is disabled for this account.", true);
                } else if self.calibration.is_some() {
                    self.say("Mic calibration already running.", true);
                } else {
                    self.request_dialog(dialogs::Request::MicrophoneGain);
                }
            }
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
            (_, 'p', false) => {
                self.send(json!({"type":"ping", "clientSentAt":epoch_millis()}));
            }
            (_, 'l' | 'i', false) => {
                self.send(
                    json!({"type":"locate","kind": if letter == 'l' { "user" } else { "item" }}),
                );
            }
            (_, 'l', true) => self.open_screen(Screen::Users),
            (_, 'i', true) => self.open_screen(Screen::Items),
            (_, 'a', true) => self.open_screen(Screen::AddItems),
            (_, 'w', true) => self.open_builder(),
            (_, 'o', false) => self.select_here(ItemPurpose::Edit),
            (_, 'o', true) => self.select_here(ItemPurpose::Inspect),
            (_, 'z', true) => self.open_admin(),
            (_, 'z', false) => self.select_here(ItemPurpose::Manage),
            (_, 'd', true) => self.select_here(ItemPurpose::Pickup),
            (_, 'h', false) => {
                let names: Vec<&str> = self
                    .state
                    .items
                    .values()
                    .filter(|item| browser::held(&self.state, item))
                    .filter_map(|item| item["title"].as_str())
                    .collect();
                self.say(
                    &if names.is_empty() {
                        "You are not holding anything.".into()
                    } else {
                        format!("Holding {}", names.join(", "))
                    },
                    true,
                );
            }
            (WXK_RETURN, _, false) => self.select_here(ItemPurpose::Use),
            (WXK_RETURN, _, true) => self.select_here(ItemPurpose::SecondaryUse),

            (_, 'f', false) => {
                if let Some(player) = &self.state.player {
                    self.say(&format!("Facing {}.", player.facing_direction()), true);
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
                if let Some(player) = &self.state.player {
                    self.request_dialog(dialogs::Request::Text {
                        title: "Nickname".into(),
                        label: "Nickname".into(),
                        initial: player.nickname.clone(),
                        maximum: 32,
                        controls: None,
                        action: dialogs::TextAction::Nickname,
                    });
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
                self.chat_composer.reset();
                self.chat_target = None;
                self.chat.set_name("Chat");
                self.chat
                    .change_value(if letter == '\'' { "/msg " } else { "" });
                self.chat.set_focus();
                self.chat.set_insertion_point_end();
            }
            (_, '?', _) => self.request_dialog(dialogs::Request::Document {
                title: "Commands".into(),
                body: crate::resources::commands(),
            }),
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
            .append_item(SETTINGS, "&Settings", "Open settings")
            .append_item(BUILDER, "World &Builder", "Build and edit the world")
            .append_item(
                ADMIN,
                "User administration",
                "Manage registered accounts and roles",
            )
            .append_item(
                CHOOSE_FLOOR,
                "Choose &floor",
                "Choose a stop in the elevator you are riding",
            )
            .append_item(QUIT, "E&xit", "Close ChatGrid")
            .build();
        grid_menu.enable_item(CHOOSE_FLOOR, false);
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
        let settings_button = Button::builder(&panel).with_label("Settings").build();
        let buttons = BoxSizer::builder(Orientation::Horizontal).build();
        buttons.add(&connect, 0, SizerFlag::All, 8);
        buttons.add(&settings_button, 0, SizerFlag::All, 8);
        layout.add_sizer(&buttons, 0, SizerFlag::All, 0);
        let status = StaticText::builder(&panel)
            .with_label("Disconnected")
            .build();
        layout.add(&status, 0, SizerFlag::All, 8);
        let grid_label = StaticText::builder(&panel).with_label("ChatGrid").build();
        layout.add(&grid_label, 0, SizerFlag::All, 8);
        let grid = TextCtrl::builder(&panel)
            .with_style(
                TextCtrlStyle::ReadOnly | TextCtrlStyle::ProcessTab | TextCtrlStyle::ProcessEnter,
            )
            .build();
        grid.set_name("ChatGrid");
        grid.change_value("Connect to a grid to begin.");
        layout.add(&grid, 0, SizerFlag::Expand | SizerFlag::All, 8);
        let map = Panel::builder(&panel).build();
        map.set_name("Floor map");
        map.set_label("Floor map");
        map.set_can_focus(false);
        map.set_background_style(BackgroundStyle::Paint);
        layout.add(&map, 2, SizerFlag::Expand | SizerFlag::All, 8);
        map.show(false);
        let menu_label = StaticText::builder(&panel).with_label("Menu").build();
        layout.add(&menu_label, 0, SizerFlag::All, 8);
        let menu = Rc::new(QuietList::<String>::new(&panel, "Menu"));
        layout.add(menu.as_ref(), 1, SizerFlag::Expand | SizerFlag::All, 8);
        menu_label.show(false);
        menu.show(false);
        let history_label = StaticText::builder(&panel).with_label("History").build();
        layout.add(&history_label, 0, SizerFlag::All, 8);
        let history = TextCtrl::builder(&panel)
            .with_style(TextCtrlStyle::ReadOnly | TextCtrlStyle::MultiLine)
            .build();
        history.set_name("History");
        layout.add(&history, 1, SizerFlag::Expand | SizerFlag::All, 8);
        let chat_label = StaticText::builder(&panel).with_label("Chat").build();
        layout.add(&chat_label, 0, SizerFlag::All, 8);
        let chat = TextCtrl::builder(&panel)
            .with_style(TextCtrlStyle::ProcessEnter)
            .build();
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
        if let Some(sounds) = &sounds {
            sounds.set_mono(preferences.mono);
        }
        let app = Rc::new(RefCell::new(App {
            input,
            calibration: None,
            monitor: None,
            frame,
            panel,
            menu_label,
            menu: menu.clone(),
            screen: Screen::Grid,
            admin_request: None,
            menu_rows: vec![],
            property_requests: BTreeMap::new(),
            property_drafts: BTreeMap::new(),
            board_requests: BTreeMap::new(),
            board_drafts: BTreeMap::new(),
            board_expected: BTreeMap::new(),
            request_sequence: 0,
            walking_keys: BTreeSet::new(),
            last_move_at: None,
            grid,
            map,
            chat,
            chat_composer: ChatComposer::default(),
            chat_target: None,
            pending_dialog: None,
            dialog_active: false,
            world_generation: 0,
            builder: builder::Builder::default(),
            checkpoint_request: None,
            builder_option_parent: None,
            history,
            messages: history::Messages::default(),
            status,
            session: None,
            reconnect: Default::default(),
            disconnect_armed: false,
            state: SessionState::default(),
            world_audio: WorldAudioRuntime::default(),
            piano: None,
            door_input: chatgrid::door_input::DoorInput::default(),
            keypad_audio: None,
            teleport: TeleportPresentation::default(),
            teleport_loop: None,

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
        frame.on_menu_opened(move |event| {
            if let Ok(app) = state.try_borrow()
                && let Some(bar) = app.frame.get_menu_bar()
            {
                bar.enable_item(ADMIN, !app.state.admin_actions.is_empty());
            }
            event.skip(true);
        });
        let state = app.clone();
        connect.on_click(move |_| state.borrow_mut().connect());
        let state = app.clone();
        settings_button.on_click(move |_| state.borrow_mut().settings());
        let state = app.clone();
        menu.on_key_down(move |event| {
            state
                .try_borrow_mut()
                .map(|mut app| app.menu_key(event))
                .unwrap_or(true)
        });
        let state = app.clone();
        menu.on_activate(move || {
            if let Ok(mut app) = state.try_borrow_mut() {
                app.activate_menu();
            }
        });
        let state = app.clone();
        menu.on_space(move || {
            if let Ok(app) = state.try_borrow() {
                app.menu_help();
            }
        });
        let state = app.clone();
        menu.on_context_menu(move || {
            if let Ok(mut app) = state.try_borrow_mut() {
                app.menu_context();
            }
        });
        let state = app.clone();
        wxdragon::event::WxEvtHandler::bind_internal(
            &grid,
            wxdragon::event::EventType::CONTEXT_MENU,
            move |_event| {
                if let Ok(mut app) = state.try_borrow_mut() {
                    app.grid_context();
                }
            },
        );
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
                app.piano_key_up(
                    key.get_key_code().unwrap_or_default(),
                    key.get_unicode_key().unwrap_or_default(),
                );
                app.pressed_audio_keys
                    .remove(&key.get_key_code().unwrap_or_default());
                app.walking_keys
                    .remove(&key.get_key_code().unwrap_or_default());
            }
            event.skip(true);
        });
        let state = app.clone();
        grid.on_kill_focus(move |event| {
            if let Ok(mut app) = state.try_borrow_mut() {
                app.release_piano_keys();
                app.pressed_audio_keys.clear();
                app.walking_keys.clear();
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
                        match app.chat_target.as_deref().map_or_else(
                            || session.chat(&message),
                            |target| session.chat_to(&message, target),
                        ) {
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
                    Some(49) => {
                        let app = state.borrow();
                        if app.screen == Screen::Grid {
                            app.grid.set_focus();
                        } else {
                            app.menu.set_focus();
                        }
                    }
                    Some(83) => settings_button.set_focus(),
                    _ => event.skip(true),
                }
            } else {
                event.skip(true);
            }
        });
        let state = app.clone();
        frame.on_menu_opened(move |_| {
            if let Ok(app) = state.try_borrow()
                && let Some(menu) = app.frame.get_menu_bar()
            {
                menu.enable_item(
                    CHOOSE_FLOOR,
                    browser::occupied_elevator(&app.state).is_some(),
                );
            }
        });
        let state = app.clone();
        frame.on_menu(move |event| {
            match event.get_id() {
                ABOUT => {
                    state.borrow_mut().request_dialog(dialogs::Request::Document { title:"About ChatGrid".into(), body:format!("ChatGrid\nAn Audio-first, Multiplayer Interactive Playground\nWindows version {}\nBy jage9\nBridge footsteps by Zapsplat (www.zapsplat.com). See Third-party notices.txt in the installation folder for credits.", env!("CARGO_PKG_VERSION")) });
                }
                COMMANDS => { let mut app = state.borrow_mut(); let body = if app.piano.is_some() { crate::resources::piano_commands() } else { crate::resources::commands() }; app.request_dialog(dialogs::Request::Document {title:"Commands".into(), body}); },
                CHANGELOG => state.borrow_mut().request_dialog(dialogs::Request::Document {title:"Changelog".into(), body:crate::resources::changelog()}),
                QUIT => { frame.close(false); }
                command => {
                    let mut app = state.borrow_mut();
                    match command {
                        CONNECT => app.connect(), LOGIN => app.authenticate(false), REGISTER => app.authenticate(true),
                        DISCONNECT => app.disconnect(), SETTINGS => app.settings(), BUILDER => app.open_builder(),
                        ADMIN => app.open_admin(),
                        CHOOSE_FLOOR => app.choose_floor(),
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
        let painted_map = Rc::new(std::cell::Cell::new(None));
        let painted = Rc::clone(&painted_map);
        map.on_paint(move |event| {
            if let Ok(app) = state.try_borrow() {
                event.skip(false);
                let view = grid_map::draw(map, &app.state);
                painted.set(
                    view.zip(app.state.player.as_ref())
                        .map(|(v, p)| (app.world_generation, p.z, v)),
                );
            } else {
                event.skip(true);
            }
        });
        let state = app.clone();
        map.on_mouse_right_up(move |event| {
            event.skip(false);
            if let WindowEventData::MouseButton(mouse) = event
                && let Some(point) = mouse.get_position()
                && let Ok(mut app) = state.try_borrow_mut()
                && app.screen == Screen::Grid
                && !app.dialog_active
                && app.piano.is_none()
                && !app.door_input.is_active()
                && !app.door_input.is_pending()
                && let Some(player) = &app.state.player
                && let Some((generation, floor, viewport)) = painted_map.get()
                && generation == app.world_generation
                && floor == player.z
                && let Some((x, y)) = viewport.cell_at(point.x, point.y)
            {
                let screen = Screen::MapItems { x, y, z: player.z };
                let rows = app.navigation_rows(&screen);
                match rows.as_slice() {
                    [] => app.grid.set_focus(),
                    [row] => app.open_screen(Screen::ItemActions {
                        item_id: row.id.clone(),
                    }),
                    _ => app.open_screen(screen),
                }
            }
        });
        dialogs::register(&app);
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
    effect_levels: std::collections::BTreeMap<chatgrid::effects::EffectId, f32>,
    input_device: Option<String>,
    output_device: Option<String>,
    listen: listen::Listen,
    microphone_gain: f32,
    hrtf: bool,
    mono: bool,
    speech_enabled: bool,
    sounds_enabled: bool,
    world_enabled: bool,
    item_enabled: bool,
    media_enabled: bool,
    voice_enabled: bool,
    master_gain: f32,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            effect_levels: Default::default(),
            input_device: None,
            output_device: None,
            listen: Default::default(),
            microphone_gain: 1.0,
            hrtf: false,
            mono: false,
            speech_enabled: true,
            sounds_enabled: true,
            world_enabled: true,
            item_enabled: true,
            media_enabled: true,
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
