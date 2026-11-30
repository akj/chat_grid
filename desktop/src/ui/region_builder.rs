//! Named-region controls adapt shared rows to the server's unit-edge intents.
use super::{
    App,
    browser::{self, Row, Screen},
    builder, dialogs,
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, VecDeque};
use wxdragon::WxWidget;

#[derive(Default)]
pub(super) struct RegionBuilder {
    pending: Option<Pending>,
    steps: VecDeque<(String, String, browser::PropertyKey)>,
    drafts: BTreeMap<(String, String), String>,
    entry_revision: Option<Value>,
}

struct Pending {
    request_id: String,
    operation: String,
    region_id: Option<String>,
    property: Option<String>,
    draft: Option<String>,
}

fn descriptor(app: &App, key: &str) -> Value {
    let projected = match &app.screen {
        Screen::BuilderRegion { id } => app
            .state
            .regions
            .get(id)
            .and_then(|region| region["editor"]["fields"].as_array()),
        _ => None,
    };
    projected
        .map(Vec::as_slice)
        .unwrap_or_else(|| builder::catalog_for(app, "region"))
        .iter()
        .find(|row| row["id"] == key)
        .cloned()
        .unwrap_or(Value::Null)
}

fn value(region: &Value, key: &str) -> String {
    let row = region["editor"]["fields"]
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["id"] == key));
    row.and_then(|row| row["displayValue"].as_str())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            browser::value_label(row.and_then(|row| row.get("value")).unwrap_or(&region[key]))
        })
}

