"""Compact inclusive item bounds and position translation."""

from __future__ import annotations

from .models import COORDINATE_LIMIT, WorldItem

ITEM_SPAN_LIMIT = 1000
END_COORDINATES = ("endX", "endY", "endZ")
ITEM_DIMENSIONS = (
    ("width", "x", "endX"),
    ("depth", "y", "endY"),
    ("height", "z", "endZ"),
)


def item_bounds(item: WorldItem) -> tuple[int, int, int, int, int, int]:
    """Return start and inclusive end coordinates without enumerating cells."""

    return (
        item.x,
        item.y,
        item.z,
        item.endX if item.endX is not None else item.x,
        item.endY if item.endY is not None else item.y,
        item.endZ if item.endZ is not None else item.z,
    )


def nearest_item_cell(
    item: WorldItem, x: int, y: int, z: int
) -> tuple[int, int] | None:
    """Find the nearest occupied horizontal cell at z, including elevator stops."""
    start_x, start_y, start_z, end_x, end_y, end_z = item_bounds(item)
    stops = item.params.get("floorZs")
    on_floor = z in stops if isinstance(stops, list) else start_z <= z <= end_z
    if not on_floor:
        return None
    if any(getattr(item, field) is not None for field in END_COORDINATES):
        return max(start_x, min(x, end_x)), max(start_y, min(y, end_y))
    cells = (
        (start_x + int(offset.get("x", 0)), start_y + int(offset.get("y", 0)))
        for offset in item.occupiedOffsets
    )
    return min(
        cells, key=lambda cell: (cell[0] - x) ** 2 + (cell[1] - y) ** 2, default=None
    )


def validate_item_bounds(item: WorldItem) -> None:
    """Reject reversed, excessive or unsupported variable bounds."""

    starts = (item.x, item.y, item.z)
    ends = item_bounds(item)[3:]
    for start, end in zip(starts, ends):
        if abs(start) > COORDINATE_LIMIT or abs(end) > COORDINATE_LIMIT:
            raise ValueError("Item coordinates must be between -1000000 and 1000000.")
        if end < start:
            raise ValueError(
                "Ending coordinates must be at or beyond the starting coordinates."
            )
        if end - start + 1 > ITEM_SPAN_LIMIT:
            raise ValueError("Item dimensions cannot exceed 1000 cells on any axis.")
    if item.type != "widget" and starts != ends:
        raise ValueError("Only widgets support editable dimensions.")


def move_item(item: WorldItem, x: int, y: int, z: int) -> None:
    """Translate the anchor and optional endpoints together, preserving dimensions."""

    for field, old, new in zip(END_COORDINATES, (item.x, item.y, item.z), (x, y, z)):
        endpoint = getattr(item, field)
        if endpoint is not None:
            setattr(item, field, endpoint + new - old)
    item.x, item.y, item.z = x, y, z
