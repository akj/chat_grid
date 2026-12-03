//! Shared property keys mirror browser propertyControls.ts without owning world rules.
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PropertyKey {
    Left,
    Right,
    PageUp,
    PageDown,
}

impl PropertyKey {
    /// Translate native events once so individual editors cannot reverse page keys.
    pub fn from_wx(code: i32) -> Option<Self> {
        use wxdragon::prelude::{WXK_LEFT, WXK_PAGEDOWN, WXK_PAGEUP, WXK_RIGHT};
        match code {
            WXK_LEFT => Some(Self::Left),
            WXK_RIGHT => Some(Self::Right),
            WXK_PAGEUP => Some(Self::PageUp),
            WXK_PAGEDOWN => Some(Self::PageDown),
            _ => None,
        }
    }
    /// Signed step count for numeric fields and server-owned geometry step intents.
    pub const fn numeric_steps(self) -> i32 {
        match self {
            Self::Left => -1,
            Self::Right => 1,
            Self::PageUp => 10,
            Self::PageDown => -10,
        }
    }

    /// Serialize this key as a server-owned relative property operation.
    pub const fn operation(self) -> &'static str {
        match self {
            Self::Left => "previous",
            Self::Right => "next",
            Self::PageUp => "pageUp",
            Self::PageDown => "pageDown",
        }
    }

    /// Numeric entry uses vertical arrows; horizontal arrows retain caret movement.
    pub fn from_numeric_wx(code: i32) -> Option<Self> {
        use wxdragon::prelude::{WXK_DOWN, WXK_PAGEDOWN, WXK_PAGEUP, WXK_UP};
        match code {
            WXK_UP => Some(Self::Right),
            WXK_DOWN => Some(Self::Left),
            WXK_PAGEUP => Some(Self::PageUp),
            WXK_PAGEDOWN => Some(Self::PageDown),
            _ => None,
        }
    }
}

#[derive(Debug, PartialEq)]
pub struct Adjustment {
    pub value: Value,
    pub hit_boundary: bool,
}

/// Whether a row supports arrow or page adjustments without computing a value.
pub fn supports_adjustment(metadata: &Value) -> bool {
    metadata["options"]
        .as_array()
        .is_some_and(|options| !options.is_empty())
        || matches!(metadata["valueType"].as_str(), Some("boolean" | "number"))
}

/// Build a relative field intent without consulting a projected value or range.
pub fn relative_edit_packet(field: &str, operation: &str) -> Value {
    json!({"action":"set", "field": field, "operation": operation})
}

/// Apply standard row controls; callers cancel boundary attempts instead of persisting them.
pub fn adjust(current: &Value, metadata: &Value, key: PropertyKey) -> Option<Adjustment> {
    if let Some(options) = metadata["options"]
        .as_array()
        .filter(|options| !options.is_empty())
    {
        let ids: Vec<&Value> = options
            .iter()
            .map(|option| option.get("id").unwrap_or(option))
            .collect();
        let normalized = text(current).trim().to_lowercase();
        let index = ids
            .iter()
            .position(|id| text(id).to_lowercase() == normalized)
            .unwrap_or(0) as i32;
        let jump = 10.min(1.max(ids.len() as i32 - 1));
        let delta = match key {
            PropertyKey::Left => -1,
            PropertyKey::Right => 1,
            PropertyKey::PageUp => -jump,
            PropertyKey::PageDown => jump,
        };
        return Some(Adjustment {
            value: ids[(index + delta).rem_euclid(ids.len() as i32) as usize].clone(),
            hit_boundary: false,
        });
    }
    match metadata["valueType"].as_str()? {
        "boolean" => {
            let value = current.as_bool().unwrap_or_else(|| {
                matches!(
                    text(current).trim().to_lowercase().as_str(),
                    "on" | "true" | "1" | "yes"
                )
            });
            Some(Adjustment {
                value: json!(!value),
                hit_boundary: false,
            })
        }
        "number" => numeric(current, metadata, f64::from(key.numeric_steps())),
        _ => None,
    }
}

/// Server metadata and canonical fallback for a numeric text form.
#[derive(Clone, Debug)]
pub struct NumericEntry {
    pub metadata: Value,
    pub fallback: Value,
}

impl NumericEntry {
    /// Text fields return None so they retain ordinary caret and page navigation.
    pub fn from_field(field: &Value, fallback: Value) -> Option<Self> {
        if field["valueType"] != "number" {
            return None;
        }
        Some(Self {
            metadata: field.clone(),
            fallback,
        })
    }
}

