"""Resolve read-only discovery commands against the current world."""

from collections.abc import Iterable, Iterator
from typing import Literal

from .client import ClientConnection
from .incline_service import InclineService
from .item_geometry import nearest_item_cell
from .models import LocatedTarget, LocateResultPacket, WorldItem


def locatable_users(
    actor: ClientConnection,
    people: Iterable[ClientConnection],
    inclines: InclineService,
) -> Iterator[ClientConnection]:
    """Offer the same nearby people to the command menu and the locate handler."""
    incline_id = inclines.place(actor).incline_id
    for peer in people:
        if (
            peer.id != actor.id
            and peer.world_ready
            and peer.authenticated
            and not peer.revoked
            and (
                peer.z == actor.z
                or (
                    incline_id is not None
                    and inclines.place(peer).incline_id == incline_id
                )
            )
        ):
            yield peer


def locate(
    actor: ClientConnection,
    kind: Literal["user", "item"],
    people: Iterable[ClientConnection],
    items: Iterable[WorldItem],
    inclines: InclineService,
) -> LocateResultPacket:
    """Find nearby users on this elevation or incline, or the closest same-level item."""
    candidates: Iterable[tuple[str, int, int, int]]
    if kind == "user":
        candidates = (
            (peer.id, peer.x, peer.y, peer.z)
            for peer in locatable_users(actor, people, inclines)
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
        key, x, y, z = nearest
        target = LocatedTarget(id=key, x=x, y=y, z=z)
    return LocateResultPacket(kind=kind, target=target)


def _item_positions(
    actor: ClientConnection, items: Iterable[WorldItem]
) -> Iterator[tuple[str, int, int, int]]:
    for item in items:
        if item.carrierId:
            continue
        pos = nearest_item_cell(item, actor.x, actor.y, actor.z)
        if pos is not None:
            yield item.id, pos[0], pos[1], actor.z
