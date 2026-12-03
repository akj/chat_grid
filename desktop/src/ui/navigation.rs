//! Native interactions share one menu control and consume server catalog metadata.
use super::{App, Duration, Instant, ItemPurpose, Screen, browser, dialogs};
use quiet_list::Select;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use wxdragon::prelude::*;

pub(super) struct PropertyRequest {
    pub item_id: String,
    pub key: String,
    pub value: Value,
    pub request_id: String,
    pub draft_text: Option<String>,
    pub expected_version: Option<u64>,
    pub feedback: crate::sound::UiCue,
}

impl App {
    pub(super) fn listen_scope(&self) -> (&str, &str) {
        let grid = self
            .session
            .as_ref()
            .map(|s| s.server_url.as_str())
            .unwrap_or_default();
        let listener = self
            .state
            .welcome
            .as_ref()
            .and_then(|w| w["auth"]["userId"].as_str())
            .unwrap_or_default();
        (grid, listener)
    }

    fn rows_for(&self, screen: &Screen) -> Vec<browser::Row> {
        if let Screen::UserActions { user_id } = screen {
            let user = self.state.users.get(user_id);
            let (grid, listener) = self.listen_scope();
            return user.map_or_else(Vec::new, |user| {
                browser::user_action_rows(
                    &self.state,
                    self.preferences.listen.muted(grid, listener, user),
                )
            });
        }
        let mut rows = if *screen == Screen::GridCommands {
            self.grid_command_rows()
        } else {
            self.navigation_rows(screen)
        };
        if *screen == Screen::Users {
            let (grid, listener) = self.listen_scope();
            for row in &mut rows {
                if let Some(user) = self.state.users.get(&row.id) {
                    row.label = browser::user_list_label(
                        &self.state,
                        user,
                        self.preferences.listen.gain(user),
                        self.preferences.listen.muted(grid, listener, user),
                    );
                }
            }
        }
        rows
    }

    fn change_listen(&mut self, id: &str, delta: Option<i32>) {
        let Some(user) = self.state.users.get(id) else {
            return;
        };
        let text = if let Some(delta) = delta {
            self.preferences.listen.adjust(user, delta).to_string()
        } else {
            let (grid, listener) = self.listen_scope();
            let (grid, listener) = (grid.to_owned(), listener.to_owned());
            let muted = self.preferences.listen.toggle(&grid, &listener, user);
            format!(
                "{}'s voice {} for you.",
                browser::text(user, "nickname"),
                if muted { "muted" } else { "unmuted" }
            )
        };
        self.update_audio_scene();
        if delta.is_none() {
            self.close_screen();
        } else {
            self.refresh_screen();
        }
        self.say(&text, true);
        if let Err(error) = self.preferences.save() {
            self.say(&error, true);
        }
    }
    pub(super) fn advance_movement(&mut self) {
        if self.dialog_active
            || self.teleport.is_active()
            || self.screen != Screen::Grid
            || !self.grid.has_focus()
        {
            return;
        }
        let (dx, dy) = walking_delta(&self.walking_keys);
        if dx == 0 && dy == 0 {
            return;
        }
        let tick = self
            .state
            .welcome
            .as_ref()
            .and_then(|welcome| welcome["worldConfig"]["movementTickMs"].as_u64())
            .unwrap_or(200);
        if self
            .last_move_at
            .is_some_and(|last| last.elapsed() < Duration::from_millis(tick))
        {
            return;
        }
        if self.state.player.is_none() {
            return;
        }
        if self.door_input.is_pending() {
            self.cancel_door_context();
        }
        if let Some(session) = &self.session {
            if let Err(error) = session.walk(dx, dy, 0, self.preferences.hrtf, &self.state) {
                self.say(&error, true);
            }
            self.last_move_at = Some(Instant::now());
        }
    }

    pub(super) fn open_screen(&mut self, screen: Screen) {
        if let Screen::ItemActions { item_id } = &screen {
            self.request_item_actions(
                Some(&item_id.clone()),
                false,
                super::item_actions::Intent::Menu(item_id.clone()),
            );
            return;
        }
        let selection = if screen == Screen::VoiceEffects {
            chatgrid::effects::PRESETS
                .iter()
                .find(|preset| preset.id == self.input.effect().id)
                .map_or(Select::Start, |preset| Select::Key(preset.label.clone()))
        } else {
            Select::Start
        };
        self.open_screen_at(screen, selection);
    }

    pub(super) fn open_screen_key(&mut self, screen: Screen, key: &str) {
        self.open_screen_at(screen, Select::Key(key.into()));
    }

