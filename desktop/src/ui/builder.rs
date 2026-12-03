//! Native builder presentation consumes the server's ordered property catalog.
use super::{
    App,
    browser::{self, Row, Screen},
    dialogs,
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, VecDeque};

#[derive(Default)]
pub(super) struct Builder {
    draft: Option<Value>,
    pending: Option<Pending>,
    edits: VecDeque<Edit>,
    drafts: BTreeMap<String, String>,
    entry_revision: Option<Value>,
}

enum Edit {
    Step(String, browser::PropertyKey),
    Value(String, Value),
}

struct Pending {
    request_id: String,
    operation: String,
    key: Option<String>,
    platform_id: Option<String>,
    draft_text: Option<String>,
}

fn retain_steps_for_other_fields(edits: &mut VecDeque<Edit>, rejected_key: &str) {
    edits.retain(|edit| matches!(edit, Edit::Step(key, _) if key != rejected_key));
}

pub(super) fn catalog_for<'a>(app: &'a App, kind: &str) -> &'a [Value] {
    app.state
        .welcome
        .as_ref()
        .and_then(|welcome| welcome["uiDefinitions"]["builderCatalog"][kind].as_array())
        .map_or(&[], Vec::as_slice)
}
fn catalog(app: &App) -> &[Value] {
    catalog_for(app, "platform")
}

fn descriptor(app: &App, key: &str) -> Value {
    let projected = current(app).and_then(|value| value["editor"]["fields"].as_array());
    projected
        .map(Vec::as_slice)
        .unwrap_or_else(|| catalog(app))
        .iter()
        .find(|row| row["id"] == key)
        .cloned()
        .unwrap_or(Value::Null)
}

fn current(app: &App) -> Option<&Value> {
    match &app.screen {
        Screen::BuilderPlatform { id: Some(id) } => app.state.platforms.get(id),
        Screen::BuilderPlatform { id: None } => app.builder.draft.as_ref(),
        _ => None,
    }
}

fn display(value: &Value, descriptor: &Value) -> String {
    descriptor["options"]
        .as_array()
        .and_then(|options| options.iter().find(|option| option["id"] == *value))
        .and_then(|option| option["label"].as_str())
        .map(str::to_owned)
        .unwrap_or_else(|| browser::value_label(value))
}

pub(super) fn rows(app: &App, screen: &Screen) -> Option<Vec<Row>> {
    if matches!(
        screen,
        Screen::BuilderPlatforms | Screen::BuilderPlatform { .. } | Screen::BuilderOptions { .. }
    ) && !app.state.builder_category_available("platform")
    {
        return Some(vec![]);
    }
    match screen {
        Screen::Checkpoints(page) => Some(page.rows(&app.state)),
        Screen::Builder => Some(
            catalog_for(app, "root")
                .iter()
                .filter(|entry| {
                    matches!(
                        browser::text(entry, "id"),
                        "wall" | "ambiance" | "region" | "checkpoints" | "travelator" | "platform"
                    )
                })
                .map(|entry| {
                    browser::row(
                        browser::text(entry, "id"),
                        browser::text(entry, "label"),
                        browser::text(entry, "tooltip"),
                    )
                })
                .collect(),
        ),
        Screen::BuilderPlatforms => {
            let mut rows = catalog(app)
                .iter()
                .filter(|entry| entry["context"] == "list")
                .map(|entry| {
                    browser::row(
                        browser::text(entry, "id"),
                        browser::text(entry, "label"),
                        browser::text(entry, "tooltip"),
                    )
                })
                .collect::<Vec<_>>();
            let mut platforms = app.state.platforms.values().collect::<Vec<_>>();
            platforms.sort_by(|a, b| browser::compare_builder_sort_keys(a, b));
            for platform in platforms {
                rows.push(browser::row(
                    browser::text(platform, "id"),
                    format!(
                        "{}, {}, {} to {}, {}, elevation {}",
                        browser::text(platform, "name"),
                        platform["startX"],
                        platform["startY"],
                        platform["endX"],
                        platform["endY"],
                        platform["z"]
                    ),
                    "Enter edits this platform.",
                ));
            }
            Some(rows)
        }
        Screen::BuilderPlatform { id } => {
            let platform = id
                .as_ref()
                .and_then(|id| app.state.platforms.get(id))
                .or_else(|| {
                    if id.is_none() {
                        app.builder.draft.as_ref()
                    } else {
                        None
                    }
                });
            Some(platform.map_or_else(Vec::new, |platform| {
                let fields = platform["editor"]["fields"]
                    .as_array()
                    .map_or_else(|| catalog(app), Vec::as_slice);
                fields
                    .iter()
                    .filter_map(|entry| {
                        let key = browser::text(entry, "id");
                        let context = browser::text(entry, "context");
                        if context == "list"
                            || (context == "draft" && id.is_some())
                            || (context == "existing" && id.is_none())
                        {
                            return None;
                        }
                        let label = browser::text(entry, "label");
                        let label =
                            if entry["valueType"].is_string() && entry["valueType"] != "action" {
                                format!(
                                    "{label}: {}",
                                    display(
                                        if id.is_none() {
                                            &platform[key]
                                        } else {
                                            entry.get("value").unwrap_or(&platform[key])
                                        },
                                        entry
                                    )
                                )
                            } else {
                                label.into()
                            };
                        Some(browser::row(
                            key,
                            label,
                            &if entry["valueType"].is_string() && entry["valueType"] != "action" {
                                browser::property_help(entry, true)
                            } else {
                                browser::text(entry, "tooltip").into()
                            },
                        ))
                    })
                    .collect()
            }))
        }
        Screen::BuilderOptions { options, .. } => Some(
            options
                .iter()
                .enumerate()
                .map(|(index, option)| {
                    browser::row(
                        &index.to_string(),
                        option["label"]
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| browser::value_label(option)),
                        "Enter selects this value.",
                    )
                })
                .collect(),
        ),
        _ => None,
    }
}

