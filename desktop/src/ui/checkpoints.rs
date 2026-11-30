//! Checkpoint browsing and revision-bound restore using the server's comparison.
use super::{
    App,
    browser::{Row, Screen, permitted, row, text},
    dialogs::{Request, TextAction},
};
use chatgrid::session::SessionState;
use chrono::{DateTime, Local};
use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Page {
    Home,
    List {
        page: u64,
        entries: Vec<Value>,
        more: bool,
    },
    Preview {
        list: Box<Page>,
        preview: Value,
    },
    Confirm {
        parent: Box<Page>,
    },
}

pub(super) struct Pending {
    id: String,
    action: &'static str,
    generation: u64,
}

fn dataset(key: &str) -> &str {
    match key {
        "structures" => "walls",
        "piano_songs" => "recorded songs",
        other => other,
    }
}

fn label(entry: &Value) -> String {
    let name = text(entry, "label");
    let mut parts = vec![
        if name.is_empty() {
            "Unnamed checkpoint"
        } else {
            name
        }
        .to_owned(),
    ];
    if let Some(time) = entry["createdAt"]
        .as_i64()
        .and_then(DateTime::from_timestamp_millis)
    {
        parts.push(
            time.with_timezone(&Local)
                .format("%b %e, %Y %H:%M:%S %:z")
                .to_string(),
        );
    }
    if let Some(counts) = entry["counts"].as_object() {
        parts.extend(
            counts
                .iter()
                .map(|(key, count)| format!("{count} {}", dataset(key))),
        );
    }
    parts.join(", ")
}

fn summary(preview: &Value) -> String {
    let mut sentences = vec![label(&preview["checkpoint"])];
    if let Some(changes) = preview["changes"]
        .as_object()
        .filter(|changes| !changes.is_empty())
    {
        sentences.extend(changes.iter().map(|(key, change)| {
            format!(
                "{}: {} added, {} removed, {} modified",
                dataset(key),
                change["added"],
                change["removed"],
                change["modified"]
            )
        }));
    } else {
        sentences.push("No changes".into());
    }
    if let Some(warnings) = preview["warnings"].as_array() {
        sentences.extend(warnings.iter().filter_map(Value::as_str).map(str::to_owned));
    }
    sentences.join(". ")
}

impl Page {
    pub(super) fn title(&self) -> &'static str {
        match self {
            Self::Home => "World checkpoints",
            Self::List { .. } => "Checkpoints",
            Self::Preview { .. } => "Checkpoint preview",
            Self::Confirm { .. } => "Confirm world restore",
        }
    }

    pub(super) fn rows(&self, state: &SessionState) -> Vec<Row> {
        let mut rows = Vec::new();
        match self {
            Self::Home => {
                if permitted(state, "world.checkpoint.capture") {
                    rows.push(row(
                        "save",
                        "Save checkpoint",
                        "Save the current world layout, items and recorded songs together.",
                    ));
                }
                if permitted(state, "world.checkpoint.view") {
                    rows.push(row(
                        "browse",
                        "Browse checkpoints",
                        "Browse saved checkpoints and preview their changes before restoring.",
                    ));
                }
            }
            Self::List {
                page,
                entries,
                more,
            } if permitted(state, "world.checkpoint.view") => {
                for entry in entries {
                    rows.push(row(
                        text(entry, "id"),
                        label(entry),
                        &format!(
                            "Saved by {}. Press Enter to preview changes.",
                            text(entry, "createdBy")
                        ),
                    ));
                }
                if *page > 0 {
                    rows.push(row(
                        "previous",
                        "Previous page",
                        "Show the previous 25 checkpoints.",
                    ));
                }
                if *more {
                    rows.push(row("next", "Next page", "Show the next 25 checkpoints."));
                }
                if rows.is_empty() {
                    rows.push(row(
                        "empty",
                        "No saved checkpoints.",
                        "Escape returns to World checkpoints.",
                    ));
                }
            }
            Self::Preview { preview, .. } if permitted(state, "world.checkpoint.view") => {
                rows.push(row("summary", "Preview changes", &summary(preview)));
                if permitted(state, "world.checkpoint.restore") {
                    rows.push(row(
                        "restore",
                        "Restore this checkpoint",
                        "Replace the world for everyone. A recovery checkpoint is saved first.",
                    ));
                }
            }
            Self::Confirm { .. }
                if permitted(state, "world.checkpoint.restore")
                    && permitted(state, "world.checkpoint.view") =>
            {
                rows.push(row("no", "No", "Keep the current world."));
                rows.push(row(
                    "yes",
                    "Yes, restore for everyone",
                    "Restore the reviewed checkpoint.",
                ));
            }
            _ => {}
        }
        rows
    }
}

impl App {
    pub(super) fn checkpoint_world_restored(&mut self) {
        if self
            .checkpoint_request
            .as_ref()
            .is_none_or(|request| request.action != "restore")
        {
            self.checkpoint_request = None;
        }
        if matches!(self.screen, Screen::Checkpoints(_)) {
            self.close_screen();
        }
    }

    fn checkpoint_request(&mut self, action: &'static str, mut packet: Value) {
        let id = self.next_request_id("checkpoint");
        packet["type"] = json!("checkpoint_action");
        packet["action"] = json!(action);
        packet["requestId"] = json!(id);
        if self.send(packet) {
            self.checkpoint_request = Some(Pending {
                id,
                action,
                generation: self.world_generation,
            });
        }
    }

