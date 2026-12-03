//! Presentation adapters for canonical item editor fields and semantic writes.
use serde_json::{Value, json};

#[derive(Clone)]
pub(super) struct Draft {
    pub text: String,
    pub version: Option<u64>,
}

/// Rebase a retained text draft only when the reviewed item has a newer version.
pub(super) fn rebase_draft(
    draft: &mut Draft,
    submitted_text: &str,
    expected: Option<u64>,
    current: Option<u64>,
) -> bool {
    if draft.text != submitted_text
        || draft.version != expected
        || current.is_none()
        || current == expected
    {
        return false;
    }
    draft.version = current;
    true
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
    use crate::ui::browser::PropertyKey;

    #[test]
    fn stale_rejection_rebases_version_without_consuming_draft_and_supports_repeated_rejections() {
        let mut draft = Draft {
            text: "my edit".into(),
            version: Some(4),
        };
        assert!(rebase_draft(&mut draft, "my edit", Some(4), Some(5)));
        assert_eq!(draft.text, "my edit");
        assert_eq!(draft.version, Some(5));
        assert!(rebase_draft(&mut draft, "my edit", Some(5), Some(6)));
        assert_eq!(draft.text, "my edit");
        assert_eq!(draft.version, Some(6));
        assert!(!rebase_draft(&mut draft, "my edit", Some(6), Some(6)));
        assert_eq!(draft.text, "my edit");
        assert_eq!(draft.version, Some(6));
        draft.text = "newer edit".into();
        assert!(!rebase_draft(&mut draft, "my edit", Some(6), Some(7)));
        assert_eq!(draft.text, "newer edit");
        assert_eq!(draft.version, Some(6));
    }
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
                key.operation(),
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