impl Screen {
    pub(super) fn builder_category(&self) -> Option<&'static str> {
        match self {
            Self::BuilderPlatforms | Self::BuilderPlatform { .. } | Self::BuilderOptions { .. } => {
                Some("platform")
            }
            Self::BuilderRegions | Self::BuilderRegion { .. } => Some("region"),
            Self::BuilderTravelators | Self::BuilderTravelator | Self::TravelatorOptions { .. } => {
                Some("travelator")
            }
            Self::Checkpoints(_) => Some("checkpoints"),
            screen => {
                super::entity_builder::screen_category(screen).map(|kind| kind.category_key())
            }
        }
    }
}

impl App {
    pub(super) fn navigation_rows(&self, screen: &Screen) -> Vec<Row> {
        super::entity_builder::rows(self, screen)
            .or_else(|| super::travelator_builder::rows(self, screen))
            .or_else(|| super::region_builder::rows(self, screen))
            .or_else(|| rows(self, screen))
            .unwrap_or_else(|| browser::rows(screen, &self.state))
    }

    pub(super) fn open_builder(&mut self) {
        self.open_screen(Screen::Builder);
    }

    pub(super) fn builder_select(&mut self, screen: Screen, selected: &str) -> bool {
        match screen {
            Screen::Builder if matches!(selected, "wall" | "ambiance") => {
                self.open_screen(Screen::WorldObjects {
                    kind: if selected == "wall" {
                        super::entity_builder::Kind::Wall
                    } else {
                        super::entity_builder::Kind::Ambiance
                    },
                })
            }
            Screen::Builder if selected == "travelator" => {
                self.open_screen(Screen::BuilderTravelators)
            }
            Screen::Builder if selected == "region" => self.open_screen(Screen::BuilderRegions),
            Screen::Builder if selected == "checkpoints" => {
                self.checkpoint_request = None;
                self.open_screen(Screen::Checkpoints(super::checkpoints::Page::Home));
            }
            Screen::Builder if selected == "platform" => self.open_screen(Screen::BuilderPlatforms),
            Screen::Checkpoints(page) => self.checkpoint_select(page, selected),
            Screen::BuilderPlatforms => {
                self.builder = Builder::default();
                if selected == "add" {
                    self.send_builder(json!({"type":"platform_new"}), "new", None);
                } else {
                    self.open_screen(Screen::BuilderPlatform {
                        id: Some(selected.into()),
                    });
                }
            }
            Screen::BuilderPlatform { id } => {
                if self.builder.pending.is_some() {
                    return true;
                }
                if selected == "create" {
                    if self.builder.pending.is_some() {
                        return true;
                    }
                    if let Some(draft) = &self.builder.draft {
                        let mut packet = draft.clone();
                        if let Some(values) = packet.as_object_mut() {
                            values.remove("editor");
                        }
                        packet["type"] = json!("platform_add");
                        self.send_builder(packet, "add", None);
                    }
                } else if selected == "delete" {
                    if let Some(id) = id {
                        self.request_dialog(dialogs::Request::Confirm {
                            title: "Delete platform?".into(),
                            message: "Delete this platform?".into(),
                            packet: json!({"type":"platform_delete","platformId":id,"expectedRevision":current(self).map(|p| p["editor"]["revision"].clone())}),
                            close: true,
                        });
                    }
                } else {
                    let entry = descriptor(self, selected);
                    let Some(platform) = current(self) else {
                        return true;
                    };
                    let value = entry.get("value").unwrap_or(&platform[selected]).clone();
                    self.builder.entry_revision = platform["editor"].get("revision").cloned();
                    if let Some(options) = entry["options"].as_array() {
                        self.builder_option_parent = Some(id);
                        self.open_screen(Screen::BuilderOptions {
                            key: selected.into(),
                            options: options.clone(),
                        });
                    } else if entry["valueType"] == "boolean" {
                        if self.builder.draft.is_some() {
                            self.set_builder_property(
                                selected,
                                json!(!value.as_bool().unwrap_or_default()),
                            );
                        } else {
                            self.set_builder_operation(selected, browser::PropertyKey::Right);
                        }
                    } else if entry["valueType"].is_string() && entry["valueType"] != "action" {
                        self.request_dialog(dialogs::Request::Text {
                            title: browser::text(&entry, "label").into(),
                            label: browser::text(&entry, "label").into(),
                            initial: self.builder.drafts.get(selected).cloned().unwrap_or_else(
                                || {
                                    if value.is_null() {
                                        String::new()
                                    } else {
                                        browser::value_label(&value)
                                    }
                                },
                            ),
                            maximum: entry["maxLength"].as_u64().unwrap_or_default() as usize,
                            controls: chatgrid::property_controls::NumericEntry::from_field(
                                &entry,
                                value.clone(),
                            ),
                            action: dialogs::TextAction::BuilderProperty {
                                key: selected.into(),
                                numeric: entry["valueType"] == "number",
                            },
                        });
                    }
                }
            }
            Screen::BuilderOptions { key, options } => {
                if let Some(option) = selected
                    .parse::<usize>()
                    .ok()
                    .and_then(|index| options.get(index))
                {
                    let value = option.get("id").unwrap_or(option).clone();
                    let id = self.builder_option_parent.take().flatten();
                    self.open_screen(Screen::BuilderPlatform { id });
                    self.set_builder_property(&key, value);
                }
            }
            _ => return false,
        }
        true
    }