    pub(super) fn capture_checkpoint(&mut self, name: String) {
        if matches!(self.screen, Screen::Checkpoints(Page::Home))
            && permitted(&self.state, "world.checkpoint.capture")
        {
            self.checkpoint_request("capture", json!({"label":name.trim()}));
        }
    }

    pub(super) fn checkpoint_select(&mut self, page: Page, id: &str) {
        if self
            .checkpoint_request
            .as_ref()
            .is_some_and(|p| p.generation == self.world_generation)
            || !page.rows(&self.state).iter().any(|row| row.id == id)
        {
            return;
        }
        match (page, id) {
            (Page::Home, "save") => self.request_dialog(Request::Text {
                title: "Save checkpoint".into(),
                label: "Checkpoint label".into(),
                initial: String::new(),
                maximum: 100,
                controls: None,
                action: TextAction::CheckpointLabel,
            }),
            (Page::Home, "browse") => self.checkpoint_request("list", json!({"page":0})),
            (Page::List { page, .. }, "previous") => {
                self.checkpoint_request("list", json!({"page":page.saturating_sub(1)}))
            }
            (Page::List { page, .. }, "next") => {
                self.checkpoint_request("list", json!({"page":page+1}))
            }
            (Page::List { .. }, "empty") => {}
            (Page::List { .. }, id) => {
                self.checkpoint_request("preview", json!({"checkpointId":id}))
            }
            (Page::Preview { preview, .. }, "summary") => self.say(&summary(&preview), true),
            (Page::Preview { list, preview }, "restore") => {
                let prompt = format!(
                    "Restore this checkpoint for everyone? {}",
                    summary(&preview)
                );
                self.open_screen(Screen::Checkpoints(Page::Confirm {
                    parent: Box::new(Page::Preview { list, preview }),
                }));
                self.say(&prompt, true);
            }
            (page @ Page::Confirm { .. }, "no") => self.checkpoint_back(page),
            (Page::Confirm { parent }, "yes") => {
                if let Page::Preview { preview, .. } = parent.as_ref() {
                    let packet = json!({"worldRevision":preview["worldRevision"],"checkpointId":preview["checkpoint"]["id"]});
                    self.open_screen(Screen::Checkpoints(*parent));
                    self.checkpoint_request("restore", packet);
                }
            }
            _ => {}
        }
    }

    pub(super) fn checkpoint_back(&mut self, page: Page) {
        self.checkpoint_request = None;
        let (screen, key) = match page {
            Page::Home => (Screen::Builder, "checkpoints".to_owned()),
            Page::List { .. } => (Screen::Checkpoints(Page::Home), "browse".to_owned()),
            Page::Preview { list, preview } => (
                Screen::Checkpoints(*list),
                text(&preview["checkpoint"], "id").to_owned(),
            ),
            Page::Confirm { parent } => (Screen::Checkpoints(*parent), "restore".to_owned()),
        };
        self.open_screen_at(screen, quiet_list::Select::Key(key));
    }

    pub(super) fn checkpoint_result(&mut self, packet: &Value) -> bool {
        if packet["type"] != "checkpoint_result" {
            return false;
        }
        let Some(request) = &self.checkpoint_request else {
            return true;
        };
        if packet["requestId"] != request.id || packet["action"] != request.action {
            return true;
        }
        let request = self.checkpoint_request.take().unwrap();
        if request.generation != self.world_generation {
            if request.action == "restore"
                && request.generation.wrapping_add(1) == self.world_generation
                && packet["ok"] == true
            {
                self.say(text(packet, "message"), true);
            }
            return true;
        }
        let Screen::Checkpoints(page) = self.screen.clone() else {
            return true;
        };
        if page.rows(&self.state).is_empty() {
            self.close_screen();
            return true;
        }
        if let Some(preview) = packet.get("preview").filter(|p| p.is_object()) {
            let list = match page {
                list @ Page::List { .. } => Box::new(list),
                Page::Preview { list, .. } => list,
                _ => return true,
            };
            self.open_screen(Screen::Checkpoints(Page::Preview {
                list,
                preview: preview.clone(),
            }));
            self.say(&summary(preview), true);
        } else if packet["ok"] == true && request.action == "list" {
            self.open_screen(Screen::Checkpoints(Page::List {
                page: packet["page"].as_u64().unwrap_or_default(),
                entries: packet["checkpoints"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default(),
                more: packet["hasNext"] == true,
            }));
        } else if request.action == "restore" && packet["ok"] == true {
            self.close_screen();
        }
        if request.action == "capture" || request.action == "restore" || packet["ok"] != true {
            self.say(text(packet, "message"), true);
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checkpoint_rows_follow_permissions_and_confirm_defaults_to_keep() {
        let mut state = SessionState::default();
        assert!(Page::Home.rows(&state).is_empty());
        state.permissions.push("world.checkpoint.view".into());
        let preview = Page::Preview {
            list: Box::new(Page::Home),
            preview: json!({"checkpoint":{"label":"Island"},"changes":{},"warnings":["Guests may move."]}),
        };
        let rows = preview.rows(&state);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "summary");
        assert!(rows[0].tooltip.contains("Guests may move."));
        let confirm = Page::Confirm {
            parent: Box::new(preview),
        };
        assert!(confirm.rows(&state).is_empty());
        state.permissions.push("world.checkpoint.restore".into());
        assert_eq!(confirm.rows(&state)[0].id, "no");
    }
}
