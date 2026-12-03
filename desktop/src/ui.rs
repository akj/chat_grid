//! Native accessible windows and input presentation for ChatGrid.

mod admin;
mod audio_settings;
mod browser;
mod builder;
mod checkpoints;
mod commands;
mod dialogs;
mod doors;
mod entity_builder;
mod forms;
mod grid_map;
mod history;
mod interactions;
mod item_actions;
mod item_fields;
mod listen;
mod locate;
mod mic_gain;
mod navigation;
mod piano;
mod pin_entry;
mod readouts;
mod region_builder;
mod teleport;
mod travelator_builder;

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
    property_drafts: BTreeMap<(String, String), item_fields::Draft>,
    interaction: interactions::State,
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
    item_action_request: Option<item_actions::Request>,
    grid_command_request: Option<commands::PendingMenu>,
    grid_commands: Vec<Value>,
    readout_request: Option<readouts::Pending>,
    entity_builder: entity_builder::Editor,
    region_builder: region_builder::RegionBuilder,
    travelator_builder: travelator_builder::TravelatorBuilder,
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
    update_check: Option<crate::updates::UpdateCheck>,
    help_request: Option<crate::resources::HelpRequest>,
    update_install: Option<mpsc::Receiver<Result<(), String>>>,
}

fn silent_ui_test() -> bool {
    std::env::var_os("CHGRID_SILENT_UI_TEST").as_deref() == Some(std::ffi::OsStr::new("1"))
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
            self.ui_cue(crate::sound::UiCue::Cancel);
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
        self.connect_to_mode(url, false);
    }

    fn connect_to_mode(&mut self, url: &str, login_required: bool) {
        match Session::connect(url) {
            Ok(session) => {
                self.help_request = None;
                self.frame.set_title("ChatGrid");
                self.reconnect = Default::default();
                if login_required {
                    self.reconnect.replaced();
                }
                self.voice = None;
                self.stop_piano(true, false);
                if let Some(previous) = self.session.take() {
                    previous.disconnect();
                }
                self.admin_request = None;
                self.world_generation = self.world_generation.wrapping_add(1);
                self.checkpoint_request = None;
                self.builder = builder::Builder::default();
                self.entity_builder = entity_builder::Editor::default();
                self.region_builder = region_builder::RegionBuilder::default();
                self.travelator_builder = travelator_builder::TravelatorBuilder::default();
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
                self.interaction = interactions::State::default();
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
                if !login_required {
                    self.say("Connecting.", false);
                }
            }
            Err(error) => self.say(&error, true),
        }
    }

    fn authenticate(&mut self, register: bool) {
        if self.session.is_none() {
            self.say("Connect to a grid first.", true);
            return;
        }
        // An explicit login also satisfies a pending replacement prompt.
        self.reconnect.take_login_request(true, self.dialog_active);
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
        self.clear_connection();
        self.say("Disconnected.", true);
    }

    fn clear_connection(&mut self) {
        self.help_request = None;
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
        self.entity_builder = entity_builder::Editor::default();
        self.region_builder = region_builder::RegionBuilder::default();
        self.travelator_builder = travelator_builder::TravelatorBuilder::default();
        self.builder_option_parent = None;
        self.clear_history();
        self.state = SessionState::default();
        self.reset_door_context();
        self.preferences.listen.clear_sessions();
        self.chat_composer.reset();
        self.reset_teleport();
        self.property_requests.clear();
        self.property_drafts.clear();
        self.interaction = interactions::State::default();
        self.walking_keys.clear();
        self.close_screen();

        self.chat_composer.reset();
        self.chat_target = None;
        self.update_audio_scene();
        self.status.set_label("Disconnected");
        self.grid.change_value("Connect to a grid to begin.");
    }

    fn session_replaced(&mut self, packet: &Value) {
        // The old transport is terminal; stop local notes without sending cleanup
        // commands that could announce connection errors during the sign-out.
        self.stop_piano(false, false);
        self.world_audio = WorldAudioRuntime::default();
        self.disconnect_armed = false;
        self.pressed_audio_keys.clear();
        let url = self
            .session
            .as_ref()
            .map(|session| session.server_url.clone());
        if let Some(sounds) = &self.sounds {
            sounds.reset_world();
        }
        // A queued form belongs to the old generation; an already-open modal
        // remains usable, but cannot submit its stale world action.
        if self.pending_dialog.take().is_some() {
            self.dialog_active = false;
        }
        self.clear_connection();
        if let Some(url) = url {
            self.connect_to_mode(&url, true);
        }
        let reason = packet["message"]
            .as_str()
            .map(str::trim)
            .filter(|message| !message.is_empty())
            .unwrap_or("You were signed out because this account logged in elsewhere.");
        self.say(reason, true);
    }

    fn show_help(&mut self, kind: crate::resources::HelpDocument) {
        if let Some(session) = &self.session {
            if self
                .help_request
                .as_ref()
                .is_none_or(|request| request.kind != kind)
            {
                self.help_request = Some(crate::resources::HelpRequest::start(
                    &session.server_url,
                    kind,
                ));
            }
        } else {
            self.request_dialog(dialogs::Request::Document {
                title: kind.title().into(),
                body: kind.bundled(),
            });
        }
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
                    if self.reconnect.needs_login() {
                        self.status.set_label("Connected. Log in again.");
                    } else {
                        self.status.set_label("Connected. Log in or register.");
                        self.say("Connected. Choose Log in or Register.", true);
                    }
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
                    self.entity_builder = entity_builder::Editor::default();
                    self.region_builder = region_builder::RegionBuilder::default();
                    self.travelator_builder = travelator_builder::TravelatorBuilder::default();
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
                    self.interaction = interactions::State::default();
                    self.close_screen();
                    self.update_audio_scene();
                    self.connection_lost(&reason);
                }
                SessionEvent::Packet(packet) => {
                    if packet["type"] == "session_replaced" {
                        self.session_replaced(&packet);
                        continue;
                    }
                    if matches!(
                        packet["type"].as_str(),
                        Some("welcome" | "world_restored" | "auth_required")
                    ) {
                        self.world_generation = self.world_generation.wrapping_add(1);
                        self.checkpoint_world_restored();
                        self.interaction = interactions::State::default();
                        self.builder = builder::Builder::default();
                        self.entity_builder = entity_builder::Editor::default();
                        self.region_builder = region_builder::RegionBuilder::default();
                        self.travelator_builder = travelator_builder::TravelatorBuilder::default();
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
                        // The server updates live media grants. Fresh credentials also
                        // preserve the current grant if this device has to reconnect.
                        if let Some(voice) = self.voice.take() {
                            voice.mute();
                        }
                        if browser::server_supports(&self.state, "livekit_voice") {
                            self.send(json!({"type":"livekit_token_request"}));
                        }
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
                    } else if !self.entity_result(&packet)
                        && !self.travelator_result(&packet)
                        && !self.region_result(&packet)
                        && !self.checkpoint_result(&packet)
                        && !self.builder_result(&packet)
                    {
                        self.present(&packet);
                    }
                    self.present_navigation(&packet);
                }
            }
        }
        if self.reconnect.take_login_request(
            self.session.is_some() && self.state.auth_policy.is_some(),
            self.dialog_active,
        ) {
            self.status.set_label("Connected. Log in again.");
            self.authenticate(false);
        }
        self.tick_teleport();
        self.tick_builder_pin();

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
        if let Some(request) = &self.help_request {
            if !request.belongs_to(
                self.session
                    .as_ref()
                    .map(|session| session.server_url.as_str()),
            ) {
                self.help_request = None;
            } else if !self.dialog_active
                && let Some(body) = request.poll()
            {
                let title = request.kind.title().into();
                self.help_request = None;
                self.request_dialog(dialogs::Request::Document { title, body });
            }
        }
        if !self.dialog_active
            && let Some(check) = &self.update_check
            && let Some(result) = check.poll(self.session.is_none())
        {
            let manual = check.manual;
            self.update_check = None;
            match result {
                Err(error) if manual => {
                    self.say(&format!("Could not check for updates. {error}"), true)
                }
                Ok(None) if manual => self.say("ChatGrid is up to date.", true),
                Ok(Some(release)) => {
                    self.request_dialog(dialogs::Request::Update(release));
                }
                _ => {}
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
        if packet["type"] == "command_menu_result" {
            self.command_menu_result(packet);
        }
        self.admin_packet(packet);
        if packet["type"] == "item_elevator_status"
            && packet["event"] == "entered"
            && let Some(id) = browser::occupied_elevator(&self.state)
            && packet["itemId"] == id
            && self.state.items[id]["elevatorControls"]["autoOpen"] == true
        {
            self.choose_floor();
        }
        let kind = packet["type"].as_str().unwrap_or_default();
        match kind {
            "locate_result" => self.locate_result(packet),
            "world_readout_result" => self.readout_result(packet),
            "location_arrival" => self.arrival(packet),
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
                    && !self.reconnect.needs_login()
                    && let Some(greeting) = packet["welcomeMessage"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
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
            "nickname_result" => {
                if let Some(name) = packet["effectiveNickname"].as_str() {
                    self.say(name, true);
                    self.ui_cue(crate::sound::UiCue::Confirm);
                }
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
                    self.chat.set_max_length(chatgrid::chat::text_control_limit(
                        &self.state,
                        "composeMaxLength",
                    ));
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
            "livekit_unavailable" => {
                let message = packet["message"]
                    .as_str()
                    .unwrap_or("Voice is unavailable on this grid.");
                self.status.set_label(message);
                self.say(message, true);
                self.ui_cue(crate::sound::UiCue::Cancel);
            }

            "elevator_passenger" => {
                if let Some(message) = packet["message"].as_str() {
                    self.chat_line(message);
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
                let was_reconnecting = self.reconnect.attempts > 0;
                let cleared_resume_hint = self.reconnect.auth_result(
                    packet["ok"].as_bool().unwrap_or(false),
                    self.session
                        .as_ref()
                        .map(|session| session.server_url.as_str()),
                    packet["sessionToken"].as_str(),
                    packet["clearResumeHint"].as_bool().unwrap_or(false),
                );
                if cleared_resume_hint && was_reconnecting {
                    self.status.set_label("Connected. Log in again.");
                }
                if let Some(message) = packet["message"].as_str() {
                    self.say(message, true);
                }
            }
            "welcome" => {
                self.chat_composer
                    .set_policy(chatgrid::chat::delivery_policy(&self.state));
                self.chat.set_max_length(chatgrid::chat::text_control_limit(
                    &self.state,
                    "composeMaxLength",
                ));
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
        self.cancel_builder_pin();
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

    fn audio_key(&mut self, letter: char) -> bool {
        if matches!(letter, '1' | '2' | '3' | '4') {
            let (name, enabled) = match letter {
                '1' => {
                    self.preferences.voice_enabled = !self.preferences.voice_enabled;
                    ("voice", self.preferences.voice_enabled)
                }
                '2' => {
                    self.preferences.item_enabled = !self.preferences.item_enabled;
                    ("items", self.preferences.item_enabled)
                }
                '3' => {
                    self.preferences.media_enabled = !self.preferences.media_enabled;
                    ("media", self.preferences.media_enabled)
                }
                _ => {
                    self.preferences.world_enabled = !self.preferences.world_enabled;
                    ("world", self.preferences.world_enabled)
                }
            };
            self.update_audio_scene();
            self.say(
                &format!("{name} layer {}.", if enabled { "on" } else { "off" }),
                true,
            );
        } else if matches!(letter, '-' | '=') {
            self.preferences.master_gain = (self.preferences.master_gain
                + if letter == '-' { -0.05 } else { 0.05 })
            .clamp(0.0, 1.0);
            self.update_audio_scene();
            self.say(
                &format!(
                    "Master volume {}",
                    (self.preferences.master_gain * 100.0).round() as u32
                ),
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

    fn grid_key(&mut self, event: &WindowEventData) {
        let WindowEventData::Keyboard(key) = event else {
            return;
        };
        if key.alt_down() || key.control_down() || key.meta_down() {
            event.skip(true);
            return;
        }
        event.skip(false);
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
        if self.builder_pin_key(code, letter) {
            return;
        }
        if let Some(effects) = self.door_input.key(&door_key) {
            self.apply_door_effects(effects);
            return;
        }
        if self.piano_key(key) {
            return;
        }
        if commands::opens_palette(code, letter, key.shift_down()) {
            self.open_grid_commands();
            return;
        }
        if code != WXK_ESCAPE {
            self.disconnect_armed = false;
        }
        if key.shift_down() && (code == i32::from(b'1') || letter == '!') {
            if !self.pressed_audio_keys.insert(code) {
                return;
            }
            self.execute_grid_command("toggleLoopback");
            return;
        }
        if key.shift_down() && (code == i32::from(b'4') || matches!(letter, '$' | 'm')) {
            if !self.pressed_audio_keys.insert(code) {
                return;
            }
            self.execute_grid_command(if letter == 'm' {
                "toggleOutputMode"
            } else {
                "toggleHrtf"
            });
            return;
        }
        let keypad_volume = match code {
            WXK_NUMPAD_ADD | WXK_ADD => Some('='),
            WXK_NUMPAD_SUBTRACT | WXK_SUBTRACT => Some('-'),
            _ => None,
        };
        let audio_letter = keypad_volume.unwrap_or(letter);
        if keypad_volume.is_some()
            || (!key.shift_down() && matches!(letter, '1' | '2' | '3' | '4' | '-' | '='))
        {
            if matches!(letter, '1' | '2' | '3' | '4') && !self.pressed_audio_keys.insert(code) {
                return;
            }
            let command = match audio_letter {
                '1' => "toggleVoiceLayer",
                '2' => "toggleItemLayer",
                '3' => "toggleMediaLayer",
                '4' => "toggleWorldLayer",
                '=' => "masterVolumeUp",
                _ => "masterVolumeDown",
            };
            self.execute_grid_command(command);
            return;
        }
        if !key.shift_down() && navigation::is_walking_key(code) {
            self.walking_keys.insert(code);
            self.advance_movement();

            return;
        }
        if let Some(command) = commands::resolve(code, letter, key.shift_down()) {
            self.execute_grid_command(command);
        } else {
            event.skip(true);
        }
    }
}

/// Runs the Windows message loop and native application window.
pub fn run() {
    let silent = silent_ui_test();
    let speech = if silent {
        None
    } else {
        prismer::Prism::new()
            .and_then(|prism| Box::leak(Box::new(prism)).create_best())
            .ok()
    };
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
        grid_menu.enable_item(BUILDER, false);
        grid_menu.enable_item(ADMIN, false);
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
        let sounds = if silent {
            Some(crate::sound::SoundPlayer::silent().expect("UI test requires a silent mixer"))
        } else {
            crate::sound::SoundPlayer::with_output(preferences.output_device.as_deref()).ok()
        };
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
            interaction: interactions::State::default(),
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
            item_action_request: None,
            grid_command_request: None,
            grid_commands: Vec::new(),
            readout_request: None,
            entity_builder: entity_builder::Editor::default(),
            region_builder: region_builder::RegionBuilder::default(),
            travelator_builder: travelator_builder::TravelatorBuilder::default(),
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
            update_check: Some(crate::updates::UpdateCheck::start(false)),
            help_request: None,
            update_install: None,
        }));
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
        menu.on_selection_changed(move || {
            if let Ok(app) = state.try_borrow()
                && app.menu.has_focus()
            {
                app.ui_cue(crate::sound::UiCue::Blip);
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
            move |event| {
                event.skip(false);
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
                    BUILDER,
                    app.state.command_denial("openWorldBuilder").is_none(),
                );
                menu.enable_item(ADMIN, app.state.command_denial("openAdminMenu").is_none());
                menu.enable_item(
                    CHOOSE_FLOOR,
                    app.state.command_denial("chooseElevatorFloor").is_none()
                        && browser::occupied_elevator(&app.state).is_some(),
                );
            }
        });
        let state = app.clone();
        frame.on_menu(move |event| {
            match event.get_id() {
                ABOUT => {
                    state.borrow_mut().request_dialog(dialogs::Request::Document { title:"About ChatGrid".into(), body:format!("ChatGrid\nAn Audio-first, Multiplayer Interactive Playground\nWindows version {}\nBy jage9\nBridge footsteps by Zapsplat (www.zapsplat.com). See Third-party notices.txt in the installation folder for credits.", env!("CARGO_PKG_VERSION")) });
                }
                COMMANDS => { let mut app = state.borrow_mut(); let kind = if app.piano.is_some() { crate::resources::HelpDocument::Piano } else { crate::resources::HelpDocument::Commands }; app.show_help(kind); },
                CHANGELOG => state.borrow_mut().show_help(crate::resources::HelpDocument::Changelog),
                QUIT => { frame.close(false); }
                command => {
                    let mut app = state.borrow_mut();
                    match command {
                        CONNECT => app.connect(), LOGIN => app.authenticate(false), REGISTER => app.authenticate(true),
                        DISCONNECT => app.disconnect(), SETTINGS => app.settings(),
                        BUILDER => app.execute_grid_command("openWorldBuilder"),
                        ADMIN => app.execute_grid_command("openAdminMenu"),
                        CHOOSE_FLOOR => app.execute_grid_command("chooseElevatorFloor"),
                        UPDATES if app.update_install.is_none() => {
                            app.update_check.get_or_insert_with(|| crate::updates::UpdateCheck::start(true)).manual = true;
                            app.say("Checking for updates.", false);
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