    pub(super) fn open_screen_at(&mut self, screen: Screen, selection: Select<String>) {
        self.cancel_entity_navigation(&screen);
        self.cancel_builder_pin();
        self.cancel_door_context();
        let rows = self.rows_for(&screen);
        if rows.is_empty() && !matches!(screen, Screen::Interaction { .. } | Screen::GridCommands) {
            self.close_screen();
            self.say(
                match screen {
                    Screen::Users => "No users to list.",
                    Screen::Items => "No items to list.",
                    _ => "No available entries.",
                },
                true,
            );
            if matches!(screen, Screen::Users | Screen::Items) {
                self.ui_cue(crate::sound::UiCue::Cancel);
            }
            return;
        }
        self.screen = screen;
        self.menu_rows = rows;
        self.menu_label.set_label(match self.screen {
            Screen::WorldObjects { kind } => kind.title(),
            Screen::WorldObject { ref target, .. } => match target.kind {
                super::entity_builder::Kind::Wall => "Wall properties",
                super::entity_builder::Kind::Door => "Door properties",
                super::entity_builder::Kind::Ambiance => "Ambiance properties",
            },
            Screen::WallDoors { .. } => "Doors",
            Screen::WallPlacement => "Add wall",
            Screen::WorldOptions { .. } => "Choose value",
            Screen::Builder => "World Builder",
            Screen::Checkpoints(ref page) => page.title(),
            Screen::BuilderPlatforms => "Platforms",
            Screen::BuilderRegions => "Regions",
            Screen::BuilderTravelators => "Travelators",
            Screen::BuilderTravelator => "Travelator properties",
            Screen::TravelatorOptions { .. } => "Choose value",
            Screen::BuilderRegion { .. } => "Region properties",
            Screen::BuilderPlatform { .. } => "Platform properties",
            Screen::BuilderOptions { .. } => "Choose value",
            Screen::Admin(ref page) => page.title(),
            Screen::ElevatorFloors { .. } => "Choose floor",
            Screen::GridCommands => "Grid commands",
            Screen::PianoCommands { .. } => "Piano commands",
            Screen::Users => "Users",
            Screen::VoiceEffects => "Effects",
            Screen::Items => "Items",
            Screen::AddItems => "Add item",
            Screen::Properties { .. } => "Item properties",
            Screen::PropertyOptions { .. } => "Choose value",
            Screen::ItemActions { .. } => "Item actions",
            Screen::UserActions { .. } => "User actions",
            Screen::Targets { .. } => "Choose user",
            Screen::Interaction { ref view, .. } => browser::text(view, "title"),
            _ => "Choose item",
        });
        self.menu.update_labelled(
            self.menu_rows
                .iter()
                .map(|row| (row.id.clone(), row.label.clone()))
                .collect(),
            selection,
        );
        self.grid.show(false);
        self.map.show(false);
        self.update_floor_title();
        self.menu_label.show(true);
        self.menu.show(true);
        self.panel.layout();
        self.menu.set_focus();
    }

    pub(super) fn refresh_screen(&mut self) {
        if self.screen == Screen::Grid || self.awaiting_grid_commands() {
            return;
        }
        let rows = self.rows_for(&self.screen);
        if rows.is_empty() {
            self.close_screen();
            return;
        }
        self.menu_rows = rows;
        self.update_floor_title();
        self.menu.update_labelled(
            self.menu_rows
                .iter()
                .map(|row| (row.id.clone(), row.label.clone()))
                .collect(),
            Select::Keep,
        );
    }

    pub(super) fn close_screen(&mut self) {
        self.item_action_request = None;
        self.abandon_admin();
        self.screen = Screen::Grid;
        self.menu_rows.clear();
        self.menu.show(false);
        self.menu_label.show(false);
        self.grid.show(true);
        self.map.show(self.state.player.is_some());
        self.panel.layout();
        self.grid.set_focus();
    }

    pub(super) fn select_here(&mut self, purpose: ItemPurpose) {
        self.request_item_actions(None, true, super::item_actions::Intent::Select(purpose));
    }

    pub(super) fn select_here_loaded(&mut self, purpose: ItemPurpose) {
        if matches!(purpose, ItemPurpose::Use | ItemPurpose::SecondaryUse)
            && let Some(id) = self.state.item_default_use.clone()
        {
            self.perform_item(&id, purpose);
            return;
        }
        let screen = Screen::SelectItem { purpose };
        let rows = self.navigation_rows(&screen);
        if rows.len() == 1 {
            self.perform_selection_row(&rows[0], purpose);
        } else {
            self.open_screen(screen);
        }
    }

