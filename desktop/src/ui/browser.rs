//! Snapshot-backed native list rows and property descriptions.
use super::entity_builder::{Kind, Target};

use chatgrid::session::SessionState;
use serde_json::{Value, json};
use std::cmp::Ordering;

/// Compare the server-generated ASCII builder key, falling back to stable IDs for older state.
pub(super) fn compare_builder_sort_keys(left: &Value, right: &Value) -> Ordering {
    left["sortKey"]
        .as_str()
        .unwrap_or_else(|| text(left, "id"))
        .cmp(
            right["sortKey"]
                .as_str()
                .unwrap_or_else(|| text(right, "id")),
        )
}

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
        controls: Vec<Value>,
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
    Interaction {
        view: Value,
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

/// Render the grid's user menu with the applicable device-local mute action.
pub(super) fn user_action_rows(state: &SessionState, muted: bool) -> Vec<Row> {
    let mute_action = if muted { "unmute" } else { "mute" };
    state
        .welcome
        .as_ref()
        .and_then(|welcome| welcome["uiDefinitions"]["userActions"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let id = text(entry, "id");
            (id == mute_action || matches!(id, "teleport" | "message"))
                .then(|| row(id, text(entry, "label"), text(entry, "tooltip")))
        })
        .collect()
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

pub(super) fn held(state: &SessionState, item: &Value) -> bool {
    state
        .player
        .as_ref()
        .is_some_and(|player| item["carrierId"] == player.id)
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
        Screen::PianoCommands { item_id, controls } => {
            if !state.items.contains_key(item_id) {
                return vec![];
            }
            controls
                .iter()
                .filter(|command| text(command, "unavailableMessage").is_empty())
                .map(|command| {
                    row(
                        text(command, "id"),
                        format!("{}: {}", text(command, "label"), text(command, "shortcut")),
                        text(command, "tooltip"),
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
        Screen::Users => state.readouts.get("users").into_iter().flatten()
            .filter_map(|entry| state.users.get(text(entry, "id")))
            .map(|user| row(text(user, "id"), user_list_label(state,user,1.0,false),
                "Enter teleports to this user. Left and Right adjust their voice volume. Applications opens their actions."))
            .collect(),
        Screen::UserActions { .. } => vec![],
        Screen::Items => item_list_rows(state),
        Screen::SelectItem { .. } | Screen::MapItems { .. } => {
            let candidates: Vec<&Value> = if matches!(screen, Screen::SelectItem { .. }) {
                state.item_action_order.iter().filter_map(|id| state.items.get(id)).collect()
            } else {
                state.items.values().collect()
            };
            let mut rows: Vec<Row> = candidates.into_iter()
                .filter(|item| {
                    if let Screen::MapItems { x, y, z } = screen {
                        item_at(item, *x, *y, *z)
                    } else if let Screen::SelectItem { purpose } = screen {
                        if *purpose == ItemPurpose::Inspect {
                            true
                        } else {
                            super::item_actions::permits(state, item, *purpose)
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
                    for door in projected_doors(state, *purpose == ItemPurpose::SecondaryUse) {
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
            if matches!(screen, Screen::MapItems { .. }) {
                sort(&mut rows);
            }
            rows
        }
        Screen::AddItems => {
            if state.command_denial("addItem").is_some() {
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
            if !state.items.contains_key(item_id) {
                return vec![];
            }
            let mut rows: Vec<Row> = state
                .item_actions
                .get(item_id)
                .into_iter()
                .flatten()
                .map(|action| {
                    row(
                        text(action, "id"),
                        text(action, "label"),
                        text(action, "tooltip"),
                    )
                })
                .collect();
            rows.push(row("inspect", "Inspect", "Read all item properties."));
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
        Screen::Interaction { view, .. } => view["rows"]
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
            .collect(),
    }
}

fn sort(rows: &mut [Row]) {
    rows.sort_by_key(|row| (row.label.to_lowercase(), row.id.clone()));
}

pub(super) fn user_list_label(
    state: &SessionState,
    user: &Value,
    gain: f32,
    muted: bool,
) -> String {
    let entry = state
        .readouts
        .get("users")
        .and_then(|rows| rows.iter().find(|row| row["id"] == user["id"]));
    let location = entry.map_or("", |row| text(row, "location"));
    let direction = entry.map_or("", |row| text(row, "direction"));
    let carrying = entry.map_or("", |row| text(row, "carrying"));
    format!(
        "{}{}, last seen now, volume {gain}, {direction}, {location}{carrying}",
        entry.map_or(text(user, "nickname"), |row| text(row, "label")),
        if muted { ", voice muted for you" } else { "" },
    )
}

fn item_list_rows(state: &SessionState) -> Vec<Row> {
    state
        .readouts
        .get("items")
        .into_iter()
        .flatten()
        .filter(|entry| state.items.contains_key(text(entry, "id")))
        .map(|entry| {
            row(
                text(entry, "id"),
                text(entry, "description"),
                "Enter teleports to this item. Applications opens item actions.",
            )
        })
        .collect()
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

pub(super) fn elevator_floors(state: &SessionState, id: &str) -> Option<(String, Vec<Row>)> {
    if occupied_elevator(state)? != id {
        return None;
    }
    let car = state.items.get(id)?;
    let controls = &car["elevatorControls"];
    let title = controls["title"].as_str()?.to_owned();
    let rows = controls["options"]
        .as_array()?
        .iter()
        .map(|option| {
            row(
                text(option, "id"),
                text(option, "label"),
                text(option, "tooltip"),
            )
        })
        .collect();
    Some((title, rows))
}

pub(super) fn projected_doors(state: &SessionState, secondary: bool) -> Vec<NearbyDoor> {
    state
        .door_actions
        .iter()
        .filter_map(|target| {
            let label = if secondary {
                target["secondaryLabel"].as_str()?
            } else {
                target["label"].as_str()?
            };
            Some(NearbyDoor {
                target: chatgrid::door_input::DoorTarget {
                    structure_id: target["structureId"].as_str()?.into(),
                    door_id: target["doorId"].as_str()?.into(),
                    revision: target["revision"].as_u64()?,
                },
                label: label.into(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use chatgrid::session::Player;

    #[test]
    fn livekit_server_capability_distinguishes_disabled_from_receive_only() {
        use serde_json::json;
        let unavailable = super::SessionState {
            welcome: Some(json!({"serverInfo":{"capabilities":["chat_submit"]}})),
            ..Default::default()
        };
        let configured = super::SessionState {
            welcome: Some(json!({"serverInfo":{"capabilities":["livekit_voice"]}})),
            ..Default::default()
        };
        assert!(!super::server_supports(&unavailable, "livekit_voice"));
        assert!(super::server_supports(&configured, "livekit_voice"));
    }

    #[test]
    fn builder_rows_compare_only_grid_generated_ascii_keys() {
        use serde_json::json;

        let accented = json!({"id":"a","sortKey":"1000001:c3a974616765!61"});
        let latin = json!({"id":"b","sortKey":"1000001:7a756c75!62"});
        let prefix = json!({"id":"a","sortKey":"1000001:617274!62"});
        let longer = json!({"id":"b","sortKey":"1000001:617274697374!61"});
        let same_name_a = json!({"id":"a","sortKey":"1000001:68616c6c!61"});
        let same_name_b = json!({"id":"b","sortKey":"1000001:68616c6c!62"});
        assert_eq!(
            super::compare_builder_sort_keys(&accented, &latin),
            std::cmp::Ordering::Greater
        );
        assert_eq!(
            super::compare_builder_sort_keys(&prefix, &longer),
            std::cmp::Ordering::Less
        );
        assert_eq!(
            super::compare_builder_sort_keys(&same_name_a, &same_name_b),
            std::cmp::Ordering::Less
        );
    }

    #[test]
    fn only_server_projected_keypad_doors_offer_secondary_use() {
        use serde_json::json;
        let mut state = super::SessionState {
            door_actions: vec![
                json!({"structureId":"wall","doorId":"plain","revision":1,"label":"Plain door"}),
                json!({"structureId":"wall","doorId":"locked","revision":2,"label":"Studio","secondaryLabel":"Unlock Studio"}),
            ],
            ..Default::default()
        };
        assert_eq!(super::projected_doors(&state, false).len(), 2);
        let secondary = super::projected_doors(&state, true);
        assert_eq!(secondary.len(), 1);
        assert_eq!(secondary[0].target.door_id, "locked");
        assert_eq!(secondary[0].label, "Unlock Studio");
        state
            .apply(&json!({"type":"door_actions","targets":[]}))
            .unwrap();
        assert!(super::projected_doors(&state, false).is_empty());
    }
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
    fn rider_floor_choices_render_the_server_projection() {
        use serde_json::json;
        let mut state = super::SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":3,"y":4,"z":0,"facingDeg":0,"acousticZoneId":"elevator:c"},"items":[{"id":"c","type":"elevator","x":3,"y":4,"z":0,"params":{"floorZs":[40,0,20],"currentZ":0,"state":"door_open"}}],"platforms":[{"id":"lower","name":"Lobby","startX":2,"endX":5,"startY":4,"endY":4,"z":0},{"id":"upper","name":"Studio","startX":3,"endX":3,"startY":3,"endY":5,"z":40}]})).unwrap();
        let fixtures: Value = serde_json::from_str(include_str!(
            "../../../client/src/items/types/elevator/destinations.fixture.json"
        ))
        .unwrap();
        state.items.get_mut("c").unwrap()["elevatorControls"] = fixtures["parked"].clone();
        let (title, rows) = super::elevator_floors(&state, "c").unwrap();
        assert_eq!(title, "Choose floor, current stop Studio, 20");
        assert_eq!(
            rows.iter().map(|r| r.label.as_str()).collect::<Vec<_>>(),
            ["Ground, 0, down", "open air, 40, up", "open air, 60, up"]
        );
        state.items.get_mut("c").unwrap()["params"]["state"] = json!("moving");
        state.items.get_mut("c").unwrap()["params"]["targetZ"] = json!(20);
        state.items.get_mut("c").unwrap()["elevatorControls"] = fixtures["moving"].clone();
        let (title, rows) = super::elevator_floors(&state, "c").unwrap();
        assert_eq!(title, "Choose floor, traveling to open air, 40");
        assert_eq!(rows[0].label, "Ground, 0, below destination");
        assert_eq!(rows[2].label, "open air, 60, above destination");
        state.player.as_mut().unwrap().acoustic_zone_id = "floor:0".into();
        assert!(super::elevator_floors(&state, "c").is_none());
    }

    #[test]
    fn piano_command_rows_use_canonical_server_labels_and_help() {
        let mut state = state();
        state
            .items
            .insert("piano".into(), json!({"id":"piano","type":"piano"}));
        let controls: Vec<Value> = serde_json::from_str(include_str!(
            "../../../client/src/items/types/piano/controls.fixture.json"
        ))
        .unwrap();
        let rows = rows(
            &Screen::PianoCommands {
                item_id: "piano".into(),
                controls,
            },
            &state,
        );
        assert_eq!(rows[0].label, "Play demo: Enter");
        assert_eq!(rows[3].label, "Switch to electric piano preset: 2");
        assert_eq!(
            rows[3].tooltip,
            "Switch to instrument preset 2: electric piano."
        );
    }

    #[test]
    fn denied_piano_shortcuts_are_not_listed_as_available_menu_actions() {
        let mut state = state();
        state
            .items
            .insert("piano".into(), json!({"id":"piano","type":"piano"}));
        let controls = serde_json::from_str(include_str!(
            "../../../client/src/items/types/piano/denied-controls.fixture.json"
        ))
        .unwrap();
        assert!(
            rows(
                &Screen::PianoCommands {
                    item_id: "piano".into(),
                    controls
                },
                &state
            )
            .is_empty()
        );
    }

    #[test]
    fn an_authorized_editor_renders_projected_fields_without_rebuilding_grant_rules() {
        let mut state = state();
        state.permissions.clear();
        let item = json!({"id":"remote","type":"widget","createdBy":"another-owner","capabilities":[],"x":100,"y":100,"z":40,"params":{},"editorFields":[{"id":"title","value":"Projected"}]});
        state.items.insert("remote".into(), item.clone());
        state
            .item_actions
            .insert("remote".into(), vec![json!({"id":"edit","label":"Edit"})]);
        assert!(super::super::item_actions::permits(
            &state,
            &item,
            super::super::ItemPurpose::Edit
        ));
        let rows = rows(
            &Screen::Properties {
                item_id: "remote".into(),
                inspect: false,
            },
            &state,
        );
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "title");
        assert!(rows[0].label.contains("Projected"));
        state.item_actions.insert("remote".into(), vec![]);
        assert!(!super::super::item_actions::permits(
            &state,
            &item,
            super::super::ItemPurpose::Edit
        ));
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
    fn user_actions_follow_grid_order_help_and_local_mute_state() {
        let mut state = state();
        state.welcome.as_mut().unwrap()["uiDefinitions"]["userActions"] = serde_json::from_str(
            include_str!("../../../client/src/input/userActions.fixture.json"),
        )
        .unwrap();
        for (muted, action) in [(false, "mute"), (true, "unmute")] {
            let rows = user_action_rows(&state, muted);
            assert_eq!(
                rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
                ["message", action, "teleport"]
            );
            assert_eq!(rows[2].label, "Visit");
            assert_eq!(rows[2].tooltip, "Go to this person.");
        }
    }

    #[test]
    fn an_unknown_optional_control_cannot_be_edited() {
        let mut state = state();
        let definition = &mut state.welcome.as_mut().unwrap()["uiDefinitions"]["itemTypes"][0];
        definition["editableProperties"] = json!(["title", "future"]);
        definition["propertyMetadata"]["future"] = json!({"valueType":"gradient"});
        assert_eq!(
            properties(&state, &json!({"type":"widget"}), false),
            vec!["title"]
        );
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
    fn item_actions_use_the_server_projection_and_preserve_local_inspection() {
        let mut state = state();
        state
            .items
            .insert("item".into(), json!({"id":"item","title":"Widget"}));
        let screen = Screen::ItemActions {
            item_id: "item".into(),
        };
        assert_eq!(
            rows(&screen, &state)
                .iter()
                .map(|row| row.id.as_str())
                .collect::<Vec<_>>(),
            vec!["inspect"]
        );
        state.item_actions.insert(
            "item".into(),
            vec![
                json!({"id":"duplicate","label":"Copy here","tooltip":"Grid copy help"}),
                json!({"id":"edit","label":"Edit item","tooltip":"Grid editor help"}),
            ],
        );
        let projected = rows(&screen, &state);
        assert_eq!(
            projected
                .iter()
                .map(|row| row.id.as_str())
                .collect::<Vec<_>>(),
            vec!["duplicate", "edit", "inspect"]
        );
        assert_eq!(projected[0].label, "Copy here");
        assert_eq!(projected[0].tooltip, "Grid copy help");
        state.item_actions.insert("item".into(), vec![]);
        assert_eq!(rows(&screen, &state).len(), 1);
    }

    #[test]
    fn multisquare_occupancy_includes_every_cell_but_excludes_carried_items() {
        let mut state = state();
        let player = state.player.as_mut().unwrap();
        let mut item = json!({"x":1,"y":1,"z":0,"endX":3,"endY":2,"endZ":1,"carrierId":null});
        assert!(item_at(&item, player.x, player.y, player.z));
        player.x = 3;
        player.z = 1;
        assert!(item_at(&item, player.x, player.y, player.z));
        player.x = 4;
        assert!(!item_at(&item, player.x, player.y, player.z));
        player.x = 2;
        item["carrierId"] = json!("other");
        assert!(!item_at(&item, player.x, player.y, player.z));
    }

    #[test]
    fn discovery_uses_authoritative_stops_and_occupied_offsets() {
        let mut state = state();
        let player = state.player.as_mut().unwrap();
        let item = json!({"x":1,"y":1,"z":0,"params":{"floorZs":[-5,40]},"occupiedOffsets":[{"x":1,"y":0}]});
        player.x = 2;
        player.y = 1;
        player.z = 40;
        assert!(item_at(&item, player.x, player.y, player.z));
        player.z = 0;
        assert!(!item_at(&item, player.x, player.y, player.z));
        player.z = -5;
        player.x = 1;
        assert!(!item_at(&item, player.x, player.y, player.z));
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
    fn ordinary_interactions_render_server_rows_without_item_rules() {
        let state = state();
        let view: Value = serde_json::from_str(include_str!(
            "../../../client/src/items/fixtures/ordinary-interaction.json"
        ))
        .unwrap();
        let rows = rows(&Screen::Interaction { view }, &state);
        assert_eq!(rows[0].id, "write");
        assert_eq!(rows[0].label, "Write a note");
        assert_eq!(rows[0].tooltip, "Enter writes a short note.");
    }
    #[test]
    fn canonical_readout_fixture_controls_locations_order_and_personal_voice_presentation() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../client/src/state/fixtures/worldReadouts.json"
        ))
        .unwrap();
        let mut state = state();
        state
            .readouts
            .insert("users".into(), fixture["users"].as_array().unwrap().clone());
        state
            .readouts
            .insert("items".into(), fixture["items"].as_array().unwrap().clone());
        state.users.insert(
            "peer".into(),
            json!({"id":"peer","nickname":"Alex","x":100,"y":100,"z":40}),
        );
        state.items.insert(
            "box".into(),
            json!({"id":"box","title":"Cabinet","type":"widget","x":100,"y":100,"z":40}),
        );
        assert_eq!(
            rows(&Screen::Items, &state)[0].label,
            fixture["items"][0]["description"].as_str().unwrap()
        );
        let peer = state.users.get("peer").unwrap();
        assert_eq!(
            user_list_label(&state, peer, 0.5, true),
            "Alex, voice muted for you, last seen now, volume 0.5, 1 square directly east, 2, 1, 0, Studio, Ground floor"
        );
    }

    #[test]
    fn nearby_selector_keeps_the_server_order_despite_local_geometry_or_map_order() {
        let mut state = state();
        for id in ["a", "z"] {
            state.items.insert(
                id.into(),
                json!({"id":id,"title":id,"x":100,"y":100,"z":40}),
            );
        }
        state.item_action_order = vec!["z".into(), "a".into()];
        let selected = rows(
            &Screen::SelectItem {
                purpose: ItemPurpose::Inspect,
            },
            &state,
        );
        assert_eq!(
            selected
                .iter()
                .map(|row| row.id.as_str())
                .collect::<Vec<_>>(),
            vec!["[\"item\",\"z\"]", "[\"item\",\"a\"]"]
        );
    }
}
