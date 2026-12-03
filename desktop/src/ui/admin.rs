//! Administration uses the current account's server-authored menu and real account records.
use super::{
    App,
    browser::{Row, Screen, row, text},
    dialogs::{Request, TextAction},
};
use chatgrid::session::SessionState;
use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Page {
    Home,
    Users {
        action: String,
        users: Vec<Value>,
    },
    Roles {
        user_id: Option<String>,
        catalog: Value,
    },
    Permissions {
        role: String,
        catalog: Value,
    },
    Replacement {
        role: String,
        catalog: Value,
    },
    ConfirmAccount {
        user_id: String,
        confirmation: Value,
    },
}

enum Operation {
    Users(String),
    Roles {
        user_id: Option<String>,
        edit: Option<(String, String)>,
    },
    Mutation {
        key: &'static str,
        next: Option<Box<Operation>>,
    },
}

impl Operation {
    fn required_action(&self) -> &str {
        match self {
            Self::Users(action) => action,
            Self::Roles {
                user_id: Some(_), ..
            } => "change_user_role",
            Self::Roles { .. } => "manage_roles",
            Self::Mutation { key, .. } => match *key {
                "user_set_role" => "change_user_role",
                "user_ban" => "ban_user",
                "user_unban" => "unban_user",
                "user_delete" => "delete_account",
                _ => "manage_roles",
            },
        }
    }
}

pub(super) struct Pending {
    request_id: String,
    expected: Operation,
    abandoned: bool,
}

