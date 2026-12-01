"""Project ordered editable item fields and resolve edits against live world state."""

from decimal import Decimal, ROUND_FLOOR
from typing import Any

from .item_catalog import (
    ITEM_TYPE_EDITABLE_PROPERTIES,
    ITEM_TYPE_PROPERTY_METADATA,
    get_item_global_properties,
)
from .item_geometry import ITEM_DIMENSIONS, item_bounds
from .models import ItemFieldEdit, WorldItem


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


def _stepped_number(
    value: int | float, limits: dict, step_count: int = 0
) -> int | float:
    """Snap to the declared anchor using decimal arithmetic, including at the bounds."""
    scale = Decimal(str(limits.get("step", 1)))
    anchor = Decimal(str(limits.get("anchor", limits.get("min", 0))))
    amount = Decimal(str(value))
    low = Decimal(str(limits.get("min", "-Infinity")))
    high = Decimal(str(limits.get("max", "Infinity")))
    if not amount.is_finite() or not low <= amount <= high:
        raise ValueError("Value is outside the field range.")
    steps = ((amount - anchor) / scale + Decimal("0.5")).to_integral_value(
        rounding=ROUND_FLOOR
    )
    result = anchor + scale * (steps + step_count)
    if not low <= result <= high:
        raise ValueError("End of range.")
    return int(result) if result == result.to_integral_value() else float(result)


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
            return _stepped_number(value, metadata.get("range", {}))
        return value
    page = edit.operation in ("pageUp", "pageDown")
    if options:
        index = options.index(current) if current in options else 0
        delta = max(1, min(10, len(options) - 1)) if page else 1
        if edit.operation in ("previous", "pageUp"):
            delta = -delta
        return options[(index + delta) % len(options)]
    if kind == "boolean":
        return not current
    if kind != "number":
        raise ValueError("This field has no stepped adjustment.")
    direction = -1 if edit.operation in ("previous", "pageDown") else 1
    return _stepped_number(
        current, metadata.get("range", {}), direction * (10 if page else 1)
    )
