"""Authoritative item lifecycle orchestration and packet routing."""

from __future__ import annotations

import asyncio
import math
import logging
import uuid
from copy import deepcopy
from functools import partial
from datetime import datetime, timezone
from typing import Literal, Protocol

from websockets.asyncio.server import ServerConnection

from .auth_service import AuthService
from .acoustic_zones import client_acoustic_zone_id, floor_acoustic_zone_id
from .client import ClientConnection, RateLimitName
from .delivery import Delivery
from .item_catalog import (
    get_item_definition,
    get_item_interaction_metadata,
    get_item_use_cooldown_ms,
    is_known_item_type,
)
from .item_service import ItemService
from .item_sessions import ItemSessions
from .item_editor import inspect_fields, projected_editor_fields, resolve_edit
from .item_targets import items_at_position, nearby_items
from .item_geometry import (
    END_COORDINATES,
    ITEM_DIMENSIONS,
    ITEM_SPAN_LIMIT,
    item_bounds,
    move_item,
    validate_item_bounds,
)
from .elevator_geometry import parse_stops, validate_shaft_support
from .platform_service import PlatformService
from .incline_service import InclineService
from .item_type_handlers import get_item_type_handler
from .items.types.clock.runtime import ClockRuntime
from .items.types.elevator.runtime import ElevatorRuntime, ElevatorRuntimeCallbacks
from .items.types.piano.runtime import PianoRuntime
from .items.types.radio_station.runtime import RadioRuntime
from .items.types.teleporter.validator import parse_destination
from .teleport_runtime import (
    TeleportDestination,
    TeleportRuntime,
    TeleportRuntimeCallbacks,
)
from .models import (
    BroadcastChatMessagePacket,
    ClientPacket,
    ItemActionResultPacket,
    ItemActionsPacket,
    ItemActionsResultPacket,
    ItemActionDescriptor,
    ItemAddPacket,
    ItemDeletePacket,
    ItemDropPacket,
    ItemDuplicatePacket,
    ItemHandPacket,
    ItemHandTargetsPacket,
    ItemHandTargetsResultPacket,
    ItemPianoNotePacket,
    ItemPianoRecordingPacket,
    ItemPickupPacket,
    ItemRemovePacket,
    ElevatorSelectFloorPacket,
    ItemSecondaryUsePacket,
    ItemTransferPacket,
    ItemTransferTargetSummary,
    ItemTransferTargetsPacket,
    ItemTransferTargetsResultPacket,
    ItemUpdatePacket,
    ItemUpsertPacket,
    ItemUsePacket,
    ItemUseSoundPacket,
    WorldItem,
    ItemInteractionView,
    ItemInteractionPacket,
    ItemInteractionResultPacket,
    ItemSessionExitPacket,
)

LOGGER = logging.getLogger("chgrid.server")

_ACTION_TEXT = {
    "inspect": ("Inspect", "Read all item properties."),
    "use": ("Use", "Use this item."),
    "secondary_use": ("Secondary action", "Use this item's secondary action."),
    "edit": ("Edit item", "Open this item's editable properties."),
    "pickup": ("Pick up item", "Pick up this item on your square."),
    "drop": ("Drop item", "Drop this held item on your square."),
}


class ItemRuntimeHost(Protocol):
    """Server operations required by authoritative item orchestration."""

    auth_service: AuthService
    clients: dict[ServerConnection, ClientConnection]
    delivery: Delivery
    item_service: ItemService
    max_carried_items: int
    max_items_per_user: int
    platform_service: PlatformService
    incline_service: InclineService

    def _client_has_permission(self, client: ClientConnection, key: str) -> bool: ...

    def _consume_rate_limit(
        self, client: ClientConnection, name: RateLimitName
    ) -> bool: ...

    def _is_in_bounds(self, x: int, y: int) -> bool: ...

    def _is_supported_floor(self, z: int) -> bool: ...

    def _floor_name(self, x: int, y: int, z: int) -> str: ...

    def _persist_client_position(
        self, client: ClientConnection, *, force: bool = False
    ) -> None: ...

    def _request_state_save(self) -> None: ...

    async def _publish_movement_audio(
        self,
        client: ClientConnection,
        origin: tuple[int, int, int],
        *,
        walking: bool = False,
        boarded: bool = False,
    ) -> None:
        """Publish server-selected landing sounds after a canonical relocation."""
        ...