    fn send_builder(&mut self, mut packet: Value, operation: &str, key: Option<String>) {
        let request_id = self.next_request_id("builder");
        packet["requestId"] = json!(request_id);
        let platform_id = packet["platformId"].as_str().map(str::to_owned);
        if self.send(packet) {
            self.builder.pending = Some(Pending {
                request_id,
                operation: operation.into(),
                key: key.clone(),
                platform_id,
                draft_text: key
                    .as_ref()
                    .and_then(|key| self.builder.drafts.get(key))
                    .cloned(),
            });
        }
    }

    pub(super) fn remember_builder_draft(&mut self, key: &str, value: &str) {
        self.builder.drafts.insert(key.into(), value.into());
    }

    pub(super) fn set_builder_property(&mut self, key: &str, value: Value) {
        if !self.state.builder_category_available("platform") {
            self.say("Platform editing permission required.", true);
            return;
        }
        if let Some(draft) = &mut self.builder.draft {
            draft[key] = value.clone();
            self.builder.drafts.remove(key);
            self.say(&display(&value, &descriptor(self, key)), true);
            self.refresh_screen();
            return;
        }
        if self.builder.pending.is_some() {
            self.builder.edits.push_back(Edit::Value(key.into(), value));
            return;
        }
        if let Screen::BuilderPlatform { id: Some(id) } = &self.screen {
            let revision = self.builder.entry_revision.take().unwrap_or_else(|| {
                current(self)
                    .map(|value| value["editor"]["revision"].clone())
                    .unwrap_or_default()
            });
            self.send_builder(
                json!({"type":"platform_update","platformId":id,"field":key,"value":value,"expectedRevision":revision}),
                "update",
                Some(key.into()),
            );
        }
    }

    fn set_builder_operation(&mut self, key: &str, operation: browser::PropertyKey) {
        if !self.state.builder_category_available("platform") || self.builder.pending.is_some() {
            return;
        }
        let Screen::BuilderPlatform { id: Some(id) } = &self.screen else {
            return;
        };
        let id = id.clone();
        let revision = self.builder.entry_revision.take().unwrap_or_else(|| {
            current(self)
                .map(|value| value["editor"]["revision"].clone())
                .unwrap_or_default()
        });
        self.send_builder(
            json!({"type":"platform_update","platformId":id,"field":key,"operation":operation.operation(),"expectedRevision":revision}),
            "update", Some(key.into()),
        );
    }

    pub(super) fn adjust_builder(&mut self, delta: browser::PropertyKey) {
        self.builder.entry_revision = None;
        let Some(key) = self.menu.selected() else {
            return;
        };
        self.builder.drafts.remove(&key);
        if self.builder.pending.is_some() {
            self.builder.edits.push_back(Edit::Step(key, delta));
            return;
        }
        self.step_builder(&key, delta);
    }

