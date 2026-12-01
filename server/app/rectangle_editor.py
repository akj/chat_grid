"""Server projections and semantic field validation for platforms and regions."""

from copy import deepcopy
from typing import TYPE_CHECKING, TypeVar, cast

from .builder_authoring import _validate_value, revision
from .builder_catalog import builder_catalog
from .models import BuilderProjection, COORDINATE_LIMIT, NamedRegion, Platform

Rectangle = TypeVar("Rectangle", Platform, NamedRegion)

if TYPE_CHECKING:
    from .server import SignalingServer


def new_platform_draft(
    server: "SignalingServer", x: int, y: int, z: int
) -> tuple[dict, list[dict]]:
    """Choose the initial platform placement and defaults for every client."""
    fields = [
        row
        for row in deepcopy(
            builder_catalog(server.platform_service.footstep_sets)["platform"]
        )
        if row.get("context") not in {"list", "existing"}
    ]
    values = {row["id"]: row["default"] for row in fields if "default" in row}
    values.update(startX=x, endX=x, startY=y, endY=y, z=z)
    for row in fields:
        if row["id"] in values:
            row["value"] = values[row["id"]]
    return values, fields


def project(
    server: "SignalingServer", entity: Platform | NamedRegion
) -> BuilderProjection:
    """Project ordered controls with live values, choices and geometry limits."""
    kind = "platform" if isinstance(entity, Platform) else "region"
    fields = []
    values = entity.model_dump(exclude={"editor"})
    for row in deepcopy(builder_catalog(server.platform_service.footstep_sets)[kind]):
        if row.get("context") in {"draft", "list"}:
            continue
        key = row["id"]
        if key in values:
            row["value"] = values[key]
        if kind == "region" and key in {"startX", "startY"}:
            row["range"]["max"] = values["end" + key[-1]]
        elif kind == "region" and key in {"endX", "endY"}:
            row["range"]["min"] = values["start" + key[-1]]
        elif key in {"slideX", "slideY"}:
            start, end = values["start" + key[-1]], values["end" + key[-1]]
            row["value"] = start
            row["displayValue"] = f"{start} to {end}"
            row["range"].update(max=COORDINATE_LIMIT - (end - start))
        fields.append(row)
    return BuilderProjection(revision=revision(entity), fields=fields)


def public_entity(server: "SignalingServer", entity: Rectangle) -> Rectangle:
    """Attach transient metadata without changing live or persisted geometry."""
    return entity.model_copy(update={"editor": project(server, entity)})


def check_revision(entity: Platform | NamedRegion, expected: str | None) -> None:
    """Reject an edit based on another version of the selected rectangle."""
    if expected != revision(entity):
        raise ValueError(
            "This object changed. Review its current values and try again."
        )


def set_field(
    server: "SignalingServer",
    entity: Platform | NamedRegion,
    field: str,
    value: object,
    expected: str | None,
) -> dict:
    """Validate a semantic field and translate geometry using the current rectangle."""
    projection = project(server, entity)
    check_revision(entity, expected)
    row = next((row for row in projection.fields if row["id"] == field), None)
    if row is None:
        raise ValueError("This property is not currently editable.")
    _validate_value(row, value)
    if field in {"slideX", "slideY"}:
        axis = field[-1]
        start, end = getattr(entity, "start" + axis), getattr(entity, "end" + axis)
        return {
            "start" + axis: value,
            "end" + axis: int(cast(int, value)) + end - start,
        }
    return {field: value.strip() if isinstance(value, str) else value}
