//! Presentation of canonical server travelator authoring projections.
use super::{
    App,
    browser::{self, Row, Screen},
    builder, dialogs,
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, VecDeque};
#[derive(Default)]
pub(super) struct TravelatorBuilder {
    projection: Value,
    pending: Option<Pending>,
    edits: VecDeque<Edit>,
    drafts: BTreeMap<String, String>,
}
struct Pending {
    id: String,
    action: String,
    field: Option<String>,
    draft: Option<String>,
}
enum Edit {
    Step(String, browser::PropertyKey),
    Value(String, Value),
}
fn allowed(app: &App) -> bool {
    browser::permitted(&app.state, "world.structure.edit")
        && browser::server_supports(&app.state, "travelator_authoring")
}
fn field(app: &App, key: &str) -> Value {
    app.travelator_builder.projection["fields"]
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["id"] == key))
        .cloned()
        .unwrap_or_default()
}

fn display(row: &Value) -> String {
    row["displayValue"]
        .as_str()
        .map(str::to_owned)
        .or_else(|| {
            row["options"]
                .as_array()
                .and_then(|options| options.iter().find(|v| v["id"] == row["value"]))
                .and_then(|v| v["label"].as_str())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| browser::value_label(&row["value"]))
}
pub(super) fn rows(app: &App, screen: &Screen) -> Option<Vec<Row>> {
    if !matches!(
        screen,
        Screen::BuilderTravelators | Screen::BuilderTravelator | Screen::TravelatorOptions { .. }
    ) {
        return None;
    }
    if !allowed(app) {
        return Some(vec![]);
    }
    Some(match screen {
        Screen::BuilderTravelators => {
            let mut rows = builder::catalog_for(app, "travelator")
                .iter()
                .filter(|v| v["context"] == "list")
                .map(|v| {
                    browser::row(
                        browser::text(v, "id"),
                        browser::text(v, "label"),
                        browser::text(v, "tooltip"),
                    )
                })
                .collect::<Vec<_>>();
            let mut belts = app.state.travelators.values().collect::<Vec<_>>();
            belts.sort_by(|a, b| {
                a["floorZ"]
                    .as_i64()
                    .cmp(&b["floorZ"].as_i64())
                    .then_with(|| {
                        browser::text(a, "name")
                            .to_lowercase()
                            .cmp(&browser::text(b, "name").to_lowercase())
                    })
                    .then_with(|| browser::text(a, "id").cmp(browser::text(b, "id")))
            });
            rows.extend(belts.into_iter().map(|v| {
                browser::row(
                    browser::text(v, "id"),
                    format!(
                        "{}, {}, {} to {}, {}, elevation {}",
                        browser::text(v, "name"),
                        v["startX"],
                        v["startY"],
                        v["endX"],
                        v["endY"],
                        v["floorZ"]
                    ),
                    "Enter edits this travelator.",
                )
            }));
            rows
        }
        Screen::BuilderTravelator => app.travelator_builder.projection["fields"]
            .as_array()
            .map_or_else(Vec::new, |fields| {
                fields
                    .iter()
                    .map(|v| {
                        let action = !v["valueType"].is_string() || v["valueType"] == "action";
                        browser::row(
                            browser::text(v, "id"),
                            if action {
                                browser::text(v, "label").into()
                            } else {
                                format!("{}: {}", browser::text(v, "label"), display(v))
                            },
                            &if action {
                                browser::text(v, "tooltip").into()
                            } else {
                                browser::property_help(&browser::control_metadata(v.clone()), true)
                            },
                        )
                    })
                    .collect()
            }),
        Screen::TravelatorOptions { options, .. } => options
            .iter()
            .enumerate()
            .map(|(i, v)| {
                browser::row(
                    &i.to_string(),
                    v["label"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| browser::value_label(v)),
                    "Enter selects this value.",
                )
            })
            .collect(),
        _ => unreachable!(),
    })
}
impl App {
    pub(super) fn travelator_select(&mut self, screen: Screen, key: &str) -> bool {
        match screen {
            Screen::BuilderTravelators => {
                if self.travelator_builder.pending.is_some() {
                    return true;
                }
                self.travelator_builder = TravelatorBuilder::default();
                self.send_travelator(
                    if key == "add" {
                        json!({"action":"new"})
                    } else {
                        json!({"action":"inspect","travelatorId":key})
                    },
                    None,
                    None,
                );
            }
            Screen::BuilderTravelator => {
                if self.travelator_builder.pending.is_some() {
                    return true;
                }
                let entry = field(self, key);
                if key == "create" {
                    self.send_travelator(json!({"action":"create","draft":self.travelator_builder.projection["draft"]}),None,None);
                } else if key == "delete" {
                    self.request_dialog(dialogs::Request::ConfirmTravelatorDelete);
                } else if let Some(options) = entry["options"].as_array().filter(|v| !v.is_empty())
                {
                    self.open_screen(Screen::TravelatorOptions {
                        key: key.into(),
                        options: options.clone(),
                    });
                } else if entry["valueType"] == "boolean" {
                    self.queue_travelator(Edit::Value(
                        key.into(),
                        json!(!entry["value"].as_bool().unwrap_or_default()),
                    ));
                } else if entry["valueType"].is_string() && entry["valueType"] != "action" {
                    self.request_dialog(dialogs::Request::Text {
                        title: browser::text(&entry, "label").into(),
                        label: browser::text(&entry, "label").into(),
                        initial: self
                            .travelator_builder
                            .drafts
                            .get(key)
                            .cloned()
                            .unwrap_or_else(|| browser::value_label(&entry["value"])),
                        maximum: entry["maxLength"].as_u64().unwrap_or_default() as usize,
                        controls: chatgrid::property_controls::NumericEntry::from_field(
                            &entry,
                            entry["value"].clone(),
                        ),
                        action: dialogs::TextAction::TravelatorProperty {
                            key: key.into(),
                            numeric: entry["valueType"] == "number",
                        },
                    });
                }
            }
            Screen::TravelatorOptions {
                key: property,
                options,
            } => {
                if let Some(v) = key.parse::<usize>().ok().and_then(|i| options.get(i)) {
                    self.open_screen(Screen::BuilderTravelator);
                    self.queue_travelator(Edit::Value(
                        property.clone(),
                        v.get("id").unwrap_or(v).clone(),
                    ));
                    self.menu.update_labelled(
                        self.menu_rows
                            .iter()
                            .map(|r| (r.id.clone(), r.label.clone()))
                            .collect(),
                        quiet_list::Select::Key(property),
                    );
                }
            }
            _ => return false,
        }
        true
    }
    fn send_travelator(&mut self, mut packet: Value, field: Option<String>, draft: Option<String>) {
        if !allowed(self) {
            self.say("Travelator editing is unavailable on this grid.", true);
            return;
        }
        let id = self.next_request_id("travelator");
        packet["requestId"] = json!(id);
        let action = browser::text(&packet, "action").to_owned();
        packet["type"] = json!(if action == "delete" {
            "travelator_delete"
        } else {
            "travelator_authoring"
        });
        if action == "delete" {
            packet.as_object_mut().unwrap().remove("action");
        }
        if self.send(packet) {
            self.travelator_builder.pending = Some(Pending {
                id,
                action,
                field,
                draft,
            });
        }
    }
    pub(super) fn travelator_text(&mut self, key: &str, text: String, numeric: bool) {
        self.travelator_builder
            .drafts
            .insert(key.into(), text.clone());
        match dialogs::parse_property_text(&text, numeric) {
            Ok(value) => self.queue_travelator(Edit::Value(key.into(), value)),
            Err(message) => self.say(message, true),
        }
    }
    pub(super) fn delete_travelator(&mut self) {
        if self.travelator_builder.pending.is_none()
            && self.travelator_builder.projection["travelatorId"].is_string()
        {
            self.send_travelator(json!({"action":"delete","travelatorId":self.travelator_builder.projection["travelatorId"]}),None,None);
        }
    }
    pub(super) fn adjust_travelator(&mut self, delta: browser::PropertyKey) {
        if let Some(key) = self.menu.selected() {
            self.queue_travelator(Edit::Step(key, delta));
        }
    }
    fn queue_travelator(&mut self, edit: Edit) {
        self.travelator_builder.edits.push_back(edit);
        self.next_travelator_edit();
    }
    fn next_travelator_edit(&mut self) {
        if self.travelator_builder.pending.is_some() {
            return;
        }
        let Some(edit) = self.travelator_builder.edits.pop_front() else {
            return;
        };
        if self.screen != Screen::BuilderTravelator {
            self.travelator_builder.edits.clear();
            return;
        }
        let (key, value) = match edit {
            Edit::Value(key, value) => (key, value),
            Edit::Step(key, delta) => {
                let entry = field(self, &key);
                let Some(change) = browser::adjust(
                    &entry["value"],
                    &browser::control_metadata(entry.clone()),
                    delta,
                ) else {
                    self.next_travelator_edit();
                    return;
                };
                if change.hit_boundary {
                    self.ui_cue(crate::sound::UiCue::Cancel);
                    self.next_travelator_edit();
                    return;
                }
                (key, change.value)
            }
        };
        let projection = &self.travelator_builder.projection;
        let mut packet = json!({"action":"set","field":key,"value":value});
        if projection["travelatorId"].is_string() {
            packet["travelatorId"] = projection["travelatorId"].clone();
            packet["expectedRevision"] = projection["revision"].clone();
        } else {
            packet["draft"] = projection["draft"].clone();
        }
        let draft = self.travelator_builder.drafts.get(&key).cloned();
        self.send_travelator(packet, Some(key), draft);
    }
    pub(super) fn travelator_result(&mut self, packet: &Value) -> bool {
        let Some(pending) = self.travelator_builder.resolve(packet) else {
            return false;
        };
        if packet["ok"] == true {
            if let Some(key) = pending.field {
                self.say(&display(&field(self, &key)), true);
            }
            if matches!(pending.action.as_str(), "new" | "inspect")
                && self.screen == Screen::BuilderTravelators
            {
                self.open_screen(Screen::BuilderTravelator);
            } else if pending.action == "create" {
                self.say("Travelator created.", true);
            } else if pending.action == "delete" {
                if self.screen == Screen::BuilderTravelator {
                    self.open_screen(Screen::BuilderTravelators);
                }
                self.say("Travelator deleted.", true);
            }
        } else {
            self.say(
                packet["message"]
                    .as_str()
                    .unwrap_or("Travelator edit failed."),
                true,
            );
        }
        self.next_travelator_edit();
        self.refresh_screen();
        true
    }
}

impl TravelatorBuilder {
    fn resolve(&mut self, packet: &Value) -> Option<Pending> {
        if !matches!(
            packet["type"].as_str(),
            Some("travelator_authoring_result" | "travelator_action_result")
        ) || self
            .pending
            .as_ref()
            .is_none_or(|pending| packet["requestId"] != pending.id)
        {
            return None;
        }
        let pending = self.pending.take()?;
        if packet["draft"].is_object() && packet["fields"].is_array() {
            self.projection = packet.clone();
        }
        if packet["ok"] == true {
            if let Some(key) = &pending.field
                && pending
                    .draft
                    .as_ref()
                    .is_some_and(|draft| self.drafts.get(key) == Some(draft))
            {
                self.drafts.remove(key);
            }
        } else {
            self.edits.clear();
        }
        Some(pending)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn editor() -> TravelatorBuilder {
        TravelatorBuilder {
            projection: json!({"revision":"before"}),
            pending: Some(Pending {
                id: "current".into(),
                action: "set".into(),
                field: Some("name".into()),
                draft: Some("My draft".into()),
            }),
            edits: VecDeque::from([Edit::Step("setEnd".into(), browser::PropertyKey::Right)]),
            drafts: BTreeMap::from([("name".into(), "My draft".into())]),
        }
    }
    #[test]
    fn stale_reply_cannot_consume_pending_or_overwrite_projection() {
        let mut editor = editor();
        assert!(editor.resolve(&json!({"type":"travelator_authoring_result","requestId":"old","ok":true,"draft":{},"fields":[],"revision":"old"})).is_none());
        assert!(editor.pending.is_some());
        assert_eq!(editor.projection["revision"], "before");
        assert_eq!(editor.edits.len(), 1);
    }
    #[test]
    fn rejected_revision_refreshes_projection_and_retains_draft_but_discards_arrows() {
        let mut editor = editor();
        assert!(editor.resolve(&json!({"type":"travelator_authoring_result","requestId":"current","ok":false,"draft":{"name":"Remote"},"fields":[],"revision":"after"})).is_some());
        assert_eq!(editor.projection["revision"], "after");
        assert_eq!(editor.drafts["name"], "My draft");
        assert!(editor.edits.is_empty());
    }
    #[test]
    fn success_retires_only_the_matching_typed_draft() {
        let mut editor = editor();
        editor.drafts.insert("name".into(), "Newer typing".into());
        editor.resolve(
            &json!({"type":"travelator_authoring_result","requestId":"current","ok":true}),
        );
        assert_eq!(editor.drafts["name"], "Newer typing");
        assert_eq!(editor.edits.len(), 1);
        let mut editor = super::tests::editor();
        editor.resolve(
            &json!({"type":"travelator_authoring_result","requestId":"current","ok":true}),
        );
        assert!(!editor.drafts.contains_key("name"));
    }
}
