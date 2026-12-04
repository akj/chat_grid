"""Event-driven validity for the connection's currently opened item session."""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal
import uuid

from .client import ClientConnection, ItemSession
from .item_targets import nearby_items
from .models import (
    AuthPermissionsPacket,
    BroadcastPositionPacket,
    ItemRemovePacket,
    ItemSessionClosedPacket,
    ItemUpsertPacket,
    SessionReplacedPacket,
    TeleportTransitionPacket,
    WorldRestoredPacket,
)

if TYPE_CHECKING:
    from .item_runtime import ItemRuntime


class ItemSessions:
    """Track one opened view without scanning unrelated actors or authored items."""

    def __init__(self, runtime: ItemRuntime) -> None:
        """Reuse the existing item validators, note cleanup and transport."""
        self.runtime = runtime

    def error(
        self, client: ClientConnection, item_id: str, requires_proximity: bool = True
    ) -> str | None:
        """Apply canonical availability to a view and its subsequent actions."""
        item = self.runtime.items.get(item_id)
        if not self.runtime.client_has_permission(client, "item.use"):
            return "You are no longer allowed to use items."
        if item is None or item.carrierId not in (None, client.id):
            return "The item is no longer available."
        if requires_proximity and not nearby_items(
            [item], client, on_incline=self.runtime.on_incline(client)
        ):
            return "The item is no longer available here."
        if self.runtime.is_teleporting(client):
            return "The item is unavailable during teleport travel."
        return None

    async def open(
        self,
        client: ClientConnection,
        item_id: str,
        kind: Literal["interaction", "piano"],
        *,
        requires_proximity: bool = True,
        renew: bool = False,
    ) -> str | None:
        """Issue an identity only while available, rechecking after awaited cleanup."""
        current = client.item_session
        if (
            not renew
            and current
            and current.item_id == item_id
            and current.kind == kind
            and self.error(client, item_id, requires_proximity) is None
        ):
            client.item_session = ItemSession(
                current.id, item_id, kind, requires_proximity
            )
            return current.id
        closed = await self.close(client)
        if closed is not None:
            await self.runtime.delivery.send(client, closed)
        if self.error(client, item_id, requires_proximity) is not None:
            return None
        session = ItemSession(uuid.uuid4().hex, item_id, kind, requires_proximity)
        client.item_session = session
        return session.id

    async def close(
        self,
        client: ClientConnection,
        *,
        expected_id: str | None = None,
        notify: bool = True,
        reason: str = "",
    ) -> ItemSessionClosedPacket | None:
        """Clear identity before awaiting cleanup so reentrant events cannot close it twice."""
        session = client.item_session
        if session is None or (expected_id is not None and session.id != expected_id):
            return None
        client.item_session = None
        if session.kind == "piano":
            await self.runtime.piano.release_client_item(
                client, session.item_id, session.id
            )
        if not notify:
            return None
        return ItemSessionClosedPacket(
            itemId=session.item_id,
            sessionId=session.id,
            kind=session.kind,
            reason=reason,
        )

    async def project(
        self, client: ClientConnection, event: object
    ) -> ItemSessionClosedPacket | None:
        """Recheck only this connection's active item after relevant confirmed events."""
        session = client.item_session
        if session is None:
            return None
        if isinstance(event, (WorldRestoredPacket, SessionReplacedPacket)):
            await self.close(client, notify=False)
            return None
        if isinstance(event, BroadcastPositionPacket):
            if event.id != client.id:
                return None
        elif isinstance(event, ItemUpsertPacket):
            if event.item.id != session.item_id:
                return None
        elif isinstance(event, ItemRemovePacket):
            if event.itemId != session.item_id:
                return None
        elif isinstance(event, TeleportTransitionPacket):
            if event.phase != "start":
                return None
        elif not isinstance(event, AuthPermissionsPacket):
            return None
        error = self.error(client, session.item_id, session.requires_proximity)
        if error is None:
            return None
        return await self.close(client, expected_id=session.id, reason=error)
