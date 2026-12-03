"""Server-owned travelator field projections and stateless authoring previews."""

from copy import deepcopy
import hashlib
import json
from typing import Mapping

from pydantic import ValidationError

from .builder_catalog import builder_catalog
from .models import COORDINATE_LIMIT, Travelator
from .property_controls import resolve_adjustment
from .travelator_service import TravelatorError

_DIRECTIONS = {"north": (0, 1), "east": (1, 0), "south": (0, -1), "west": (-1, 0)}


def candidate(values: Mapping[str, object]) -> Travelator:
    """Validate global geometry without requiring a draft to have platform support."""
    values = dict(values)
    values.pop("sortKey", None)
    values.pop("listEntry", None)
    values.pop("editor", None)
    if isinstance(values.get("name"), str):
        values["name"] = str(values["name"]).strip()
    try:
        belt = Travelator.model_validate({**values, "id": "draft"})
    except ValidationError as exc:
        raise TravelatorError(str(exc.errors()[0]["msg"])) from exc
    if (belt.startX == belt.endX) == (belt.startY == belt.endY):
        raise TravelatorError(
            "Travelators need at least two squares in a straight horizontal or vertical line."
        )
    return belt


def draft_values(belt: Travelator) -> dict[str, object]:
    """Share the live schema with previews, excluding the persisted identity."""
    return belt.model_dump(exclude={"id", "editor", "sortKey", "listEntry"})


def revision(belt: Travelator) -> str:
    """Bind axis-dependent edits to the exact canonical projection the actor saw."""
    encoded = json.dumps(
        belt.model_dump(exclude={"editor", "sortKey", "listEntry"}),
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    return hashlib.sha256(encoded).hexdigest()


def new_draft(x: int, y: int, z: int) -> Travelator:
    """Seed a minimal eastbound draft at the actor, reversing at the coordinate edge."""
    rows = {row["id"]: row for row in builder_catalog([])["travelator"]}
    return candidate(
        dict(
            name=rows["name"]["default"],
            secondsPerSquare=rows["secondsPerSquare"]["default"],
            startX=x,
            startY=y,
            endX=x + 1 if x < COORDINATE_LIMIT else x - 1,
            endY=y,
            floorZ=z,
        )
    )


def project(belt: Travelator, *, existing: bool) -> list[dict]:
    """Return ordered generic fields with authoritative values, labels and limits."""
    horizontal = belt.startY == belt.endY
    start = belt.startX if horizontal else belt.startY
    end = belt.endX if horizontal else belt.endY
    values: dict[str, object] = {
        **draft_values(belt),
        "setStart": start,
        "setEnd": end,
        "slide": belt.startY if horizontal else belt.startX,
        "direction": next(
            name for name, vector in _DIRECTIONS.items() if vector == belt.direction
        ),
    }
    context = "existing" if existing else "draft"
    rows = deepcopy(builder_catalog([])["travelator"])
    result = []
    for row in rows:
        if row.get("context") not in (None, context):
            continue
        field = row["id"]
        if field in values:
            row["value"] = values[field]
        if field == "delete":
            row["confirmation"] = f"Delete {belt.name}?"
        if field in ("setStart", "setEnd"):
            increasing = end > start
            bound = "max" if (field == "setStart") == increasing else "min"
            row["range"][bound] = (
                (end - 1 if increasing else end + 1)
                if field == "setStart"
                else (start + 1 if increasing else start - 1)
            )
            row["displayValue"] = (
                f"{belt.startX}, {belt.startY}, {belt.floorZ}"
                if field == "setStart"
                else f"{belt.endX}, {belt.endY}, {belt.floorZ}"
            )
        elif field == "slide":
            row["label"] += " vertically" if horizontal else " horizontally"
        result.append(row)
    return result


def set_field(
    belt: Travelator,
    field: str | None,
    value: object,
    operation: str | None = None,
) -> Travelator:
    """Apply a scalar field using the projected axis and the shared model contract."""
    rows = {row["id"]: row for row in project(belt, existing=False)}
    row = rows.get(field or "")
    if row is None or "valueType" not in row:
        raise TravelatorError("Unknown travelator property.")
    if operation is not None:
        if operation not in {"previous", "next", "pageUp", "pageDown"}:
            raise TravelatorError("Invalid travelator adjustment.")
        try:
            value = resolve_adjustment(row["value"], row, operation)
        except ValueError as exc:
            raise TravelatorError(str(exc)) from exc
    if row["valueType"] == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise TravelatorError("Enter a number for this property.")
        limits = row["range"]
        if not limits["min"] <= value <= limits["max"]:
            raise TravelatorError(
                "Keep the travelator within the coordinate range and at least two squares long."
            )
        if field != "secondsPerSquare":
            if value != int(value):
                raise TravelatorError("Enter a whole coordinate.")
            value = int(value)
    values = draft_values(belt)
    horizontal = belt.startY == belt.endY
    if field == "setStart":
        values["startX" if horizontal else "startY"] = value
    elif field == "setEnd":
        values["endX" if horizontal else "endY"] = value
    elif field == "slide":
        values.update(
            {"startY": value, "endY": value}
            if horizontal
            else {"startX": value, "endX": value}
        )
    elif field == "direction":
        if not isinstance(value, str) or value not in _DIRECTIONS:
            raise TravelatorError("Choose a travelator direction.")
        dx, dy = _DIRECTIONS[value]
        old_dx, old_dy = belt.direction
        if (dx, dy) == (-old_dx, -old_dy):
            values.update(
                startX=belt.endX, startY=belt.endY, endX=belt.startX, endY=belt.startY
            )
        else:
            length = abs(belt.endX - belt.startX) + abs(belt.endY - belt.startY)
            values.update(
                endX=belt.startX + dx * length, endY=belt.startY + dy * length
            )
    else:
        values[str(field)] = value
    return candidate(values)
