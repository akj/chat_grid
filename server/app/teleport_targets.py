"""Compact landing selection and timing for user/item list teleport intents."""

from __future__ import annotations

import math
from functools import partial
from collections.abc import Callable
from dataclasses import dataclass

from .client import ClientConnection
from .item_geometry import item_on_elevation, nearest_item_cell
from .item_catalog import ITEM_TYPE_LABELS
from .delivery import Delivery
from .models import TeleportToPacket, TeleportTargetResultPacket, WorldItem
from .platform_service import PlatformService
from .teleport_runtime import TeleportDestination, TeleportRuntime


@dataclass(frozen=True)
class TeleportTargetCallbacks:
    """Existing world services used for target resolution and generic travel."""

    delivery: Delivery
    platforms: PlatformService
    teleport: TeleportRuntime
    get_user: Callable[[str], ClientConnection | None]
    get_item: Callable[[str], WorldItem | None]
    incline_landing: Callable[[ClientConnection], TeleportDestination | None]


class TeleportTargetRuntime:
    """Resolve one list selection without trusting client coordinates or timing."""

    def __init__(self, callbacks: TeleportTargetCallbacks) -> None:
        """Reuse the world's shared teleport runtime and authoritative stores."""
        self.callbacks = callbacks

    async def handle(self, actor: ClientConnection, packet: TeleportToPacket) -> None:
        """Validate, freeze and begin travel, then acknowledge acceptance or error."""
        result = TeleportTargetResultPacket(ok=False, requestId=packet.requestId)
        try:
            if actor.elevator_id is not None:
                raise ValueError("Exit the elevator before teleporting.")
            if self.callbacks.teleport.is_active(actor):
                raise ValueError("You are already in a teleport transition.")
            target_check: Callable[[], str | None]
            if packet.targetKind == "user":
                target_check = partial(self._user_error, packet.targetId)
                error = target_check()
                if error is not None:
                    raise ValueError(error)
                target = self.callbacks.get_user(packet.targetId)
                if target is None:
                    raise ValueError("That user is no longer connected.")
                # A person mid-incline is reached at its nearest endpoint.
                destination = self.callbacks.incline_landing(target) or (
                    target.x,
                    target.y,
                    target.z,
                )
                label = target.nickname
            else:
                elevation = actor.z
                target_check = partial(self._item_error, packet.targetId, elevation)
                error = target_check()
                if error is not None:
                    raise ValueError(error)
                item = self.callbacks.get_item(packet.targetId)
                if item is None:
                    raise ValueError("Item not found.")
                destination = item_teleport_landing(
                    actor, item, self.callbacks.platforms
                )
                label = f"{item.title} ({ITEM_TYPE_LABELS.get(item.type, item.type)})"
            origin = (actor.x, actor.y, actor.z)

            def arrival_check() -> str | None:
                if (
                    not self.callbacks.platforms.contains(*origin)
                    and self.callbacks.incline_landing(actor) is None
                ):
                    return "The starting square no longer has a platform."
                return target_check()

            # A rider mid-ramp can share coordinates with the floor below.
            if destination == origin and self.callbacks.incline_landing(actor) is None:
                raise ValueError("Already here.")
            error = self.callbacks.teleport.destination_error(destination)
            if error is not None:
                raise ValueError(error)
            result.ok = await self.callbacks.teleport.begin(
                actor,
                destination,
                duration_ms=list_teleport_duration(origin, destination),
                style="travel",
                arrival_check=arrival_check,
                completion_message=f"Moved to {label}.",
            )
            if not result.ok:
                result.message = "Could not start teleporting."
        except ValueError as exc:
            result.message = str(exc)
        await self.callbacks.delivery.send(actor, result)

    def _user_error(self, user_id: str) -> str | None:
        target = self.callbacks.get_user(user_id)
        if (
            target is None
            or not target.authenticated
            or not target.world_ready
            or target.revoked
        ):
            return "That user is no longer connected."
        return None

    def _item_error(self, item_id: str, elevation: int) -> str | None:
        item = self.callbacks.get_item(item_id)
        if item is None:
            return "Item not found."
        if item.carrierId is not None:
            return "That item is being carried."
        if not item_on_elevation(item, elevation):
            return "That item is on another elevation."
        return None


def item_teleport_landing(
    actor: ClientConnection, item: WorldItem, platforms: PlatformService
) -> TeleportDestination:
    """Find the nearest allowed square in the item's footprint at the actor's height."""
    if item.carrierId is not None:
        raise ValueError("That item is being carried.")
    if not item_on_elevation(item, actor.z):
        raise ValueError("That item is on another elevation.")
    nearest: TeleportDestination | None = None
    shortest = math.inf
    for platform in platforms.platforms.values():
        if platform.z != actor.z or not platform.teleportable:
            continue
        cell = nearest_item_cell(item, actor.x, actor.y, actor.z, platform=platform)
        if cell is None:
            continue
        x, y = cell
        distance = (x - actor.x) ** 2 + (y - actor.y) ** 2
        if distance < shortest:
            nearest, shortest = (x, y, actor.z), distance
    if nearest is None:
        raise ValueError(
            "No platform that allows teleporting to this item at your elevation."
        )
    return nearest


def list_teleport_duration(
    origin: TeleportDestination, destination: TeleportDestination
) -> int:
    """Preserve list travel at twenty squares per second, capped at three seconds."""
    return max(1, min(3000, round(math.dist(origin, destination) / 20 * 1000)))