class ItemRuntime:
    """Own item-domain routing, shared rules, and per-type runtimes."""

    def __init__(self, host: ItemRuntimeHost) -> None:
        """Compose generic and type-specific item runtimes."""

        self.running = False
        self.host = host
        self.delivery = host.delivery
        host.item_service.drop_placement = lambda item: self._disconnect_drop_position(
            item, self.get_client_by_id(item.carrierId or "")
        )
        self.item_last_use_ms: dict[str, int] = {}
        self.piano = PianoRuntime(self)
        self.item_sessions = ItemSessions(self)
        self.radio = RadioRuntime(self)
        self.clock = ClockRuntime(self)
        self.teleport = TeleportRuntime(
            TeleportRuntimeCallbacks(
                delivery=self.delivery,
                is_in_bounds=self.host._is_in_bounds,
                is_supported_floor=self.host._is_supported_floor,
                landing_error=lambda x, y, z: (
                    self.host.platform_service.teleport_landing_error(x, y, z)
                ),
                persist_client_position=lambda client: (
                    self.host._persist_client_position(client, force=True)
                ),
                sync_carried_items=lambda client: self.sync_carried_items(client),
                now_ms=lambda: self.item_service.now_ms(),
                is_client_connected=lambda client: any(
                    active is client for active in self.clients.values()
                ),
                landing_audio=lambda client, origin: self.host._publish_movement_audio(
                    client, origin
                ),
            )
        )
        self.elevator = ElevatorRuntime(
            ElevatorRuntimeCallbacks(
                get_item=lambda item_id: self.items.get(item_id),
                iter_clients=lambda: self.clients.values(),
                delivery=self.delivery,
                broadcast_item=self.broadcast_item,
                send_item_result=self.send_result,
                request_state_save=self.request_state_save,
                persist_client_position=lambda client: (
                    self.host._persist_client_position(client, force=True)
                ),
                find_carried_items=self.item_service.find_carried_items,
                now_ms=self.item_service.now_ms,
                floor_name=self.floor_name,
                landing_position=self.host.platform_service.landing_position,
                fallback_spawn=self.host.platform_service.spawn,
                get_emit_range=self.get_emit_range,
            )
        )

    @property
    def auth_service(self) -> AuthService:
        """Return account data used for ownership transfer targets."""

        return self.host.auth_service

    @property
    def clients(self) -> dict[ServerConnection, ClientConnection]:
        """Return currently connected clients."""

        return self.host.clients

    @property
    def item_service(self) -> ItemService:
        """Return authoritative item persistence and storage."""

        return self.host.item_service

    @property
    def items(self) -> dict[str, WorldItem]:
        """Return the current authoritative item mapping."""

        return self.item_service.items

    def start(self) -> None:
        """Start all item background runtimes."""

        self.running = True
        self.radio.start()
        self.clock.start()

    async def shutdown(self) -> None:
        """Stop all item tasks owned by generic and type-specific runtimes."""

        self.running = False
        self.item_last_use_ms.clear()
        await asyncio.gather(
            self.teleport.shutdown(),
            self.piano.shutdown(),
            self.elevator.shutdown(),
            self.clock.shutdown(),
            self.radio.shutdown(),
        )

    async def prepare_client_disconnect(self, client: ClientConnection) -> None:
        """Release per-client item runtime state before position persistence."""

        await self.item_sessions.close(client, notify=False)
        await self.teleport.client_disconnected(client)
        await self.piano.client_disconnected(client)

    def release_carried_items(self, client: ClientConnection) -> list[WorldItem]:
        """Land an elevator rider and drop everything they carry, without awaiting.

        Run before the disconnect's first await: once the client leaves the
        roster, a save would otherwise record carried items at their last
        carried square, which can be under a ramp or inside a cabin.
        """

        try:
            self.elevator.restore_rider_to_landing(client)
        except Exception:
            # The drop below must still release the items from this carrier.
            LOGGER.exception("disconnect elevator landing failed id=%s", client.id)
        return self.item_service.drop_carried_items_for_disconnect(
            client, lambda item: self._disconnect_drop_position(item, client)
        )

    async def finish_client_disconnect(self, dropped: list[WorldItem]) -> None:
        """Publish the items a disconnecting client dropped and schedule a save.

        Items deleted while the disconnect awaited cleanup are skipped, so
        clients never receive an upsert after the removal.
        """

        for item in dropped:
            if item.id in self.items:
                await self.broadcast_item(item)
        self.request_state_save()

    def _disconnect_drop_position(
        self, item: WorldItem, client: ClientConnection | None
    ) -> tuple[int, int, int]:
        """Prefer the last cell, then the resting anchor, then a fitting platform.

        A carrier on an incline is placed at its nearest endpoint, as when they
        disconnect there.
        """

        previous = self.item_service.resting_positions.get(item.id)
        current = (
            (item.x, item.y, item.z)
            if client is None
            else self.host.incline_service.nearest_endpoint(client)
            or (client.x, client.y, client.z)
        )
        for position in (current, previous):
            if position is None:
                continue
            candidate = item.model_copy(deep=True)
            move_item(candidate, *position)
            if self._item_footprint_in_bounds(candidate):
                return position
        bounds = item_bounds(item)
        width, depth = bounds[3] - item.x + 1, bounds[4] - item.y + 1
        for z in sorted(self.host.platform_service.elevations):
            position_xy = self.host.platform_service.find_placement(
                width, depth, z, current[:2]
            )
            if position_xy is not None:
                candidate = item.model_copy(deep=True)
                move_item(candidate, *position_xy, z)
                if self._item_footprint_in_bounds(candidate):
                    return (*position_xy, z)
        raise ValueError("No supported placement remains for the carried item.")

    async def sync_carried_items(self, client: ClientConnection) -> None:
        """Move and broadcast every item carried by a moving client."""

        carried_items = self.item_service.find_carried_items(client.id)
        if not carried_items:
            return
        actor_id, actor_name = self._item_updated_actor(client)
        for carried in carried_items:
            move_item(carried, client.x, client.y, client.z)
            carried.updatedAt = self.item_service.now_ms()
            carried.updatedBy = actor_id
            carried.updatedByName = actor_name
            await self.broadcast_item(carried)

    def client_has_permission(self, client: ClientConnection, key: str) -> bool:
        """Return whether a client has one item-related permission."""

        return self.host._client_has_permission(client, key)

    def consume_rate_limit(self, client: ClientConnection, name: RateLimitName) -> bool:
        """Count one action against a per-client rate limit; return whether it is allowed."""

        return self.host._consume_rate_limit(client, name)

    def request_state_save(self) -> None:
        """Request coalesced persistence after an item mutation."""

        self.host._request_state_save()

    def is_teleporting(self, client: ClientConnection) -> bool:
        """Return whether a client is in a server-authoritative teleport."""

        return self.teleport.is_active(client)

    def teleport_destination_error(self, destination: object) -> str | None:
        """Return a server-side validation error for one item destination."""

        return self.teleport.destination_error(destination)

    async def begin_teleport(
        self, client: ClientConnection, destination: TeleportDestination
    ) -> bool:
        """Start one validated generic item teleport transition."""

        return await self.teleport.begin(client, destination)

    def floor_name(self, x: int, y: int, z: int) -> str:
        """Return the configured label for a floor elevation."""

        return self.host._floor_name(x, y, z)

    def get_client_by_id(self, client_id: str) -> ClientConnection | None:
        """Resolve one connected client by runtime id."""

        for client in self.clients.values():
            if client.id == client_id:
                return client
        return None

    def iter_clients(self) -> tuple[ClientConnection, ...]:
        """Iterate currently joined clients for nearby instrument control refreshes."""
        return tuple(self.clients.values())

    async def handle_packet(
        self, client: ClientConnection, packet: ClientPacket
    ) -> bool:
        """Route an item-domain packet and report whether it was consumed."""

        if isinstance(packet, ItemSessionExitPacket):
            session = client.item_session
            if session is not None and session.item_id == packet.itemId:
                await self.item_sessions.close(
                    client, expected_id=packet.sessionId, notify=False
                )
            return True
        if isinstance(packet, ItemActionsPacket):
            candidates = (
                items_at_position(self.items.values(), packet.position)
                if packet.position is not None
                else nearby_items(
                    self.items.values(), client, on_incline=self.on_incline(client)
                )
                if packet.nearby
                else list(self.items.values())
            )
            items = [
                item
                for item in candidates
                if packet.itemId is None or item.id == packet.itemId
            ]
            actions = {item.id: self.available_actions(client, item) for item in items}
            default_use = client.elevator_id
            if not any(
                action.id == "use" for action in actions.get(default_use or "", [])
            ):
                default_use = None
            await self.delivery.send(
                client,
                ItemActionsResultPacket(
                    requestId=packet.requestId,
                    itemOrder=[item.id for item in items],
                    defaultUseItemId=default_use,
                    items=actions,
                ),
            )
            return True
        if isinstance(packet, ItemAddPacket):
            await self._handle_add(client, packet)
            return True
        if isinstance(packet, ItemDuplicatePacket):
            await self._handle_duplicate(client, packet)
            return True
        if isinstance(packet, ItemPickupPacket):
            await self._handle_pickup(client, packet)
            return True
        if isinstance(packet, ItemDropPacket):
            await self._handle_drop(client, packet)
            return True
        if isinstance(packet, ItemDeletePacket):
            await self._handle_delete(client, packet)
            return True
        if isinstance(packet, ItemTransferTargetsPacket):
            await self._handle_transfer_targets(client, packet)
            return True
        if isinstance(packet, ItemTransferPacket):
            await self._handle_transfer(client, packet)
            return True
        if isinstance(packet, ItemHandTargetsPacket):
            await self._handle_hand_targets(client, packet)
            return True
        if isinstance(packet, ItemHandPacket):
            await self._handle_hand(client, packet)
            return True
        if isinstance(packet, ItemUsePacket):
            await self._handle_use(client, packet)
            return True
        if isinstance(packet, ItemInteractionPacket):
            await self._handle_item_interaction(client, packet)
            return True
        if isinstance(packet, ItemSecondaryUsePacket):
            await self._handle_secondary_use(client, packet)
            return True
        if isinstance(packet, ElevatorSelectFloorPacket):
            item = self.items.get(packet.itemId)
            if not self.client_has_permission(client, "item.use"):
                await self.send_result(
                    client, False, "use", "Not authorized to use items."
                )
            elif item is None or item.type != "elevator":
                await self.send_result(client, False, "use", "Elevator not found.")
            else:
                await self.elevator.select_floor(client, item, packet.z)
            return True
        if isinstance(packet, ItemPianoNotePacket):
            await self._handle_piano_note(client, packet)
            return True
        if isinstance(packet, ItemPianoRecordingPacket):
            await self._handle_piano_recording(client, packet)
            return True
        if isinstance(packet, ItemUpdatePacket):
            await self._handle_update(client, packet)
            return True
        return False

    def available_actions(
        self, client: ClientConnection, item: WorldItem
    ) -> list[ItemActionDescriptor]:
        """Project currently applicable item actions from the grid's live state."""

        from .ui_metadata import ITEM_MANAGEMENT_ACTION_DEFINITIONS

        inspect = ItemActionDescriptor(
            id="inspect",
            label=_ACTION_TEXT["inspect"][0],
            tooltip=_ACTION_TEXT["inspect"][1],
        )
        if item.carrierId not in (None, client.id):
            return [inspect]
        nearby = item.carrierId == client.id or self.item_is_on_client_square(
            item, client
        )
        actions: list[ItemActionDescriptor] = []

        def add(action: str) -> None:
            label, tooltip = _ACTION_TEXT[action]
            actions.append(
                ItemActionDescriptor(id=action, label=label, tooltip=tooltip)
            )

        if (
            nearby
            and "usable" in item.capabilities
            and self.client_has_permission(client, "item.use")
        ):
            add("use")
            if get_item_interaction_metadata(item.type).get("secondaryUse"):
                add("secondary_use")
        if "editable" in item.capabilities and self._item_permission(
            client, item, "edit"
        ):
            add("edit")
        if (
            nearby
            and "carryable" in item.capabilities
            and self._can_pickup_drop_item(client, item)
        ):
            if item.carrierId == client.id:
                add("drop")
            elif self._can_receive_carried_item(client, item):
                add("pickup")
        for definition in ITEM_MANAGEMENT_ACTION_DEFINITIONS:
            action = definition["id"]
            allowed = self.client_has_permission(
                client, definition["anyPermission"]
            ) or (
                self._owns_item(client, item)
                and self.client_has_permission(client, definition["ownPermission"])
            )
            if action == "delete":
                allowed = allowed and nearby and not self._elevator_busy(item)
            elif action == "hand":
                allowed = (
                    allowed
                    and item.carrierId == client.id
                    and "carryable" in item.capabilities
                )
            elif action == "duplicate":
                allowed = (
                    self.creation_error(client) is None
                    and self._placement_error(client) is None
                )
            if allowed:
                actions.append(
                    ItemActionDescriptor(
                        id=action,
                        label=definition["label"],
                        tooltip=definition["tooltip"],
                    )
                )
        return [*actions, inspect]

    def _item_permission(
        self, client: ClientConnection, item: WorldItem, action: str
    ) -> bool:
        return self.client_has_permission(client, f"item.{action}.any") or (
            self._owns_item(client, item)
            and self.client_has_permission(client, f"item.{action}.own")
        )

    def _elevator_busy(self, item: WorldItem) -> bool:
        return item.type == "elevator" and (
            item.params.get("state") == "moving"
            or any(other.elevator_id == item.id for other in self.clients.values())
        )

    async def _handle_add(
        self, client: ClientConnection, packet: ItemAddPacket
    ) -> None:
        """Handle one add item packet."""

        if error := self.creation_error(client) or self._placement_error(client):
            await self.send_result(client, False, "add", error)
            return
        if not is_known_item_type(packet.itemType):
            await self.send_result(client, False, "add", "Unknown item type.")
            return
        item = self.item_service.default_item(client, packet.itemType)
        if item.type == "teleporter" and self.teleport_destination_error(
            parse_destination(item.params.get("destination"))
        ):
            item.params["destination"] = f"{client.x}, {client.y}, {client.z}"
        if item.type == "elevator":
            stops = sorted({*item.params["floorZs"], client.z})
            item.params["floorZs"] = stops
            item.z = min(stops)
            item.params["currentZ"] = client.z
        if not self._item_footprint_in_bounds(item):
            await self.send_result(
                client,
                False,
                "add",
                "The item footprint does not fit at this position.",
            )
            return
        self.item_service.add_item(item)
        await self.broadcast_item(item)
        self.request_state_save()
        LOGGER.info(
            "item created by=%s item_id=%s type=%s title=%s x=%d y=%d z=%d",
            client.nickname,
            item.id,
            item.type,
            item.title,
            item.x,
            item.y,
            item.z,
        )
        item_text = f"{item.title} ({self._item_type_label(item)})"
        placed_z = item.params["currentZ"] if item.type == "elevator" else item.z
        location = f"{item.x}, {item.y}, {placed_z}, {self.floor_name(item.x, item.y, placed_z)}"
        await self.delivery.broadcast(
            BroadcastChatMessagePacket(
                type="chat_message",
                message=f"{client.nickname} placed {item_text} at {location}.",
                system=True,
            ),
            exclude=client,
        )
        await self.send_result(
            client,
            True,
            "add",
            f"You placed {item_text} at {location}.",
            item.id,
        )
        return

    async def _handle_duplicate(
        self, client: ClientConnection, packet: ItemDuplicatePacket
    ) -> None:
        """Copy a ground or locally held item to the caller's position with fresh runtime state."""

        source = self.items.get(packet.itemId)
        if source is None:
            await self.send_result(client, False, "duplicate", "Item not found.")
            return
        if error := self.creation_error(client) or self._placement_error(client):
            await self.send_result(client, False, "duplicate", error)
            return
        if source.carrierId not in (None, client.id):
            await self.send_result(
                client,
                False,
                "duplicate",
                "Item is carried by another user.",
                source.id,
            )
            return
        item = self.item_service.default_item(client, source.type)
        item.title = source.title
        item.params = deepcopy(source.params)
        for field, start, new in zip(
            END_COORDINATES, (source.x, source.y, source.z), (item.x, item.y, item.z)
        ):
            endpoint = getattr(source, field)
            if endpoint is not None:
                setattr(item, field, endpoint + new - start)
        if item.type == "radio_station":
            item.params.update(stationName="", nowPlaying="")
        if item.type == "elevator":
            stops = parse_stops(item.params["floorZs"])
            item.z = min(stops)
            item.params.update(
                currentZ=min(stops, key=lambda z: (abs(z - client.z), z)),
                targetZ=None,
                requestedZs=[],
                state="idle",
                doorOpen=False,
            )
        try:
            item.params = get_item_type_handler(item.type).validate_update(
                item, deepcopy(item.params)
            )
            if item.type == "teleporter":
                error = self.teleport_destination_error(
                    parse_destination(item.params.get("destination"))
                )
                if error:
                    raise ValueError(error)
        except ValueError as exc:
            await self.send_result(client, False, "duplicate", str(exc))
            return
        if not self._item_footprint_in_bounds(item):
            await self.send_result(
                client,
                False,
                "duplicate",
                "The item footprint does not fit at this position.",
            )
            return
        song = None
        if item.type == "piano":
            source_song_id = str(item.params.get("songId", ""))
            song = deepcopy(self.item_service.piano_songs.get(source_song_id))
            item.params["songId"] = str(uuid.uuid4()) if song is not None else ""
        # Finish validation before publishing either the item or a new song.
        if song is not None:
            self.item_service.piano_songs[item.params["songId"]] = song
            if not self.item_service.save_piano_songs():
                self.item_service.piano_songs.pop(item.params["songId"], None)
                await self.send_result(
                    client,
                    False,
                    "duplicate",
                    "Could not save the copied recording. Please try again.",
                )
                return
        self.item_service.add_item(item)
        self.request_state_save()
        await self.broadcast_item(item)
        await self.send_result(
            client,
            True,
            "duplicate",
            f"You duplicated {item.title} ({self._item_type_label(item)}) here.",
            item.id,
        )

    async def _handle_pickup(
        self, client: ClientConnection, packet: ItemPickupPacket
    ) -> None:
        """Handle one pickup item packet."""

        pickup_item = self.items.get(packet.itemId)
        if not pickup_item:
            await self.send_result(client, False, "pickup", "Item not found.")
            return
        if "carryable" not in pickup_item.capabilities:
            await self.send_result(
                client,
                False,
                "pickup",
                "That item cannot be carried.",
                pickup_item.id,
            )
            return
        if pickup_item.carrierId and pickup_item.carrierId != client.id:
            await self.send_result(
                client,
                False,
                "pickup",
                "Item is already being carried.",
                pickup_item.id,
            )
            return
        carried_items = self.item_service.find_carried_items(client.id)
        if (
            pickup_item.carrierId != client.id
            and len(carried_items) >= self.host.max_carried_items
        ):
            await self.send_result(
                client,
                False,
                "pickup",
                f"You can carry at most {self.host.max_carried_items} "
                f"{'item' if self.host.max_carried_items == 1 else 'items'}.",
                pickup_item.id,
            )
            return
        if pickup_item.carrierId is None and (
            not self.item_is_on_client_square(pickup_item, client)
        ):
            await self.send_result(
                client,
                False,
                "pickup",
                "Item is not on your square.",
                pickup_item.id,
            )
            return
        if not self._item_permission(client, pickup_item, "pickup_drop"):
            await self.send_result(
                client,
                False,
                "pickup",
                "Not authorized to pick up this item.",
                pickup_item.id,
            )
            return
        pickup_item.carrierId = client.id
        move_item(pickup_item, client.x, client.y, client.z)
        pickup_item.updatedAt = self.item_service.now_ms()
        actor_id, actor_name = self._item_updated_actor(client)
        pickup_item.updatedBy = actor_id
        pickup_item.updatedByName = actor_name
        await self.broadcast_item(pickup_item)
        self.request_state_save()
        item_text = f"{pickup_item.title} ({self._item_type_label(pickup_item)})"
        await self.delivery.broadcast(
            BroadcastChatMessagePacket(
                type="chat_message",
                message=f"{client.nickname} picked up {item_text}.",
                system=True,
            ),
            exclude=client,
        )
        await self.send_result(
            client,
            True,
            "pickup",
            f"Picked up {pickup_item.title}.",
            pickup_item.id,
        )
        return

    async def _handle_drop(
        self, client: ClientConnection, packet: ItemDropPacket
    ) -> None:
        """Handle one drop item packet."""

        drop_item = self.items.get(packet.itemId)
        if not drop_item:
            await self.send_result(client, False, "drop", "Item not found.")
            return
        if drop_item.carrierId != client.id:
            await self.send_result(
                client,
                False,
                "drop",
                "You are not carrying that item.",
                drop_item.id,
            )
            return
        if self.on_incline(client):
            await self.send_result(
                client,
                False,
                "drop",
                "Step off the incline to drop items.",
                drop_item.id,
            )
            return
        if not self.host._is_in_bounds(client.x, client.y):
            await self.send_result(
                client,
                False,
                "drop",
                "Drop position is out of bounds.",
                drop_item.id,
            )
            return
        if not self._item_permission(client, drop_item, "pickup_drop"):
            await self.send_result(
                client,
                False,
                "drop",
                "Not authorized to drop this item.",
                drop_item.id,
            )
            return
        placed = drop_item.model_copy(deep=True)
        move_item(placed, client.x, client.y, client.z)
        if not self._item_footprint_in_bounds(placed):
            await self.send_result(
                client,
                False,
                "drop",
                "The item footprint does not fit at this position.",
                drop_item.id,
            )
            return
        drop_item.carrierId = None
        move_item(drop_item, client.x, client.y, client.z)
        self.item_service.resting_positions[drop_item.id] = (
            drop_item.x,
            drop_item.y,
            drop_item.z,
        )
        drop_item.updatedAt = self.item_service.now_ms()
        actor_id, actor_name = self._item_updated_actor(client)
        drop_item.updatedBy = actor_id
        drop_item.updatedByName = actor_name
        await self.broadcast_item(drop_item)
        self.request_state_save()
        item_text = f"{drop_item.title} ({self._item_type_label(drop_item)})"
        await self.delivery.broadcast(
            BroadcastChatMessagePacket(
                type="chat_message",
                message=f"{client.nickname} dropped {item_text} at {drop_item.x}, {drop_item.y}, {drop_item.z}, {self.floor_name(drop_item.x, drop_item.y, drop_item.z)}.",
                system=True,
            ),
            exclude=client,
        )
        await self.send_result(
            client,
            True,
            "drop",
            f"Dropped {drop_item.title} at {drop_item.x}, {drop_item.y}, {drop_item.z}, {self.floor_name(drop_item.x, drop_item.y, drop_item.z)}.",
            drop_item.id,
        )
        return

    async def _handle_delete(
        self, client: ClientConnection, packet: ItemDeletePacket
    ) -> None:
        """Handle one delete item packet."""

        delete_item = self.items.get(packet.itemId)
        if not delete_item:
            await self.send_result(client, False, "delete", "Item not found.")
            return
        if delete_item.carrierId and delete_item.carrierId != client.id:
            await self.send_result(
                client,
                False,
                "delete",
                "Item is being carried by another user.",
                delete_item.id,
            )
            return
        if self._elevator_busy(delete_item):
            await self.send_result(
                client,
                False,
                "delete",
                "The elevator cannot be deleted while moving or occupied.",
                delete_item.id,
            )
            return
        if delete_item.carrierId is None and (
            not self.item_is_on_client_square(delete_item, client)
        ):
            await self.send_result(
                client,
                False,
                "delete",
                "Item is not on your square.",
                delete_item.id,
            )
            return
        if not self._item_permission(client, delete_item, "delete"):
            await self.send_result(
                client,
                False,
                "delete",
                "Not authorized to delete this item.",
                delete_item.id,
            )
            return
        LOGGER.info(
            "item deleted by=%s item_id=%s type=%s title=%s",
            client.nickname,
            delete_item.id,
            delete_item.type,
            delete_item.title,
        )
        self.piano.remove_item(delete_item)
        self.item_service.remove_item(delete_item.id)
        await self.elevator.cancel(delete_item.id)
        self.item_last_use_ms.pop(delete_item.id, None)
        await self.delivery.broadcast(
            ItemRemovePacket(type="item_remove", itemId=delete_item.id)
        )
        self.request_state_save()
        item_text = f"{delete_item.title} ({self._item_type_label(delete_item)})"
        await self.delivery.broadcast(
            BroadcastChatMessagePacket(
                type="chat_message",
                message=f"{client.nickname} deleted {item_text}.",
                system=True,
            ),
            exclude=client,
        )
        await self.send_result(
            client, True, "delete", f"You deleted {item_text}.", delete_item.id
        )
        return

    async def _get_transfer_source(
        self, client: ClientConnection, item_id: str
    ) -> WorldItem | None:
        """Validate the selected item for both transfer stages."""
        item = self.items.get(item_id)
        if item is None:
            await self.send_result(client, False, "transfer", "Item not found.")
            return None
        if item.carrierId not in (None, client.id):
            await self.send_result(
                client,
                False,
                "transfer",
                "Item is carried by another user.",
                item.id,
            )
            return None
        if not self._item_permission(client, item, "transfer"):
            await self.send_result(
                client,
                False,
                "transfer",
                "Not authorized to transfer this item.",
                item.id,
            )
            return None
        return item

    async def _handle_transfer_targets(
        self, client: ClientConnection, packet: ItemTransferTargetsPacket
    ) -> None:
        """Handle one transfer targets item packet."""
        transfer_targets_item = await self._get_transfer_source(client, packet.itemId)
        if transfer_targets_item is None:
            return
        users = self.auth_service.list_users_for_admin()
        connected_user_ids = {
            other.user_id
            for other in self.clients.values()
            if other.authenticated and other.user_id
        }
        targets = [
            ItemTransferTargetSummary(
                userId=str(entry["id"]),
                username=str(entry["username"]),
                online=str(entry["id"]) in connected_user_ids,
            )
            for entry in users
            if str(entry.get("status")) == "active"
            and str(entry["id"]) != transfer_targets_item.createdBy
        ]
        await self.delivery.send(
            client,
            ItemTransferTargetsResultPacket(
                type="item_transfer_targets",
                itemId=transfer_targets_item.id,
                targets=targets,
            ),
        )
        return

    async def _handle_transfer(
        self, client: ClientConnection, packet: ItemTransferPacket
    ) -> None:
        """Handle one transfer item packet."""

        transfer_item = await self._get_transfer_source(client, packet.itemId)
        if transfer_item is None:
            return
        target_user_id = str(packet.targetUserId).strip()
        if not target_user_id:
            await self.send_result(
                client,
                False,
                "transfer",
                "Target user is not available.",
                transfer_item.id,
            )
            return
        target = self._authenticated_client_for_user(target_user_id)
        stored_username = (
            None if target else self.auth_service.get_username_by_id(target_user_id)
        )
        if target is None and stored_username is None:
            await self.send_result(
                client,
                False,
                "transfer",
                "Target user is not available.",
                transfer_item.id,
            )
            return
        # Account lookup accepts any spelling of the numeric id; store the
        # canonical one so ownership checks and the item cap see one owner.
        target_user_id = str(int(target_user_id)) if target is None else target_user_id
        if transfer_item.createdBy == target_user_id:
            await self.send_result(
                client,
                False,
                "transfer",
                "Item already belongs to that user.",
                transfer_item.id,
            )
            return
        max_items = self.host.max_items_per_user
        if self._owned_item_count(target_user_id) >= max_items:
            await self.send_result(
                client,
                False,
                "transfer",
                f"That user already owns the maximum of {max_items} items.",
                transfer_item.id,
            )
            return
        target_username = (
            target.username
            if target and target.username
            else target.nickname
            if target
            else stored_username or target_user_id
        )
        transfer_item.createdBy = target_user_id
        transfer_item.createdByName = target_username
        transfer_item.updatedAt = self.item_service.now_ms()
        actor_id, actor_name = self._item_updated_actor(client)
        transfer_item.updatedBy = actor_id
        transfer_item.updatedByName = actor_name
        transfer_item.version += 1
        await self.broadcast_item(transfer_item)
        self.request_state_save()
        item_text = f"{transfer_item.title} ({self._item_type_label(transfer_item)})"
        await self.delivery.broadcast(
            BroadcastChatMessagePacket(
                type="chat_message",
                message=f"{client.nickname} transferred {item_text} to {target_username}.",
                system=True,
            ),
            exclude=client,
        )
        await self.send_result(
            client,
            True,
            "transfer",
            f"You transferred {item_text} to {target_username}.",
            transfer_item.id,
        )
        return

    async def _handle_hand_targets(
        self, client: ClientConnection, packet: ItemHandTargetsPacket
    ) -> None:
        """Return nearby authenticated users who can receive a carried item."""

        hand_item = self.items.get(packet.itemId)
        if not hand_item:
            await self.send_result(client, False, "hand", "Item not found.")
            return
        source_error = self._hand_source_error(client, hand_item)
        if source_error:
            await self.send_result(client, False, "hand", source_error, hand_item.id)
            return

        active_user_names = {
            str(entry["id"]): str(entry["username"])
            for entry in self.auth_service.list_users_for_admin()
            if str(entry.get("status")) == "active"
        }
        target_clients: dict[str, ClientConnection] = {}
        for target in self.clients.values():
            if target.user_id not in active_user_names:
                continue
            if not self._can_hand_to_target(client, target, hand_item):
                continue
            target_user_id = target.user_id
            if target_user_id is None:
                continue
            target_clients.setdefault(target_user_id, target)
        targets = [
            ItemTransferTargetSummary(
                userId=user_id,
                username=target.username
                or target.nickname
                or active_user_names.get(user_id, user_id),
                online=True,
            )
            for user_id, target in target_clients.items()
        ]
        await self.delivery.send(
            client,
            ItemHandTargetsResultPacket(
                type="item_hand_targets", itemId=hand_item.id, targets=targets
            ),
        )

    async def _handle_hand(
        self, client: ClientConnection, packet: ItemHandPacket
    ) -> None:
        """Hand one carried item to a nearby user without changing ownership."""

        hand_item = self.items.get(packet.itemId)
        if not hand_item:
            await self.send_result(client, False, "hand", "Item not found.")
            return
        source_error = self._hand_source_error(client, hand_item)
        if source_error:
            await self.send_result(client, False, "hand", source_error, hand_item.id)
            return
        target_user_id = str(packet.targetUserId).strip()
        if not target_user_id:
            await self.send_result(
                client,
                False,
                "hand",
                "Target user is not available.",
                hand_item.id,
            )
            return
        target = self._hand_target_for_user(client, hand_item, target_user_id)
        if target is None:
            await self.send_result(
                client,
                False,
                "hand",
                "That user is not nearby or cannot receive the item.",
                hand_item.id,
            )
            return

        target_username = target.username or target.nickname or target_user_id
        hand_item.carrierId = target.id
        move_item(hand_item, target.x, target.y, target.z)
        hand_item.updatedAt = self.item_service.now_ms()
        actor_id, actor_name = self._item_updated_actor(client)
        hand_item.updatedBy = actor_id
        hand_item.updatedByName = actor_name
        hand_item.version += 1
        await self.broadcast_item(hand_item)
        self.request_state_save()
        item_text = f"{hand_item.title} ({self._item_type_label(hand_item)})"
        await self.delivery.broadcast(
            BroadcastChatMessagePacket(
                type="chat_message",
                message=f"{client.nickname} handed {item_text} to {target_username}.",
                system=True,
            ),
            exclude=client,
        )
        await self.send_result(
            client,
            True,
            "hand",
            f"You handed {item_text} to {target_username}.",
            hand_item.id,
        )

    def _can_hand_to_target(
        self, client: ClientConnection, target: ClientConnection, item: WorldItem
    ) -> bool:
        """Return whether one nearby connection can receive a handoff."""

        if not target.authenticated or not target.user_id:
            return False
        if target.id == client.id or target.user_id == client.user_id:
            return False
        places = self.host.incline_service
        if places.place(target).level != places.place(client).level:
            return False
        if max(abs(target.x - client.x), abs(target.y - client.y)) > 5:
            return False
        if not self._can_pickup_drop_item(target, item):
            return False
        return self._can_receive_carried_item(target, item)

    def _hand_source_error(
        self, client: ClientConnection, item: WorldItem
    ) -> str | None:
        """Return a concise validation error for a handoff source item."""

        if item.carrierId != client.id:
            return "You must be carrying that item to hand it to someone."
        if "carryable" not in item.capabilities:
            return "That item cannot be handed to someone."
        if not self._can_pickup_drop_item(client, item):
            return "Not authorized to hand this item."
        return None

    def _hand_target_for_user(
        self, client: ClientConnection, item: WorldItem, target_user_id: str
    ) -> ClientConnection | None:
        """Resolve a currently eligible handoff target for final validation."""

        return next(
            (
                target
                for target in self.clients.values()
                if target.user_id == target_user_id
                and self._can_hand_to_target(client, target, item)
            ),
            None,
        )

    async def _handle_use(
        self, client: ClientConnection, packet: ItemUsePacket
    ) -> None:
        """Handle one use item packet."""

        if not self.client_has_permission(client, "item.use"):
            await self.send_result(client, False, "use", "Not authorized to use items.")
            return
        use_item = self.items.get(packet.itemId)
        if not use_item:
            await self.send_result(client, False, "use", "Item not found.")
            return
        if use_item.carrierId not in (None, client.id):
            await self.send_result(
                client, False, "use", "Item is not available.", use_item.id
            )
            return
        if use_item.carrierId is None and (
            not self.item_is_on_client_square(use_item, client)
        ):
            await self.send_result(
                client, False, "use", "Item is not on your square.", use_item.id
            )
            return
        if self.is_teleporting(client):
            await self.send_result(
                client,
                False,
                "use",
                "You are already in a teleport transition.",
                use_item.id,
            )
            return
        if use_item.type == "elevator":
            if client.elevator_id not in (None, use_item.id):
                await self.send_result(
                    client,
                    False,
                    "use",
                    "Exit your current elevator first.",
                    use_item.id,
                )
                return
            await self.elevator.use(client, use_item)
            return
        handler = get_item_type_handler(use_item.type)
        now_ms = self.item_service.now_ms()
        cooldown_ms = get_item_use_cooldown_ms(use_item.type)
        last_use_ms = self.item_last_use_ms.get(use_item.id)
        if last_use_ms is not None and now_ms - last_use_ms < cooldown_ms:
            remaining_ms = cooldown_ms - (now_ms - last_use_ms)
            remaining_seconds = max(0.1, round(remaining_ms / 1000, 1))
            await self.send_result(
                client,
                False,
                "use",
                f"{use_item.title} is on cooldown for {remaining_seconds:.1f} s.",
                use_item.id,
            )
            return
        try:
            use_result = handler.use(
                use_item, client.nickname, self.clock.format_display_time
            )
        except ValueError as exc:
            await self.send_result(client, False, "use", str(exc), use_item.id)
            return

        teleport_destination = use_result.teleport_destination
        if teleport_destination is not None:
            destination_error = self.teleport_destination_error(teleport_destination)
            if destination_error is not None:
                await self.send_result(
                    client, False, "use", destination_error, use_item.id
                )
                return
            if client.elevator_id is not None:
                await self.send_result(
                    client,
                    False,
                    "use",
                    "Leave the elevator before teleporting.",
                    use_item.id,
                )
                return

        validated_params: dict | None = None
        if use_result.updated_params is not None:
            try:
                validated_params = handler.validate_update(
                    use_item, {**use_item.params, **use_result.updated_params}
                )
            except ValueError as exc:
                await self.send_result(client, False, "use", str(exc), use_item.id)
                return

        if teleport_destination is not None and not await self.begin_teleport(
            client, teleport_destination
        ):
            await self.send_result(
                client,
                False,
                "use",
                "Teleport could not start.",
                use_item.id,
            )
            return

        if validated_params is not None:
            use_item.params = validated_params
            use_item.updatedAt = now_ms
            actor_id, actor_name = self._item_updated_actor(client)
            use_item.updatedBy = actor_id
            use_item.updatedByName = actor_name
            self.request_state_save()
            await self.broadcast_item(use_item)

        self.item_last_use_ms[use_item.id] = now_ms
        if use_result.others_message:
            await self.delivery.broadcast(
                BroadcastChatMessagePacket(
                    type="chat_message",
                    message=use_result.others_message,
                    system=True,
                ),
                exclude=client,
            )
        if use_result.play_use_sound:
            await self._play_item_use_sound(use_item)
        if use_item.type == "clock":
            await self.clock.broadcast_announcement(
                use_item, top_of_hour=False, alarm=False
            )
        if use_item.type == "piano":
            session_id = await self.item_sessions.open(
                client, use_item.id, "piano", renew=True
            )
            if session_id is None:
                await self.send_result(
                    client,
                    False,
                    "use",
                    "The item is no longer available here.",
                    use_item.id,
                )
                return
            await self.piano.send_status(
                client,
                item_id=use_item.id,
                event="use_mode_entered",
                recording_state=self.piano.recording_state_for(use_item.id),
            )
        await self.send_result(
            client,
            True,
            "use",
            use_result.self_message,
            use_item.id,
            interaction=use_result.interaction,
        )
        if (
            use_result.delayed_self_message is not None
            and use_result.delayed_others_message is not None
        ):
            asyncio.create_task(
                self._broadcast_wheel_result_after_delay(
                    client=client,
                    self_message=use_result.delayed_self_message,
                    others_message=use_result.delayed_others_message,
                )
            )
        return

    async def _handle_secondary_use(
        self, client: ClientConnection, packet: ItemSecondaryUsePacket
    ) -> None:
        """Handle one secondary use item packet."""

        if not self.client_has_permission(client, "item.use"):
            await self.send_result(
                client, False, "secondary_use", "Not authorized to use items."
            )
            return
        if self.is_teleporting(client):
            await self.send_result(
                client,
                False,
                "secondary_use",
                "You are already in a teleport transition.",
            )
            return
        secondary_item = self.items.get(packet.itemId)
        if not secondary_item:
            await self.send_result(client, False, "secondary_use", "Item not found.")
            return
        if secondary_item.carrierId not in (None, client.id):
            await self.send_result(
                client,
                False,
                "secondary_use",
                "Item is not available.",
                secondary_item.id,
            )
            return
        if secondary_item.carrierId is None and (
            not self.item_is_on_client_square(secondary_item, client)
        ):
            await self.send_result(
                client,
                False,
                "secondary_use",
                "Item is not on your square.",
                secondary_item.id,
            )
            return
        if secondary_item.type == "elevator":
            await self.send_result(
                client,
                True,
                "secondary_use",
                self.elevator.status(secondary_item),
                secondary_item.id,
            )
            return
        handler = get_item_type_handler(secondary_item.type)
        if handler.secondary_use is None:
            await self.send_result(
                client,
                False,
                "secondary_use",
                f"No secondary action for {secondary_item.title}.",
                secondary_item.id,
            )
            return
        if secondary_item.type == "radio_station" and not (
            str(secondary_item.params.get("stationName", "")).strip()
            or str(secondary_item.params.get("nowPlaying", "")).strip()
        ):
            stream_url = str(secondary_item.params.get("streamUrl", "")).strip()
            if stream_url:
                metadata = await self.radio.fetch_metadata_safely(stream_url)
                await self.radio.apply_metadata([secondary_item], metadata)
        try:
            secondary_result = handler.secondary_use(
                secondary_item,
                client.nickname,
                self.clock.format_display_time,
            )
        except ValueError as exc:
            await self.send_result(
                client, False, "secondary_use", str(exc), secondary_item.id
            )
            return
        if secondary_result.updated_params is not None:
            try:
                secondary_item.params = handler.validate_update(
                    secondary_item,
                    {**secondary_item.params, **secondary_result.updated_params},
                )
            except ValueError as exc:
                await self.send_result(
                    client, False, "secondary_use", str(exc), secondary_item.id
                )
                return
            secondary_item.updatedAt = self.item_service.now_ms()
            actor_id, actor_name = self._item_updated_actor(client)
            secondary_item.updatedBy = actor_id
            secondary_item.updatedByName = actor_name
            secondary_item.version += 1
            self.request_state_save()
            await self.broadcast_item(secondary_item)
        if secondary_result.others_message.strip():
            await self.delivery.broadcast(
                BroadcastChatMessagePacket(
                    type="chat_message",
                    message=secondary_result.others_message,
                    system=True,
                ),
                exclude=client,
            )
        await self.send_result(
            client,
            True,
            "secondary_use",
            secondary_result.self_message,
            secondary_item.id,
            interaction=secondary_result.interaction,
        )
        return

    async def _handle_item_interaction(
        self, client: ClientConnection, packet: ItemInteractionPacket
    ) -> None:
        """Authorize an item plugin's ordinary interaction against current state."""

        item = self.items.get(packet.itemId)
        session = client.item_session
        if packet.sessionId is not None and (
            session is None
            or session.id != packet.sessionId
            or session.item_id != packet.itemId
            or session.kind != "interaction"
        ):
            await self.delivery.send(
                client,
                ItemInteractionResultPacket(
                    type="item_interaction_result",
                    itemId=packet.itemId,
                    requestId=packet.requestId,
                    sessionId=packet.sessionId,
                    ok=False,
                    message="This interaction has ended.",
                ),
            )
            return
        requires_proximity = (
            session.requires_proximity
            if session and session.item_id == packet.itemId
            else True
        )
        error = self.item_sessions.error(client, packet.itemId, requires_proximity)
        result = None
        unavailable = error is not None
        if error is not None:
            await self.item_sessions.close(client, notify=False)
        else:
            assert item is not None
            handler = get_item_type_handler(item.type)
            try:
                if handler.interact is None:
                    raise ValueError("This item has no managed interaction.")
                result = handler.interact(item, packet.action, packet.value)
                if result.updated_params is not None:
                    if not self.consume_rate_limit(client, "item_updates"):
                        raise ValueError(
                            "You are changing items too quickly. Please wait a moment."
                        )
                    candidate = item.model_copy(
                        update={"params": {**item.params, **result.updated_params}}
                    )
                    item.params = handler.validate_update(candidate, candidate.params)
                    item.updatedAt = self.item_service.now_ms()
                    actor_id, actor_name = self._item_updated_actor(client)
                    item.updatedBy = actor_id
                    item.updatedByName = actor_name
                    item.version += 1
                    self.request_state_save()
                    await self.broadcast_item(item)
                    if result.play_use_sound:
                        await self._play_item_use_sound(item)
                    # Delivery can yield to another writer. Refresh read-only
                    # projections from the latest canonical item afterward.
                    if result.view.refresh is not None:
                        refreshed = handler.interact(item, result.view.refresh, None)
                        result = type(result)(
                            view=refreshed.view, message=result.message
                        )
            except ValueError as exc:
                error = str(exc)
        session_id = session.id if session is not None else None
        if result is not None and error is None:
            session_id = await self.item_sessions.open(
                client,
                packet.itemId,
                "interaction",
                requires_proximity=result.view.requiresProximity,
            )
            if session_id is None:
                error = "The item is no longer available here."
                unavailable = True
        await self.delivery.send(
            client,
            ItemInteractionResultPacket(
                type="item_interaction_result",
                itemId=packet.itemId,
                requestId=packet.requestId,
                ok=error is None,
                message=error or (result.message if result else ""),
                view=result.view if result and error is None else None,
                close=unavailable,
                sessionId=session_id,
            ),
        )

    async def _handle_piano_note(
        self, client: ClientConnection, packet: ItemPianoNotePacket
    ) -> None:
        """Handle one piano note item packet."""

        await self.piano.handle_note(client, packet)
        return

    async def _handle_piano_recording(
        self, client: ClientConnection, packet: ItemPianoRecordingPacket
    ) -> None:
        """Handle one piano recording item packet."""

        await self.piano.handle_recording_action(client, packet)
        return

    async def _handle_update(
        self, client: ClientConnection, packet: ItemUpdatePacket
    ) -> None:
        """Update an item after checking the caller's current permissions and its carrier."""

        send_result = partial(self.send_result, request_id=packet.requestId)
        update_item = self.items.get(packet.itemId)
        if not update_item:
            await send_result(client, False, "update", "Item not found.")
            return
        if update_item.carrierId not in (None, client.id):
            await send_result(
                client,
                False,
                "update",
                "Item is not available for editing.",
                update_item.id,
            )
            return
        if not self._item_permission(client, update_item, "edit"):
            await send_result(
                client,
                False,
                "update",
                "Not authorized to edit this item.",
                update_item.id,
            )
            return
        current_item = update_item
        try:
            value = resolve_edit(current_item, packet.fieldEdit)
        except ValueError as exc:
            await send_result(client, False, "update", str(exc), current_item.id)
            return
        key = packet.fieldEdit.field
        previous_stop = (
            int(update_item.params["currentZ"])
            if update_item.type == "elevator"
            else None
        )
        update_item = current_item.model_copy(deep=True)
        if key == "title":
            title = str(value).strip()
            if not title:
                await send_result(
                    client,
                    False,
                    "update",
                    "Title cannot be empty.",
                    update_item.id,
                )
                return
            update_item.title = title[:80]
        edits_bounds = False
        if key != "title":
            incoming_params = {key: value}
            try:
                for dimension, start_field, endpoint_field in ITEM_DIMENSIONS:
                    if dimension not in incoming_params:
                        continue
                    edits_bounds = True
                    if update_item.type != "widget":
                        raise ValueError("Only widgets support editable dimensions.")
                    size = incoming_params.pop(dimension)
                    if type(size) is not int or not 1 <= size <= ITEM_SPAN_LIMIT:
                        raise ValueError(
                            f"Item dimensions must be whole numbers between 1 and {ITEM_SPAN_LIMIT}."
                        )
                    endpoint = getattr(update_item, start_field) + size - 1
                    setattr(update_item, endpoint_field, endpoint)
                if edits_bounds and not self._item_footprint_in_bounds(update_item):
                    raise ValueError(
                        "The item footprint does not fit on the platforms."
                    )
            except ValueError as exc:
                await send_result(client, False, "update", str(exc), update_item.id)
                return
            next_params = {**update_item.params, **incoming_params}
            handler = get_item_type_handler(update_item.type)
            try:
                next_params = handler.validate_update(update_item, next_params)
                if (
                    update_item.type == "elevator"
                    and next_params["floorZs"] != current_item.params["floorZs"]
                ):
                    if (
                        current_item.params.get("state") != "idle"
                        or current_item.params.get("requestedZs")
                        or any(
                            other.elevator_id == current_item.id
                            for other in self.clients.values()
                        )
                    ):
                        raise ValueError(
                            "Stops can only be changed while the elevator is idle, empty, and has no pending calls."
                        )
                    current_z = int(current_item.params["currentZ"])
                    next_params["currentZ"] = min(
                        next_params["floorZs"], key=lambda z: (abs(z - current_z), z)
                    )
                    next_params["doorOpen"] = False
                    update_item.params = next_params
                    update_item.z = min(next_params["floorZs"])
                    validate_shaft_support(update_item, self.host.platform_service)
                if update_item.type == "teleporter":
                    error = self.teleport_destination_error(
                        parse_destination(next_params.get("destination"))
                    )
                    if error:
                        raise ValueError(error)
            except ValueError as exc:
                await send_result(client, False, "update", str(exc), update_item.id)
                return
            update_item.params = next_params
        current_item.title = update_item.title
        current_item.params = update_item.params
        if current_item.type == "elevator":
            current_item.z = update_item.z
            self.item_service.resting_positions[current_item.id] = (
                current_item.x,
                current_item.y,
                current_item.z,
            )
        for field in END_COORDINATES:
            setattr(current_item, field, getattr(update_item, field))
        if current_item.carrierId and edits_bounds:
            self.item_service.resting_positions[current_item.id] = (
                current_item.x,
                current_item.y,
                current_item.z,
            )
        update_item = current_item
        update_item.updatedAt = self.item_service.now_ms()
        actor_id, actor_name = self._item_updated_actor(client)
        update_item.updatedBy = actor_id
        update_item.updatedByName = actor_name
        update_item.version += 1
        accepted_field = next(
            (
                row
                for row in projected_editor_fields(
                    update_item, self._build_item_display_values(update_item)
                )
                if row["id"] == key
            ),
            None,
        )
        result_message = f"Updated {update_item.title}."
        if (
            previous_stop is not None
            and previous_stop != update_item.params["currentZ"]
        ):
            relocation = f"Car parked at height {update_item.params['currentZ']}."
            result_message += f" {relocation}"
            if accepted_field:
                accepted_field["displayValue"] += f". {relocation}"
        await self.broadcast_item(update_item)
        self.request_state_save()
        await send_result(
            client,
            True,
            "update",
            result_message,
            update_item.id,
            accepted_field=accepted_field,
        )
        return

    @staticmethod
    def _item_type_label(item: WorldItem) -> str:
        """Return user-facing item type wording for chat/status strings."""

        return "radio" if item.type == "radio_station" else item.type

    async def _play_item_use_sound(self, item: WorldItem) -> None:
        """Play the configured one-shot sound from the item's current location."""

        sound = self._resolve_item_use_sound(item)
        if sound:
            x, y, z, zone = self.get_sound_source(item)
            await self.delivery.broadcast(
                ItemUseSoundPacket(
                    type="item_use_sound",
                    itemId=item.id,
                    sound=sound,
                    x=x,
                    y=y,
                    z=z,
                    acousticZoneId=zone,
                    range=self.get_emit_range(item),
                )
            )

    @staticmethod
    def _resolve_item_use_sound(item: WorldItem) -> str | None:
        """Resolve one-shot use sound, preferring per-item param override."""

        param_sound = item.params.get("useSound")
        if isinstance(param_sound, str):
            token = param_sound.strip()
            if token:
                return token
            return None
        if isinstance(item.useSound, str) and item.useSound.strip():
            return item.useSound.strip()
        return None

    @staticmethod
    def _format_display_sound_name(value: object) -> str:
        """Return display-friendly sound token (file name only) for item property menus."""

        raw = str(value or "").strip()
        if not raw:
            return "none"
        if raw.lower() == "none":
            return "none"
        without_query = raw.split("?", 1)[0].split("#", 1)[0]
        segments = [segment for segment in without_query.split("/") if segment]
        return segments[-1] if segments else raw

    @staticmethod
    def _format_display_timestamp_ms(value: int) -> str:
        """Format epoch milliseconds to compact UTC text used in item property menus."""

        dt = datetime.fromtimestamp(value / 1000, tz=timezone.utc)
        return dt.strftime("%Y-%m-%d %H:%M")

    def _build_item_display_values(self, item: WorldItem) -> dict[str, str]:
        """Build server-authoritative item property display values for readonly/system fields."""

        carrier_label = "none"
        if item.carrierId:
            carrier = self.get_client_by_id(item.carrierId)
            carrier_label = carrier.nickname if carrier is not None else item.carrierId
        dimensions = {}
        if item.type == "widget":
            bounds = item_bounds(item)
            dimensions = {
                name: str(end - start + 1)
                for (name, _, _), start, end in zip(
                    ITEM_DIMENSIONS, bounds[:3], bounds[3:]
                )
            }
        return {
            "type": item.type,
            "x": str(item.x),
            "y": str(item.y),
            "z": str(item.z),
            "endX": str(item.endX if item.endX is not None else item.x),
            "endY": str(item.endY if item.endY is not None else item.y),
            "endZ": str(item.endZ if item.endZ is not None else item.z),
            **dimensions,
            "carrierId": carrier_label,
            "version": str(item.version),
            "createdBy": item.createdByName or item.createdBy,
            "updatedBy": item.updatedByName or item.updatedBy,
            "createdAt": self._format_display_timestamp_ms(item.createdAt),
            "updatedAt": self._format_display_timestamp_ms(item.updatedAt),
            "capabilities": ", ".join(item.capabilities)
            if item.capabilities
            else "none",
            "useSound": self._format_display_sound_name(
                item.params.get("useSound", item.useSound)
            ),
            "emitSound": self._format_display_sound_name(
                item.params.get("emitSound", item.emitSound)
            ),
        }

    def outbound_item(self, item: WorldItem) -> WorldItem:
        """Return one outbound item snapshot enriched with server-owned display values."""

        display = self._build_item_display_values(item)
        return item.model_copy(
            update={
                "display": display,
                "elevatorAcousticPhase": self.elevator.acoustic_phase(item)
                if item.type == "elevator"
                else None,
                "editorFields": projected_editor_fields(item, display),
                "inspectFields": inspect_fields(item, display),
                "pianoPitchMap": self.piano.pitch_map(item)
                if item.type == "piano"
                else None,
                "elevatorControls": self.elevator.destination_controls(item)
                if item.type == "elevator"
                else None,
            }
        )

    @staticmethod
    def _item_updated_actor(client: ClientConnection) -> tuple[str, str]:
        """Resolve `(actor_id, actor_name)` used in item update tracking fields."""

        actor_id = client.user_id or client.id
        actor_name = client.username or client.nickname or actor_id
        return actor_id, actor_name

    def creation_error(self, client: ClientConnection) -> str | None:
        """Use the same create permission and ownership limit for offers and writes."""
        if not self.client_has_permission(client, "item.create"):
            return "Not authorized to create items."
        limit = self.host.max_items_per_user
        if client.user_id and self._owned_item_count(client.user_id) >= limit:
            return f"You already own the maximum of {limit} items. Delete one before placing another."
        return None

    def _placement_error(self, client: ClientConnection) -> str | None:
        """Refuse to place a new item at the client's square from an incline.

        Checked only when placing, so command offers don't depend on where the
        player is standing.
        """
        if self.on_incline(client):
            return "Step off the incline to place items."
        return None

    def _owned_item_count(self, user_id: str) -> int:
        """Count items owned by one account, for `items.max_items_per_user`."""

        return sum(1 for item in self.items.values() if item.createdBy == user_id)

    @staticmethod
    def _owns_item(client: ClientConnection, item: WorldItem) -> bool:
        """Return whether the authenticated client is the creator/owner of an item."""

        if not client.user_id:
            return False
        return item.createdBy == client.user_id

    def _authenticated_client_for_user(self, user_id: str) -> ClientConnection | None:
        """Return the active authenticated connection for one account id."""

        return next(
            (
                client
                for client in self.clients.values()
                if client.authenticated and client.user_id == user_id
            ),
            None,
        )

    def _can_pickup_drop_item(self, client: ClientConnection, item: WorldItem) -> bool:
        """Return whether a client may receive or hand one item."""

        return self._item_permission(client, item, "pickup_drop")

    def _can_receive_carried_item(
        self, client: ClientConnection, item: WorldItem
    ) -> bool:
        """Return whether a client has a carrying slot for one transferred item."""

        carried_items = self.item_service.find_carried_items(client.id)
        carried_count = sum(
            carried_item.id != item.id for carried_item in carried_items
        )
        return carried_count < self.host.max_carried_items

    def get_emit_range(self, item: WorldItem) -> int:
        """Return effective emit range for one item with sane bounds."""

        value = item.params.get("emitRange")
        if isinstance(value, (int, float)):
            emit_range = int(value)
            if emit_range > 0:
                return emit_range
        definition = get_item_definition(item.type)
        if isinstance(definition.emit_range, int) and definition.emit_range > 0:
            return definition.emit_range
        return 15

    def has_listener_in_range(self, item: WorldItem) -> bool:
        """Return whether any connected user is currently inside item hear range."""

        emit_range = self.get_emit_range(item)
        source_x, source_y, source_z, source_zone_id = self.get_sound_source(item)
        source_open = self._sound_zone_open(source_zone_id)
        for client in self.clients.values():
            listener_zone_id = client_acoustic_zone_id(client)
            if source_zone_id != listener_zone_id and not (
                source_open and self._sound_zone_open(listener_zone_id)
            ):
                continue
            if (
                math.dist(
                    (client.x, client.y, client.z), (source_x, source_y, source_z)
                )
                <= emit_range
            ):
                return True
        return False

    def _sound_zone_open(self, zone_id: str) -> bool:
        """Return whether the zone admits sound to and from the surrounding world."""
        if zone_id.startswith("floor:"):
            return True
        elevator = self.items.get(zone_id.removeprefix("elevator:"))
        return elevator is not None and elevator.params.get("state") in {
            "opening",
            "arriving",
            "door_open",
            "closing",
        }

    def get_sound_source(self, item: WorldItem) -> tuple[int, int, int, str]:
        """Resolve position and acoustic zone for an item-emitted one-shot."""

        if item.carrierId:
            carrier = self.get_client_by_id(item.carrierId)
            if carrier is not None:
                return (
                    carrier.x,
                    carrier.y,
                    carrier.z,
                    client_acoustic_zone_id(carrier),
                )
        return item.x, item.y, item.z, floor_acoustic_zone_id(item.z)

    def on_incline(self, client: ClientConnection) -> bool:
        """Return whether the client stands on an incline interior, off any floor."""

        return self.host.incline_service.position(client) is not None

    def item_is_on_client_square(
        self, item: WorldItem, client: ClientConnection
    ) -> bool:
        """Return whether one non-carried item shares the client's world cell."""

        if client.elevator_id == item.id:
            return True
        if self.on_incline(client):
            return False
        return self.item_service.item_occupies_position(
            item,
            x=client.x,
            y=client.y,
            z=client.z,
        )

    def _item_footprint_in_bounds(self, item: WorldItem) -> bool:
        """Return whether every occupied cell is inside the horizontal grid."""

        try:
            validate_item_bounds(item)
            if item.type == "elevator":
                validate_shaft_support(item, self.host.platform_service)
                return True
        except ValueError:
            return False
        bounds = item_bounds(item)
        if any(getattr(item, field) is not None for field in END_COORDINATES):
            return self.host.platform_service.covers_rectangle(
                item.x, item.y, bounds[3], bounds[4], item.z
            )
        floors = item.params.get("floorZs", [item.z])
        return all(
            self.host.platform_service.contains(
                item.x + int(offset.get("x", 0)), item.y + int(offset.get("y", 0)), z
            )
            for z in floors
            for offset in item.occupiedOffsets
        )

    async def send_result(
        self,
        client: ClientConnection,
        ok: bool,
        action: Literal[
            "add",
            "duplicate",
            "pickup",
            "drop",
            "delete",
            "transfer",
            "hand",
            "use",
            "secondary_use",
            "update",
        ],
        message: str,
        item_id: str | None = None,
        *,
        request_id: str | None = None,
        interaction: ItemInteractionView | None = None,
        accepted_field: dict | None = None,
    ) -> None:
        """Send a structured item action result to one client."""

        if interaction is not None and item_id is not None:
            session_id = await self.item_sessions.open(
                client,
                item_id,
                "interaction",
                requires_proximity=interaction.requiresProximity,
                renew=True,
            )
            await self.delivery.send(
                client,
                ItemInteractionResultPacket(
                    type="item_interaction_result",
                    itemId=item_id,
                    ok=session_id is not None,
                    close=session_id is None,
                    message="The item is no longer available here."
                    if session_id is None
                    else "",
                    view=interaction if session_id is not None else None,
                    sessionId=session_id,
                ),
            )
            return
        await self.delivery.send(
            client,
            ItemActionResultPacket(
                type="item_action_result",
                ok=ok,
                action=action,
                message=message,
                itemId=item_id,
                requestId=request_id,
                acceptedField=accepted_field,
            ),
        )

    async def broadcast_item(self, item: WorldItem) -> None:
        """Broadcast a full item snapshot update to all connected clients."""

        await self.delivery.broadcast(
            ItemUpsertPacket(type="item_upsert", item=self.outbound_item(item))
        )

    async def _broadcast_wheel_result_after_delay(
        self,
        client: ClientConnection,
        self_message: str,
        others_message: str,
        delay_seconds: float = 3.0,
    ) -> None:
        """Delay then publish wheel result text to self and other users."""

        await asyncio.sleep(delay_seconds)
        await self.delivery.broadcast(
            BroadcastChatMessagePacket(
                type="chat_message", message=others_message, system=True
            ),
            exclude=client,
        )
        if client.websocket in self.clients:
            await self.delivery.send(
                client,
                BroadcastChatMessagePacket(
                    type="chat_message", message=self_message, system=True
                ),
            )