    pub(super) fn menu_key(&mut self, event: &WindowEventData) -> bool {
        let WindowEventData::Keyboard(key) = event else {
            return false;
        };
        if key.control_down() || key.alt_down() || key.meta_down() {
            return false;
        }
        if key.get_key_code() == Some(WXK_RETURN)
            && key.shift_down()
            && let Screen::Interaction { view, .. } = &self.screen
        {
            if let Some(command) = view["commands"]
                .as_array()
                .and_then(|rows| rows.iter().find(|row| row["shortcut"] == "Shift+Enter"))
            {
                self.send_interaction(command["action"].clone(), None);
            } else {
                self.ui_cue(crate::sound::UiCue::Cancel);
            }
            return true;
        }
        match key.get_key_code().unwrap_or_default() {
            WXK_RETURN => {
                self.activate_menu();
                true
            }
            WXK_ESCAPE => {
                match self.screen.clone() {
                    Screen::WorldOptions {
                        target,
                        key,
                        properties,
                        ..
                    } => self.open_screen_key(
                        if let Some(target) = target {
                            Screen::WorldObject { target, properties }
                        } else {
                            Screen::WallPlacement
                        },
                        &key,
                    ),
                    Screen::WorldObject { target, properties } => {
                        if properties {
                            self.open_screen_key(
                                Screen::WorldObject {
                                    target,
                                    properties: false,
                                },
                                "properties",
                            );
                        } else if target.kind == super::entity_builder::Kind::Door {
                            let id = target.id.clone();
                            self.open_screen_key(
                                Screen::WallDoors {
                                    wall_id: target.parent.unwrap_or_default(),
                                },
                                &id,
                            );
                        } else {
                            let id = target.id.clone();
                            self.open_screen_key(Screen::WorldObjects { kind: target.kind }, &id);
                        }
                    }
                    Screen::WorldObjects { kind } => {
                        self.open_screen_key(Screen::Builder, kind.key())
                    }
                    Screen::WallPlacement => self.open_screen_key(
                        Screen::WorldObjects {
                            kind: super::entity_builder::Kind::Wall,
                        },
                        "add",
                    ),
                    Screen::WallDoors { wall_id } => self.entity_parent_wall(wall_id),
                    Screen::TravelatorOptions { .. } => self.open_screen(Screen::BuilderTravelator),
                    Screen::BuilderTravelator => self.open_screen(Screen::BuilderTravelators),
                    Screen::BuilderTravelators => self.open_screen(Screen::Builder),
                    Screen::BuilderOptions { .. } => {
                        let id = self.builder_option_parent.take().flatten();
                        self.open_screen(Screen::BuilderPlatform { id });
                    }
                    Screen::BuilderPlatform { .. } => self.open_screen(Screen::BuilderPlatforms),
                    Screen::BuilderPlatforms | Screen::BuilderRegions => {
                        self.open_screen(Screen::Builder)
                    }
                    Screen::BuilderRegion { .. } => self.open_screen(Screen::BuilderRegions),
                    Screen::Checkpoints(page) => self.checkpoint_back(page),
                    Screen::Admin(page) => self.admin_back(page),
                    Screen::PropertyOptions { item_id, key, .. } => self.open_screen_key(
                        Screen::Properties {
                            item_id,
                            inspect: false,
                        },
                        &key,
                    ),
                    Screen::Properties { item_id, .. } => {
                        self.open_screen(Screen::ItemActions { item_id })
                    }
                    Screen::Interaction { .. } => self.interaction_back(),
                    _ => self.close_screen(),
                };
                self.ui_cue(crate::sound::UiCue::Cancel);
                true
            }
            WXK_LEFT | WXK_RIGHT | WXK_PAGEUP | WXK_PAGEDOWN
                if matches!(
                    self.screen,
                    Screen::WorldObject { .. } | Screen::WallPlacement
                ) =>
            {
                let code = key.get_key_code().unwrap_or_default();
                if let Some(adjustment) = browser::PropertyKey::from_wx(code) {
                    self.adjust_entity(adjustment);
                }
                true
            }
            code @ (WXK_LEFT | WXK_RIGHT) if self.screen == Screen::Users => {
                if let Some(id) = self.menu.selected() {
                    self.change_listen(&id, Some(if code == WXK_LEFT { -1 } else { 1 }));
                }
                true
            }
            WXK_LEFT | WXK_RIGHT | WXK_PAGEUP | WXK_PAGEDOWN
                if matches!(self.screen, Screen::BuilderTravelator) =>
            {
                let code = key.get_key_code().unwrap_or_default();
                if let Some(adjustment) = browser::PropertyKey::from_wx(code) {
                    self.adjust_travelator(adjustment);
                }
                true
            }
            WXK_LEFT | WXK_RIGHT | WXK_PAGEUP | WXK_PAGEDOWN
                if matches!(self.screen, Screen::BuilderRegion { .. }) =>
            {
                let code = key.get_key_code().unwrap_or_default();
                if let Some(adjustment) = browser::PropertyKey::from_wx(code) {
                    self.adjust_region(adjustment);
                }
                true
            }
            WXK_LEFT | WXK_RIGHT | WXK_PAGEUP | WXK_PAGEDOWN
                if matches!(self.screen, Screen::BuilderPlatform { .. }) =>
            {
                let code = key.get_key_code().unwrap_or_default();
                self.adjust_builder(browser::PropertyKey::from_wx(code).unwrap());
                true
            }
            WXK_LEFT | WXK_RIGHT | WXK_PAGEUP | WXK_PAGEDOWN
                if matches!(self.screen, Screen::Properties { inspect: false, .. }) =>
            {
                let code = key.get_key_code().unwrap_or_default();
                self.adjust_property(browser::PropertyKey::from_wx(code).unwrap());
                true
            }
            _ => false,
        }
    }

