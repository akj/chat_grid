//! Shared native presentation for server-projected walls, doors and ambiances.
use super::{
    App,
    browser::{self, Row, Screen},
    builder, dialogs,
};
use crate::sound::UiCue;
use serde_json::{Value, json};
use std::collections::{BTreeMap, VecDeque};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Kind {
    Wall,
    Door,
    Ambiance,
}
impl Kind {
    pub(super) fn key(self) -> &'static str {
        match self {
            Self::Wall => "wall",
            Self::Door => "door",
            Self::Ambiance => "ambiance",
        }
    }
    pub(super) fn category_key(self) -> &'static str {
        if self == Self::Door {
            "wall"
        } else {
            self.key()
        }
    }
    pub(super) fn title(self) -> &'static str {
        match self {
            Self::Wall => "Walls",
            Self::Door => "Doors",
            Self::Ambiance => "Ambiances",
        }
    }
}
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Target {
    pub kind: Kind,
    pub id: String,
    pub parent: Option<String>,
}
#[derive(Clone, Copy)]
enum Inspect {
    Edit,
    Parent,
    Placement,
}
#[derive(Default)]
pub(super) struct Editor {
    target: Option<Target>,
    projection: Value,
    pending: Option<Pending>,
    edits: VecDeque<Edit>,
    drafts: BTreeMap<(Target, String), String>,
    placements: BTreeMap<String, String>,
    wall_draft: BTreeMap<String, Value>,
    pub pin: super::pin_entry::Entry,
}
struct Pending {
    id: String,
    operation: Operation,
    origin: Screen,
    raw: Option<String>,
    feedback: UiCue,
}
enum Operation {
    Inspect(Target, Inspect),
    Field(Target, String),
    Add(Kind),
    DoorCreate(String),
    Delete(Target),
}
enum Edit {
    Step(Target, String, browser::PropertyKey),
    Value(Target, String, Value, UiCue),
}
pub(super) enum Confirmation {
    Delete(Target),
    ClearPin(Target),
}

fn allowed(app: &App, kind: Kind) -> bool {
    app.state.builder_category_available(kind.category_key())
        && browser::server_supports(&app.state, "builder_authoring")
}
pub(super) fn screen_category(screen: &Screen) -> Option<Kind> {
    match screen {
        Screen::WorldObjects { kind }
        | Screen::WorldObject {
            target: Target { kind, .. },
            ..
        } => Some(*kind),
        Screen::WorldOptions {
            target: Some(target),
            ..
        } => Some(target.kind),
        Screen::WallDoors { .. }
        | Screen::WallPlacement
        | Screen::WorldOptions { target: None, .. } => Some(Kind::Wall),
        _ => None,
    }
}
fn descriptor(app: &App, kind: Kind, key: &str) -> Value {
    builder::catalog_for(app, kind.key())
        .iter()
        .find(|row| row["id"] == key)
        .cloned()
        .unwrap_or_default()
}
pub(super) fn field(app: &App, key: &str) -> Value {
    app.entity_builder.projection["fields"]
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
                .and_then(|values| values.iter().find(|value| value["id"] == row["value"]))
                .and_then(|value| value["label"].as_str())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| browser::value_label(&row["value"]))
}
fn list_screen(target: &Target) -> Screen {
    if target.kind == Kind::Door {
        Screen::WallDoors {
            wall_id: target.parent.clone().unwrap_or_default(),
        }
    } else {
        Screen::WorldObjects { kind: target.kind }
    }
}
fn object_screen(target: Target) -> Screen {
    Screen::WorldObject {
        target,
        properties: false,
    }
}
fn pin_setup_required(packet: &Value, key: &str) -> bool {
    packet["pinSetupRequired"] == true && key == "unlockMode"
}
fn exists(app: &App, target: &Target) -> bool {
    match target.kind {
        Kind::Wall => app.state.structures.contains_key(&target.id),
        Kind::Ambiance => app.state.ambiances.contains_key(&target.id),
        Kind::Door => app
            .state
            .structures
            .get(target.parent.as_deref().unwrap_or_default())
            .and_then(|wall| wall["doors"].as_array())
            .is_some_and(|doors| doors.iter().any(|door| door["id"] == target.id)),
    }
}

