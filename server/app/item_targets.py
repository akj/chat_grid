"""Canonical item target identity and order for player interaction controls."""

from collections.abc import Iterable

from .client import ClientConnection
from .item_geometry import nearest_item_cell
from .models import WorldItem


def items_at_position(
    items: Iterable[WorldItem], position: tuple[int, int, int]
) -> list[WorldItem]:
    """Return placed items at a map cell in canonical world insertion order."""
    x, y, z = position
    return [
        item
        for item in items
        if item.carrierId is None and nearest_item_cell(item, x, y, z) == (x, y)
    ]


def nearby_items(
    items: Iterable[WorldItem], actor: ClientConnection, *, on_incline: bool
) -> list[WorldItem]:
    """Order held items first and suppress floor interactions from a cabin or incline.

    An incline interior can share coordinates with the floor below a shallow
    ramp, so, as in an elevator cabin, only carried items are within reach.
    """
    held = []
    placed = []
    for item in items:
        if item.carrierId == actor.id:
            held.append(item)
        elif (
            item.carrierId is None
            and not on_incline
            and (
                item.id == actor.elevator_id
                if actor.elevator_id
                else nearest_item_cell(item, actor.x, actor.y, actor.z)
                == (actor.x, actor.y)
            )
        ):
            placed.append(item)
    return held + placed
