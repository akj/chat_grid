//! Snapshot-backed native list rows and property descriptions.
use super::entity_builder::{Kind, Target};

use chatgrid::session::{Player, SessionState};
use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Screen {
    Admin(super::admin::Page),
    Grid,
    MapItems {
        x: i32,
        y: i32,
        z: i32,
    },
    GridCommands,
    VoiceEffects,
    PianoCommands {
        item_id: String,
        recording_state: String,
    },
    ElevatorFloors {
        item_id: String,
    },
    Users,
    UserActions {
        user_id: String,
    },
    Items,
    SelectItem {
        purpose: ItemPurpose,
    },
    AddItems,
    PropertyOptions {
        expected_version: Option<u64>,
        item_id: String,
        key: String,
        options: Vec<Value>,
    },
    ItemActions {
        item_id: String,
    },
    Properties {
        item_id: String,
        inspect: bool,
    },
    Targets {
        item_id: String,
        action: String,
        users: Vec<Value>,
    },
    Whiteboard {
        item_id: String,
    },
    WorldObjects {
        kind: Kind,
    },
    WorldObject {
        target: Target,
        properties: bool,
    },
    WorldOptions {
        target: Option<Target>,
        key: String,
        options: Vec<Value>,
        properties: bool,
    },
    WallDoors {
        wall_id: String,
    },
    WallPlacement,
    Builder,
    BuilderPlatforms,
    BuilderRegions,
    BuilderTravelators,
    BuilderTravelator,
    TravelatorOptions {
        key: String,
        options: Vec<Value>,
    },
    BuilderRegion {
        id: String,
    },
    Checkpoints(super::checkpoints::Page),
    BuilderPlatform {
        id: Option<String>,
    },
    BuilderOptions {
        key: String,
        options: Vec<Value>,
    },
    WhiteboardEntry {
        item_id: String,
        entry_id: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum ItemPurpose {
    Use,
    SecondaryUse,
    Edit,
    Inspect,
    Manage,
    Pickup,
}

#[derive(Clone, Debug)]
pub(super) struct Row {
    pub id: String,
    pub label: String,
    pub tooltip: String,
    pub target: Option<SelectionTarget>,
}

#[derive(Clone, Debug)]
pub(super) enum SelectionTarget {
    Item(String),
    Door(chatgrid::door_input::DoorTarget),
}

#[derive(Clone, Debug)]
pub(super) struct NearbyDoor {
    pub target: chatgrid::door_input::DoorTarget,
    pub label: String,
}

pub(super) fn row(id: &str, label: impl Into<String>, tooltip: &str) -> Row {
    Row {
        id: id.into(),
        label: label.into(),
        tooltip: tooltip.into(),
        target: None,
    }
}

pub(super) fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

pub(super) fn server_supports(state: &SessionState, capability: &str) -> bool {
    state
        .welcome
        .as_ref()
        .and_then(|welcome| welcome["serverInfo"]["capabilities"].as_array())
        .is_some_and(|capabilities| capabilities.iter().any(|value| value == capability))
}

pub(super) fn permitted(state: &SessionState, permission: &str) -> bool {
    !permission.is_empty() && state.permissions.iter().any(|value| value == permission)
}

pub(super) fn item_permitted(state: &SessionState, item: &Value, action: &str) -> bool {
    permitted(state, &format!("item.{action}.any"))
        || (owned(state, item) && permitted(state, &format!("item.{action}.own")))
}

fn owned(state: &SessionState, item: &Value) -> bool {
    let user_id = state
        .welcome
        .as_ref()
        .and_then(|welcome| welcome["auth"]["userId"].as_str());
    user_id.is_some_and(|id| !id.is_empty() && item["createdBy"] == id)
}

/// Editing follows grants, capabilities and carrier state without requiring the item's square.
pub(super) fn can_edit_item(state: &SessionState, item: &Value) -> bool {
    capability(item, "editable")
        && item_permitted(state, item, "edit")
        && (item["carrierId"].is_null() || held(state, item))
}

pub(super) fn held(state: &SessionState, item: &Value) -> bool {
    state
        .player
        .as_ref()
        .is_some_and(|player| item["carrierId"] == player.id)
}

pub(super) fn on_item(player: &Player, item: &Value) -> bool {
    item_at(item, player.x, player.y, player.z)
}

fn within_item_axis(item: &Value, start: &str, end: &str, pos: i32) -> bool {
    item[start]
        .as_i64()
        .is_some_and(|min| (min..=item[end].as_i64().unwrap_or(min)).contains(&i64::from(pos)))
}

pub(super) fn item_on_floor(item: &Value, z: i32) -> bool {
    item["carrierId"].is_null()
        && match item["params"]["floorZs"].as_array() {
            Some(stops) => stops.iter().any(|stop| stop.as_i64() == Some(i64::from(z))),
            None => within_item_axis(item, "z", "endZ", z),
        }
}

pub(super) fn item_at(item: &Value, x: i32, y: i32, z: i32) -> bool {
    if !item_on_floor(item, z) {
        return false;
    }
    if ["endX", "endY", "endZ"]
        .iter()
        .all(|key| item[*key].is_null())
        && let Some(offsets) = item["occupiedOffsets"].as_array()
    {
        let dx = item["x"]
            .as_i64()
            .and_then(|start| i64::from(x).checked_sub(start));
        let dy = item["y"]
            .as_i64()
            .and_then(|start| i64::from(y).checked_sub(start));
        return offsets.iter().any(|offset| {
            dx.is_some() && dy.is_some() && dx == offset["x"].as_i64() && dy == offset["y"].as_i64()
        });
    }
    within_item_axis(item, "x", "endX", x) && within_item_axis(item, "y", "endY", y)
}

pub(super) fn available_here(state: &SessionState, item: &Value) -> bool {
    held(state, item)
        || state
            .player
            .as_ref()
            .is_some_and(|player| on_item(player, item))
}

fn capability(item: &Value, name: &str) -> bool {
    item["capabilities"]
        .as_array()
        .is_some_and(|values| values.iter().any(|value| value == name))
}

pub(super) fn item_type<'a>(state: &'a SessionState, item: &Value) -> Option<&'a Value> {
    catalog(state).find(|definition| definition["type"] == item["type"])
}