pub(super) fn rows(app: &App, screen: &Screen) -> Option<Vec<Row>> {
    let category = screen_category(screen)?;
    if !allowed(app, category) {
        return Some(vec![]);
    }
    Some(match screen {
        Screen::WorldObjects { kind } => {
            let mut rows = builder::catalog_for(app, kind.key())
                .iter()
                .filter(|row| row["context"] == "list")
                .map(|row| {
                    browser::row(
                        browser::text(row, "id"),
                        browser::text(row, "label"),
                        browser::text(row, "tooltip"),
                    )
                })
                .collect::<Vec<_>>();
            let mut objects = match kind {
                Kind::Wall => app.state.structures.values().collect::<Vec<_>>(),
                Kind::Ambiance => app.state.ambiances.values().collect::<Vec<_>>(),
                Kind::Door => vec![],
            };
            objects.sort_by(|a, b| browser::compare_builder_sort_keys(a, b));
            rows.extend(objects.into_iter().map(|entity| {
                browser::row(
                    browser::text(entity, "id"),
                    if *kind == Kind::Wall {
                        format!(
                            "{}, {} at {}, {}, elevation {}, {} edges",
                            browser::text(entity, "title"),
                            browser::text(entity, "orientation"),
                            entity["startX"],
                            entity["startY"],
                            entity["floorZ"],
                            entity["length"]
                        )
                    } else {
                        format!(
                            "{}, {}, {} to {}, {}, elevation {}",
                            browser::text(entity, "name"),
                            entity["startX"],
                            entity["startY"],
                            entity["endX"],
                            entity["endY"],
                            entity["floorZ"]
                        )
                    },
                    "Enter edits this object.",
                )
            }));
            rows
        }
        Screen::WallDoors { wall_id } => {
            let Some(wall) = app.state.structures.get(wall_id) else {
                return Some(vec![]);
            };
            let add = descriptor(app, Kind::Door, "add");
            let mut rows = vec![browser::row(
                "add",
                browser::text(&add, "label"),
                browser::text(&add, "tooltip"),
            )];
            let mut doors = wall["doors"].as_array().cloned().unwrap_or_default();
            doors.sort_by_key(|door| door["offset"].as_i64());
            rows.extend(doors.iter().map(|door| {
                browser::row(
                    browser::text(door, "id"),
                    format!("{}, edge {}", browser::text(door, "title"), door["offset"]),
                    "Enter edits this door.",
                )
            }));
            rows
        }
        Screen::WallPlacement => ["type", "direction", "add"]
            .into_iter()
            .map(|key| {
                let mut entry = descriptor(app, Kind::Wall, key);
                if key != "add" {
                    entry["value"] = app
                        .entity_builder
                        .wall_draft
                        .get(key)
                        .cloned()
                        .unwrap_or_default();
                }
                browser::row(
                    key,
                    if key == "add" {
                        browser::text(&entry, "label").into()
                    } else {
                        format!("{}: {}", browser::text(&entry, "label"), display(&entry))
                    },
                    &if key == "add" {
                        browser::text(&entry, "tooltip").into()
                    } else {
                        browser::property_help(&entry, true)
                    },
                )
            })
            .collect(),
        Screen::WorldObject { target, properties } => {
            let pending_delete=app.entity_builder.pending.as_ref().is_some_and(|pending|matches!(&pending.operation,Operation::Delete(selected) if selected==target));
            if app.entity_builder.target.as_ref() != Some(target)
                || (!exists(app, target) && !pending_delete)
            {
                return Some(vec![]);
            }
            app.entity_builder.projection["fields"]
                .as_array()
                .map_or_else(Vec::new, |fields| {
                    fields
                        .iter()
                        .filter(|row| {
                            let property = matches!(
                                browser::text(row, "id"),
                                "soundTransmission" | "occlusionLowpassHz" | "contactSound"
                            );
                            target.kind != Kind::Wall || property == *properties
                        })
                        .map(|entry| {
                            let action =
                                !entry["valueType"].is_string() || entry["valueType"] == "action";
                            let mut label = browser::text(entry, "label").to_owned();
                            if !action || entry["id"] == "pin" {
                                label = format!("{label}: {}", display(entry));
                            }
                            browser::row(
                                browser::text(entry, "id"),
                                label,
                                &if action {
                                    browser::text(entry, "tooltip").into()
                                } else {
                                    browser::property_help(entry, true)
                                },
                            )
                        })
                        .collect()
                })
        }
        Screen::WorldOptions { options, .. } => options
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
        _ => unreachable!(),
    })
}

