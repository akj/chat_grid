"""Ephemeral server-owned ordering keys for World Builder entity lists."""

from typing import TYPE_CHECKING, TypeVar

from .builder_catalog import builder_catalog

from .models import (
    AmbianceRegion,
    COORDINATE_LIMIT,
    Incline,
    NamedRegion,
    Platform,
    Travelator,
    WallStructure,
)

Entity = TypeVar(
    "Entity", Platform, NamedRegion, WallStructure, AmbianceRegion, Travelator, Incline
)

if TYPE_CHECKING:
    from .structure_service import StructureService


def public_wall(service: "StructureService", wall: WallStructure) -> WallStructure:
    """Project the door list and expose creation only on supported free edges."""
    projected = with_sort_key(wall)
    choices = [
        {key: row[key] for key in ("id", "label", "tooltip")}
        for row in builder_catalog([])["door"]
        if row.get("context") == "list" and service.door_positions(wall)
    ]
    choices.extend(
        door.listEntry for door in projected.doors if door.listEntry is not None
    )
    return projected.model_copy(update={"doorActions": choices})


def sort_key(floor: int, name: str, entity_id: str) -> str:
    """Encode elevation, casefolded Unicode name and ID as a client-neutral ASCII key."""
    name_key = name.casefold().encode("utf-8").hex()
    id_key = entity_id.encode("utf-8").hex()
    return f"{floor + COORDINATE_LIMIT + 1:07d}:{name_key}!{id_key}"


def with_sort_key(entity: Entity) -> Entity:
    """Attach canonical list text and order without changing authored fields."""
    floor = (
        entity.z
        if isinstance(entity, Platform)
        else entity.lowerZ
        if isinstance(entity, Incline)
        else entity.floorZ
    )
    name = entity.title if isinstance(entity, WallStructure) else entity.name
    if isinstance(entity, Incline):
        label = (
            f"{name}, {entity.lowerX}, {entity.lowerY} to "
            f"{entity.upperX}, {entity.upperY}, elevation {floor} to {entity.upperZ}"
        )
        kind = "incline"
    elif isinstance(entity, WallStructure):
        label = (
            f"{name}, {entity.length} squares, {entity.orientation}, "
            f"start {entity.startX}, {entity.startY}, elevation {floor}"
        )
        kind = "wall"
    else:
        label = (
            f"{name}, {entity.startX}, {entity.startY} to "
            f"{entity.endX}, {entity.endY}, elevation {floor}"
        )
        kind = (
            "platform"
            if isinstance(entity, Platform)
            else "region"
            if isinstance(entity, NamedRegion)
            else "ambiance"
            if isinstance(entity, AmbianceRegion)
            else "travelator"
        )
    values: dict[str, object] = {
        "sortKey": sort_key(floor, name, entity.id),
        "listEntry": {
            "id": entity.id,
            "label": label,
            "tooltip": f"Press Enter to edit this {kind}.",
        },
    }
    if isinstance(entity, WallStructure):
        values["doors"] = [
            door.model_copy(
                update={
                    "listEntry": {
                        "id": door.id,
                        "label": f"{door.title}, edge {door.offset + 1}",
                        "tooltip": "Press Enter to edit this door.",
                    }
                }
            )
            for door in sorted(entity.doors, key=lambda door: door.offset)
        ]
    return entity.model_copy(update=values)