pub(super) fn rows(app: &App, screen: &Screen) -> Option<Vec<Row>> {
    if matches!(
        screen,
        Screen::BuilderRegions | Screen::BuilderRegion { .. }
    ) && (!browser::permitted(&app.state, "world.structure.edit")
        || !browser::server_supports(&app.state, "builder_action_ids"))
    {
        return Some(vec![]);
    }
    match screen {
        Screen::BuilderRegions => {
            let mut rows = builder::catalog_for(app, "region")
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
            let mut regions = app.state.regions.values().collect::<Vec<_>>();
            regions.sort_by(|a, b| {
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
            rows.extend(regions.into_iter().map(|region| {
                browser::row(
                    &format!("region:{}", browser::text(region, "id")),
                    format!(
                        "{}, {}, {} to {}, {}, elevation {}",
                        browser::text(region, "name"),
                        region["startX"],
                        region["startY"],
                        region["endX"],
                        region["endY"],
                        region["floorZ"]
                    ),
                    "Enter edits this region.",
                )
            }));
            Some(rows)
        }
        Screen::BuilderRegion { id } => {
            Some(app.state.regions.get(id).map_or_else(Vec::new, |region| {
                region["editor"]["fields"]
                    .as_array()
                    .map_or(&[][..], Vec::as_slice)
                    .iter()
                    .filter(|entry| entry["context"] != "list")
                    .map(|entry| {
                        let key = browser::text(entry, "id");
                        let label = browser::text(entry, "label");
                        if entry["valueType"].is_string() && entry["valueType"] != "action" {
                            let help = if key == "name" {
                                browser::property_help(entry, true)
                            } else {
                                browser::property_help_for(entry, true, false)
                            };
                            browser::row(key, format!("{label}: {}", value(region, key)), &help)
                        } else {
                            browser::row(key, label, browser::text(entry, "tooltip"))
                        }
                    })
                    .collect()
            }))
        }
        _ => None,
    }
}

impl App {
    pub(super) fn region_select(&mut self, screen: Screen, selected: &str) -> bool {
        match screen {
            Screen::BuilderRegions => {
                if self.region_builder.pending.is_some() {
                    return true;
                }
                if selected == "add" {
                    self.send_region(json!({"type":"region_add"}), "add", None, None, None);
                } else if let Some(id) = selected.strip_prefix("region:") {
                    self.open_screen(Screen::BuilderRegion { id: id.into() });
                }
            }
            Screen::BuilderRegion { id } => {
                if self.region_builder.pending.is_some() {
                    return true;
                }
                if selected == "delete" {
                    self.region_builder.entry_revision = self
                        .state
                        .regions
                        .get(&id)
                        .and_then(|value| value["editor"].get("revision"))
                        .cloned();
                    self.request_dialog(dialogs::Request::ConfirmRegionDelete { id });
                } else {
                    let entry = descriptor(self, selected);
                    let Some(region) = self.state.regions.get(&id) else {
                        return true;
                    };
                    if entry["valueType"] == "text" || entry["valueType"] == "number" {
                        self.region_builder.entry_revision =
                            region["editor"].get("revision").cloned();
                        self.request_dialog(dialogs::Request::Text {
                            title: browser::text(&entry, "label").into(),
                            label: browser::text(&entry, "label").into(),
                            initial: self
                                .region_builder
                                .drafts
                                .get(&(id.clone(), selected.into()))
                                .cloned()
                                .unwrap_or_else(|| browser::value_label(&entry["value"])),
                            maximum: entry["maxLength"].as_u64().unwrap_or_default() as usize,
                            controls: chatgrid::property_controls::NumericEntry::from_field(
                                &entry,
                                entry["value"].clone(),
                            ),
                            action: dialogs::TextAction::RegionProperty {
                                id,
                                key: selected.into(),
                                numeric: entry["valueType"] == "number",
                            },
                        });
                    }
                }
            }
            _ => return false,
        }
        true
    }

    fn send_region(
        &mut self,
        mut packet: Value,
        operation: &str,
        region_id: Option<String>,
        property: Option<String>,
        draft: Option<String>,
    ) {
        if !browser::server_supports(&self.state, "builder_action_ids") {
            self.say(
                "This grid needs an update to support correlated World Builder controls.",
                true,
            );
            return;
        }
        let request_id = self.next_request_id("region");
        packet["requestId"] = json!(request_id);
        if self.send(packet) {
            self.region_builder.pending = Some(Pending {
                request_id,
                operation: operation.into(),
                region_id,
                property,
                draft,
            });
        }
    }

    pub(super) fn set_region_property(&mut self, id: &str, key: &str, value: Value, raw: String) {
        self.region_builder
            .drafts
            .insert((id.into(), key.into()), raw.clone());
        if !browser::permitted(&self.state, "world.structure.edit") {
            self.say("World Builder permission required.", true);
            return;
        }
        if self.region_builder.pending.is_none() {
            let revision = self
                .region_builder
                .entry_revision
                .take()
                .unwrap_or_else(|| {
                    self.state
                        .regions
                        .get(id)
                        .map(|v| v["editor"]["revision"].clone())
                        .unwrap_or_default()
                });
            self.send_region(
                json!({"type":"region_update","regionId":id,"field":key,"value":value,"expectedRevision":revision}),
                "update",
                Some(id.into()),
                Some(key.into()),
                Some(raw),
            );
        }
    }

    pub(super) fn delete_region(&mut self, id: &str) {
        if self.region_builder.pending.is_none() {
            let revision = self.region_builder.entry_revision.take();
            self.send_region(
                json!({"type":"region_delete","regionId":id,"expectedRevision":revision}),
                "delete",
                Some(id.into()),
                None,
                None,
            );
        }
    }

    pub(super) fn adjust_region(&mut self, adjustment: browser::PropertyKey) {
        self.region_builder.entry_revision = None;
        let Screen::BuilderRegion { id } = &self.screen else {
            return;
        };
        let Some(key) = self.menu.selected() else {
            return;
        };
        if descriptor(self, &key)["valueType"] != "number" {
            return;
        }
        self.region_builder
            .steps
            .push_back((id.clone(), key, adjustment));
        self.next_region_step();
    }

    fn next_region_step(&mut self) {
        while self.region_builder.pending.is_none() {
            let Some((id, key, adjustment)) = self.region_builder.steps.pop_front() else {
                return;
            };
            if self.screen != (Screen::BuilderRegion { id: id.clone() }) {
                self.region_builder.steps.clear();
                return;
            }
            let entry = descriptor(self, &key);
            let Some(change) = browser::adjust(&entry["value"], &entry, adjustment) else {
                continue;
            };
            if change.hit_boundary {
                self.ui_cue(crate::sound::UiCue::Cancel);
                continue;
            }
            let revision = self
                .state
                .regions
                .get(&id)
                .map(|region| region["editor"]["revision"].clone());
            self.send_region(json!({"type":"region_update","regionId":id,"field":key,"value":change.value,"expectedRevision":revision}), "update", Some(id), Some(key), None);
        }
    }

    pub(super) fn region_result(&mut self, packet: &Value) -> bool {
        if packet["type"] != "region_action_result"
            || self
                .region_builder
                .pending
                .as_ref()
                .is_none_or(|pending| packet["requestId"] != pending.request_id)
        {
            return false;
        }
        let pending = self.region_builder.pending.take().unwrap();
        if packet["ok"] == true {
            if pending.operation == "add" {
                if self.screen == Screen::BuilderRegions
                    && let Some(id) = packet["regionId"].as_str()
                {
                    self.open_screen(Screen::BuilderRegion { id: id.into() });
                }
                self.say("Region created.", true);
            } else if pending.operation == "delete" {
                if matches!(self.screen, Screen::Grid | Screen::BuilderRegion { .. })
                    && self.grid.has_focus()
                {
                    self.open_screen(Screen::BuilderRegions);
                }
                self.say("Region deleted.", true);
            } else if let (Some(id), Some(key)) = (pending.region_id, pending.property) {
                if pending.draft.as_ref().is_some_and(|draft| {
                    self.region_builder.drafts.get(&(id.clone(), key.clone())) == Some(draft)
                }) {
                    self.region_builder
                        .drafts
                        .remove(&(id.clone(), key.clone()));
                }
                if let Some(region) = self.state.regions.get(&id) {
                    self.say(&value(region, &key), true);
                }
            }
        } else {
            self.region_builder.steps.clear();
            if let Some(message) = packet["message"].as_str() {
                self.say(message, true);
            }
        }
        self.next_region_step();
        self.refresh_screen();
        true
    }
}