    pub(super) fn menu_help(&self) {
        let Some(id) = self.menu.selected() else {
            return;
        };
        if let Some(row) = self.menu_rows.iter().find(|row| row.id == id) {
            self.say(
                if row.tooltip.is_empty() {
                    "No additional help."
                } else {
                    &row.tooltip
                },
                true,
            );
        }
    }

    pub(super) fn menu_context(&mut self) {
        let Some(id) = self.menu.selected() else {
            return;
        };
        match self.screen {
            Screen::Users => self.open_screen(Screen::UserActions { user_id: id }),
            Screen::Items | Screen::MapItems { .. } => {
                self.open_screen(Screen::ItemActions { item_id: id })
            }
            Screen::SelectItem { .. } => {
                if let Some(browser::SelectionTarget::Item(item_id)) = self
                    .menu_rows
                    .iter()
                    .find(|row| row.id == id)
                    .and_then(|row| row.target.clone())
                {
                    self.open_screen(Screen::ItemActions { item_id });
                }
            }
            _ => {}
        }
    }

    pub(super) fn activate_menu(&mut self) {
        let Some(id) = self.menu.selected() else {
            return;
        };
        if let Screen::ItemActions { item_id } = &self.screen
            && id != "inspect"
        {
            self.request_item_actions(
                Some(&item_id.clone()),
                false,
                super::item_actions::Intent::Activate(item_id.clone(), id),
            );
            return;
        }
        self.activate_menu_row(id);
    }

