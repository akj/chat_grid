//! Checkpoint browsing and revision-bound restore using the server's comparison.
use super::{
    App,
    browser::{Row, Screen, row, text},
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

fn ui(state: &SessionState) -> &Value {
    state.welcome.as_ref().map_or(
        &Value::Null,
        |welcome| &welcome["uiDefinitions"]["checkpointUi"],
    )
}

fn projected_rows(state: &SessionState, page: &str) -> Vec<Row> {
    ui(state)["pages"][page]
        .as_array()
        .into_iter()
        .flatten()
        .map(|entry| {
            row(
                text(entry, "id"),
                text(entry, "label"),
                text(entry, "tooltip"),
            )
        })
        .collect()
}

fn offered(state: &SessionState, page: &str, id: &str) -> bool {
    projected_rows(state, page)
        .iter()
        .any(|entry| entry.id == id)
}

fn label(entry: &Value) -> String {
    let mut parts = vec![text(entry, "displayLabel").to_owned()];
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
    parts.join(", ")
}

fn summary(preview: &Value) -> String {
    text(preview, "summary").to_owned()
}

impl Page {
    fn key(&self) -> &'static str {
        match self {
            Self::Home => "home",
            Self::List { .. } => "list",
            Self::Preview { .. } => "preview",
            Self::Confirm { .. } => "confirm",
        }
    }
    pub(super) fn title<'a>(&self, state: &'a SessionState) -> &'a str {
        ui(state)["titles"][self.key()].as_str().unwrap_or_default()
    }
    pub(super) fn rows(&self, state: &SessionState) -> Vec<Row> {
        match self {
            Self::Home | Self::Confirm { .. } => projected_rows(state, self.key()),
            Self::List {
                page,
                entries,
                more,
            } if offered(state, "preview", "summary") => {
                let mut rows = entries
                    .iter()
                    .map(|entry| row(text(entry, "id"), label(entry), text(entry, "tooltip")))
                    .collect::<Vec<_>>();
                for entry in projected_rows(state, "list") {
                    if (entry.id == "previous" && *page > 0)
                        || (entry.id == "next" && *more)
                        || (entry.id == "empty" && rows.is_empty())
                    {
                        rows.push(entry);
                    }
                }
                rows
            }
            Self::Preview { preview, .. } => projected_rows(state, "preview")
                .into_iter()
                .map(|mut entry| {
                    if entry.id == "summary" {
                        entry.tooltip = summary(preview);
                    }
                    entry
                })
                .collect(),
            _ => Vec::new(),
        }
    }
}

impl App {
    pub(super) fn reconcile_checkpoint_access(&mut self) {
        if self
            .checkpoint_request
            .as_ref()
            .is_some_and(|request| match request.action {
                "capture" => !offered(&self.state, "home", "save"),
                "restore" => !offered(&self.state, "preview", "restore"),
                _ => !offered(&self.state, "preview", "summary"),
            })
        {
            self.checkpoint_request = None;
        }
    }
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
        let allowed = match action {
            "capture" => offered(&self.state, "home", "save"),
            "restore" => offered(&self.state, "preview", "restore"),
            _ => offered(&self.state, "preview", "summary"),
        };
        if !allowed {
            return;
        }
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
            && offered(&self.state, "home", "save")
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
            (Page::Home, "save") => {
                let field = &ui(&self.state)["labelField"];
                let Some(maximum) = field["maxLength"].as_u64() else {
                    return;
                };
                self.request_dialog(Request::Text {
                    title: projected_rows(&self.state, "home")
                        .into_iter()
                        .find(|row| row.id == "save")
                        .map(|row| row.label)
                        .unwrap_or_default(),
                    label: text(field, "label").into(),
                    initial: String::new(),
                    maximum: maximum as usize,
                    controls: None,
                    action: TextAction::CheckpointLabel,
                });
            }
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
                let prompt = text(&preview, "confirmationPrompt").to_owned();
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
            if packet["ok"] != true {
                self.say(text(packet, "message"), true);
            }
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
    fn checkpoint_rows_follow_grid_projection_through_revocation_and_regrant() {
        let cases: Value = serde_json::from_str(include_str!(
            "../../../client/src/input/checkpointUi.fixture.json"
        ))
        .unwrap();
        let mut state = SessionState::default();
        assert!(Page::Home.rows(&state).is_empty());
        state.apply(&json!({"type":"welcome", "player":{"id":"me","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"}, "auth":{"permissions":[]}, "uiDefinitions":{"checkpointUi":cases["all"]}})).unwrap();
        assert_eq!(
            Page::Home
                .rows(&state)
                .iter()
                .map(|row| row.id.as_str())
                .collect::<Vec<_>>(),
            vec!["save", "browse"]
        );
        let preview = Page::Preview {
            list: Box::new(Page::Home),
            preview: json!({"summary":"The grid comparison. Guests may move."}),
        };
        assert_eq!(
            preview.rows(&state)[0].tooltip,
            "The grid comparison. Guests may move."
        );
        let confirm = Page::Confirm {
            parent: Box::new(preview.clone()),
        };
        assert_eq!(confirm.rows(&state)[0].id, "no");
        state.apply(&json!({"type":"auth_permissions","permissions":["world.checkpoint.restore"],"checkpointUi":cases["viewOnly"]})).unwrap();
        assert_eq!(preview.rows(&state).len(), 1);
        assert!(confirm.rows(&state).is_empty());
        state
            .apply(
                &json!({"type":"auth_permissions","permissions":[],"checkpointUi":cases["none"]}),
            )
            .unwrap();
        assert!(Page::Home.rows(&state).is_empty());
        state
            .apply(&json!({"type":"auth_permissions","permissions":[],"checkpointUi":cases["all"]}))
            .unwrap();
        assert_eq!(confirm.rows(&state)[1].label, "Yes, restore for everyone");
    }
}