    fn step_builder(&mut self, key: &str, delta: browser::PropertyKey) {
        if self.builder.draft.is_none() {
            let entry = descriptor(self, key);
            if chatgrid::property_controls::supports_adjustment(&browser::control_metadata(entry)) {
                self.set_builder_operation(key, delta);
            }
            return;
        }
        if let Some(platform) = current(self)
            && let Some(value) = browser::adjust(
                &platform[key],
                &browser::control_metadata(descriptor(self, key)),
                delta,
            )
        {
            if value.hit_boundary {
                self.ui_cue(crate::sound::UiCue::Cancel);
            } else {
                self.set_builder_property(key, value.value);
            }
        }
    }

    pub(super) fn builder_result(&mut self, packet: &Value) -> bool {
        if packet["type"] != "platform_action_result" {
            return false;
        }
        if self
            .builder
            .pending
            .as_ref()
            .is_none_or(|pending| packet["requestId"] != pending.request_id)
        {
            return false;
        }
        let pending = self.builder.pending.take().unwrap();
        if packet["ok"] == true {
            if pending.operation == "new" {
                if matches!(self.screen, Screen::BuilderPlatforms)
                    && packet["draft"].is_object()
                    && packet["fields"].is_array()
                {
                    let mut draft = packet["draft"].clone();
                    draft["editor"] = json!({"fields":packet["fields"]});
                    self.builder.draft = Some(draft);
                    self.open_screen(Screen::BuilderPlatform { id: None });
                }
            } else if pending.operation == "add" {
                self.builder.draft = None;
                if matches!(self.screen, Screen::BuilderPlatform { id: None })
                    && let Some(id) = packet["platformId"].as_str()
                {
                    self.open_screen(Screen::BuilderPlatform {
                        id: Some(id.into()),
                    });
                }
                self.say("Platform created.", true);
            } else if let Some(key) = pending.key {
                if pending
                    .draft_text
                    .as_ref()
                    .is_some_and(|draft| self.builder.drafts.get(&key) == Some(draft))
                {
                    self.builder.drafts.remove(&key);
                }
                let selected_platform = matches!(
                    &self.screen,
                    Screen::BuilderPlatform { id: Some(id) }
                        if packet["platformId"].as_str() == Some(id.as_str())
                );
                if selected_platform
                    && self.menu.selected().as_deref() == Some(key.as_str())
                    && let Some(message) = packet["message"]
                        .as_str()
                        .filter(|message| !message.is_empty())
                {
                    self.say(message, true);
                }
            }
        } else {
            if let Some(key) = pending
                .key
                .as_deref()
                .filter(|_| pending.operation == "update")
            {
                retain_steps_for_other_fields(&mut self.builder.edits, key);
                self.ui_cue(crate::sound::UiCue::Cancel);
            } else {
                self.builder.edits.clear();
            }
            if let Some(message) = packet["message"].as_str() {
                self.say(message, true);
            }
        }
        let target_is_current = pending.operation == "update"
            && matches!(
                &self.screen,
                Screen::BuilderPlatform { id: Some(id) }
                    if Some(id.as_str()) == pending.platform_id.as_deref()
            );
        if !target_is_current {
            self.builder.edits.clear();
        }
        while self.builder.pending.is_none() {
            let Some(edit) = self.builder.edits.pop_front() else {
                break;
            };
            match edit {
                Edit::Step(key, delta) => self.step_builder(&key, delta),
                Edit::Value(key, value) => self.set_builder_property(&key, value),
            }
        }
        self.refresh_screen();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::super::browser::PropertyKey;
    use super::{Edit, retain_steps_for_other_fields};
    use serde_json::json;
    use std::collections::VecDeque;

    #[test]
    fn rejected_platform_field_keeps_only_relative_steps_for_other_fields() {
        let mut edits = VecDeque::from([
            Edit::Step("startX".into(), PropertyKey::Right),
            Edit::Step("startY".into(), PropertyKey::Left),
            Edit::Value("name".into(), json!("stale typed name")),
            Edit::Step("startX".into(), PropertyKey::PageUp),
            Edit::Step("endY".into(), PropertyKey::Right),
        ]);

        retain_steps_for_other_fields(&mut edits, "startX");

        assert!(
            matches!(edits.front(), Some(Edit::Step(key, PropertyKey::Left)) if key == "startY")
        );
        assert!(matches!(edits.back(), Some(Edit::Step(key, PropertyKey::Right)) if key == "endY"));
        assert_eq!(edits.len(), 2);
    }
}
