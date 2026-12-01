//! Skip future optional builder controls before native screens consume their values.
use serde_json::Value;

fn supported(row: &Value) -> bool {
    matches!(
        row.get("valueType").and_then(Value::as_str),
        None | Some("text" | "number" | "boolean" | "list" | "action")
    )
}

fn filter_rows(value: &mut Value) {
    if let Some(rows) = value.as_array_mut() {
        rows.retain(supported);
    }
}

pub(crate) fn filter_packet(packet: &mut Value) {
    if let Some(catalog) = packet
        .pointer_mut("/uiDefinitions/builderCatalog")
        .and_then(Value::as_object_mut)
    {
        for fields in catalog.values_mut() {
            filter_rows(fields);
        }
    }
    for key in ["fields", "builderMenu"] {
        if let Some(fields) = packet.get_mut(key) {
            filter_rows(fields);
        }
    }
    for key in ["platforms", "regions"] {
        if let Some(entities) = packet.get_mut(key).and_then(Value::as_array_mut) {
            for entity in entities {
                if let Some(fields) = entity.pointer_mut("/editor/fields") {
                    filter_rows(fields);
                }
            }
        }
    }
    for key in ["platform", "region"] {
        if let Some(fields) = packet
            .get_mut(key)
            .and_then(|entity| entity.pointer_mut("/editor/fields"))
        {
            filter_rows(fields);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn filters_unknown_controls_in_catalogs_and_live_editor_projections() {
        let mut packet = json!({
            "type":"welcome", "auth":{"userId":"builder"},
            "uiDefinitions":{"builderCatalog":{"platform":[
                {"id":"gradient","valueType":"gradient","value":{"colors":[]}},
                {"id":"name","valueType":"text","value":"Bridge"}
            ]}},
            "platforms":[{"id":"bridge","editor":{"revision":"v1","fields":[
                {"id":"gradient","valueType":"gradient"},{"id":"name","valueType":"text"}
            ]}}]
        });
        filter_packet(&mut packet);
        assert_eq!(packet["auth"]["userId"], "builder");
        assert_eq!(
            packet["uiDefinitions"]["builderCatalog"]["platform"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(packet["platforms"][0]["editor"]["fields"][0]["id"], "name");
    }
}
