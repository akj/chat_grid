//! Native menus present the grid's command definitions and current offers.
use super::{
    ABOUT, App, CHANGELOG, COMMANDS, CONNECT, DISCONNECT, GRID_COMMANDS, QUIT, SETTINGS, Screen,
    UPDATES,
};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use wxdragon::menus::{Menu, MenuBar};

const FIRST_COMMAND: i32 = 7000;

pub(super) struct Pending {
    id: String,
    generation: u64,
    action: Option<String>,
}

pub(super) struct Menus {
    definitions: Vec<Value>,
    available: BTreeSet<String>,
    pending: Option<Pending>,
}

impl Default for Menus {
    fn default() -> Self {
        Self {
            // Offline playback settings need the shared presentation definition
            // before a grid supplies its own catalog.
            definitions: serde_json::from_str(include_str!(
                "../../../server/app/main_commands.json"
            ))
            .expect("shared command definitions"),
            available: BTreeSet::new(),
            pending: None,
        }
    }
}

fn visible(definitions: &[Value]) -> Vec<&Value> {
    definitions
        .iter()
        .filter(|row| {
            row["id"].as_str().is_some_and(super::commands::supported)
                && row["id"] != "chooseElevatorFloor"
                && !matches!(row["section"].as_str(), Some("System" | "Help"))
        })
        .collect()
}

fn checked(app: &App, command: &str) -> Option<bool> {
    Some(match command {
        "toggleHrtf" => app.preferences.hrtf,
        "toggleOutputMode" => app.preferences.mono,
        "toggleVoiceLayer" => app.preferences.voice_enabled,
        "toggleItemLayer" => app.preferences.item_enabled,
        "toggleMediaLayer" => app.preferences.media_enabled,
        "toggleWorldLayer" => app.preferences.world_enabled,
        "toggleLoopback" => app.monitor.is_some(),
        _ => return None,
    })
}

fn checkable(command: &str) -> bool {
    matches!(
        command,
        "toggleHrtf"
            | "toggleOutputMode"
            | "toggleVoiceLayer"
            | "toggleItemLayer"
            | "toggleMediaLayer"
            | "toggleWorldLayer"
            | "toggleLoopback"
    )
}

fn local_playback(command: &str) -> bool {
    matches!(
        command,
        "toggleHrtf"
            | "toggleOutputMode"
            | "toggleVoiceLayer"
            | "toggleItemLayer"
            | "toggleMediaLayer"
            | "toggleWorldLayer"
            | "masterVolumeUp"
            | "masterVolumeDown"
            | "openEffectSelect"
            | "effectValueUp"
            | "effectValueDown"
    )
}

pub(super) fn bar(menus: &Menus) -> MenuBar {
    let grid = Menu::builder()
        .append_item(
            CONNECT,
            "&Connect...",
            "Connect or sign in to a ChatGrid server",
        )
        .append_item(DISCONNECT, "&Disconnect", "Leave this grid")
        .append_separator()
        .append_item(SETTINGS, "&Settings...\tCtrl+,", "Open settings")
        .append_item(
            GRID_COMMANDS,
            "Grid &commands...",
            "Browse available commands",
        )
        .append_item(QUIT, "E&xit", "Close ChatGrid")
        .build();
    let mut bar = MenuBar::builder().append(grid, "&Grid");
    let definitions = visible(&menus.definitions);
    let mut sections = Vec::<String>::new();
    for row in &definitions {
        if let Some(section) = row["section"].as_str()
            && !sections.iter().any(|existing| existing == section)
        {
            sections.push(section.into());
        }
    }
    for section in sections {
        let mut category = Menu::builder();
        for (index, row) in definitions
            .iter()
            .enumerate()
            .filter(|(_, row)| row["section"] == section)
        {
            let command = row["id"].as_str().unwrap_or_default();
            let label = row["label"].as_str().unwrap_or(command).replace('&', "&&");
            let help = row["tooltip"].as_str().unwrap_or_default();
            let id = FIRST_COMMAND + index as i32;
            category = if checkable(command) {
                category.append_check_item(id, &label, help)
            } else {
                category.append_item(id, &label, help)
            };
        }
        bar = bar.append(category.build(), &section.replace('&', "&&"));
    }
    bar.append(
        Menu::builder()
            .append_item(ABOUT, "&About", "About ChatGrid")
            .append_item(COMMANDS, "&Commands", "Read keyboard commands")
            .append_item(UPDATES, "Check for &updates", "Check for Windows updates")
            .append_item(CHANGELOG, "&Changelog", "Read recent changes")
            .build(),
        "&Help",
    )
    .build()
}

