"""Client connection model used by the signaling server."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Literal

from websockets.asyncio.server import ServerConnection

from .models import FacingDeg

RateLimitName = Literal["chat", "piano", "item_changes", "item_updates"]


@dataclass(frozen=True)
class ItemSession:
    """One server-issued interaction or piano session owned by this connection."""

    id: str
    item_id: str
    kind: Literal["interaction", "piano"]
    requires_proximity: bool = True


@dataclass
class ClientConnection:
    """Represents one connected websocket client and its world state."""

    websocket: ServerConnection
    id: str
    admission_barrier: asyncio.Event | None = field(default=None, repr=False)
    authenticated: bool = False
    revoked: bool = False
    session_replaced: bool = False
    user_id: str | None = None
    username: str | None = None
    role: str = "user"
    permissions: set[str] | None = None
    session_token: str | None = None
    media_token_expires_at: float = 0
    media_publish_allowed: bool | None = None
    nickname: str = "user..."
    saved_x: int | None = None
    saved_y: int | None = None
    saved_z: int | None = None
    saved_facing_deg: int | None = None
    x: int = 20
    y: int = 20
    z: int = 0
    facing_deg: FacingDeg = 0
    last_position_update_ms: int = 0
    last_seen_at_ms: int = 0
    movement_window_index: int = -1
    movement_window_steps_used: int = 0
    riding_travelator_id: str | None = None
    motion_generation: int = 0
    blocked_travelator_contact: tuple[str, int, int] | None = None
    blocked_walk_contact: tuple[str, int, int] | None = None
    blocked_walk_at_ms: int = 0
    discovery_position: tuple[int, int, int, str] | None = None
    discovery_features: frozenset[str] = frozenset()
    # Track quota crossings without scanning the grid on every item audio/pose update.
    projected_owned_items: set[str] = field(default_factory=set)
    item_session: ItemSession | None = None
    # Fixed-window state per limit: (window index, actions used in that window).
    rate_limit_windows: dict[RateLimitName, tuple[int, int]] = field(
        default_factory=dict
    )
    world_ready: bool = False
    elevator_id: str | None = None
    trusted_proxy: bool = False

    def summary(self) -> dict[str, str | int]:
        """Return a compact serializable snapshot for logs/diagnostics."""

        return {
            "id": self.id,
            "nickname": self.nickname,
            "x": self.x,
            "y": self.y,
            "z": self.z,
            "facingDeg": self.facing_deg,
        }