    pub(super) fn activate_menu_row(&mut self, id: String) {
        if self.entity_select(self.screen.clone(), &id)
            || self.travelator_select(self.screen.clone(), &id)
            || self.region_select(self.screen.clone(), &id)
            || self.builder_select(self.screen.clone(), &id)
        {
            return;
        }
        match self.screen.clone() {
            Screen::GridCommands => {
                let available = self.grid_command_rows().iter().any(|row| row.id == id);
                self.close_screen();
                if available {
                    self.execute_grid_command(&id);
                }
            }
            Screen::VoiceEffects => {
                if let Some(preset) = chatgrid::effects::PRESETS
                    .iter()
                    .find(|preset| preset.label == id)
                {
                    let level = self
                        .preferences
                        .effect_levels
                        .get(&preset.id)
                        .copied()
                        .unwrap_or(preset.default_value)
                        .clamp(0.0, 100.0);
                    self.input.set_effect(chatgrid::effects::Effect {
                        id: preset.id,
                        level,
                    });
                    self.close_screen();
                    self.say(&preset.label, true);
                    self.ui_cue(crate::sound::UiCue::Blip);
                }
            }
            Screen::PianoCommands { .. } => {
                self.close_screen();
                self.piano_command(&id);
            }
            Screen::Admin(page) => self.admin_activate(page, &id),
            Screen::ElevatorFloors { item_id } => {
                if browser::occupied_elevator(&self.state) == Some(item_id.as_str())
                    && let Ok(z) = id.parse::<i64>()
                {
                    self.send(json!({"type":"elevator_select_floor","itemId":item_id,"z":z}));
                }
                self.close_screen();
            }
            Screen::Users => {
                self.teleport_to("user", &id);
            }
            Screen::Items => {
                self.teleport_to("item", &id);
            }
            Screen::MapItems { .. } => self.open_screen(Screen::ItemActions { item_id: id }),
            Screen::SelectItem { purpose } => {
                if let Some(row) = self.menu_rows.iter().find(|row| row.id == id).cloned() {
                    self.perform_selection_row(&row, purpose);
                }
            }
            Screen::PropertyOptions {
                expected_version,
                item_id,
                key,
                options,
            } => {
                if let Some(value) = id
                    .parse::<usize>()
                    .ok()
                    .and_then(|index| options.get(index))
                {
                    self.queue_property_at_version(&item_id, &key, value.clone(), expected_version);
                    self.open_screen_key(
                        Screen::Properties {
                            item_id,
                            inspect: false,
                        },
                        &key,
                    );
                }
            }
            Screen::AddItems => {
                if self.send(json!({"type":"item_add","itemType":id})) {
                    self.close_screen();
                }
            }
            Screen::Properties { item_id, inspect } => {
                if inspect {
                    if let Some(row) = self.menu_rows.iter().find(|row| row.id == id) {
                        self.say(&row.label, true);
                    }
                } else {
                    self.edit_property(&item_id, &id);
                }
            }
            Screen::ItemActions { item_id } => match id.as_str() {
                "use" => self.perform_item(&item_id, ItemPurpose::Use),
                "secondary_use" => self.perform_item(&item_id, ItemPurpose::SecondaryUse),
                "edit" => self.open_screen(Screen::Properties {
                    item_id,
                    inspect: false,
                }),
                "inspect" => self.open_screen(Screen::Properties {
                    item_id,
                    inspect: true,
                }),
                "pickup" | "drop" => self.perform_item(&item_id, ItemPurpose::Pickup),
                "duplicate" => {
                    if self.send(json!({"type":"item_duplicate","itemId":item_id})) {
                        self.close_screen();
                    }
                }
                "delete" => {
                    self.request_dialog(dialogs::Request::Confirm {
                        title: "Delete item?".into(),
                        message: "Delete the selected item?".into(),
                        packet: json!({"type":"item_delete","itemId":item_id}),
                        close: false,
                    });
                }
                "transfer" | "hand" => {
                    self.send(json!({"type":if id=="transfer"{"item_transfer_targets"}else{"item_hand_targets"},"itemId":item_id}));
                }
                _ => {}
            },
            Screen::Targets {
                item_id, action, ..
            } => {
                let packet = json!({"type":if action=="transfer"{"item_transfer"}else{"item_hand"},"itemId":item_id,"targetUserId":id});
                if action == "transfer" {
                    self.request_dialog(dialogs::Request::Confirm {
                        title: "Transfer ownership?".into(),
                        message: "Transfer this item's ownership to the selected user?".into(),
                        packet,
                        close: true,
                    });
                } else if self.send(packet) {
                    self.close_screen();
                }
            }
            Screen::UserActions { .. }
                if !self.rows_for(&self.screen).iter().any(|row| row.id == id) =>
            {
                self.refresh_screen();
                self.say("This user action is no longer available.", true);
            }
            Screen::UserActions { user_id } => match id.as_str() {
                "mute" | "unmute" => {
                    if let Some(user) = self.state.users.get(&user_id) {
                        let (grid, listener) = self.listen_scope();
                        if self.preferences.listen.muted(grid, listener, user) != (id == "mute") {
                            self.change_listen(&user_id, None);
                        } else {
                            self.close_screen();
                        }
                    }
                }
                "teleport" => self.teleport_to("user", &user_id),
                "message" => {
                    if let Some(user) = self.state.users.get(&user_id) {
                        let name = browser::text(user, "nickname").to_owned();
                        self.chat_composer.reset();
                        self.chat_target = Some(user_id.clone());
                        self.chat.set_max_length(chatgrid::chat::text_control_limit(
                            &self.state,
                            "messageMaxLength",
                        ));
                        self.chat.set_name(&format!("Private message to {name}"));
                        self.chat.change_value("");
                        self.close_screen();
                        self.chat.set_focus();
                        self.chat.set_insertion_point_end();
                        self.ui_cue(crate::sound::UiCue::Blip);
                    }
                }
                _ => {}
            },
            Screen::Interaction { view, .. } => {
                if let Some(row) = view["rows"]
                    .as_array()
                    .and_then(|rows| rows.iter().find(|row| row["id"] == id))
                {
                    self.send_interaction(row["action"].clone(), None);
                }
            }
            Screen::Grid
            | Screen::Builder
            | Screen::WorldObjects { .. }
            | Screen::WorldObject { .. }
            | Screen::WorldOptions { .. }
            | Screen::WallPlacement
            | Screen::WallDoors { .. }
            | Screen::BuilderPlatforms
            | Screen::BuilderTravelators
            | Screen::BuilderTravelator
            | Screen::TravelatorOptions { .. }
            | Screen::BuilderRegions
            | Screen::BuilderRegion { .. }
            | Screen::Checkpoints(_)
            | Screen::BuilderPlatform { .. }
            | Screen::BuilderOptions { .. } => {}
        }
    }