impl App {
    pub(super) fn sync_native_menus(&mut self) {
        if let Some(definitions) = self.state.welcome.as_ref().and_then(|welcome| {
            welcome["uiDefinitions"]["commandMetadata"]["mainModeActions"].as_array()
        }) && self.native_menus.definitions != *definitions
        {
            self.native_menus.definitions.clone_from(definitions);
            self.native_menus.available.clear();
            self.frame.set_menu_bar(bar(&self.native_menus));
        }
        let Some(menu) = self.frame.get_menu_bar() else {
            return;
        };
        let on_grid = self.screen == Screen::Grid && !self.dialog_active;
        let allow_commands = self.piano.is_none() && !self.dialog_active;
        for (index, row) in visible(&self.native_menus.definitions).iter().enumerate() {
            let command = row["id"].as_str().unwrap_or_default();
            let contextual = row["whenAny"]
                .as_array()
                .is_some_and(|conditions| !conditions.is_empty());
            let granted = self.state.command_denial(command).is_none();
            let enabled = if !self.state.authenticated {
                local_playback(command) && granted
            } else {
                granted
                    && allow_commands
                    && (on_grid || !contextual || local_playback(command))
                    && (!contextual || self.native_menus.available.contains(command))
            };
            let id = FIRST_COMMAND + index as i32;
            menu.enable_item(id, enabled);
            if let Some(value) = checked(self, command) {
                menu.check_item(id, value);
            }
        }
        menu.enable_item(GRID_COMMANDS, self.state.authenticated && on_grid);
        menu.enable_item(DISCONNECT, self.session.is_some());
        if let Some(account) = menu.find_item(CONNECT) {
            account.set_label(if self.state.authenticated {
                "Log &out"
            } else if self.session.is_some() {
                "&Log in..."
            } else {
                "&Connect..."
            });
        }
    }

    pub(super) fn request_native_menu(&mut self, action: Option<String>) {
        if !self.state.authenticated {
            return;
        }
        if self
            .native_menus
            .pending
            .as_ref()
            .is_some_and(|request| request.generation != self.world_generation)
        {
            self.native_menus.pending = None;
        }
        if action.is_none() && self.native_menus.pending.is_some() {
            return;
        }
        let id = self.next_request_id("native-menu");
        self.native_menus.pending = Some(Pending {
            id: id.clone(),
            generation: self.world_generation,
            action,
        });
        if !self.send(json!({"type":"command_menu","requestId":id,"supportedIds":super::commands::catalog(),"localFacts":{"mainHelpAvailable":true,"chatMessageCount":!self.messages.is_empty()}})) {
            self.native_menus.pending = None;
        }
    }

    pub(super) fn native_menu_result(&mut self, packet: &Value) -> bool {
        if !self
            .native_menus
            .pending
            .as_ref()
            .is_some_and(|request| packet["requestId"] == request.id)
        {
            return false;
        }
        let request = self
            .native_menus
            .pending
            .take()
            .expect("matching native menu request");
        if request.generation != self.world_generation {
            return true;
        }
        let rows = packet["actions"].as_array().cloned().unwrap_or_default();
        self.native_menus.available = rows
            .iter()
            .filter_map(|row| row["id"].as_str().map(str::to_owned))
            .collect();
        self.sync_native_menus();
        if let Some(action) = request.action {
            let contextual = self
                .native_menus
                .definitions
                .iter()
                .find(|row| row["id"] == action)
                .and_then(|row| row["whenAny"].as_array())
                .is_some_and(|conditions| !conditions.is_empty());
            if self.native_menus.available.contains(&action)
                && (self.screen == Screen::Grid || !contextual || local_playback(&action))
                && self.piano.is_none()
                && !self.dialog_active
            {
                self.execute_grid_command(&action);
            } else {
                self.say(
                    self.state
                        .command_denial(&action)
                        .unwrap_or("This command is no longer available here."),
                    true,
                );
            }
        }
        true
    }

    pub(super) fn activate_native_command(&mut self, id: i32) -> bool {
        let Some(index) = id.checked_sub(FIRST_COMMAND).filter(|index| *index >= 0) else {
            return false;
        };
        let definitions = visible(&self.native_menus.definitions);
        let Some(command) = definitions
            .get(index as usize)
            .and_then(|row| row["id"].as_str())
            .map(str::to_owned)
        else {
            return false;
        };
        if !self.state.authenticated && local_playback(&command) {
            self.execute_grid_command(&command);
        } else if self.state.authenticated && !self.dialog_active && self.piano.is_none() {
            self.request_native_menu(Some(command));
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_definitions_control_native_labels_sections_and_order() {
        let definitions = vec![
            json!({"id":"chooseElevatorFloor","label":"Choose floor","section":"Elevator"}),
            json!({"id":"addItem","label":"Create object","section":"My items"}),
            json!({"id":"futureCommand","label":"Future","section":"Unsupported"}),
            json!({"id":"toggleHrtf","label":"Directional sound","section":"Listening"}),
        ];
        let rows = visible(&definitions);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["label"], "Create object");
        assert_eq!(rows[0]["section"], "My items");
        assert_eq!(rows[1]["label"], "Directional sound");
        assert!(checkable("toggleHrtf"));
        assert!(local_playback("toggleWorldLayer"));
        assert!(!local_playback("addItem"));
        assert!(!rows.iter().any(|row| row["id"] == "chooseElevatorFloor"));
    }
}
