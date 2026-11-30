//! Snapshot-backed native list rows and property descriptions.

use chatgrid::session::{Player, SessionState};
use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Screen {
    Grid,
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
}

pub(super) fn row(id: &str, label: impl Into<String>, tooltip: &str) -> Row {
    Row {
        id: id.into(),
        label: label.into(),
        tooltip: tooltip.into(),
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

pub(super) fn held(state: &SessionState, item: &Value) -> bool {
    state
        .player
        .as_ref()
        .is_some_and(|player| item["carrierId"] == player.id)
}

pub(super) fn on_item(player: &Player, item: &Value) -> bool {
    if !item["carrierId"].is_null() {
        return false;
    }
    [
        ("x", "endX", player.x),
        ("y", "endY", player.y),
        ("z", "endZ", player.z),
    ]
    .iter()
    .all(|(start, end, position)| {
        let start = item[start].as_i64().unwrap_or(i64::MAX);
        let end = item[end].as_i64().unwrap_or(start);
        (*position as i64) >= start && (*position as i64) <= end
    })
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
    let mut keys: Vec<String> = definition["editableProperties"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .filter(|key| property_visible(item, &definition["propertyMetadata"][key]))
        .collect();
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

pub(super) fn adjust(current: &Value, metadata: &Value, delta: i32) -> Option<Value> {
    if let Some(options) = metadata["options"]
        .as_array()
        .filter(|values| !values.is_empty())
    {
        let current = options
            .iter()
            .position(|value| value == current)
            .unwrap_or_default() as i32;
        let index = (current + delta).rem_euclid(options.len() as i32) as usize;
        return Some(options[index].clone());
    }
    match metadata["valueType"].as_str()? {
        "boolean" => Some(json!(!current.as_bool().unwrap_or_default())),
        "number" => {
            let range = &metadata["range"];
            let step = range["step"].as_f64().unwrap_or(1.0);
            let minimum = range["min"].as_f64()?;
            let maximum = range["max"].as_f64()?;
            if !step.is_finite() || step <= 0.0 || minimum > maximum {
                return None;
            }
            let value = (current.as_f64()? + step * f64::from(delta)).clamp(minimum, maximum);
            let anchor = range["anchor"].as_f64().unwrap_or(minimum);
            let value =
                ((((value - anchor) / step + 0.5).floor()) * step + anchor).clamp(minimum, maximum);
            let value = (value * 1e9).round() / 1e9;
            Some(number_value(value))
        }
        _ => None,
    }
}

pub(super) fn rows(screen: &Screen, state: &SessionState) -> Vec<Row> {
    match screen {
        Screen::Grid
        | Screen::Builder
        | Screen::BuilderPlatforms
        | Screen::BuilderTravelators
        | Screen::BuilderTravelator
        | Screen::TravelatorOptions { .. }
        | Screen::BuilderRegions
        | Screen::BuilderRegion { .. }
        | Screen::BuilderPlatform { .. }
        | Screen::BuilderOptions { .. } => vec![],
        Screen::Users => {
            let mut rows: Vec<Row> = state
                .users
                .values()
                .map(|user| {
                    row(
                        text(user, "id"),
                        format!(
                            "{}, {}, {}, {}",
                            text(user, "nickname"),
                            user["x"],
                            user["y"],
                            user["z"]
                        ),
                        "Enter teleports to this user. Applications opens their actions.",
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
        Screen::Items | Screen::SelectItem { .. } => {
            let mut rows: Vec<Row> = state
                .items
                .values()
                .filter(|item| {
                    if let Screen::SelectItem { purpose } = screen {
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
            if capability(item, "editable") && item_permitted(state, item, "edit") && own_carrier {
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

pub(super) fn location_description(state: &SessionState) -> Option<String> {
    let player = state.player.as_ref()?;
    let mut regions: Vec<&Value> = state
        .regions
        .values()
        .filter(|region| within(region, player))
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
        .find(|platform| within(platform, player))
    {
        let name = text(platform, "name");
        if !name.is_empty() {
            labels.push(name.into());
        }
    }
    labels.push(format!("{}, {}, {}", player.x, player.y, player.z));
    Some(labels.join(", "))
}

fn within(rectangle: &Value, player: &Player) -> bool {
    rectangle
        .get("floorZ")
        .or_else(|| rectangle.get("z"))
        .and_then(Value::as_i64)
        == Some(player.z.into())
        && rectangle["startX"]
            .as_i64()
            .is_some_and(|start| i64::from(player.x) >= start)
        && rectangle["endX"]
            .as_i64()
            .is_some_and(|end| i64::from(player.x) <= end)
        && rectangle["startY"]
            .as_i64()
            .is_some_and(|start| i64::from(player.y) >= start)
        && rectangle["endY"]
            .as_i64()
            .is_some_and(|end| i64::from(player.y) <= end)
}

/// Names on arrival are derived from one canonical snapshot, including adjacent doors.
pub(super) fn tile_indicators(state: &SessionState) -> std::collections::BTreeMap<String, String> {
    let mut indicators = std::collections::BTreeMap::new();
    let Some(player) = &state.player else {
        return indicators;
    };
    for item in state.items.values().filter(|item| on_item(player, item)) {
        indicators.insert(
            format!("item/{}", text(item, "id")),
            text(item, "title").into(),
        );
    }
    for structure in state.structures.values() {
        if structure["floorZ"].as_i64() != Some(player.z.into()) {
            continue;
        }
        let horizontal = structure["orientation"] == "horizontal";
        let Some(start_x) = structure["startX"].as_i64() else {
            continue;
        };
        let Some(start_y) = structure["startY"].as_i64() else {
            continue;
        };
        for door in structure["doors"].as_array().into_iter().flatten() {
            let Some(offset) = door["offset"].as_i64() else {
                continue;
            };
            let direction = if horizontal && i64::from(player.x) == start_x + offset {
                if i64::from(player.y) == start_y - 1 {
                    Some("north")
                } else if i64::from(player.y) == start_y {
                    Some("south")
                } else {
                    None
                }
            } else if !horizontal && i64::from(player.y) == start_y + offset {
                if i64::from(player.x) == start_x - 1 {
                    Some("east")
                } else if i64::from(player.x) == start_x {
                    Some("west")
                } else {
                    None
                }
            } else {
                None
            };
            if let Some(direction) = direction {
                let title = door["title"]
                    .as_str()
                    .filter(|title| !title.is_empty())
                    .unwrap_or("Door");
                indicators.insert(
                    format!(
                        "door/{}/{}/{direction}",
                        text(structure, "id"),
                        text(door, "id")
                    ),
                    format!("{title} {direction}"),
                );
            }
        }
    }
    indicators
}

#[cfg(test)]
mod tests {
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
        assert_eq!(adjust(&json!(20), &metadata, 1), Some(json!(100)));
        assert_eq!(adjust(&json!(100), &metadata, -1), Some(json!(20)));
        let centered = json!({"valueType":"number","range":{"min":-2,"max":2,"step":1,"anchor":0}});
        assert_eq!(adjust(&json!(-1.5), &centered, 1), Some(json!(0)));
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
            "Closet, Studio, Ground, 1, 1, 0"
        );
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
    fn property_visibility_and_adjustment_follow_catalog_descriptors() {
        let state = state();
        let mut item = json!({"type":"widget","params":{"emitSound":""}});
        assert!(!properties(&state, &item, false).contains(&"emitRange".into()));
        item["params"]["emitSound"] = json!("beacon.ogg");
        assert!(properties(&state, &item, false).contains(&"emitRange".into()));
        let metadata = json!({"valueType":"number","range":{"min":0.05,"max":1,"step":0.01}});
        assert_eq!(adjust(&json!(0.1), &metadata, 1), Some(json!(0.11)));
        assert_eq!(adjust(&json!(0.99), &metadata, 10), Some(json!(1)));
        assert_eq!(
            adjust(
                &json!(1),
                &json!({"valueType":"number","range":{"min":1,"max":100,"step":1}}),
                1
            )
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
}
