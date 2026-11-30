"""Resolve read-only discovery commands against the current world."""

from collections.abc import Iterable, Iterator
from typing import Literal

from .client import ClientConnection
from .item_geometry import nearest_item_cell
from .models import LocatedTarget, LocateResultPacket, WorldItem


def locate(
    actor: ClientConnection,
    kind: Literal["user", "item"],
    people: Iterable[ClientConnection],
    items: Iterable[WorldItem],
) -> LocateResultPacket:
    """Use the closest same-level footprint edge; retain world order for ties."""
    candidates: Iterable[tuple[str, int, int]]
    if kind == "user":
        candidates = (
            (peer.id, peer.x, peer.y)
            for peer in people
            if peer.id != actor.id
            and peer.world_ready
            and peer.authenticated
            and not peer.revoked
            and peer.z == actor.z
        )
    else:
        candidates = _item_positions(actor, items)
    nearest = min(
        candidates,
        key=lambda p: (actor.x - p[1]) ** 2 + (actor.y - p[2]) ** 2,
        default=None,
    )
    target = None
    if nearest is not None:
        key, x, y = nearest
        target = LocatedTarget(id=key, x=x, y=y, z=actor.z)
    return LocateResultPacket(kind=kind, target=target)


def _item_positions(
    actor: ClientConnection, items: Iterable[WorldItem]
) -> Iterator[tuple[str, int, int]]:
    for item in items:
        if item.carrierId:
            continue
        pos = nearest_item_cell(item, actor.x, actor.y, actor.z)
        if pos is not None:
            yield item.id, pos[0], pos[1]
