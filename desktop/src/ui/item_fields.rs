//! Presentation adapters for canonical item editor fields and semantic writes.
use super::browser::PropertyKey;
use serde_json::{Value, json};

#[derive(Clone)]
pub(super) struct Draft {
    pub text: String,
    pub version: Option<u64>,
}

pub(super) fn managed(item: &Value) -> bool {
    item["editorFields"].is_array()
}

pub(super) fn value(item: &Value, key: &str) -> Option<Value> {
    item["editorFields"]
        .as_array()?
        .iter()
        .find(|field| field["id"] == key)
        .map(|field| field["value"].clone())
}

pub(super) fn operation(key: PropertyKey) -> &'static str {
    match key {
        PropertyKey::Left => "previous",
        PropertyKey::Right => "next",
        PropertyKey::PageUp => "pageUp",
        PropertyKey::PageDown => "pageDown",
    }
}

pub(super) fn packet(
    item_id: &str,
    request_id: &str,
    field: &str,
    operation: &str,
    value: &Value,
    version: Option<u64>,
) -> Value {
    let mut edit = json!({"field":field,"operation":operation});
    if operation == "set" {
        edit["value"] = value.clone();
        edit["expectedVersion"] = json!(version);
    }
    json!({"type":"item_update","itemId":item_id,"requestId":request_id,"fieldEdit":edit})
}

pub(super) fn accepted_value(packet: &Value, fallback: &Value) -> Value {
    packet["acceptedField"]
        .get("value")
        .cloned()
        .unwrap_or_else(|| fallback.clone())
}

pub(super) fn feedback(packet: &Value, fallback: &Value) -> String {
    packet["acceptedField"]["displayValue"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| super::browser::value_label(&accepted_value(packet, fallback)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stepped_intents_have_no_predicted_value_or_stale_version() {
        for (key, expected) in [
            (PropertyKey::Left, "previous"),
            (PropertyKey::Right, "next"),
            (PropertyKey::PageUp, "pageUp"),
            (PropertyKey::PageDown, "pageDown"),
        ] {
            let packet = packet(
                "item",
                "request",
                "width",
                operation(key),
                &json!(99),
                Some(4),
            );
            assert_eq!(
                packet["fieldEdit"],
                json!({"field":"width","operation":expected})
            );
        }
    }
    #[test]
    fn absolute_sets_capture_the_original_editor_version_and_canonical_feedback() {
        let packet = packet(
            "item",
            "request",
            "title",
            "set",
            &json!("My draft"),
            Some(7),
        );
        assert_eq!(packet["fieldEdit"]["expectedVersion"], 7);
        assert_eq!(packet["fieldEdit"]["value"], "My draft");
        let reply = json!({"acceptedField":{"id":"instrument","value":"piano","displayValue":"Grand piano"}});
        assert_eq!(feedback(&reply, &json!("guessed")), "Grand piano");
        assert_eq!(accepted_value(&reply, &Value::Null), "piano");
        assert_eq!(feedback(&json!({}), &json!(12)), "12");
    }
}