fn catalog(state: &SessionState) -> impl Iterator<Item = &Value> {
    state
        .welcome
        .as_ref()
        .and_then(|welcome| welcome["uiDefinitions"]["itemTypes"].as_array())
        .into_iter()
        .flatten()
}

pub(super) fn properties(state: &SessionState, item: &Value, inspect: bool) -> Vec<String> {
    let Some(definition) = item_type(state, item) else {
        return vec![];
    };
    let mut keys: Vec<String> = if let Some(fields) = item["editorFields"].as_array() {
        fields
            .iter()
            .filter_map(|field| field["id"].as_str())
            .map(str::to_owned)
            .collect()
    } else {
        definition["editableProperties"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .filter(|key| property_visible(item, &definition["propertyMetadata"][key]))
            .collect()
    };
    keys.retain(|key| {
        matches!(
            definition["propertyMetadata"][key]["valueType"].as_str(),
            None | Some("boolean" | "text" | "number" | "list" | "sound")
        )
    });
    if inspect && let Some(display) = item["display"].as_object() {
        keys.extend(
            display
                .keys()
                .filter(|key| !keys.contains(key))
                .cloned()
                .collect::<Vec<_>>(),
        );
    }
    keys
}

fn property_visible(item: &Value, metadata: &Value) -> bool {
    metadata["visibleWhen"]
        .as_object()
        .is_none_or(|conditions| {
            conditions.iter().all(|(key, value)| {
                let current = property_value(item, key);
                if let Some(expected) = value.as_str().and_then(|value| value.strip_prefix('!')) {
                    current.as_str().is_some_and(|current| {
                        current.trim() != expected
                            && !(key == "emitSound" && expected.is_empty() && current == "none")
                    })
                } else {
                    current == *value
                }
            })
        })
}

pub(super) fn property_value(item: &Value, key: &str) -> Value {
    if let Some(value) = super::item_fields::value(item, key) {
        return value;
    }
    if key == "title" {
        return item["title"].clone();
    }
    if let Some(value) = item["params"].get(key) {
        return value.clone();
    }
    if let Some(value) = item["display"].get(key) {
        if let Some(number) = value.as_str().and_then(|text| text.parse::<f64>().ok()) {
            return number_value(number);
        }
        return value.clone();
    }
    item.get(key).cloned().unwrap_or(Value::Null)
}

pub(super) fn number_value(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < i64::MAX as f64 {
        json!(value as i64)
    } else {
        json!(value)
    }
}

pub(super) fn value_label(value: &Value) -> String {
    match value {
        Value::Null => "none".into(),
        Value::Bool(value) => if *value { "on" } else { "off" }.into(),
        Value::String(value) => {
            if value.is_empty() {
                "none".into()
            } else {
                value.clone()
            }
        }
        _ => value.to_string(),
    }
}

pub(super) fn property_label(key: &str, metadata: &Value) -> String {
    if let Some(label) = metadata["label"].as_str() {
        return label.into();
    }
    let mut label = String::new();
    for character in key.chars() {
        if label.is_empty() {
            label.extend(character.to_uppercase());
        } else if character.is_uppercase() {
            label.push(' ');
            label.extend(character.to_lowercase());
        } else {
            label.push(character);
        }
    }
    label
}

/// Adapt server-labelled choices for the shared value/help controls.
pub(super) fn control_metadata(mut metadata: Value) -> Value {
    if let Some(options) = metadata["options"].as_array() {
        metadata["options"] = json!(
            options
                .iter()
                .map(|option| option.get("id").unwrap_or(option).clone())
                .collect::<Vec<_>>()
        );
    }
    metadata
}

pub(super) fn property_help(metadata: &Value, editable: bool) -> String {
    property_help_for(metadata, editable, true)
}

pub(super) fn property_help_for(metadata: &Value, editable: bool, enter_edits: bool) -> String {
    let mut parts = vec![text(metadata, "tooltip").to_owned()];
    if let Some(value_type) = metadata["valueType"].as_str() {
        parts.push(format!("Type: {value_type}."));
    }
    if let Some(minimum) = metadata["range"]["min"].as_f64()
        && let Some(maximum) = metadata["range"]["max"].as_f64()
    {
        parts.push(format!(
            "Range {minimum} to {maximum}, step {}.",
            metadata["range"]["step"].as_f64().unwrap_or(1.0)
        ));
    }
    if let Some(maximum) = metadata["maxLength"].as_u64() {
        parts.push(format!("Up to {maximum} characters."));
    }
    if let Some(options) = metadata["options"].as_array() {
        parts.push(format!(
            "Options: {}.",
            options
                .iter()
                .map(|option| option["label"]
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| value_label(option)))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    parts.push(
        if editable && !enter_edits {
            "Left and Right adjust; Page Up and Page Down adjust ten squares."
        } else if editable {
            "Left and Right adjust; Enter edits."
        } else {
            "Read only."
        }
        .into(),
    );
    parts
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) use chatgrid::property_controls::{PropertyKey, adjust};

pub(super) fn rows(screen: &Screen, state: &SessionState) -> Vec<Row> {
    match screen {
        Screen::VoiceEffects => chatgrid::effects::PRESETS
            .iter()
            .map(|preset| {
                row(
                    &preset.label,
                    &preset.label,
                    "Enter selects this microphone effect.",
                )
            })
            .collect(),
        Screen::PianoCommands {
            item_id,
            recording_state,
        } => {
            let Some(item) = state.items.get(item_id) else {
                return vec![];
            };
            let instruments: Vec<String> = item_type(state, item)
                .and_then(|definition| {
                    definition["propertyMetadata"]["instrument"]["options"].as_array()
                })
                .map(|options| {
                    options
                        .iter()
                        .filter_map(|option| option.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            let demo = state
                .welcome
                .as_ref()
                .and_then(|welcome| welcome["serverInfo"]["capabilities"].as_array())
                .is_some_and(|capabilities| capabilities.iter().any(|value| value == "piano_demo"));
            chatgrid::piano::command_descriptors(
                recording_state,
                &instruments,
                can_edit_item(state, item),
            )
            .into_iter()
            .filter(|command| command.id != "playDemo" || demo)
            .map(|command| {
                row(
                    &command.id,
                    format!("{}: {}", command.label, command.shortcut),
                    &command.tooltip,
                )
            })
            .collect()
        }
        Screen::GridCommands
        | Screen::Grid
        | Screen::WorldObjects { .. }
        | Screen::WorldObject { .. }
        | Screen::WorldOptions { .. }
        | Screen::WallDoors { .. }
        | Screen::WallPlacement
        | Screen::Builder
        | Screen::BuilderPlatforms
        | Screen::BuilderTravelators
        | Screen::BuilderTravelator
        | Screen::TravelatorOptions { .. }
        | Screen::BuilderRegions
        | Screen::BuilderRegion { .. }
        | Screen::Checkpoints(_)
        | Screen::BuilderPlatform { .. }
        | Screen::BuilderOptions { .. } => vec![],
        Screen::Admin(page) => page.rows(state),
        Screen::ElevatorFloors { item_id } => elevator_floors(state, item_id)
            .map(|(_, rows)| rows)
            .unwrap_or_default(),
        Screen::Users => {
            let mut rows: Vec<Row> = state
                .users
                .values()
                .map(|user| {
                    row(
                        text(user, "id"),
                        user_list_label(state,user,1.0,false),
                        "Enter teleports to this user. Left and Right adjust their voice volume. Applications opens their actions.",
                    )
                })
                .collect();
            sort(&mut rows);
            rows
        }
        Screen::UserActions { .. } => vec![
            row("teleport", "Teleport", "Travel to this user's location."),
            row(
                "message",
                "Private message",
                "Write a private message to this user.",
            ),
        ],
        Screen::Items => item_list_rows(state),
        Screen::SelectItem { .. } | Screen::MapItems { .. } => {
            let mut rows: Vec<Row> = state
                .items
                .values()
                .filter(|item| {
                    if let Screen::MapItems { x, y, z } = screen {
                        item_at(item, *x, *y, *z)
                    } else if let Screen::SelectItem { purpose } = screen {
                        available_here(state, item)
                            && match purpose {
                                ItemPurpose::Edit => {
                                    capability(item, "editable")
                                        && item_permitted(state, item, "edit")
                                }
                                ItemPurpose::Pickup => {
                                    capability(item, "carryable")
                                        && item_permitted(state, item, "pickup_drop")
                                }
                                ItemPurpose::Use | ItemPurpose::SecondaryUse => {
                                    capability(item, "usable") && permitted(state, "item.use")
                                }
                                _ => true,
                            }
                    } else {
                        true
                    }
                })
                .map(|item| {
                    row(
                        text(item, "id"),
                        format!(
                            "{}, {}, {}, {}",
                            text(item, "title"),
                            item["x"],
                            item["y"],
                            item["z"]
                        ),
                        "Enter selects this item. Applications opens item actions.",
                    )
                })
                .collect();
            if let Screen::SelectItem { purpose } = screen {
                for row in &mut rows {
                    let item_id = row.id.clone();
                    row.id = serde_json::to_string(&["item", &item_id]).unwrap();
                    row.target = Some(SelectionTarget::Item(item_id));
                }
                if matches!(purpose, ItemPurpose::Use | ItemPurpose::SecondaryUse) {
                    for door in adjacent_doors(state) {
                        let id = serde_json::to_string(&[
                            "door",
                            &door.target.structure_id,
                            &door.target.door_id,
                        ])
                        .unwrap();
                        rows.push(Row {
                            id,
                            label: door.label,
                            tooltip: "Enter operates this door. Shift+Enter locks or unlocks it."
                                .into(),
                            target: Some(SelectionTarget::Door(door.target)),
                        });
                    }
                }
            }
            sort(&mut rows);
            rows
        }
        Screen::AddItems => {
            if !permitted(state, "item.create") {
                return vec![];
            }
            let mut rows: Vec<Row> = catalog(state)
                .map(|definition| {
                    row(
                        text(definition, "type"),
                        definition["label"]
                            .as_str()
                            .unwrap_or(text(definition, "type")),
                        text(definition, "tooltip"),
                    )
                })
                .collect();
            sort(&mut rows);
            rows
        }
        Screen::ItemActions { item_id } => {
            let Some(item) = state.items.get(item_id) else {
                return vec![];
            };
            let available = available_here(state, item);
            let own_carrier = item["carrierId"].is_null() || held(state, item);
            let mut rows = vec![];
            if available && capability(item, "usable") && permitted(state, "item.use") {
                rows.push(row("use", "Use", "Use this item."));
                if item_type(state, item).is_some_and(|definition| {
                    definition["interactionMetadata"]["secondaryUse"] == true
                }) {
                    rows.push(row(
                        "secondary_use",
                        "Secondary action",
                        "Use this item's secondary action.",
                    ));
                }
            }
            if can_edit_item(state, item) {
                rows.push(row("edit", "Edit", "Edit this item's properties."));
            }
            rows.push(row("inspect", "Inspect", "Read all item properties."));
            if available
                && capability(item, "carryable")
                && item_permitted(state, item, "pickup_drop")
            {
                rows.push(row(
                    if held(state, item) { "drop" } else { "pickup" },
                    if held(state, item) { "Drop" } else { "Pick up" },
                    "Pick up or drop this item.",
                ));
            }
            let definitions = state
                .welcome
                .as_ref()
                .and_then(|welcome| {
                    welcome["uiDefinitions"]["itemManagement"]["actions"].as_array()
                })
                .into_iter()
                .flatten();
            for action in definitions {
                let id = text(action, "id");
                let can = permitted(state, text(action, "anyPermission"))
                    || (owned(state, item) && permitted(state, text(action, "ownPermission")));
                let applicable = own_carrier
                    && match id {
                        "hand" => held(state, item),
                        "delete" => available && capability(item, "deletable"),
                        _ => true,
                    };
                if can && applicable {
                    rows.push(row(id, text(action, "label"), text(action, "tooltip")));
                }
            }
            rows
        }
        Screen::PropertyOptions { options, .. } => options
            .iter()
            .enumerate()
            .map(|(index, value)| {
                row(
                    &index.to_string(),
                    value_label(value),
                    "Enter selects this value.",
                )
            })
            .collect(),
        Screen::Properties { item_id, inspect } => {
            let Some(item) = state.items.get(item_id) else {
                return vec![];
            };
            if !inspect && !item_permitted(state, item, "edit") {
                return vec![];
            }
            let Some(definition) = item_type(state, item) else {
                return vec![];
            };
            properties(state, item, *inspect)
                .into_iter()
                .map(|key| {
                    let metadata = &definition["propertyMetadata"][&key];
                    row(
                        &key,
                        format!(
                            "{}: {}",
                            property_label(&key, metadata),
                            value_label(&property_value(item, &key))
                        ),
                        &property_help(metadata, !inspect),
                    )
                })
                .collect()
        }
        Screen::Targets { users, .. } => users
            .iter()
            .map(|user| {
                row(
                    text(user, "userId"),
                    text(user, "username"),
                    "Enter chooses this user.",
                )
            })
            .collect(),
        Screen::Whiteboard { item_id } => {
            let Some(item) = state.items.get(item_id) else {
                return vec![];
            };
            let mut rows: Vec<Row> = item["params"]["entries"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|entry| {
                    row(
                        text(entry, "id"),
                        text(entry, "text"),
                        "Enter offers Replace message or Erase message.",
                    )
                })
                .collect();
            let maximum = item_type(state, item)
                .and_then(|definition| definition["interactionMetadata"]["maxEntries"].as_u64())
                .unwrap_or(0) as usize;
            if rows.len() < maximum {
                rows.push(row(
                    "add",
                    "Add message",
                    "Write a message on the whiteboard.",
                ));
            }
            rows
        }
        Screen::WhiteboardEntry { .. } => vec![
            row("replace", "Replace message", "Replace this message."),
            row("remove", "Erase message", "Erase this message."),
        ],
    }
}

fn sort(rows: &mut [Row]) {
    rows.sort_by_key(|row| (row.label.to_lowercase(), row.id.clone()));
}

pub(super) fn item_label(state: &SessionState, item: &Value) -> String {
    let kind = item_type(state, item)
        .and_then(|definition| definition["label"].as_str())
        .unwrap_or_else(|| text(item, "type"));
    format!("{} ({kind})", text(item, "title"))
}

pub(super) fn carrying_suffix(state: &SessionState, carrier: &str) -> String {
    let titles = state
        .items
        .values()
        .filter(|item| item["carrierId"] == carrier)
        .filter_map(|item| item["title"].as_str())
        .collect::<Vec<_>>();
    if titles.is_empty() {
        String::new()
    } else {
        format!(", carrying {}", format_titles(&titles))
    }
}

pub(super) fn user_list_label(
    state: &SessionState,
    user: &Value,
    gain: f32,
    muted: bool,
) -> String {
    let (x, y, z) = (
        user["x"].as_i64().unwrap_or_default() as i32,
        user["y"].as_i64().unwrap_or_default() as i32,
        user["z"].as_i64().unwrap_or_default() as i32,
    );
    let direction = state
        .player
        .as_ref()
        .filter(|player| player.z == z)
        .map_or_else(
            || "different floor".into(),
            |player| {
                super::locate::distance_direction(
                    f64::from(x) - f64::from(player.x),
                    f64::from(y) - f64::from(player.y),
                )
            },
        );
    format!(
        "{}{}, last seen now, volume {gain}, {direction}, {}{}",
        text(user, "nickname"),
        if muted { ", voice muted for you" } else { "" },
        location_at(state, x, y, z),
        carrying_suffix(state, text(user, "id"))
    )
}

fn nearest_item_position(item: &Value, x: i32, y: i32) -> Option<(i32, i32)> {
    let (x, y) = (f64::from(x), f64::from(y));
    let mut nearest = None;
    let mut distance = f64::INFINITY;
    for (x0, y0, x1, y1) in super::grid_map::item_shapes(item) {
        if x1 < x0 || y1 < y0 {
            continue;
        }
        let position = (x.clamp(x0, x1), y.clamp(y0, y1));
        let candidate = (position.0 - x).hypot(position.1 - y);
        if candidate < distance {
            distance = candidate;
            nearest = Some((position.0 as i32, position.1 as i32));
        }
    }
    nearest
}

fn item_list_rows(state: &SessionState) -> Vec<Row> {
    let Some(player) = &state.player else {
        return vec![];
    };
    let mut entries = state
        .items
        .values()
        .filter(|item| item_on_floor(item, player.z))
        .filter_map(|item| {
            nearest_item_position(item, player.x, player.y).map(|position| (item, position))
        })
        .collect::<Vec<_>>();
    let distance = |(x, y): (i32, i32)| {
        (f64::from(x) - f64::from(player.x)).hypot(f64::from(y) - f64::from(player.y))
    };
    entries.sort_by(|a, b| distance(a.1).total_cmp(&distance(b.1)));
    entries
        .into_iter()
        .map(|(item, (x, y))| {
            row(
                text(item, "id"),
                format!(
                    "{}, {}, {}",
                    item_label(state, item),
                    super::locate::distance_direction(
                        f64::from(x) - f64::from(player.x),
                        f64::from(y) - f64::from(player.y)
                    ),
                    location_at(state, x, y, player.z)
                ),
                "Enter teleports to this item. Applications opens item actions.",
            )
        })
        .collect()
}

pub(super) fn format_titles(titles: &[&str]) -> String {
    match titles {
        [] => String::new(),
        [one] => (*one).into(),
        [first, last] => format!("{first} and {last}"),
        [rest @ .., last] => format!("{}, and {last}", rest.join(", ")),
    }
}

pub(super) fn location_description(state: &SessionState) -> Option<String> {
    let player = state.player.as_ref()?;
    Some(location_at(state, player.x, player.y, player.z))
}

pub(super) fn location_at(state: &SessionState, x: i32, y: i32, z: i32) -> String {
    let mut regions: Vec<&Value> = state
        .regions
        .values()
        .filter(|region| contains_position(region, x.into(), y.into(), z.into()))
        .collect();
    regions.sort_by_key(|region| {
        (
            (region["endX"].as_i64().unwrap_or(0) - region["startX"].as_i64().unwrap_or(0) + 1)
                .saturating_mul(
                    region["endY"].as_i64().unwrap_or(0) - region["startY"].as_i64().unwrap_or(0)
                        + 1,
                ),
            text(region, "name").to_lowercase(),
        )
    });
    let mut labels: Vec<String> = regions
        .iter()
        .map(|region| text(region, "name").to_owned())
        .filter(|name| !name.is_empty())
        .collect();
    if let Some(platform) = state
        .platforms
        .values()
        .find(|platform| contains_position(platform, x.into(), y.into(), z.into()))
    {
        let name = text(platform, "name");
        if !name.is_empty() {
            labels.push(name.into());
        }
    }
    labels.insert(0, format!("{x}, {y}, {z}"));
    labels.join(", ")
}

fn contains_position(rectangle: &Value, x: i64, y: i64, z: i64) -> bool {
    rectangle
        .get("floorZ")
        .or_else(|| rectangle.get("z"))
        .and_then(Value::as_i64)
        == Some(z)
        && rectangle["startX"].as_i64().is_some_and(|start| x >= start)
        && rectangle["endX"].as_i64().is_some_and(|end| x <= end)
        && rectangle["startY"].as_i64().is_some_and(|start| y >= start)
        && rectangle["endY"].as_i64().is_some_and(|end| y <= end)
}

pub(super) fn occupied_elevator(state: &SessionState) -> Option<&str> {
    let id = state
        .player
        .as_ref()?
        .acoustic_zone_id
        .strip_prefix("elevator:")?;
    state
        .items
        .get(id)
        .filter(|item| item["type"] == "elevator")
        .map(|_| id)
}

/// Announce crossings to riders and to people within hearing range of that doorway.
pub(super) fn elevator_notice(state: &SessionState, packet: &Value) -> Option<String> {
    if packet["type"] != "update_position" {
        return None;
    }
    let listener = state.player.as_ref()?;
    let previous = state.users.get(packet["id"].as_str()?)?;
    let name = previous["nickname"].as_str()?;
    let old = previous["acousticZoneId"].as_str()?;
    let new = packet["acousticZoneId"].as_str()?;
    if old == new || name == "user..." {
        return None;
    }
    let (id, doorway, verb) = if let Some(id) = new.strip_prefix("elevator:") {
        (id, packet, "entered")
    } else {
        (old.strip_prefix("elevator:")?, previous, "left")
    };
    let zone = doorway["acousticZoneId"].as_str()?;
    if listener.acoustic_zone_id != zone {
        let z = doorway["z"].as_i64()?;
        let dx = f64::from(listener.x) - doorway["x"].as_f64()?;
        let dy = f64::from(listener.y) - doorway["y"].as_f64()?;
        if listener.acoustic_zone_id != format!("floor:{z}")
            || dx.hypot(dy) > chatgrid::world_audio::HEARING_RADIUS
        {
            return None;
        }
    }
    let title = state
        .items
        .get(id)
        .and_then(|item| item["title"].as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("the elevator");
    Some(format!("{name} {verb} {title}."))
}

pub(super) fn elevator_floors(state: &SessionState, id: &str) -> Option<(String, Vec<Row>)> {
    if occupied_elevator(state)? != id {
        return None;
    }
    let car = state.items.get(id)?;
    let params = &car["params"];
    let x = car["x"].as_i64()?;
    let y = car["y"].as_i64()?;
    let moving = params["state"] == "moving";
    let reference = if moving {
        params["targetZ"].as_i64()?
    } else {
        params["currentZ"].as_i64().or(car["z"].as_i64())?
    };
    let name = |z| {
        state
            .platforms
            .values()
            .find(|p| contains_position(p, x, y, z))
            .and_then(|p| p["name"].as_str())
            .unwrap_or("open air")
    };
    let label = if moving {
        "traveling to"
    } else {
        "current stop"
    };
    let title = format!("Choose floor, {label} {}, {reference}", name(reference));
    let stops: std::collections::BTreeSet<_> = params["floorZs"]
        .as_array()?
        .iter()
        .filter_map(Value::as_i64)
        .collect();
    let rows = stops
        .into_iter()
        .filter(|z| *z != reference)
        .map(|z| {
            let direction = match (moving, z > reference) {
                (true, true) => "above destination",
                (true, false) => "below destination",
                (false, true) => "up",
                (false, false) => "down",
            };
            row(
                &z.to_string(),
                format!("{}, {z}, {direction}", name(z)),
                &format!("Request this elevator stop at height {z}."),
            )
        })
        .collect();
    Some((title, rows))
}

#[derive(Clone, Copy)]
enum TileFeatureKind {
    Item,
    Door,
}

pub(super) struct TileDiscovery {
    pub has_item: bool,
    pub has_door: bool,
    pub labels: Vec<String>,
}

pub(super) fn tile_discovery(
    state: &SessionState,
    previous: &std::collections::BTreeMap<String, String>,
) -> TileDiscovery {
    let mut discovery = TileDiscovery {
        has_item: false,
        has_door: false,
        labels: Vec::new(),
    };
    for (id, (kind, label)) in tile_features(state) {
        if previous.contains_key(&id) {
            continue;
        }
        match kind {
            TileFeatureKind::Item => discovery.has_item = true,
            TileFeatureKind::Door => discovery.has_door = true,
        }
        discovery.labels.push(label);
    }
    discovery
}

/// Names on arrival are derived from one canonical snapshot, including adjacent doors.
pub(super) fn tile_indicators(state: &SessionState) -> std::collections::BTreeMap<String, String> {
    tile_features(state)
        .into_iter()
        .map(|(id, (_, label))| (id, label))
        .collect()
}

fn tile_features(
    state: &SessionState,
) -> std::collections::BTreeMap<String, (TileFeatureKind, String)> {
    let mut indicators = std::collections::BTreeMap::new();
    let Some(player) = &state.player else {
        return indicators;
    };
    for item in state.items.values().filter(|item| on_item(player, item)) {
        indicators.insert(
            format!("item/{}", text(item, "id")),
            (TileFeatureKind::Item, text(item, "title").into()),
        );
    }
    for door in adjacent_doors(state) {
        let key = serde_json::to_string(&[
            "door",
            &door.target.structure_id,
            &door.target.door_id,
            &door.label,
        ])
        .unwrap();
        indicators.insert(key, (TileFeatureKind::Door, door.label));
    }

    indicators
}

pub(super) fn adjacent_doors(state: &SessionState) -> Vec<NearbyDoor> {
    super::structures::adjacent(state)
        .into_iter()
        .filter_map(|edge| {
            let door = edge.door?;
            let title = door["title"]
                .as_str()
                .filter(|title| !title.is_empty())
                .unwrap_or("Door");
            Some(NearbyDoor {
                target: chatgrid::door_input::DoorTarget {
                    structure_id: text(edge.wall, "id").into(),
                    door_id: text(door, "id").into(),
                    revision: door["revision"].as_u64().unwrap_or_default(),
                },
                label: if title.eq_ignore_ascii_case("door") {
                    format!("Door {}", edge.direction)
                } else {
                    format!("Door {} ({title})", edge.direction)
                },
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn map_hit_testing_respects_volume_stops_and_carried_items() {
        use super::item_at;
        use serde_json::json;
        let widget = json!({"x":4,"y":5,"z":6,"endX":6,"endY":8,"endZ":10});
        assert!(item_at(&widget, 6, 8, 10));
        assert!(!item_at(&widget, 6, 8, 11));
        let mut lift = json!({"x":4,"y":5,"z":0,"params":{"floorZs":[0,40]},"occupiedOffsets":[{"x":0,"y":0},{"x":1,"y":1}]});
        assert!(item_at(&lift, 5, 6, 40));
        assert!(!item_at(&lift, 5, 5, 40));
        assert!(!item_at(&lift, 5, 6, 20));
        lift["carrierId"] = json!("peer");
        assert!(!item_at(&lift, 5, 6, 40));
    }
    #[test]
    fn passenger_falling_after_exit_is_heard_at_departure_and_inside_the_car() {
        use serde_json::json;
        let mut state = super::SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":20,"facingDeg":0,"acousticZoneId":"floor:20"},"users":[{"id":"peer","nickname":"Alex","x":3,"y":4,"z":20,"acousticZoneId":"elevator:c"}],"items":[{"id":"c","type":"elevator","title":"Studio lift"}]})).unwrap();
        let exit = json!({"type":"update_position","id":"peer","x":3,"y":4,"z":0,"acousticZoneId":"floor:0"});
        assert_eq!(
            super::elevator_notice(&state, &exit).as_deref(),
            Some("Alex left Studio lift.")
        );
        state.player.as_mut().unwrap().acoustic_zone_id = "elevator:c".into();
        assert!(super::elevator_notice(&state, &exit).is_some());
        state.player.as_mut().unwrap().acoustic_zone_id = "floor:0".into();
        assert!(super::elevator_notice(&state, &exit).is_none());
    }
    #[test]
    fn rider_floor_choices_follow_the_car_and_distinguish_open_air() {
        use serde_json::json;
        let mut state = super::SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":3,"y":4,"z":0,"facingDeg":0,"acousticZoneId":"elevator:c"},"items":[{"id":"c","type":"elevator","x":3,"y":4,"z":0,"params":{"floorZs":[40,0,20],"currentZ":0,"state":"door_open"}}],"platforms":[{"id":"lower","name":"Lobby","startX":2,"endX":5,"startY":4,"endY":4,"z":0},{"id":"upper","name":"Studio","startX":3,"endX":3,"startY":3,"endY":5,"z":40}]})).unwrap();
        let (title, rows) = super::elevator_floors(&state, "c").unwrap();
        assert_eq!(title, "Choose floor, current stop Lobby, 0");
        assert_eq!(
            rows.iter().map(|r| r.label.as_str()).collect::<Vec<_>>(),
            ["open air, 20, up", "Studio, 40, up"]
        );
        state.items.get_mut("c").unwrap()["params"]["state"] = json!("moving");
        state.items.get_mut("c").unwrap()["params"]["targetZ"] = json!(20);
        let (title, rows) = super::elevator_floors(&state, "c").unwrap();
        assert_eq!(title, "Choose floor, traveling to open air, 20");
        assert_eq!(rows[0].label, "Lobby, 0, below destination");
        assert_eq!(rows[1].label, "Studio, 40, above destination");
        state.player.as_mut().unwrap().acoustic_zone_id = "floor:0".into();
        assert!(super::elevator_floors(&state, "c").is_none());
    }
    use super::*;
    fn state() -> SessionState {
        let player = Some(Player {
            id: "self".into(),
            nickname: "Me".into(),
            x: 1,
            y: 1,
            z: 0,
            facing_deg: 0,
            acoustic_zone_id: "floor:0".into(),
            ..Player::default()
        });
        let welcome = Some(
            json!({"auth":{"userId":"owner"},"uiDefinitions":{"itemTypes":[{"type":"widget","editableProperties":["title","emitSound","emitRange"],"propertyMetadata":{"emitRange":{"visibleWhen":{"emitSound":"!"}}}},{"type":"whiteboard","interactionMetadata":{"maxEntries":2,"maxMessageLength":17}}],"itemManagement":{"actions":[{"id":"duplicate","label":"Duplicate here","anyPermission":"item.create","ownPermission":"item.create"},{"id":"transfer","label":"Transfer ownership","anyPermission":"item.transfer.any","ownPermission":"item.transfer.own"},{"id":"delete","label":"Delete","anyPermission":"item.delete.any","ownPermission":"item.delete.own"}]}}}),
        );
        SessionState {
            player,
            welcome,
            ..SessionState::default()
        }
    }

    #[test]
    fn property_controls_honor_server_anchor_and_describe_limits() {
        let metadata = json!({"valueType":"number","tooltip":"Choose the cutoff.","range":{"min":20,"max":20000,"step":100,"anchor":0}});
        assert_eq!(
            adjust(&json!(20), &metadata, PropertyKey::Right).map(|change| change.value),
            Some(json!(100))
        );
        assert_eq!(
            adjust(&json!(100), &metadata, PropertyKey::Left).map(|change| change.value),
            Some(json!(20))
        );
        let help = property_help(&metadata, false);
        assert!(help.contains("Choose the cutoff."));
        assert!(help.contains("20 to 20000, step 100"));
        assert!(help.contains("Read only."));
        let options =
            json!({"valueType":"list","options":[{"id":"default","label":"Default steps"}]});
        assert!(property_help(&options, true).contains("Default steps"));
    }

    #[test]
    fn remote_item_actions_follow_ownership_and_carrier_permissions() {
        let mut state = state();
        state.permissions = vec![
            "item.create".into(),
            "item.transfer.own".into(),
            "item.edit.own".into(),
            "item.delete.own".into(),
            "item.pickup_drop.own".into(),
        ];
        state.items.insert("item".into(),json!({"id":"item","title":"Widget","type":"widget","x":20,"y":20,"z":0,"createdBy":"owner","carrierId":null,"capabilities":["editable","carryable","deletable"]}));
        let screen = Screen::ItemActions {
            item_id: "item".into(),
        };
        let ids: Vec<String> = rows(&screen, &state)
            .iter()
            .map(|row| row.id.clone())
            .collect();
        assert!(ids.contains(&"edit".into()));
        assert!(ids.contains(&"duplicate".into()));
        assert!(ids.contains(&"transfer".into()));
        assert!(!ids.contains(&"pickup".into()));
        assert!(!ids.contains(&"delete".into()));
        state.items.get_mut("item").unwrap()["carrierId"] = json!("other");
        assert_eq!(
            rows(&screen, &state)
                .iter()
                .map(|row| row.id.as_str())
                .collect::<Vec<_>>(),
            vec!["inspect"]
        );
    }

    #[test]
    fn current_square_actions_hide_edit_and_pickup_without_their_grants() {
        let mut state = state();
        state.items.insert("item".into(), json!({"id":"item","title":"Widget","type":"widget","x":1,"y":1,"z":0,"createdBy":"owner","carrierId":null,"capabilities":["editable","carryable"]}));
        let screen = Screen::ItemActions {
            item_id: "item".into(),
        };
        let ids = |state: &SessionState| {
            rows(&screen, state)
                .into_iter()
                .map(|row| row.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(&state), vec!["inspect"]);
        state.permissions.push("item.pickup_drop.own".into());
        assert!(ids(&state).contains(&"pickup".into()));
        assert!(!ids(&state).contains(&"edit".into()));
        state.permissions.push("item.edit.own".into());
        assert!(ids(&state).contains(&"edit".into()));
    }

    #[test]
    fn smallest_regions_precede_platform_and_coordinates() {
        let mut state = state();
        state.regions.insert(
            "large".into(),
            json!({"name":"Studio","floorZ":0,"startX":0,"startY":0,"endX":10,"endY":10}),
        );
        state.regions.insert(
            "small".into(),
            json!({"name":"Closet","floorZ":0,"startX":1,"startY":1,"endX":2,"endY":2}),
        );
        state.regions.insert(
            "upper".into(),
            json!({"name":"Above","floorZ":1,"startX":1,"startY":1,"endX":1,"endY":1}),
        );
        state.platforms.insert(
            "platform".into(),
            json!({"name":"Ground","z":0,"startX":0,"startY":0,"endX":40,"endY":40}),
        );
        assert_eq!(
            location_description(&state).unwrap(),
            "1, 1, 0, Closet, Studio, Ground"
        );
    }

    #[test]
    fn discovery_keeps_item_and_door_and_does_not_repeat_within_a_footprint() {
        let mut state = state();
        state.items.insert(
            "item".into(),
            json!({"id":"item","title":"Cabinet","x":1,"endX":2,"y":1,"z":0,"carrierId":null}),
        );
        state.structures.insert("wall".into(),json!({"id":"wall","floorZ":0,"startX":1,"startY":2,"orientation":"horizontal","length":1,"doors":[{"id":"door","offset":0,"title":"Door"}]}));
        let found = tile_discovery(&state, &Default::default());
        assert!(found.has_item && found.has_door);
        assert_eq!(found.labels.len(), 2);
        let previous = tile_indicators(&state);
        state.player.as_mut().unwrap().x = 2;
        let moved = tile_discovery(&state, &previous);
        assert!(!moved.has_item && !moved.has_door);
        state.player.as_mut().unwrap().x = 3;
        let outside = tile_indicators(&state);
        state.player.as_mut().unwrap().x = 2;
        let returned = tile_discovery(&state, &outside);
        assert!(returned.has_item && !returned.has_door);
    }

    #[test]
    fn multisquare_occupancy_includes_every_cell_but_excludes_carried_items() {
        let mut state = state();
        let player = state.player.as_mut().unwrap();
        let mut item = json!({"x":1,"y":1,"z":0,"endX":3,"endY":2,"endZ":1,"carrierId":null});
        assert!(on_item(player, &item));
        player.x = 3;
        player.z = 1;
        assert!(on_item(player, &item));
        player.x = 4;
        assert!(!on_item(player, &item));
        player.x = 2;
        item["carrierId"] = json!("other");
        assert!(!on_item(player, &item));
    }

    #[test]
    fn discovery_uses_authoritative_stops_and_occupied_offsets() {
        let mut state = state();
        let player = state.player.as_mut().unwrap();
        let item = json!({"x":1,"y":1,"z":0,"params":{"floorZs":[-5,40]},"occupiedOffsets":[{"x":1,"y":0}]});
        player.x = 2;
        player.y = 1;
        player.z = 40;
        assert!(on_item(player, &item));
        player.z = 0;
        assert!(!on_item(player, &item));
        player.z = -5;
        player.x = 1;
        assert!(!on_item(player, &item));
    }

    #[test]
    fn canonical_editor_projection_owns_field_order_visibility_and_raw_values() {
        let mut state = state();
        let definition = &mut state.welcome.as_mut().unwrap()["uiDefinitions"]["itemTypes"][0];
        definition["propertyMetadata"]["future"] = json!({"valueType":"gradient"});
        let item = json!({"type":"widget","title":"old","params":{"emitSound":"","width":99},"editorFields":[{"id":"width","value":3},{"id":"future","value":0},{"id":"emitRange","value":42},{"id":"title","value":"Canonical"}]});
        assert_eq!(
            properties(&state, &item, false),
            vec!["width", "emitRange", "title"]
        );
        assert_eq!(property_value(&item, "width"), 3);
        assert_eq!(property_value(&item, "title"), "Canonical");
        assert_eq!(
            properties(&state, &json!({"type":"widget","editorFields":[]}), false),
            Vec::<String>::new()
        );
    }

    #[test]
    fn property_visibility_and_adjustment_follow_catalog_descriptors() {
        let state = state();
        let mut item = json!({"type":"widget","params":{"emitSound":""}});
        assert!(!properties(&state, &item, false).contains(&"emitRange".into()));
        item["params"]["emitSound"] = json!("beacon.ogg");
        assert!(properties(&state, &item, false).contains(&"emitRange".into()));
        let metadata = json!({"valueType":"number","range":{"min":0.05,"max":1,"step":0.01}});
        assert_eq!(
            adjust(&json!(0.1), &metadata, PropertyKey::Right).map(|change| change.value),
            Some(json!(0.11))
        );
        assert_eq!(
            adjust(&json!(0.99), &metadata, PropertyKey::PageUp).map(|change| change.value),
            Some(json!(1))
        );
        assert_eq!(
            adjust(
                &json!(1),
                &json!({"valueType":"number","range":{"min":1,"max":100,"step":1}}),
                PropertyKey::Right
            )
            .map(|change| change.value)
            .unwrap()
            .as_i64(),
            Some(2)
        );
    }

    #[test]
    fn whiteboard_add_row_uses_the_server_limit() {
        let mut state = state();
        state.items.insert("board".into(),json!({"id":"board","type":"whiteboard","params":{"entries":[{"id":"a","text":"A"},{"id":"b","text":"B"}]}}));
        assert_eq!(
            rows(
                &Screen::Whiteboard {
                    item_id: "board".into()
                },
                &state
            )
            .len(),
            2
        );
        state.items.get_mut("board").unwrap()["params"]["entries"]
            .as_array_mut()
            .unwrap()
            .pop();
        assert_eq!(
            rows(
                &Screen::Whiteboard {
                    item_id: "board".into()
                },
                &state
            )
            .last()
            .unwrap()
            .id,
            "add"
        );
    }
    #[test]
    fn user_list_readout_keeps_volume_direction_places_and_carried_items() {
        let mut state = SessionState {
            player: Some(Player {
                id: "self".into(),
                x: 10,
                y: 10,
                z: 40,
                ..Default::default()
            }),
            ..Default::default()
        };
        let user = json!({"id":"peer","nickname":"Alex","x":13,"y":14,"z":40});
        state.platforms.insert(
            "platform".into(),
            json!({"name":"Studio","startX":0,"startY":0,"endX":40,"endY":40,"z":40}),
        );
        state.regions.insert(
            "region".into(),
            json!({"name":"Closet","startX":13,"startY":14,"endX":13,"endY":14,"floorZ":40}),
        );
        state
            .items
            .insert("1".into(), json!({"title":"Lantern","carrierId":"peer"}));
        state
            .items
            .insert("2".into(), json!({"title":"Map","carrierId":"peer"}));
        assert_eq!(
            user_list_label(&state, &user, 1.25, true),
            "Alex, voice muted for you, last seen now, volume 1.25, 5 squares northeast, 13, 14, 40, Closet, Studio, carrying Lantern and Map"
        );
        let mut lower = user.clone();
        lower["z"] = json!(0);
        assert_eq!(
            user_list_label(&state, &lower, 1.0, false),
            "Alex, last seen now, volume 1, different floor, 13, 14, 0, carrying Lantern and Map"
        );
    }

    #[test]
    fn item_list_filters_carried_and_other_floors_and_orders_by_nearest_footprint() {
        let mut state = SessionState {
            player: Some(Player {
                id: "self".into(),
                x: 10,
                y: 10,
                z: 40,
                ..Default::default()
            }),
            ..Default::default()
        };
        for (id, item) in [
            (
                "wide",
                json!({"id":"wide","title":"Wide","type":"widget","x":0,"y":10,"z":40,"endX":10,"endY":10}),
            ),
            (
                "point",
                json!({"id":"point","title":"Point","type":"widget","x":11,"y":10,"z":40}),
            ),
            (
                "offset",
                json!({"id":"offset","title":"Offset","type":"elevator","x":8,"y":8,"z":0,"params":{"floorZs":[0,40]},"occupiedOffsets":[{"x":3,"y":3}]}),
            ),
            (
                "above",
                json!({"id":"above","title":"Above","type":"widget","x":10,"y":10,"z":41}),
            ),
            (
                "held",
                json!({"id":"held","title":"Held","type":"widget","x":10,"y":10,"z":40,"carrierId":"peer"}),
            ),
            (
                "between",
                json!({"id":"between","title":"Between","type":"elevator","x":10,"y":10,"z":0,"params":{"floorZs":[0,20]}}),
            ),
        ] {
            state.items.insert(id.into(), item);
        }
        let entries = rows(&Screen::Items, &state);
        assert_eq!(
            entries
                .iter()
                .map(|row| row.id.as_str())
                .collect::<Vec<_>>(),
            vec!["wide", "point", "offset"]
        );
        assert_eq!(entries[0].label, "Wide (widget), here, 10, 10, 40");
        assert_eq!(
            entries[1].label,
            "Point (widget), 1 square directly east, 11, 10, 40"
        );
        assert_eq!(
            entries[2].label,
            "Offset (elevator), 1 square northeast, 11, 11, 40"
        );
        assert!(entries.iter().all(|row| row.target.is_none()));
        state.player.as_mut().unwrap().z = 99;
        assert!(rows(&Screen::Items, &state).is_empty());
    }
}