    fn teleport_to(&mut self, kind: &str, id: &str) {
        let supported = self
            .state
            .welcome
            .as_ref()
            .and_then(|welcome| welcome["serverInfo"]["capabilities"].as_array())
            .is_some_and(|capabilities| {
                capabilities
                    .iter()
                    .any(|capability| capability == "teleport_to")
            });
        if !supported {
            self.say(
                "This grid needs an update to support list travel from Windows.",
                true,
            );
            return;
        }
        let request_id = self.next_request_id("teleport");
        if self.send(
            json!({"type":"teleport_to","targetKind":kind,"targetId":id,"requestId":request_id}),
        ) {
            self.close_screen();
        }
    }

    pub(super) fn perform_item(&mut self, item_id: &str, purpose: ItemPurpose) {
        if matches!(purpose, ItemPurpose::Inspect | ItemPurpose::Manage) {
            self.perform_allowed_item(item_id, purpose);
        } else {
            self.request_item_actions(
                Some(item_id),
                false,
                super::item_actions::Intent::Perform(item_id.into(), purpose),
            );
        }
    }

    pub(super) fn perform_allowed_item(&mut self, item_id: &str, purpose: ItemPurpose) {
        let Some(item) = self.state.items.get(item_id) else {
            return;
        };
        match purpose {
            ItemPurpose::Edit=>self.open_screen(Screen::Properties{item_id:item_id.into(),inspect:false}),
            ItemPurpose::Inspect=>self.open_screen(Screen::Properties{item_id:item_id.into(),inspect:true}),
            ItemPurpose::Manage=>self.open_screen(Screen::ItemActions{item_id:item_id.into()}),
            ItemPurpose::Pickup=>{
                let packet=if browser::held(&self.state,item){
                    json!({"type":"item_drop","itemId":item_id})
                }else{json!({"type":"item_pickup","itemId":item_id})};
                if self.send(packet){self.close_screen();}
            }
            ItemPurpose::Use|ItemPurpose::SecondaryUse=>{
                if self.send(json!({"type":if purpose==ItemPurpose::Use{"item_use"}else{"item_secondary_use"},"itemId":item_id})){self.close_screen();}
            }
        }
    }

    fn update_floor_title(&self) {
        if let Screen::ElevatorFloors { item_id } = &self.screen
            && let Some((title, _)) = browser::elevator_floors(&self.state, item_id)
            && self.menu_label.get_label() != title
        {
            self.menu_label.set_label(&title);
        }
    }

    pub(super) fn choose_floor(&mut self) {
        if let Some(id) = browser::occupied_elevator(&self.state).map(str::to_owned) {
            self.open_screen(Screen::ElevatorFloors { item_id: id });
        }
    }

    pub(super) fn next_request_id(&mut self, kind: &str) -> String {
        self.request_sequence = self.request_sequence.wrapping_add(1);
        format!("native-{kind}-{}", self.request_sequence)
    }

    pub(super) fn queue_property(&mut self, item_id: &str, key: &str, value: Value) {
        let version = self
            .state
            .items
            .get(item_id)
            .and_then(|item| item["version"].as_u64());
        self.queue_property_at_version(item_id, key, value, version);
    }

    pub(super) fn queue_property_at_version(
        &mut self,
        item_id: &str,
        key: &str,
        value: Value,
        version: Option<u64>,
    ) {
        self.queue_field_operation(
            item_id,
            key,
            "set",
            value,
            version,
            crate::sound::UiCue::Confirm,
        );
    }

    fn queue_field_operation(
        &mut self,
        item_id: &str,
        key: &str,
        operation: &str,
        value: Value,
        version: Option<u64>,
        feedback: crate::sound::UiCue,
    ) {
        let request_id = self.next_request_id("property");
        let managed = self
            .state
            .items
            .get(item_id)
            .is_some_and(super::item_fields::managed);
        let packet = if managed {
            super::item_fields::packet(item_id, &request_id, key, operation, &value, version)
        } else if key == "title" {
            json!({"type":"item_update","itemId":item_id,"requestId":request_id,"title":value})
        } else {
            json!({"type":"item_update","itemId":item_id,"requestId":request_id,"params":{key:value}})
        };
        if self.send(packet) {
            self.property_requests.insert(
                self.request_sequence,
                PropertyRequest {
                    item_id: item_id.into(),
                    key: key.into(),
                    value,
                    request_id,
                    feedback,
                    draft_text: self
                        .property_drafts
                        .get(&(item_id.into(), key.into()))
                        .map(|draft| draft.text.clone()),
                    expected_version: version,
                },
            );
        }
    }