impl App {
    pub(super) fn entity_select(&mut self, screen: Screen, key: &str) -> bool {
        let Some(category) = screen_category(&screen) else {
            return false;
        };
        if !allowed(self, category) {
            self.say(
                "World Builder permission or a grid update is required.",
                true,
            );
            return true;
        }
        if self.entity_builder.pending.is_some() {
            return true;
        }
        match screen {
            Screen::WorldObjects { kind } => {
                if key == "add" {
                    if kind == Kind::Wall {
                        self.entity_builder.wall_draft.clear();
                        for field in ["type", "direction"] {
                            let entry = descriptor(self, kind, field);
                            if let Some(value) = entry["options"]
                                .as_array()
                                .and_then(|values| values.first())
                                .and_then(|value| value.get("id"))
                            {
                                self.entity_builder
                                    .wall_draft
                                    .insert(field.into(), value.clone());
                            }
                        }
                        self.open_screen(Screen::WallPlacement);
                    } else {
                        self.send_entity(
                            json!({"type":"ambiance_add"}),
                            Operation::Add(kind),
                            None,
                            UiCue::Confirm,
                        );
                    }
                } else {
                    self.inspect_entity(
                        Target {
                            kind,
                            id: key.into(),
                            parent: None,
                        },
                        Inspect::Edit,
                    );
                }
            }
            Screen::WallPlacement => {
                if key == "add" {
                    self.send_entity(json!({"type":"structure_add_wall","preset":self.entity_builder.wall_draft.get("type"),"direction":self.entity_builder.wall_draft.get("direction")}),Operation::Add(Kind::Wall),None,UiCue::Confirm);
                } else {
                    let entry = descriptor(self, Kind::Wall, key);
                    self.open_screen(Screen::WorldOptions {
                        target: None,
                        key: key.into(),
                        options: entry["options"].as_array().cloned().unwrap_or_default(),
                        properties: false,
                    });
                }
            }
            Screen::WallDoors { wall_id } => {
                if key == "add" {
                    self.inspect_entity(
                        Target {
                            kind: Kind::Wall,
                            id: wall_id,
                            parent: None,
                        },
                        Inspect::Placement,
                    );
                } else {
                    self.inspect_entity(
                        Target {
                            kind: Kind::Door,
                            id: key.into(),
                            parent: Some(wall_id),
                        },
                        Inspect::Edit,
                    );
                }
            }
            Screen::WorldObject { target, properties } => {
                let entry = field(self, key);
                match key {
                    "properties" => self.open_screen(Screen::WorldObject {
                        target,
                        properties: true,
                    }),
                    "doors" => self.open_screen(Screen::WallDoors { wall_id: target.id }),
                    "delete" => {
                        let packet = match target.kind {
                            Kind::Wall => {
                                json!({"type":"structure_delete","structureId":target.id})
                            }
                            Kind::Ambiance => {
                                json!({"type":"ambiance_delete","ambianceId":target.id})
                            }
                            Kind::Door => {
                                json!({"type":"door_action","action":"remove","structureId":target.parent,"doorId":target.id,"revision":self.entity_builder.projection["entity"]["revision"]})
                            }
                        };
                        self.request_dialog(dialogs::Request::EntityConfirmation {
                            title: browser::text(&entry, "label").into(),
                            message: "Delete this object?".into(),
                            packet,
                            operation: Confirmation::Delete(target),
                        });
                    }
                    "pin" => self.start_builder_pin(target, properties),
                    "clearPin" => {
                        let packet = self.entity_field_packet(&target, key, Value::Null);
                        self.request_dialog(dialogs::Request::EntityConfirmation {
                            title: "Clear PIN?".into(),
                            message: "Remove this PIN and disable the keypad?".into(),
                            packet,
                            operation: Confirmation::ClearPin(target),
                        });
                    }
                    _ => {
                        if let Some(options) = entry["options"]
                            .as_array()
                            .filter(|values| !values.is_empty())
                        {
                            self.open_screen(Screen::WorldOptions {
                                target: Some(target),
                                key: key.into(),
                                options: options.clone(),
                                properties,
                            });
                        } else if entry["valueType"] == "boolean" {
                            self.queue_entity(Edit::Value(
                                target,
                                key.into(),
                                json!(!entry["value"].as_bool().unwrap_or_default()),
                                UiCue::Confirm,
                            ));
                        } else if entry["valueType"].is_string() && entry["valueType"] != "action" {
                            self.request_dialog(dialogs::Request::Text {
                                title: browser::text(&entry, "label").into(),
                                label: browser::text(&entry, "label").into(),
                                initial: self
                                    .entity_builder
                                    .drafts
                                    .get(&(target.clone(), key.into()))
                                    .cloned()
                                    .unwrap_or_else(|| browser::value_label(&entry["value"])),
                                maximum: entry["maxLength"].as_u64().unwrap_or_default() as usize,
                                controls: chatgrid::property_controls::NumericEntry::from_field(
                                    &entry,
                                    entry["value"].clone(),
                                ),
                                action: dialogs::TextAction::EntityProperty {
                                    target,
                                    key: key.into(),
                                    numeric: entry["valueType"] == "number",
                                },
                            });
                        }
                    }
                }
            }
            Screen::WorldOptions {
                target,
                key: field,
                options,
                properties,
            } => {
                if let Some(option) = key
                    .parse::<usize>()
                    .ok()
                    .and_then(|index| options.get(index))
                {
                    let value = option.get("id").unwrap_or(option).clone();
                    if let Some(target) = target {
                        self.open_screen_key(
                            Screen::WorldObject {
                                target: target.clone(),
                                properties,
                            },
                            &field,
                        );
                        self.queue_entity(Edit::Value(target, field, value, UiCue::Confirm));
                    } else {
                        self.entity_builder.wall_draft.insert(field.clone(), value);
                        self.open_screen_key(Screen::WallPlacement, &field);
                        self.ui_cue(UiCue::Confirm);
                    }
                }
            }
            _ => unreachable!(),
        }
        true
    }
    pub(super) fn entity_parent_wall(&mut self, wall_id: String) {
        self.entity_builder.pending = None;
        self.entity_builder.edits.clear();
        self.inspect_entity(
            Target {
                kind: Kind::Wall,
                id: wall_id,
                parent: None,
            },
            Inspect::Parent,
        );
    }
    fn inspect_entity(&mut self, target: Target, purpose: Inspect) {
        self.send_entity(json!({"type":"builder_authoring","action":"inspect","kind":target.kind.key(),"targetId":target.id,"parentId":target.parent}),Operation::Inspect(target,purpose),None,UiCue::Confirm);
    }
    fn send_entity(
        &mut self,
        mut packet: Value,
        operation: Operation,
        raw: Option<String>,
        feedback: UiCue,
    ) {
        let category = match &operation {
            Operation::Inspect(target, _)
            | Operation::Field(target, _)
            | Operation::Delete(target) => target.kind,
            Operation::Add(kind) => *kind,
            Operation::DoorCreate(_) => Kind::Wall,
        };
        if !allowed(self, category) {
            return;
        }
        let id = self.next_request_id("world-editor");
        packet["requestId"] = json!(id);
        if self.send(packet) {
            self.entity_builder.pending = Some(Pending {
                id,
                operation,
                origin: self.screen.clone(),
                raw,
                feedback,
            });
        }
    }
    fn entity_field_packet(&self, target: &Target, key: &str, value: Value) -> Value {
        json!({"type":"builder_authoring","action":"set","kind":target.kind.key(),"targetId":target.id,"parentId":target.parent,"expectedRevision":self.entity_builder.projection["revision"],"field":key,"value":value})
    }
    pub(super) fn entity_confirmation(&mut self, packet: Value, operation: Confirmation) {
        match operation {
            Confirmation::Delete(target) => {
                self.send_entity(packet, Operation::Delete(target), None, UiCue::Confirm)
            }
            Confirmation::ClearPin(target) => self.send_entity(
                packet,
                Operation::Field(target, "clearPin".into()),
                None,
                UiCue::Confirm,
            ),
        }
    }
    pub(super) fn entity_text(&mut self, target: Target, key: &str, text: String, numeric: bool) {
        self.entity_builder
            .drafts
            .insert((target.clone(), key.into()), text.clone());
        match dialogs::parse_property_text(&text, numeric) {
            Ok(value) => self.queue_entity(Edit::Value(target, key.into(), value, UiCue::Confirm)),
            Err(message) => {
                self.ui_cue(UiCue::Cancel);
                self.say(message, true);
            }
        }
    }
    pub(super) fn create_entity_door(&mut self, wall_id: String, revision: String, text: String) {
        self.entity_builder
            .placements
            .insert(wall_id.clone(), text.clone());
        match dialogs::parse_property_text(&text,true) {
            Ok(value)=>self.send_entity(json!({"type":"builder_authoring","action":"create","kind":"door","parentId":wall_id,"expectedRevision":revision,"value":value}),Operation::DoorCreate(wall_id),Some(text),UiCue::Confirm),
            Err(message)=>{self.ui_cue(UiCue::Cancel);self.say(message,true);}
        }
    }
    pub(super) fn adjust_entity(&mut self, delta: browser::PropertyKey) {
        let Some(key) = self.menu.selected() else {
            return;
        };
        match self.screen.clone() {
            Screen::WorldObject { target, .. } => self.queue_entity(Edit::Step(target, key, delta)),
            Screen::WallPlacement => {
                let entry = descriptor(self, Kind::Wall, &key);
                let value = self
                    .entity_builder
                    .wall_draft
                    .get(&key)
                    .cloned()
                    .unwrap_or_default();
                if let Some(change) =
                    browser::adjust(&value, &browser::control_metadata(entry.clone()), delta)
                {
                    if change.hit_boundary {
                        self.ui_cue(UiCue::Cancel);
                        return;
                    }
                    let value = change.value;
                    self.entity_builder
                        .wall_draft
                        .insert(key.clone(), value.clone());
                    let mut entry = entry;
                    entry["value"] = value;
                    self.ui_cue(UiCue::Blip);
                    self.say(&display(&entry), true);
                    self.refresh_screen();
                }
            }
            _ => {}
        }
    }
    fn queue_entity(&mut self, edit: Edit) {
        self.entity_builder.edits.push_back(edit);
        self.next_entity_edit();
    }
    fn next_entity_edit(&mut self) {
        if self.entity_builder.pending.is_some() {
            return;
        }
        if let Some(edit) = self.entity_builder.edits.pop_front() {
            let (target, key, value, operation, feedback) = match edit {
                Edit::Value(target, key, value, feedback) => (target, key, value, None, feedback),
                Edit::Step(target, key, delta) => (
                    target,
                    key,
                    Value::Null,
                    Some(delta.operation()),
                    UiCue::Blip,
                ),
            };
            if !matches!(&self.screen,Screen::WorldObject{target:selected,..} if *selected==target)
            {
                self.entity_builder.edits.clear();
                return;
            }
            let mut packet = self.entity_field_packet(&target, &key, value);
            if let Some(operation) = operation {
                packet["operation"] = json!(operation);
                packet.as_object_mut().unwrap().remove("value");
            }
            let raw = self
                .entity_builder
                .drafts
                .get(&(target.clone(), key.clone()))
                .cloned();
            self.send_entity(packet, Operation::Field(target, key), raw, feedback);
        }
    }
    pub(super) fn send_entity_pin(&mut self, target: Target, pin: String) {
        let mut packet = self.entity_field_packet(&target, "pin", Value::Null);
        packet["pin"] = json!(pin);
        self.send_entity(
            packet,
            Operation::Field(target, "pin".into()),
            None,
            UiCue::Confirm,
        );
    }
    pub(super) fn entity_target_available(&self, target: &Target) -> bool {
        allowed(self, target.kind) && exists(self, target)
    }
    pub(super) fn cancel_entity_navigation(&mut self, next: &Screen) {
        if *next != self.screen {
            self.entity_builder.pending = None;
            self.entity_builder.edits.clear();
        }
    }
    pub(super) fn entity_result(&mut self, packet: &Value) -> bool {
        let Some(pending) = self.entity_builder.pending.as_ref() else {
            return false;
        };
        let expected = match pending.operation {
            Operation::Inspect(..) | Operation::Field(..) | Operation::DoorCreate(..) => {
                "builder_authoring_result"
            }
            Operation::Add(Kind::Wall)
            | Operation::Delete(Target {
                kind: Kind::Wall, ..
            }) => "structure_action_result",
            Operation::Add(Kind::Ambiance)
            | Operation::Delete(Target {
                kind: Kind::Ambiance,
                ..
            }) => "ambiance_action_result",
            Operation::Delete(Target {
                kind: Kind::Door, ..
            }) => "door_action_result",
            Operation::Add(Kind::Door) => return false,
        };
        if packet["type"] != expected || packet["requestId"] != pending.id {
            return false;
        }
        let pending = self.entity_builder.pending.take().unwrap();
        let active = self.screen == pending.origin;
        let properties = matches!(
            &pending.origin,
            Screen::WorldObject {
                properties: true,
                ..
            }
        );
        let ok = packet["ok"] == true;
        if !ok {
            self.entity_builder.edits.clear();
        }
        if packet["entity"].is_object() && packet["fields"].is_array() {
            self.entity_builder.projection = packet.clone();
        }
        match pending.operation {
            Operation::Inspect(target, purpose) => {
                self.entity_builder.target = Some(target.clone());
                if active && ok {
                    if matches!(purpose, Inspect::Edit) {
                        self.open_screen(object_screen(target));
                    } else if matches!(purpose, Inspect::Parent) {
                        self.open_screen_key(object_screen(target), "doors");
                    } else {
                        let placement = &packet["placement"];
                        if placement["options"].as_array().is_none_or(Vec::is_empty) {
                            self.say("No available edges on this wall.", true);
                            return true;
                        }
                        self.request_dialog(dialogs::Request::Text {
                            title: "Door position".into(),
                            label: browser::text(placement, "label").into(),
                            initial: self
                                .entity_builder
                                .placements
                                .get(&target.id)
                                .cloned()
                                .unwrap_or_else(|| browser::value_label(&placement["value"])),
                            maximum: placement["maxLength"].as_u64().unwrap_or_default() as usize,
                            controls: chatgrid::property_controls::NumericEntry::from_field(
                                placement,
                                placement["value"].clone(),
                            ),
                            action: dialogs::TextAction::DoorPlacement {
                                wall_id: target.id,
                                revision: browser::text(packet, "revision").into(),
                            },
                        });
                    }
                }
            }
            Operation::Field(target, key) => {
                if ok
                    && pending.raw.as_ref().is_some_and(|raw| {
                        self.entity_builder
                            .drafts
                            .get(&(target.clone(), key.clone()))
                            == Some(raw)
                    })
                {
                    self.entity_builder
                        .drafts
                        .remove(&(target.clone(), key.clone()));
                }
                if key == "pin" {
                    self.finish_builder_pin(ok);
                } else if active && ok && pin_setup_required(packet, &key) {
                    self.start_builder_pin(target, properties);
                } else if active && !self.dialog_active && ok {
                    self.ui_cue(pending.feedback);
                    self.say(
                        &if key == "clearPin" {
                            "None".into()
                        } else {
                            display(&field(self, &key))
                        },
                        true,
                    );
                }
            }
            Operation::Add(kind) => {
                if active && ok {
                    let key = if kind == Kind::Wall {
                        "structureId"
                    } else {
                        "ambianceId"
                    };
                    self.inspect_entity(
                        Target {
                            kind,
                            id: browser::text(packet, key).into(),
                            parent: None,
                        },
                        Inspect::Edit,
                    );
                    self.ui_cue(UiCue::Confirm);
                    self.say(browser::text(packet, "message"), true);
                }
            }
            Operation::DoorCreate(wall_id) => {
                if active && ok {
                    if pending.raw.as_ref().is_some_and(|raw| {
                        self.entity_builder.placements.get(&wall_id) == Some(raw)
                    }) {
                        self.entity_builder.placements.remove(&wall_id);
                    }
                    let target = Target {
                        kind: Kind::Door,
                        id: browser::text(packet, "targetId").into(),
                        parent: Some(wall_id),
                    };
                    self.entity_builder.target = Some(target.clone());
                    self.open_screen(object_screen(target));
                    self.ui_cue(UiCue::Confirm);
                }
            }
            Operation::Delete(target) => {
                if active && ok {
                    self.open_screen(list_screen(&target));
                    self.ui_cue(UiCue::Confirm);
                    self.say(browser::text(packet, "message"), true);
                }
            }
        }
        if active && !ok {
            self.ui_cue(UiCue::Cancel);
            self.say(
                packet["message"].as_str().unwrap_or("World edit failed."),
                true,
            );
        }
        self.next_entity_edit();
        self.refresh_screen();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::{Kind, Screen, Target, pin_setup_required};
    use serde_json::json;

    #[test]
    fn builder_options_keep_the_category_of_the_editor_that_opened_them() {
        assert_eq!(Screen::WallPlacement.builder_category(), Some("wall"));
        for (kind, category) in [
            (None, "wall"),
            (Some(Kind::Door), "wall"),
            (Some(Kind::Ambiance), "ambiance"),
        ] {
            let screen = Screen::WorldOptions {
                target: kind.map(|kind| Target {
                    kind,
                    id: "selected".into(),
                    parent: None,
                }),
                key: "type".into(),
                options: vec![],
                properties: false,
            };
            assert_eq!(screen.builder_category(), Some(category));
        }
        assert_eq!(Screen::Grid.builder_category(), None);
    }

    #[test]
    fn native_pin_prompt_follows_the_server_result_for_any_door_snapshot() {
        let result = json!({"pinSetupRequired": true});
        assert!(pin_setup_required(&result, "unlockMode"));
        assert!(!pin_setup_required(&result, "keypadSides"));
        assert!(!pin_setup_required(
            &json!({"pinSetupRequired": false}),
            "unlockMode"
        ));
    }
}
