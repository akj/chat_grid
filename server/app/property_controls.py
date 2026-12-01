"""Shared server resolution for metadata-driven property adjustments."""

from decimal import Decimal, ROUND_FLOOR
from typing import Any


def stepped_number(
    value: int | float, limits: dict, step_count: int = 0, *, clamp: bool = False
) -> int | float:
    """Snap to the declared anchor using decimal arithmetic, optionally clamping."""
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
    if clamp:
        result = min(high, max(low, result))
    elif not low <= result <= high:
        raise ValueError("End of range.")
    return int(result) if result == result.to_integral_value() else float(result)


def resolve_adjustment(
    current: object,
    metadata: dict[str, Any],
    operation: str,
    *,
    clamp: bool = False,
) -> str | bool | int | float:
    """Resolve a relative property operation; optionally clamp numeric page steps."""
    if operation not in {"previous", "next", "pageUp", "pageDown"}:
        raise ValueError("Invalid field adjustment.")
    options = metadata.get("options", [])
    page = operation in {"pageUp", "pageDown"}
    if options:
        values = [
            option.get("id", option) if isinstance(option, dict) else option
            for option in options
        ]
        index = values.index(current) if current in values else 0
        delta = max(1, min(10, len(values) - 1)) if page else 1
        if operation in {"previous", "pageUp"}:
            delta = -delta
        value = values[(index + delta) % len(values)]
        if isinstance(value, (str, bool, int, float)):
            return value
        raise ValueError("Invalid option value.")
    kind = metadata.get("valueType", "text")
    if kind == "boolean":
        return not current
    if kind != "number":
        raise ValueError("This field has no stepped adjustment.")
    if isinstance(current, bool) or not isinstance(current, (int, float)):
        raise ValueError("Enter a number for this field.")
    direction = -1 if operation in {"previous", "pageDown"} else 1
    value = stepped_number(
        current,
        metadata.get("range", {}),
        direction * (10 if page else 1),
        clamp=clamp,
    )
    if clamp and value == current:
        raise ValueError("End of range.")
    return value


def display_value(value: str | bool | int | float, metadata: dict[str, Any]) -> str:
    """Format one canonical scalar using its shared option and boolean metadata."""
    options = metadata.get("options", [])
    for option in options:
        option_id = option.get("id", option) if isinstance(option, dict) else option
        if option_id == value and isinstance(option, dict):
            return str(option.get("label", value))
    if isinstance(value, bool):
        return "on" if value else "off"
    return str(value)