fn records(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

fn role_id(catalog: &Value, name: &str) -> Option<i64> {
    records(&catalog["roles"]).find(|role| role["name"] == name)?["id"].as_i64()
}

fn delete_role_unavailable_message(role: &Value) -> Option<&str> {
    let message = text(&role["deleteAction"], "unavailableMessage");
    (!message.is_empty()).then_some(message)
}

impl Page {
    pub(super) fn title(&self) -> &str {
        match self {
            Self::Home | Self::Users { .. } => "Users",
            Self::Roles { .. } => "Roles",
            Self::Permissions { role, .. } => role,
            Self::Replacement { catalog, .. } => {
                text(&catalog["roleActions"]["replacement"], "label")
            }
            Self::ConfirmAccount { confirmation, .. } => text(confirmation, "title"),
        }
    }

    fn action(&self) -> &str {
        match self {
            Self::Home => "",
            Self::Users { action, .. } => action,
            Self::ConfirmAccount { .. } => "delete_account",
            Self::Roles {
                user_id: Some(_), ..
            } => "change_user_role",
            _ => "manage_roles",
        }
    }

    pub(super) fn rows(&self, state: &SessionState) -> Vec<Row> {
        if !state.authenticated
            || (!matches!(self, Self::Home)
                && !state.admin_actions.iter().any(|r| r["id"] == self.action()))
        {
            return Vec::new();
        }
        match self {
            Self::Home => state
                .admin_actions
                .iter()
                .map(|r| row(text(r, "id"), text(r, "label"), text(r, "tooltip")))
                .collect(),
            Self::Users { users, .. } => users
                .iter()
                .map(|u| row(text(u, "id"), text(u, "label"), ""))
                .collect(),
            Self::Roles { user_id, catalog } => {
                let mut rows: Vec<_> = records(&catalog["roles"])
                    .map(|r| {
                        let name = text(r, "name");
                        row(
                            &format!("role/{name}"),
                            if user_id.is_some() {
                                name.to_owned()
                            } else {
                                format!("{name}, {}", r["userCount"])
                            },
                            "",
                        )
                    })
                    .collect();
                // Role rows and action rows use distinct identifiers.
                if user_id.is_none() {
                    rows.push(row(
                        "add",
                        text(&catalog["roleActions"]["add"], "label"),
                        text(&catalog["roleActions"]["add"], "tooltip"),
                    ));
                }
                rows
            }
            Self::Permissions { role, catalog } => {
                let Some(r) = records(&catalog["roles"]).find(|r| r["name"] == *role) else {
                    return Vec::new();
                };
                let mut rows: Vec<_> = records(&catalog["permissionKeys"])
                    .filter_map(Value::as_str)
                    .map(|key| {
                        let enabled = records(&r["permissions"]).any(|p| p == key);
                        row(
                            key,
                            format!("{key}: {}", if enabled { "on" } else { "off" }),
                            text(&catalog["permissionTooltips"], key),
                        )
                    })
                    .collect();
                let delete = &r["deleteAction"];
                rows.push(row(
                    "delete-role",
                    text(delete, "label"),
                    text(delete, "tooltip"),
                ));
                rows
            }
            Self::Replacement { role, catalog } => records(&catalog["roles"])
                .find(|r| r["name"] == *role)
                .into_iter()
                .flat_map(|r| records(&r["replacementRoles"]))
                .filter_map(Value::as_str)
                .map(|name| {
                    row(
                        name,
                        name,
                        text(&catalog["roleActions"]["replacement"], "tooltip"),
                    )
                })
                .collect(),
            Self::ConfirmAccount { confirmation, .. } => records(&confirmation["choices"])
                .map(|choice| {
                    row(
                        text(choice, "id"),
                        text(choice, "label"),
                        text(choice, "tooltip"),
                    )
                })
                .collect(),
        }
    }
}

impl App {
    pub(super) fn open_admin(&mut self) {
        self.abandon_admin();
        if self.state.admin_actions.is_empty() {
            self.say("No user or admin actions available.", true);
        } else {
            self.open_screen(Screen::Admin(Page::Home));
        }
    }

    pub(super) fn abandon_admin(&mut self) {
        if let Some(pending) = &mut self.admin_request {
            pending.abandoned = true;
        }
    }

    fn admin_operation(&mut self, mut packet: Value, expected: Operation) {
        if self.admin_request.is_some() {
            self.say("Waiting for server response.", true);
        } else {
            let request_id = self.next_request_id("admin");
            packet["requestId"] = json!(request_id);
            if !self.send(packet) {
                return;
            }
            self.admin_request = Some(Pending {
                request_id,
                expected,
                abandoned: false,
            });
        }
    }

    fn admin_lists(&mut self, operation: Operation) {
        let packet = match &operation {
            Operation::Users(action) => match action.as_str() {
                "list_users" => json!({"type":"admin_users_list"}),
                "change_user_role" => json!({"type":"admin_users_list","action":"set_role"}),
                "ban_user" => json!({"type":"admin_users_list","action":"ban"}),
                "unban_user" => json!({"type":"admin_users_list","action":"unban"}),
                "delete_account" => json!({"type":"admin_users_list","action":"delete_account"}),
                _ => return,
            },
            Operation::Roles { user_id, .. } => {
                json!({"type":"admin_roles_list","userId":user_id})
            }
            _ => return,
        };
        self.admin_operation(packet, operation);
    }

    fn admin_mutate(&mut self, packet: Value, key: &'static str, next: Option<Operation>) {
        self.admin_operation(
            packet,
            Operation::Mutation {
                key,
                next: next.map(Box::new),
            },
        );
    }

    pub(super) fn admin_activate(&mut self, page: Page, id: &str) {
        if self.admin_request.is_some() || !page.rows(&self.state).iter().any(|r| r.id == id) {
            return;
        }
        match page {
            Page::Home => {
                let request = if id == "manage_roles" {
                    Operation::Roles {
                        user_id: None,
                        edit: None,
                    }
                } else {
                    Operation::Users(id.to_owned())
                };
                self.admin_lists(request);
            }
            Page::Users { action, users } => match action.as_str() {
                "change_user_role" => self.admin_lists(Operation::Roles {
                    user_id: Some(id.to_owned()),
                    edit: None,
                }),
                "ban_user" | "unban_user" => {
                    let operation = if action == "ban_user" {
                        "user_ban"
                    } else {
                        "user_unban"
                    };
                    let packet = json!({ "type": format!("admin_{operation}"), "userId": id });
                    self.admin_mutate(packet, operation, Some(Operation::Users(action)));
                }
                "delete_account" => {
                    if let Some(confirmation) = users
                        .iter()
                        .find(|u| u["id"] == id)
                        .map(|u| &u["deleteConfirmation"])
                        .filter(|c| c["choices"].as_array().is_some_and(|rows| !rows.is_empty()))
                    {
                        self.open_screen(Screen::Admin(Page::ConfirmAccount {
                            user_id: id.to_owned(),
                            confirmation: confirmation.clone(),
                        }));
                    }
                }
                _ => {
                    if let Some(selected) = self.menu_rows.iter().find(|row| row.id == id) {
                        self.say(&selected.label, true);
                    }
                }
            },
            Page::ConfirmAccount { user_id, .. } => {
                let next = Operation::Users("delete_account".into());
                if id == "yes" {
                    self.admin_mutate(
                        json!({"type": "admin_user_delete", "userId": user_id}),
                        "user_delete",
                        Some(next),
                    );
                } else {
                    self.admin_lists(next);
                }
            }
            Page::Roles {
                user_id: Some(user_id),
                catalog,
            } => {
                let Some(role) = id.strip_prefix("role/") else {
                    return;
                };
                self.admin_mutate(
                    json!({"type": "admin_user_set_role", "userId": user_id, "roleId": role_id(&catalog,role)}),
                    "user_set_role",
                    Some(Operation::Users("change_user_role".into())),
                );
            }
            Page::Roles {
                user_id: None,
                catalog,
            } => {
                if let Some(role) = id.strip_prefix("role/") {
                    self.open_screen(Screen::Admin(Page::Permissions {
                        role: role.to_owned(),
                        catalog,
                    }));
                } else if id == "add" {
                    self.request_dialog(Request::Text {
                        title: text(&catalog["roleActions"]["add"], "label").into(),
                        label: text(&catalog["roleActions"]["add"], "fieldLabel").into(),
                        initial: String::new(),
                        maximum: catalog["roleActions"]["add"]["maxLength"]
                            .as_u64()
                            .unwrap_or(0) as usize,
                        controls: None,
                        action: TextAction::NewAdminRole,
                    });
                }
            }
            Page::Permissions { role, catalog } => {
                if id == "delete-role" {
                    let Some(record) = records(&catalog["roles"]).find(|r| r["name"] == role)
                    else {
                        return;
                    };
                    if let Some(unavailable) = delete_role_unavailable_message(record) {
                        self.ui_cue(crate::sound::UiCue::Cancel);
                        self.say(unavailable, true);
                        return;
                    }
                    self.open_screen(Screen::Admin(Page::Replacement { role, catalog }));
                    return;
                }
                let Some(record) = records(&catalog["roles"]).find(|r| r["name"] == role) else {
                    return;
                };
                if let Some(reason) = record["permissionEditDenial"].as_str() {
                    self.say(reason, true);
                    self.ui_cue(crate::sound::UiCue::Cancel);
                    return;
                }
                let expected = records(&record["permissions"]).any(|permission| permission == id);
                self.admin_mutate(
                    json!({"type": "admin_role_update_permissions", "roleId": role_id(&catalog,&role), "permission": id, "expectedEnabled": expected}),
                    "role_update_permissions",
                    Some(Operation::Roles { user_id: None, edit: Some((role, id.to_owned())) }),
                );
            }
            Page::Replacement { role, catalog } => self.admin_mutate(
                json!({"type": "admin_role_delete", "roleId": role_id(&catalog,&role), "replacementRoleId": role_id(&catalog,id)}),
                "role_delete",
                Some(Operation::Roles {
                    user_id: None,
                    edit: None,
                }),
            ),
        }
    }

    pub(super) fn admin_back(&mut self, page: Page) {
        self.abandon_admin();
        match page {
            Page::Home => self.close_screen(),
            Page::Replacement { role, catalog } => {
                self.open_screen(Screen::Admin(Page::Permissions { role, catalog }));
            }
            Page::ConfirmAccount { .. } => {
                self.admin_lists(Operation::Users("delete_account".into()))
            }
            Page::Roles {
                user_id: Some(_), ..
            } => self.admin_lists(Operation::Users("change_user_role".into())),
            Page::Permissions { catalog, .. } => self.open_screen(Screen::Admin(Page::Roles {
                user_id: None,
                catalog,
            })),
            _ => self.open_admin(),
        }
    }

    pub(super) fn create_admin_role(&mut self, name: String) {
        if matches!(
            self.screen,
            Screen::Admin(Page::Roles { user_id: None, .. })
        ) && self
            .state
            .admin_actions
            .iter()
            .any(|action| action["id"] == "manage_roles")
        {
            self.admin_mutate(
                json!({"type":"admin_role_create","name":name}),
                "role_create",
                Some(Operation::Roles {
                    user_id: None,
                    edit: None,
                }),
            );
        }
    }

    pub(super) fn admin_packet(&mut self, packet: &Value) {
        let kind = text(packet, "type");
        if matches!(kind, "auth_permissions" | "auth_required") {
            if self.admin_request.as_ref().is_some_and(|request| {
                !self
                    .state
                    .admin_actions
                    .iter()
                    .any(|action| action["id"] == request.expected.required_action())
            }) {
                self.abandon_admin();
            }
            if let Screen::Admin(page) = &self.screen
                && page.rows(&self.state).is_empty()
            {
                self.close_screen()
            }
            return;
        }
        if !matches!(
            kind,
            "admin_users_list" | "admin_roles_list" | "admin_action_result"
        ) {
            return;
        }
        if self
            .admin_request
            .as_ref()
            .is_none_or(|request| packet["requestId"] != request.request_id)
        {
            return;
        }
        let Some(pending) = self.admin_request.take() else {
            return;
        };
        if pending.abandoned || !matches!(self.screen, Screen::Admin(_)) {
            return;
        }
        if kind == "admin_action_result" && packet["ok"] != true {
            self.say(text(packet, "message"), true);
            if packet["permissionValue"].is_object()
                && let Operation::Mutation {
                    next: Some(next), ..
                } = pending.expected
            {
                self.admin_lists(*next);
            }
            return;
        }
        match pending.expected {
            Operation::Users(action) if kind == "admin_users_list" => {
                let users: Vec<_> = records(&packet["users"]).cloned().collect();
                if users.is_empty() {
                    self.open_admin();
                    self.say("No users available.", true);
                } else {
                    self.open_screen(Screen::Admin(Page::Users { action, users }));
                }
            }
            Operation::Roles { user_id, edit } if kind == "admin_roles_list" => {
                let catalog = packet.clone();
                if let Some((role, key)) = edit {
                    let enabled = records(&catalog["roles"])
                        .find(|r| r["name"] == role)
                        .is_some_and(|r| records(&r["permissions"]).any(|p| p == &key));
                    self.screen = Screen::Admin(Page::Permissions { role, catalog });
                    self.refresh_screen();
                    if self.menu.selected().as_deref() == Some(key.as_str()) {
                        self.say(if enabled { "on" } else { "off" }, true);
                    }
                } else {
                    self.open_screen(Screen::Admin(Page::Roles { user_id, catalog }));
                }
            }
            Operation::Mutation { key, next }
                if kind == "admin_action_result" && packet["action"] == key =>
            {
                if key != "role_update_permissions" {
                    self.say(text(packet, "message"), true);
                }
                if let Some(next) = next {
                    self.admin_lists(*next);
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Page, SessionState, delete_role_unavailable_message};
    use serde_json::json;

    #[test]
    fn role_picker_uses_the_catalog_for_add_and_replacement_help() {
        let catalog = json!({
            "roles": [{"name":"guest","replacementRoles":["member"]}, {"name":"member"}, {"name":"hidden"}],
            "roleActions": {
                "add": {"label":"New role", "tooltip":"Create one."},
                "replacement": {"label":"Choose successor", "tooltip":"Move users here."}
            }
        });
        let state = SessionState {
            authenticated: true,
            admin_actions: vec![json!({"id":"manage_roles"})],
            ..Default::default()
        };
        let list = Page::Roles {
            user_id: None,
            catalog: catalog.clone(),
        }
        .rows(&state);
        let add = list.last().unwrap();
        assert_eq!(
            (add.label.as_str(), add.tooltip.as_str()),
            ("New role", "Create one.")
        );
        let picker = Page::Replacement {
            role: "guest".into(),
            catalog,
        };
        assert_eq!(picker.title(), "Choose successor");
        let choices = picker.rows(&state);
        assert_eq!(choices.len(), 1);
        assert_eq!(
            (choices[0].id.as_str(), choices[0].tooltip.as_str()),
            ("member", "Move users here.")
        );
    }

    #[test]
    fn role_delete_rows_use_server_label_tooltip_and_availability() {
        let catalog = json!({
            "roles": [{
                "name": "custom-locked",
                "permissions": [],
                "deleteAction": {
                    "label": "Delete role custom-locked",
                    "tooltip": "Server provided role deletion help.",
                    "unavailableMessage": "Server provided deletion denial."
                }
            }],
            "permissionKeys": []
        });
        let page = Page::Permissions {
            role: "custom-locked".into(),
            catalog: catalog.clone(),
        };
        let state = SessionState {
            authenticated: true,
            admin_actions: vec![json!({"id":"manage_roles"})],
            ..Default::default()
        };

        let rows = page.rows(&state);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "delete-role");
        assert_eq!(rows[0].label, "Delete role custom-locked");
        assert_eq!(rows[0].tooltip, "Server provided role deletion help.");
        assert_eq!(
            delete_role_unavailable_message(&catalog["roles"][0]),
            Some("Server provided deletion denial.")
        );
    }
}