    pub(super) fn step_item_field(
        &mut self,
        item_id: &str,
        key: &str,
        keypress: browser::PropertyKey,
        feedback: crate::sound::UiCue,
    ) {
        let Some(item) = self.state.items.get(item_id) else {
            return;
        };
        let Some(definition) = browser::item_type(&self.state, item) else {
            return;
        };
        let metadata = &definition["propertyMetadata"][key];
        if super::item_fields::managed(item) {
            if !matches!(metadata["valueType"].as_str(), Some("number" | "boolean"))
                && !metadata["options"]
                    .as_array()
                    .is_some_and(|options| !options.is_empty())
            {
                return;
            }
            self.property_drafts.remove(&(item_id.into(), key.into()));
            self.queue_field_operation(
                item_id,
                key,
                keypress.operation(),
                Value::Null,
                None,
                feedback,
            );
            return;
        }
        // Older grids do not provide semantic fields; keep their existing adapter.
        let current = self
            .property_requests
            .values()
            .rev()
            .find(|request| request.item_id == item_id && request.key == key)
            .map(|request| request.value.clone())
            .unwrap_or_else(|| browser::property_value(item, key));
        if let Some(adjustment) = browser::adjust(&current, metadata, keypress) {
            if adjustment.hit_boundary {
                self.ui_cue(crate::sound::UiCue::Cancel);
                return;
            }
            self.property_drafts.remove(&(item_id.into(), key.into()));
            self.queue_field_operation(item_id, key, "set", adjustment.value, None, feedback);
        }
    }

    fn adjust_property(&mut self, keypress: browser::PropertyKey) {
        let Screen::Properties {
            item_id,
            inspect: false,
        } = &self.screen
        else {
            return;
        };
        let Some(key) = self.menu.selected() else {
            return;
        };
        let item_id = item_id.clone();
        self.step_item_field(&item_id, &key, keypress, crate::sound::UiCue::Blip);
    }

    fn edit_property(&mut self, item_id: &str, key: &str) {
        let Some(item) = self.state.items.get(item_id) else {
            return;
        };
        let Some(definition) = browser::item_type(&self.state, item) else {
            return;
        };
        let metadata = &definition["propertyMetadata"][key];
        let current = browser::property_value(item, key);
        if let Some(options) = metadata["options"]
            .as_array()
            .filter(|options| !options.is_empty())
        {
            self.open_screen(Screen::PropertyOptions {
                expected_version: item["version"].as_u64(),
                item_id: item_id.into(),
                key: key.into(),
                options: options.clone(),
            });
            return;
        }
        if metadata["valueType"] == "boolean" {
            self.step_item_field(
                item_id,
                key,
                browser::PropertyKey::Right,
                crate::sound::UiCue::Confirm,
            );
            return;
        }
        let label = browser::property_label(key, metadata);
        let maximum = metadata["maxLength"]
            .as_u64()
            .and_then(|maximum| usize::try_from(maximum).ok())
            .unwrap_or_default();
        let draft = self.property_drafts.get(&(item_id.into(), key.into()));
        let expected_version = draft
            .and_then(|draft| draft.version)
            .or_else(|| item["version"].as_u64());
        let initial = draft.map(|draft| draft.text.clone()).unwrap_or_else(|| {
            if current.is_null() {
                String::new()
            } else {
                browser::value_label(&current)
            }
        });
        let title = draft.map_or_else(
            || label.clone(),
            |draft| {
                let current_text = if current.is_null() {
                    String::new()
                } else {
                    browser::value_label(&current)
                };
                format!(
                    "{label}. Current value: {current_text}. Draft value: {}.",
                    draft.text
                )
            },
        );
        self.request_dialog(dialogs::Request::Text {
            title,
            label,
            initial,
            maximum,
            controls: chatgrid::property_controls::NumericEntry::from_field(
                metadata,
                current.clone(),
            ),
            action: dialogs::TextAction::Property {
                expected_version,
                item_id: item_id.into(),
                key: key.into(),
                numeric: metadata["valueType"] == "number",
            },
        });
    }

