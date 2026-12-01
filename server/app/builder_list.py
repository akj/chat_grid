"""Ephemeral server-owned ordering keys for World Builder entity lists."""

from typing import TypeVar

from .models import (
    AmbianceRegion,
    COORDINATE_LIMIT,
    NamedRegion,
    Platform,
    Travelator,
    WallStructure,
)

Entity = TypeVar(
    "Entity", Platform, NamedRegion, WallStructure, AmbianceRegion, Travelator
)


def sort_key(floor: int, name: str, entity_id: str) -> str:
    """Encode elevation, casefolded Unicode name and ID as a client-neutral ASCII key."""
    name_key = name.casefold().encode("utf-8").hex()
    id_key = entity_id.encode("utf-8").hex()
    return f"{floor + COORDINATE_LIMIT + 1:07d}:{name_key}!{id_key}"


def with_sort_key(entity: Entity) -> Entity:
    """Attach transient list ordering metadata without changing authored fields."""
    floor = entity.z if isinstance(entity, Platform) else entity.floorZ
    name = entity.title if isinstance(entity, WallStructure) else entity.name
    return entity.model_copy(update={"sortKey": sort_key(floor, name, entity.id)})
