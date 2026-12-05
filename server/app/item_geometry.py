"""Compact inclusive item bounds and position translation."""

from __future__ import annotations

from .models import COORDINATE_LIMIT, Platform, WorldItem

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


def item_on_elevation(item: WorldItem, z: int) -> bool:
    """Use the shaft's configured stops or the item's inclusive vertical extent."""
    if item.type == "elevator":
        stops = item.params.get("floorZs", [0, 40])
        return isinstance(stops, list) and z in stops
    return item.z <= z <= (item.endZ if item.endZ is not None else item.z)


def nearest_item_cell(
    item: WorldItem, x: int, y: int, z: int, *, platform: Platform | None = None
) -> tuple[int, int] | None:
    """Find the nearest occupied cell at z, optionally restricted to one platform."""
    if not item_on_elevation(item, z) or (platform and platform.z != z):
        return None
    start_x, start_y, _, end_x, end_y, _ = item_bounds(item)
    if item.type == "widget" and any(
        getattr(item, field) is not None for field in END_COORDINATES
    ):
        if platform:
            start_x, end_x = max(start_x, platform.startX), min(end_x, platform.endX)
            start_y, end_y = max(start_y, platform.startY), min(end_y, platform.endY)
            if start_x > end_x or start_y > end_y:
                return None
        return max(start_x, min(x, end_x)), max(start_y, min(y, end_y))
    cells = (
        (start_x + int(offset.get("x", 0)), start_y + int(offset.get("y", 0)))
        for offset in item.occupiedOffsets
    )
    if platform is not None:
        cells = (cell for cell in cells if platform.contains(*cell, z))
    return min(
        cells, key=lambda cell: (cell[0] - x) ** 2 + (cell[1] - y) ** 2, default=None
    )


def list_item_point(
    item: WorldItem, x: int, y: int, z: int
) -> tuple[int, int, int] | None:
    """Return the nearest occupied point for the item list and its command offer."""
    if item.carrierId:
        return None
    if item.type == "elevator":
        stops = item.params.get("floorZs", [0, 40])
        if not isinstance(stops, list) or not stops:
            return None
        elevation = min(stops, key=lambda stop: abs(stop - z))
    else:
        elevation = max(item.z, min(z, item.endZ if item.endZ is not None else item.z))
    cell = nearest_item_cell(item, x, y, elevation)
    return (*cell, elevation) if cell is not None else None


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