    pub(super) fn present_navigation(&mut self, packet: &Value) {
        let kind = browser::text(packet, "type");
        if matches!(kind, "auth_permissions" | "command_access")
            && self.screen == Screen::AddItems
            && let Some(reason) = self.state.command_denial("addItem").map(str::to_owned)
        {
            self.close_screen();
            self.say(&reason, true);
            self.ui_cue(crate::sound::UiCue::Cancel);
        }
        if kind == "auth_permissions" {
            if let Some(category) = self.screen.builder_category()
                && !self.state.builder_category_available(category)
            {
                match category {
                    "platform" => self.builder = Default::default(),
                    "region" => self.region_builder = Default::default(),
                    "travelator" => self.travelator_builder = Default::default(),
                    "checkpoints" => self.checkpoint_request = None,
                    _ => self.cancel_entity_navigation(&Screen::Grid),
                }
                self.close_screen();
                self.say("World Builder access changed.", true);
            }
            match self.screen.clone() {
                Screen::UserActions { .. } => self.refresh_screen(),
                Screen::Properties {
                    item_id,
                    inspect: false,
                }
                | Screen::PropertyOptions { item_id, .. } => {
                    self.request_item_actions(
                        Some(&item_id.clone()),
                        false,
                        super::item_actions::Intent::RefreshEditor(item_id),
                    );
                }
                _ => {}
            }
        }
        if kind == "item_actions_result" {
            self.item_actions_result(packet);
            return;
        }
        if kind == "item_action_result" {
            let request_id = browser::text(packet, "requestId");
            let sequence = self
                .property_requests
                .iter()
                .find(|(_, request)| request.request_id == request_id)
                .map(|(sequence, _)| *sequence);
            if let Some(sequence) = sequence {
                let request = self.property_requests.remove(&sequence).unwrap();
                if packet["ok"] == true {
                    let key = (request.item_id.clone(), request.key.clone());
                    if request.draft_text.as_ref().is_some_and(|draft| {
                        self.property_drafts
                            .get(&key)
                            .is_some_and(|saved| &saved.text == draft)
                    }) {
                        self.property_drafts.remove(&key);
                    }
                    self.say(&super::item_fields::feedback(packet, &request.value), true);
                    self.ui_cue(request.feedback);
                } else if let Some(message) = packet["message"].as_str() {
                    let current = self.state.items.get(&request.item_id);
                    let current_version = current.and_then(|item| item["version"].as_u64());
                    let draft_key = (request.item_id.clone(), request.key.clone());
                    self.say(message, true);
                    if let (Some(text), Some(draft)) = (
                        request.draft_text.as_deref(),
                        self.property_drafts.get_mut(&draft_key),
                    ) && super::item_fields::rebase_draft(
                        draft,
                        text,
                        request.expected_version,
                        current_version,
                    ) && matches!(&self.screen, Screen::Properties { item_id, inspect: false } if item_id == &request.item_id)
                        && self.menu.selected().is_some_and(|key| key == request.key)
                        && !self.dialog_active
                    {
                        // The reopened dialog presents the confirmed value alongside the retained draft.
                        self.edit_property(&request.item_id, &request.key);
                    }
                    self.ui_cue(crate::sound::UiCue::Cancel);
                }
            }
        }
        if matches!(kind, "item_transfer_targets" | "item_hand_targets") {
            let item_id = browser::text(packet, "itemId");
            if matches!(&self.screen,Screen::ItemActions{item_id:selected} if selected==item_id) {
                self.open_screen(Screen::Targets {
                    item_id: item_id.into(),
                    action: if kind == "item_transfer_targets" {
                        "transfer"
                    } else {
                        "hand"
                    }
                    .into(),
                    users: packet["targets"].as_array().cloned().unwrap_or_default(),
                });
            }
        }
        if matches!(kind, "item_interaction_result" | "item_session_closed") {
            self.present_interaction(packet);
        }
        self.reconcile_interaction();
        self.refresh_screen();
    }
}

pub(super) fn is_walking_key(code: i32) -> bool {
    matches!(
        code,
        WXK_UP | WXK_DOWN | WXK_LEFT | WXK_RIGHT | 87 | 65 | 83 | 68
    )
}

fn walking_delta(keys: &BTreeSet<i32>) -> (i32, i32) {
    let north = keys.contains(&WXK_UP) || keys.contains(&87);
    let south = keys.contains(&WXK_DOWN) || keys.contains(&83);
    let east = keys.contains(&WXK_RIGHT) || keys.contains(&68);
    let west = keys.contains(&WXK_LEFT) || keys.contains(&65);
    (
        i32::from(east) - i32::from(west),
        i32::from(north) - i32::from(south),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(serde::Deserialize)]
    struct MovementCase {
        keys: Vec<String>,
        dx: i32,
        dy: i32,
    }

    #[test]
    fn walking_keys_match_shared_movement_contract() {
        let cases: Vec<MovementCase> = serde_json::from_str(include_str!(
            "../../../client/src/input/movement.fixture.json"
        ))
        .unwrap();
        for case in cases {
            let keys = case
                .keys
                .iter()
                .map(|key| match key.as_str() {
                    "ArrowUp" => WXK_UP,
                    "ArrowDown" => WXK_DOWN,
                    "ArrowLeft" => WXK_LEFT,
                    "ArrowRight" => WXK_RIGHT,
                    "KeyW" => 87,
                    "KeyA" => 65,
                    "KeyS" => 83,
                    "KeyD" => 68,
                    _ => panic!("unknown fixture key: {key}"),
                })
                .collect();
            assert_eq!(walking_delta(&keys), (case.dx, case.dy));
        }
    }
}