/// Apply numeric text keys, using canonical fallback for an invalid draft.
pub fn adjust_numeric_text(
    raw: &str,
    metadata: &Value,
    fallback: &Value,
    key: PropertyKey,
) -> Option<Adjustment> {
    if metadata["valueType"] != "number" {
        return None;
    }
    let current = number(&json!(raw))
        .filter(|value| value.is_finite())
        .map(|value| json!(value))
        .unwrap_or_else(|| fallback.clone());
    // Vertical numeric entry ignores list options, matching the browser's vertical axis.
    numeric(&current, metadata, f64::from(key.numeric_steps()))
}

/// Normalize a submitted numeric value without synthesizing an adjustment key.
pub fn normalize_numeric(current: &Value, metadata: &Value) -> Option<Value> {
    if metadata["valueType"] != "number" {
        return None;
    }
    numeric(current, metadata, 0.0).map(|adjustment| adjustment.value)
}

fn numeric(current: &Value, metadata: &Value, delta: f64) -> Option<Adjustment> {
    let range = &metadata["range"];
    let minimum = range["min"].as_f64().unwrap_or(f64::NEG_INFINITY);
    let maximum = range["max"].as_f64().unwrap_or(f64::INFINITY);
    if minimum > maximum {
        return None;
    }
    let step = range["step"]
        .as_f64()
        .filter(|value| *value > 0.0)
        .unwrap_or(1.0);
    let current = number(current)
        .filter(|value| value.is_finite())
        .unwrap_or_else(|| range["min"].as_f64().unwrap_or(0.0));
    let anchor = range["anchor"]
        .as_f64()
        .or_else(|| range["min"].as_f64())
        .unwrap_or(0.0);
    // JavaScript Math.round resolves negative half steps toward positive infinity.
    let snapped = ((current + step * delta - anchor) / step + 0.5).floor() * step + anchor;
    let decimals = if step >= 1.0 {
        0.0
    } else {
        (step.log10().abs().ceil() + 1.0).min(6.0)
    };
    let scale = 10.0_f64.powf(decimals);
    let attempted = (snapped * scale).round() / scale;
    let value = attempted.clamp(minimum, maximum);
    if !value.is_finite() {
        return None;
    }
    Some(Adjustment {
        value: if value.fract() == 0.0 && value.abs() < i64::MAX as f64 {
            json!(value as i64)
        } else {
            json!(value)
        },
        hit_boundary: (value - current).abs() < 1e-9 || (value - attempted).abs() > 1e-9,
    })
}

