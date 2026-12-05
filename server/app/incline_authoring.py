"""Server-owned incline field projections and stateless authoring previews.

Rise is stored as whole tenths (`riseTenths`) and presented as a decimal
`rise` row, so previews and edits never accumulate floating-point drift.
"""

from collections.abc import Callable
from copy import deepcopy
from decimal import Decimal, InvalidOperation
from typing import Mapping

from pydantic import ValidationError

from .builder_catalog import builder_catalog
from .entity_authoring import AuthoredKind, draft_values
from .incline_service import InclineError, InclineService
from .models import (
    CARDINAL_VECTORS,
    COORDINATE_LIMIT,
    Incline,
    InclineActionResultPacket,
    InclineAuthoringResultPacket,
    InclineRemovePacket,
    InclineUpsertPacket,
)
from .property_controls import resolve_adjustment


def _tenths(value: int) -> int | float:
    """Present whole tenths as the shortest exact decimal number."""
    amount = Decimal(value) / 10
    return int(amount) if amount == amount.to_integral_value() else float(amount)


def candidate(values: Mapping[str, object]) -> Incline:
    """Validate field types and limits without requiring platform support."""
    values = dict(values)
    values.pop("sortKey", None)
    values.pop("listEntry", None)
    if isinstance(values.get("name"), str):
        values["name"] = str(values["name"]).strip()
    try:
        return Incline.model_validate({**values, "id": "draft"})
    except ValidationError as exc:
        raise InclineError(str(exc.errors()[0]["msg"])) from exc


def new_draft(x: int, y: int, z: int) -> Incline:
    """Seed an eastbound draft whose lower endpoint is the builder's square."""
    rows = {row["id"]: row for row in builder_catalog([])["incline"]}
    length = rows["length"]["default"]
    return candidate(
        dict(
            name=rows["name"]["default"],
            lowerX=x,
            lowerY=y,
            lowerZ=z,
            direction="east" if x + length <= COORDINATE_LIMIT else "west",
            length=length,
            riseTenths=round(Decimal(str(rows["rise"]["default"])) * 10),
            travelTimeMs=rows["travelTimeMs"]["default"],
        )
    )


def project(incline: Incline, *, existing: bool) -> list[dict]:
    """Return ordered generic fields with authoritative values and labels."""
    values: dict[str, object] = {
        **draft_values(incline),
        "rise": _tenths(incline.riseTenths),
    }
    context = "existing" if existing else "draft"
    result = []
    for row in deepcopy(builder_catalog([])["incline"]):
        if row.get("context") not in (None, context):
            continue
        field = row["id"]
        if field in values:
            row["value"] = values[field]
        if field == "upperEndpoint":
            row["displayValue"] = (
                f"{incline.upperX}, {incline.upperY}, "
                f"{_tenths(incline.tenths_at(incline.length))}"
            )
        elif field == "delete":
            row["confirmation"] = f"Delete {incline.name}?"
        result.append(row)
    return result


def set_field(
    incline: Incline,
    field: str | None,
    value: object,
    operation: str | None = None,
) -> Incline:
    """Apply one scalar field, resolving relative steps on the projected value."""
    rows = {row["id"]: row for row in project(incline, existing=False)}
    row = rows.get(field or "")
    if row is None or "valueType" not in row:
        raise InclineError("Unknown incline property.")
    if row["valueType"] == "readonly":
        raise InclineError(f"{row['label']} is calculated and cannot be set.")
    if operation is not None:
        try:
            value = resolve_adjustment(row["value"], row, operation)
        except ValueError as exc:
            raise InclineError(str(exc)) from exc
    values = draft_values(incline)
    if row["valueType"] == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise InclineError("Enter a number for this property.")
        limits = row["range"]
        if not limits["min"] <= value <= limits["max"]:
            raise InclineError(
                f"Keep {row['label'].lower()} from {limits['min']} to {limits['max']}."
            )
        try:
            scaled = Decimal(str(value)) * (10 if field == "rise" else 1)
        except InvalidOperation as exc:
            raise InclineError("Enter a number for this property.") from exc
        if scaled != scaled.to_integral_value():
            raise InclineError(
                "Enter the rise in tenths, such as 0.5."
                if field == "rise"
                else "Enter a whole number."
            )
        values["riseTenths" if field == "rise" else str(field)] = int(scaled)
    elif field == "direction":
        if not isinstance(value, str) or value not in CARDINAL_VECTORS:
            raise InclineError("Choose an uphill direction.")
        values["direction"] = value
    else:
        values[str(field)] = value
    return candidate(values)


def authored_kind(
    service: InclineService, *, guard: Callable[[Incline, Incline | None], None]
) -> AuthoredKind[Incline]:
    """Bind incline projections and packets to the shared authoring flow.

    `guard` rejects geometry edits and deletion while someone is on the incline.
    """
    return AuthoredKind(
        noun="incline",
        error=InclineError,
        entities=lambda: service.inclines,
        add=service.add,
        update=service.update,
        remove=service.remove,
        candidate=candidate,
        new_draft=new_draft,
        project=project,
        set_field=set_field,
        upsert=lambda incline: InclineUpsertPacket(
            type="incline_upsert", incline=incline
        ),
        removed=lambda incline_id: InclineRemovePacket(
            type="incline_remove", inclineId=incline_id
        ),
        result=lambda entity_id, **values: InclineAuthoringResultPacket(
            type="incline_authoring_result", inclineId=entity_id, **values
        ),
        action_result=lambda entity_id, **values: InclineActionResultPacket(
            type="incline_action_result", inclineId=entity_id, **values
        ),
        guard=guard,
    )
