"""Project ordered editable item fields and resolve edits against live world state."""

from typing import Any

from .item_catalog import (
    ITEM_TYPE_EDITABLE_PROPERTIES,
    ITEM_TYPE_PROPERTY_METADATA,
    get_item_global_properties,
)
from .item_geometry import ITEM_DIMENSIONS, item_bounds
from .models import ItemFieldEdit, WorldItem
from .property_controls import resolve_adjustment, stepped_number


def _visible(values: dict, conditions: dict) -> bool:
    for key, expected in conditions.items():
        actual = values.get(key)
        if isinstance(expected, str) and expected.startswith("!"):
            if (
                key == "emitSound"
                and expected == "!"
                and str(actual or "").strip().lower() in {"", "none", "off"}
            ):
                return False
            if str(actual) == expected[1:]:
                return False
        elif actual != expected:
            return False
    return True


def editor_fields(item: WorldItem) -> list[dict]:
    """Project current raw values; clients can reuse metadata from the welcome catalog."""
    values = {
        **get_item_global_properties(item.type),
        **item.params,
        "title": item.title,
    }
    if item.type == "widget":
        bounds = item_bounds(item)
        for (key, _, _), start, end in zip(ITEM_DIMENSIONS, bounds[:3], bounds[3:]):
            values[key] = end - start + 1
    metadata: dict[str, dict[str, Any]] = ITEM_TYPE_PROPERTY_METADATA.get(item.type, {})
    rows = []
    for key in ITEM_TYPE_EDITABLE_PROPERTIES.get(item.type, ()):
        if _visible(values, metadata.get(key, {}).get("visibleWhen", {})):
            value = values.get(key, "")
            if isinstance(value, list):
                value = ",".join(str(entry) for entry in value)
            rows.append({"id": key, "value": value})
    return rows


def resolve_edit(item: WorldItem, edit: ItemFieldEdit) -> str | bool | int | float:
    """Resolve one visible field before the ordinary item validators and mutation run."""
    field = next((row for row in editor_fields(item) if row["id"] == edit.field), None)
    if field is None:
        raise ValueError("This field is no longer editable.")
    metadata: dict[str, Any] = ITEM_TYPE_PROPERTY_METADATA[item.type].get(
        edit.field, {}
    )
    current = field["value"]
    options = metadata.get("options", [])
    kind = metadata.get("valueType", "text")
    if edit.operation == "set":
        if edit.expectedVersion != item.version:
            raise ValueError("Item changed. Review the current value and try again.")
        value = edit.value
        if value is None or (options and value not in options):
            raise ValueError("Invalid item field value.")
        if kind == "boolean" and type(value) is not bool:
            raise ValueError("Choose on or off.")
        if kind in ("text", "list", "sound") and not isinstance(value, str):
            raise ValueError("Enter text for this field.")
        if (
            isinstance(value, str)
            and "maxLength" in metadata
            and len(value) > metadata["maxLength"]
        ):
            raise ValueError("Text is too long.")
        if kind == "number":
            if not isinstance(value, (float, int)) or isinstance(value, bool):
                raise ValueError("Enter a number for this field.")
            return stepped_number(value, metadata.get("range", {}))
        return value
    return resolve_adjustment(current, metadata, edit.operation)
