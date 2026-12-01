"""Canonical item target identity and order for player interaction controls."""

from collections.abc import Iterable

from .client import ClientConnection
from .item_geometry import nearest_item_cell
from .models import WorldItem


def nearby_items(
    items: Iterable[WorldItem], actor: ClientConnection
) -> list[WorldItem]:
    """Order held items first and suppress floor interactions from inside a cabin."""
    held = []
    placed = []
    for item in items:
        if item.carrierId == actor.id:
            held.append(item)
        elif item.carrierId is None and (
            item.id == actor.elevator_id
            if actor.elevator_id
            else nearest_item_cell(item, actor.x, actor.y, actor.z)
            == (actor.x, actor.y)
        ):
            placed.append(item)
    return held + placed