fn text(value: &Value) -> String {
    match value {
        Value::String(value) => value.clone(),
        Value::Null => String::new(),
        _ => value.to_string(),
    }
}
fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Null => Some(0.0),
        Value::Bool(value) => Some(f64::from(*value)),
        Value::String(value) => {
            if value.trim().is_empty() {
                Some(0.0)
            } else {
                value.trim().parse().ok()
            }
        }
        _ => value.as_f64(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_operations_preserve_key_mapping_without_predicting_values() {
        assert_eq!(PropertyKey::Left.operation(), "previous");
        assert_eq!(PropertyKey::Right.operation(), "next");
        assert_eq!(PropertyKey::PageUp.operation(), "pageUp");
        assert_eq!(PropertyKey::PageDown.operation(), "pageDown");
        assert!(supports_adjustment(&json!({"valueType":"number"})));
        assert!(supports_adjustment(&json!({"options":["a","b"]})));
        assert!(!supports_adjustment(&json!({"valueType":"text"})));
    }

    #[test]
    fn relative_intent_is_still_sent_when_current_value_is_at_maximum() {
        let projection = json!({"value":10,"range":{"min":0,"max":10}});
        let intent = relative_edit_packet("setEnd", PropertyKey::Right.operation());
        assert_eq!(projection["value"], projection["range"]["max"]);
        assert_eq!(
            intent,
            json!({"action":"set","field":"setEnd","operation":"next"})
        );
    }
    #[test]
    fn numeric_page_keys_and_native_mapping_match_web() {
        let metadata = json!({"valueType":"number","range":{"min":-100,"max":100,"step":0.1}});
        for (code, key, expected) in [
            (wxdragon::prelude::WXK_PAGEUP, PropertyKey::PageUp, 1),
            (wxdragon::prelude::WXK_PAGEDOWN, PropertyKey::PageDown, -1),
        ] {
            assert_eq!(PropertyKey::from_wx(code), Some(key));
            assert_eq!(
                adjust(&json!(0), &metadata, key).unwrap().value,
                json!(expected)
            );
        }
        assert_eq!(PropertyKey::from_wx(wxdragon::prelude::WXK_UP), None);
        assert_eq!(
            PropertyKey::from_numeric_wx(wxdragon::prelude::WXK_UP),
            Some(PropertyKey::Right)
        );
        assert_eq!(
            PropertyKey::from_numeric_wx(wxdragon::prelude::WXK_LEFT),
            None
        );
        assert_eq!(
            normalize_numeric(
                &json!(1.03),
                &json!({"valueType":"number","range":{"min":0.5,"max":4,"step":0.05}})
            ),
            Some(json!(1.05))
        );
    }
    #[test]
    fn option_pages_use_capped_list_jump_and_case_insensitive_labeled_ids() {
        let metadata = json!({"options":[{"id":"one","label":"First"},{"id":"two","label":"Second"},{"id":"three","label":"Third"}]});
        assert_eq!(
            adjust(&json!(" TWO "), &metadata, PropertyKey::PageUp)
                .unwrap()
                .value,
            json!("three")
        );
        assert_eq!(
            adjust(&json!("two"), &metadata, PropertyKey::PageDown)
                .unwrap()
                .value,
            json!("one")
        );
        assert_eq!(
            adjust(&json!("missing"), &metadata, PropertyKey::Left)
                .unwrap()
                .value,
            json!("three")
        );
        let metadata = json!({"options": (0..15).map(|n| n.to_string()).collect::<Vec<_>>()});
        assert_eq!(
            adjust(&json!("0"), &metadata, PropertyKey::PageUp)
                .unwrap()
                .value,
            json!("5")
        );
    }
    #[test]
    fn every_row_key_toggles_booleans_and_uses_web_truth_values() {
        for key in [
            PropertyKey::Left,
            PropertyKey::Right,
            PropertyKey::PageUp,
            PropertyKey::PageDown,
        ] {
            assert_eq!(
                adjust(&json!("yes"), &json!({"valueType":"boolean"}), key)
                    .unwrap()
                    .value,
                json!(false)
            );
            assert_eq!(
                adjust(&json!(false), &json!({"valueType":"boolean"}), key)
                    .unwrap()
                    .value,
                json!(true)
            );
        }
    }
    #[test]
    fn numeric_steps_snap_before_clamping_and_report_partial_boundaries() {
        let metadata =
            json!({"valueType":"number","range":{"min":20,"max":20000,"step":100,"anchor":0}});
        assert_eq!(
            adjust(&json!(20), &metadata, PropertyKey::Right)
                .unwrap()
                .value,
            json!(100)
        );
        let adjustment = adjust(&json!(100), &metadata, PropertyKey::Left).unwrap();
        assert_eq!(adjustment.value, json!(20));
        assert!(adjustment.hit_boundary);
        let adjustment = adjust(
            &json!(0.99),
            &json!({"valueType":"number","range":{"min":0.05,"max":1,"step":0.01}}),
            PropertyKey::PageUp,
        )
        .unwrap();
        assert_eq!(adjustment.value, json!(1));
        assert!(adjustment.hit_boundary);
        assert!(
            adjust(
                &json!(1),
                &json!({"valueType":"number","range":{"min":1,"max":2}}),
                PropertyKey::Left
            )
            .unwrap()
            .hit_boundary
        );
    }
}

#[cfg(test)]
mod numeric_entry_tests {
    use super::*;
    #[test]
    fn numeric_entry_uses_canonical_fallback_and_clamps_without_changing_metadata() {
        let metadata = json!({"valueType":"number","range":{"min":0.1,"max":2,"step":0.1},"options":["ignored"]});
        let entry = NumericEntry::from_field(&metadata, json!(1)).unwrap();
        assert_eq!(
            adjust_numeric_text("bad", &entry.metadata, &entry.fallback, PropertyKey::Right)
                .unwrap()
                .value,
            json!(1.1)
        );
        let clipped =
            adjust_numeric_text("1.9", &entry.metadata, &entry.fallback, PropertyKey::PageUp)
                .unwrap();
        assert_eq!(clipped.value, json!(2));
        assert!(clipped.hit_boundary);
        assert_eq!(entry.metadata, metadata);
        assert!(NumericEntry::from_field(&json!({"valueType":"text"}), json!("name")).is_none());
    }
}
