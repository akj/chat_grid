"""Websocket signaling server for chat, presence, and item interactions."""

from __future__ import annotations

import argparse
import asyncio
from collections import deque
from contextlib import suppress
from dataclasses import replace
from getpass import getpass
import ipaddress
import json
import logging
import os
import random
import re
import signal
import socket
import ssl
import time
import uuid
from pathlib import Path
from typing import Literal, TypeAlias, cast
from urllib.parse import parse_qs, urlsplit, urlunsplit

from pydantic import ValidationError, TypeAdapter
from websockets.asyncio.server import ServerConnection, serve
from websockets.datastructures import Headers, MultipleValuesError
from websockets.http11 import Request as HttpRequest, Response as HttpResponse
from websockets.typing import Origin
from websockets.protocol import State

from . import builder_authoring, builder_list, rectangle_editor, command_palette
from .auth_service import AuthError, AuthService, AuthSession, VerifiedLogin
from .chat_submission import parse_chat_submission
from .teleport_targets import TeleportTargetRuntime, TeleportTargetCallbacks
from .media_authorization import MediaAuthorization, TOKEN_TTL_SECONDS
from .names import (
    NICKNAME_MAX_LENGTH,
    TEXT_POLICY,
    nickname_key,
    normalize_nickname,
    normalize_username,
)
from .world_readouts import entry as readout_entry, readout, project_arrival
from .acoustic_zones import (
    client_acoustic_zone_id,
    client_position_packet,
    floor_acoustic_zone_id,
)
from .region_service import RegionError, RegionService
from .travelator_service import TravelatorError, TravelatorService
from .travelator_runtime import TravelatorRuntime
from .incline_service import InclineError, InclineService
from . import entity_authoring, incline_authoring
from .movement import FACING_LABELS, resolve_walk_step
from .locate import locate
from .models import (
    TravelatorAuthoringPacket,
    TravelatorAddPacket,
    TravelatorUpdatePacket,
    TravelatorDeletePacket,
    TravelatorUpsertPacket,
    TravelatorActionResultPacket,
    Incline,
    InclineAuthoringPacket,
    InclineDeletePacket,
    InclineRemovePacket,
    InclineUpsertPacket,
)
from .platform_service import PlatformError, PlatformService
from .elevator_geometry import validate_shaft_support
from .items.types.teleporter.validator import parse_destination
from .models import (
    PlatformAddPacket,
    PlatformNewPacket,
    PlatformUpdatePacket,
    PlatformDeletePacket,
    PlatformUpsertPacket,
    PlatformRemovePacket,
    PlatformActionResultPacket,
)
from .ambiance_service import AmbianceError, AmbianceService
from .builder_catalog import builder_catalog, builder_menu
from .checkpoint_ui import checkpoint_ui, project_preview, project_summary
from .motion_audio import landing_sounds
from .client import ClientConnection, RateLimitName
from .config import (
    DEFAULT_HEARING_RADIUS,
    RateLimitsConfigSection,
    load_config,
    resolve_storage_paths,
)
from .delivery import Delivery, Transport, WebsocketTransport
from .item_catalog import (
    ITEM_TYPE_EDITABLE_PROPERTIES,
    ITEM_TYPE_LABELS,
    ITEM_TYPE_PROPERTY_METADATA,
    get_item_interaction_metadata,
    ITEM_TYPE_SEQUENCE,
    ITEM_TYPE_TOOLTIPS,
    get_item_definition,
    get_item_global_properties,
)
from .item_runtime import ItemRuntime
from .item_service import ItemService
from .world_state import CheckpointError, PAGE_SIZE, WorldStateStore
from .world_restore import incline_landings, public_world, reconcile_world_restore
from .world_gate import WorldMutationGate
from . import travelator_authoring
from .models import (
    AuthLoginPacket,
    AuthLogoutPacket,
    AuthPermissionsPacket,
    SessionReplacedPacket,
    AuthRegisterPacket,
    AuthRequiredPacket,
    GridBrandingPacket,
    AuthResultPacket,
    AuthResumePacket,
    AuthReconnectPacket,
    AdminActionResultPacket,
    RolePermissionValue,
    AdminRoleCreatePacket,
    AdminRoleDeletePacket,
    AdminRoleSummary,
    AdminRoleUpdatePermissionsPacket,
    AdminRolesListPacket,
    AdminRolesListResultPacket,
    AdminUserBanPacket,
    AdminUserDeletePacket,
    AdminUserSetRolePacket,
    AdminUserUnbanPacket,
    AdminUserSummary,
    AdminUsersListPacket,
    AdminUsersListResultPacket,
    RegionActionResultPacket,
    RegionAddPacket,
    RegionUpdatePacket,
    RegionResizePacket,
    RegionSlidePacket,
    RegionDeletePacket,
    RegionUpsertPacket,
    RegionRemovePacket,
    AmbianceActionResultPacket,
    AmbianceAddPacket,
    AmbianceDeletePacket,
    AmbianceRemovePacket,
    AmbianceResizePacket,
    AmbianceSlidePacket,
    AmbianceUpdatePacket,
    AmbianceUpsertPacket,
    BroadcastChatMessagePacket,
    BroadcastNicknamePacket,
    ChatMessagePacket,
    ChatSubmitPacket,
    ChatSubmitResultPacket,
    CommandMenuRequestPacket,
    CommandTextRequestPacket,
    CommandAccessPacket,
    PrivateMessagePacket,
    PrivateMessageDeliveryPacket,
    CheckpointActionPacket,
    CheckpointResultPacket,
    CheckpointPreview,
    CheckpointSummary,
    ClientPacket,
    FacingDeg,
    ItemAddPacket,
    ItemDuplicatePacket,
    ItemDeletePacket,
    ItemUpdatePacket,
    LiveKitTokenPacket,
    LiveKitTokenRequestPacket,
    LiveKitUnavailablePacket,
    NicknameResultPacket,
    LocatePacket,
    BroadcastPositionPacket,
    MovementPolicyPacket,
    ItemUpsertPacket,
    ItemRemovePacket,
    WorldReadoutPacket,
    PingPacket,
    PongPacket,
    RemoteUser,
    StructureActionResultPacket,
    StructureAddWallPacket,
    StructureDeletePacket,
    StructureRemovePacket,
    StructureResizeWallPacket,
    StructureRotateWallPacket,
    StructureSlideWallPacket,
    StructureUpdateWallPacket,
    StructureUpsertPacket,
    TeleportToPacket,
    TurnPacket,
    UpdateNicknamePacket,
    MovePacket,
    ClimbPacket,
    ClimbRefusedPacket,
    Travelator,
    UserLeftPacket,
    WelcomeReadyPacket,
    WelcomePacket,
    WorldRestoredPacket,
    TeleportTransitionPacket,
    WallStructure,
    WorldSoundPacket,
    WorldItem,
)
from .network_security import normalize_origin
from .structure_service import StructureError, StructureService
from .door_runtime import DoorRuntime
from .models import (
    BuilderAuthoringPacket,
    BuilderAuthoringResultPacket,
    DoorActionPacket,
    DoorActionsPacket,
    BroadcastTeleportCompletePacket,
    ItemElevatorStatusPacket,
    DoorActionResultPacket,
    WallDoor,
)
from .ui_metadata import (
    ADMIN_ROLE_ACTIONS,
    ADMIN_MENU_ACTION_DEFINITIONS,
    ITEM_MANAGEMENT_ACTION_DEFINITIONS,
    user_actions,
    presence_label,
    account_deletion,
)
from .version import load_release_version
from .grid_settings import GridSettings
from .models import GridSettingsPacket, GridSettingsResultPacket

LOGGER = logging.getLogger("chgrid.server")
PACKET_LOGGER = logging.getLogger("chgrid.server.packet")
CLIENT_PACKET_ADAPTER: TypeAdapter[ClientPacket] = TypeAdapter(ClientPacket)
SYSTEM_RANDOM = random.SystemRandom()
MAX_ACTIVE_PIANO_KEYS_PER_CLIENT = 12
CHAT_DELIVERY_POLICY = {
    "acknowledgementTimeoutMs": 10_000,
    "acknowledgementTimeoutMessage": (
        "The grid did not confirm delivery. Your draft was kept. Check chat history before retrying."
    ),
}
PIANO_RECORDING_MAX_MS = 30_000
PIANO_RECORDING_MAX_EVENTS = 4096
MOVEMENT_TICK_MS = 200
MOVEMENT_MAX_STEPS_PER_TICK = 1
POSITION_PERSIST_DEBOUNCE_MS = 5_000
LAST_SEEN_PERSIST_DEBOUNCE_MS = 30_000
CHAT_RATE_LIMIT_MESSAGE = "You are sending messages too quickly. Please wait a moment."
ITEM_CHANGE_RATE_LIMIT_MESSAGE = (
    "You are changing items too quickly. Please wait a moment."
)
AUTH_HASH_MAX_CONCURRENCY = 8
AUTH_RATE_LIMIT_WINDOW_S = 30.0
AUTH_RATE_LIMIT_PER_IP = 20
AUTH_RATE_LIMIT_PER_IDENTITY = 8
AUTH_FAILURE_JITTER_MIN_MS = 0.02
AUTH_FAILURE_JITTER_MAX_MS = 0.08
RADIO_METADATA_POLL_INTERVAL_S = 10.0
RADIO_METADATA_TIMEOUT_S = 6.0
RADIO_METADATA_MAX_CONCURRENCY = 4
CLOCK_ANNOUNCE_POLL_INTERVAL_S = 1.0
FLOOR_DEFINITIONS: tuple[dict[str, str | int], ...] = (
    {"id": "ground", "name": "Ground floor", "z": 0},
    {"id": "second", "name": "Second floor", "z": 40},
)
FLOOR_ELEVATIONS = frozenset(int(floor["z"]) for floor in FLOOR_DEFINITIONS)
FACING_DEGREES: tuple[FacingDeg, ...] = (0, 45, 90, 135, 180, 225, 270, 315)
AUTH_SESSION_COOKIE_NAME = "chgrid_session_token"
AUTH_SESSION_COOKIE_MAX_AGE_SECONDS = 14 * 24 * 60 * 60
AUTH_SESSION_COOKIE_SET_PATH = "auth/session/set"
AUTH_SESSION_COOKIE_CLEAR_PATH = "auth/session/clear"
AUTH_SESSION_COOKIE_CHECK_PATH = "auth/session/check"
WEBSOCKET_PATH = "ws"
AUTH_SESSION_COOKIE_CLIENT_HEADER = "X-Chgrid-Auth-Client"
AUTH_LOGIN_FAILURE_MESSAGE = "We couldn't log you in. Check your details and try again."
AUTH_RESUME_FAILURE_MESSAGE = "We couldn't restore your session. Please log in again."

AdminActionName: TypeAlias = Literal[
    "role_create",
    "role_update_permissions",
    "role_delete",
    "user_list",
    "user_set_role",
    "user_ban",
    "user_unban",
    "user_delete",
]

RegionActionName: TypeAlias = Literal["add", "update", "resize", "slide", "delete"]
AmbianceActionName: TypeAlias = Literal["add", "update", "resize", "slide", "delete"]


class SignalingServer:
    """Coordinates websocket clients, signaling, and authoritative item actions."""

    def __init__(
        self,
        host: str,
        port: int,
        ssl_cert: str | None,
        ssl_key: str | None,
        auth_db_path: Path | None = None,
        auth_token_hash_secret: str | None = None,
        password_min_length: int = 8,
        password_max_length: int = 32,
        username_min_length: int = 2,
        username_max_length: int = 32,
        max_message_size: int = 2_000_000,
        state_file: Path | None = None,
        grid_size: int = 41,
        hearing_radius: float = DEFAULT_HEARING_RADIUS,
        structure_presets: dict[str, dict[str, object]] | None = None,
        state_save_debounce_ms: int = 200,
        state_save_max_delay_ms: int = 1000,
        host_origin: str | None = None,
        base_path: str = "/",
        grid_name: str = "Chat Grid",
        welcome_message: str = "",
        livekit_url: str | None = None,
        livekit_api_key: str | None = None,
        livekit_api_secret: str | None = None,
        livekit_room_name: str = "chatgrid",
        *,
        transport: Transport | None = None,
        max_carried_items: int = 2,
        max_items_per_user: int = 500,
        rate_limits: RateLimitsConfigSection | None = None,
        ambiance_sounds_dir: Path | None = None,
        footstep_sounds_dir: Path | None = None,
        start_square: tuple[int, int, int] | None = None,
        motd: str = "",
    ):
        """Initialize runtime state, TLS context, and item service."""

        self.host = host
        self.port = port
        self.max_message_size = max_message_size
        self._ssl_context = self._build_ssl_context(ssl_cert, ssl_key)
        self.clients: dict[ServerConnection, ClientConnection] = {}
        self.authenticated_clients: dict[ServerConnection, ClientConnection] = {}
        self._session_retirement_tasks: set[asyncio.Task[None]] = set()
        self.delivery = Delivery(transport or WebsocketTransport(), self.clients)
        resolved_auth_db_path = auth_db_path or Path.cwd() / "runtime" / "chatgrid.db"
        auth_secret = (
            auth_token_hash_secret.strip()
            if auth_token_hash_secret is not None
            else os.getenv("CHGRID_AUTH_SECRET", "").strip()
        )
        if not auth_secret:
            raise ValueError("CHGRID_AUTH_SECRET is required.")
        self.auth_service = AuthService(
            db_path=resolved_auth_db_path,
            token_hash_secret=auth_secret,
            password_min_length=password_min_length,
            password_max_length=password_max_length,
            username_min_length=username_min_length,
            username_max_length=username_max_length,
        )
        self.grid_size = max(1, grid_size)
        self.hearing_radius = hearing_radius
        if max_carried_items <= 0:
            raise ValueError("max_carried_items must be greater than zero.")
        self.max_carried_items = max_carried_items
        if max_items_per_user <= 0:
            raise ValueError("max_items_per_user must be greater than zero.")
        self.max_items_per_user = max_items_per_user
        limits = rate_limits or RateLimitsConfigSection()
        self.rate_limits: dict[RateLimitName, tuple[int, int]] = {
            "chat": (limits.chat_messages, limits.chat_window_ms),
            "piano": (limits.piano_notes, limits.piano_window_ms),
            "item_changes": (limits.item_changes, limits.item_window_ms),
            "item_updates": (limits.item_updates, limits.item_update_window_ms),
        }
        self.world_store = WorldStateStore(state_file)
        settings_file = (
            state_file.with_name("grid_settings.json")
            if state_file and self.world_store.active_directory is not None
            else None
        )
        state_file = self.world_store.active_state_file()
        self._world_gate = WorldMutationGate()
        self.platform_service = PlatformService(
            state_file=state_file.with_name("platforms.json") if state_file else None,
            grid_size=self.grid_size,
            sounds_dir=footstep_sounds_dir,
            start_square=start_square,
        )
        self.item_service = ItemService(
            state_file=state_file, geometry=self.platform_service
        )
        self.incline_service = InclineService(
            state_file=state_file.with_name("inclines.json") if state_file else None,
            geometry=self.platform_service,
        )
        structure_state_file = (
            state_file.with_name("structures.json") if state_file else None
        )
        self.structure_service = StructureService(
            state_file=structure_state_file,
            grid_size=self.grid_size,
            presets=structure_presets or {},
            geometry=self.platform_service,
            reachable_edges=self.incline_service.endpoint_edges,
        )
        self.region_service = RegionService(
            state_file=state_file.with_name("regions.json") if state_file else None,
            grid_size=grid_size,
            floor_elevations=FLOOR_ELEVATIONS,
            geometry=self.platform_service,
        )
        ambiance_state_file = (
            state_file.with_name("ambiances.json") if state_file else None
        )
        self.ambiance_service = AmbianceService(
            state_file=ambiance_state_file,
            grid_size=self.grid_size,
            sounds_dir=ambiance_sounds_dir,
            floor_elevations=FLOOR_ELEVATIONS,
            geometry=self.platform_service,
        )
        self.travelator_service = TravelatorService(
            state_file=state_file.with_name("travelators.json") if state_file else None,
            geometry=self.platform_service,
        )
        self.world_store.bind_services(
            self.item_service,
            self.structure_service,
            self.ambiance_service,
            self.region_service,
            self.platform_service,
            self.travelator_service,
            self.incline_service,
        )
        self.item_runtime = ItemRuntime(self)
        self.teleport_targets = TeleportTargetRuntime(
            TeleportTargetCallbacks(
                delivery=self.delivery,
                platforms=self.platform_service,
                teleport=self.item_runtime.teleport,
                get_user=self._find_by_id,
                get_item=lambda item_id: self.items.get(item_id),
                incline_landing=self.incline_service.nearest_endpoint,
            )
        )
        self.travelator_runtime = TravelatorRuntime(
            self.travelator_service,
            clients=lambda: self.clients.values(),
            now_ms=self.item_service.now_ms,
            eligible=lambda client: (
                self.clients.get(client.websocket) is client
                and client.world_ready
                and not client.revoked
                and client.elevator_id is None
                and self.incline_service.position(client) is None
                and not self.item_runtime.is_teleporting(client)
            ),
            advance=self._advance_travelator,
            publish=self._publish_travelator_position,
            gate=self._world_gate,
        )
        self.travelator_authoring_kind = travelator_authoring.authored_kind(
            self.travelator_service
        )
        self.incline_authoring_kind = incline_authoring.authored_kind(
            self.incline_service, guard=self._guard_ridden_incline
        )
        self.movement_tick_ms = MOVEMENT_TICK_MS
        self.movement_max_steps_per_tick = MOVEMENT_MAX_STEPS_PER_TICK
        self.instance_id = str(uuid.uuid4())
        self.server_version = load_release_version()
        self.host_origin = (
            normalize_origin(host_origin, field_name="host origin")
            if host_origin
            else None
        )
        self.trusted_proxy_host = os.getenv("CHGRID_TRUSTED_PROXY_HOST", "").strip()
        self.base_path = self._normalize_base_path(base_path)
        self.grid_settings = GridSettings(
            settings_file,
            self.platform_service,
            grid_name=str(grid_name),
            welcome_message=welcome_message,
            motd=motd,
            start_square=start_square,
        )
        self._apply_grid_settings()
        self.world_store.source_grid = self.grid_name
        self.livekit_url = (livekit_url or "").strip()
        self.livekit_api_key = (livekit_api_key or "").strip()
        self.livekit_api_secret = (livekit_api_secret or "").strip()
        self.livekit_room_name = livekit_room_name.strip() or "chatgrid"
        self.media_authorization = MediaAuthorization(
            self.livekit_url,
            self.livekit_api_key,
            self.livekit_api_secret,
            self.livekit_room_name,
        )
        livekit_values = (
            self.livekit_url,
            self.livekit_api_key,
            self.livekit_api_secret,
        )
        if any(livekit_values) and not all(livekit_values):
            raise ValueError("LiveKit requires url, API key, and API secret.")
        self.auth_session_cookie_name = self._session_cookie_name_for_base_path(
            self.base_path
        )
        self.websocket_path = self._base_path_join(WEBSOCKET_PATH)
        self.auth_session_cookie_set_path = self._base_path_join(
            AUTH_SESSION_COOKIE_SET_PATH
        )
        self.auth_session_cookie_clear_path = self._base_path_join(
            AUTH_SESSION_COOKIE_CLEAR_PATH
        )
        self.auth_session_cookie_check_path = self._base_path_join(
            AUTH_SESSION_COOKIE_CHECK_PATH
        )
        self.state_save_debounce_ms = max(1, int(state_save_debounce_ms))
        self.state_save_max_delay_ms = max(
            self.state_save_debounce_ms, int(state_save_max_delay_ms)
        )
        self._pending_state_save_handle: asyncio.TimerHandle | None = None
        self._pending_state_save_started_at: float | None = None
        self._last_position_persist_ms_by_user: dict[str, int] = {}
        self._last_seen_persist_ms_by_user: dict[str, int] = {}
        self._auth_hash_semaphore = asyncio.Semaphore(AUTH_HASH_MAX_CONCURRENCY)
        self._auth_failures_by_ip: dict[str, deque[float]] = {}
        self._auth_failures_by_identity: dict[str, deque[float]] = {}
        self._started_at_monotonic = time.monotonic()
        self._pending_reboot_task: asyncio.Task[None] | None = None
        self.door_runtime = DoorRuntime(
            self.structure_service,
            now_ms=self.item_service.now_ms,
            publish=self._publish_door_wall,
            notify=self.delivery.send,
            sound=self._play_door_sound,
        )
        self._door_action_snapshots: dict[str, list[dict]] = {}
        self.delivery.register_projection(
            (ItemUpsertPacket, ItemRemovePacket, WorldRestoredPacket),
            self._project_command_access,
        )
        self.delivery.register_projection(
            (
                BroadcastPositionPacket,
                BroadcastTeleportCompletePacket,
                ItemElevatorStatusPacket,
                StructureUpsertPacket,
                StructureRemovePacket,
                PlatformUpsertPacket,
                PlatformRemovePacket,
                InclineUpsertPacket,
                InclineRemovePacket,
                WorldRestoredPacket,
            ),
            self._project_door_actions,
        )
        self.delivery.register_projection(
            (
                BroadcastPositionPacket,
                WelcomePacket,
                WorldRestoredPacket,
                ItemUpsertPacket,
                ItemRemovePacket,
            ),
            lambda actor, event: project_arrival(self, actor, event),
        )
        self.delivery.register_projection(
            (
                BroadcastPositionPacket,
                ItemUpsertPacket,
                ItemRemovePacket,
                TeleportTransitionPacket,
                AuthPermissionsPacket,
                WorldRestoredPacket,
                SessionReplacedPacket,
            ),
            self.item_runtime.item_sessions.project,
        )
        self.delivery.register_projection(
            (
                BroadcastPositionPacket,
                BroadcastTeleportCompletePacket,
                PlatformUpsertPacket,
                PlatformRemovePacket,
                InclineUpsertPacket,
                InclineRemovePacket,
                WorldRestoredPacket,
            ),
            self._project_movement_policy,
        )

    def _movement_policy(self, client: ClientConnection) -> MovementPolicyPacket:
        """Resolve walking and each climbing direction against current surfaces."""
        platform = self.platform_service.platform_at(client.x, client.y, client.z)
        walk_ms = (
            platform.travelTimeMs if platform is not None else self.movement_tick_ms
        )
        durations = []
        directions: tuple[Literal["up", "down"], ...] = ("up", "down")
        for direction in directions:
            try:
                dx, dy = self.incline_service.climb_step(client, direction)
                step = self.incline_service.plan_step(client, dx, dy)
                durations.append(step.incline.travelTimeMs if step else walk_ms)
            except InclineError:
                durations.append(walk_ms)
        return MovementPolicyPacket(
            walkMs=walk_ms, climbUpMs=durations[0], climbDownMs=durations[1]
        )

    def _project_movement_policy(
        self, client: ClientConnection, event: object
    ) -> MovementPolicyPacket | None:
        """Refresh held-key timing after the player's surface or its settings change."""
        if not client.authenticated:
            return None
        if (
            isinstance(
                event, (BroadcastPositionPacket, BroadcastTeleportCompletePacket)
            )
            and event.id != client.id
        ):
            return None
        policy = self._movement_policy(client)
        snapshot = (policy.walkMs, policy.climbUpMs, policy.climbDownMs)
        if snapshot == client.projected_movement_policy:
            return None
        client.projected_movement_policy = snapshot
        return policy

    def _reset_projected_ownership(self, client: ClientConnection) -> None:
        client.projected_owned_items = {
            item.id for item in self.items.values() if item.createdBy == client.user_id
        }

    def _project_command_access(
        self, client: ClientConnection, event: object
    ) -> CommandAccessPacket | None:
        """Refresh grants when a restore or change of ownership crosses the item quota."""
        if not client.user_id or not client.world_ready:
            return None
        if isinstance(event, WorldRestoredPacket):
            self._reset_projected_ownership(client)
        elif isinstance(event, (ItemUpsertPacket, ItemRemovePacket)):
            owned = client.projected_owned_items
            was_full = len(owned) >= self.max_items_per_user
            key = event.item.id if isinstance(event, ItemUpsertPacket) else event.itemId
            item = self.items.get(key)
            if item and item.createdBy == client.user_id:
                owned.add(key)
            else:
                owned.discard(key)
            if was_full == (len(owned) >= self.max_items_per_user):
                return None
        else:
            return None
        return CommandAccessPacket(
            commandAccess=command_palette.command_access(self, client)
        )

    def _project_door_actions(
        self, client: ClientConnection, event: object
    ) -> DoorActionsPacket | None:
        """Push nearby choices after their canonical position or authored event changes."""
        if not client.authenticated:
            return None
        if (
            isinstance(
                event, (BroadcastPositionPacket, BroadcastTeleportCompletePacket)
            )
            and event.id != client.id
        ):
            return None
        targets = self.door_runtime.available_actions(client)
        if self._door_action_snapshots.get(client.id, []) == targets:
            return None
        self._door_action_snapshots[client.id] = targets
        return DoorActionsPacket(targets=targets)

    async def _publish_door_wall(self, wall: WallStructure) -> None:
        """Save and broadcast one authoritative wall after a door transition."""

        self._request_state_save()
        await self.delivery.broadcast(
            StructureUpsertPacket(
                type="structure_upsert",
                structure=builder_list.public_wall(self.structure_service, wall),
            )
        )

    async def _play_door_sound(
        self,
        wall: WallStructure,
        door: WallDoor,
        opened: bool,
        actor: ClientConnection,
    ) -> None:
        """Emit a doorway sample that each listener hears from their adjacent side.

        Others hear it on the wall's floor. The actor may operate a door at an
        incline's endpoint edge from a full rise away, so they hear the same
        doorway at their own elevation and acoustic zone.
        """

        sound = WorldSoundPacket(
            type="world_sound",
            sound="/sounds/door_open.ogg" if opened else "/sounds/door_close.ogg",
            x=wall.startX + (door.offset if wall.orientation == "horizontal" else 0),
            y=wall.startY + (door.offset if wall.orientation == "vertical" else 0),
            z=wall.floorZ,
            acousticZoneId=floor_acoustic_zone_id(wall.floorZ),
            doorOrientation=wall.orientation,
        )
        await self.delivery.send(
            actor,
            sound.model_copy(
                update={"z": actor.z, "acousticZoneId": client_acoustic_zone_id(actor)}
            ),
        )
        await self.delivery.broadcast(sound, exclude=actor)

    @property
    def livekit_enabled(self) -> bool:
        """Return whether complete LiveKit credentials are configured."""

        return bool(
            self.livekit_url and self.livekit_api_key and self.livekit_api_secret
        )

    def _generate_livekit_token(self, client: ClientConnection) -> str:
        """Create a short-lived LiveKit token for one authenticated client."""

        from datetime import timedelta

        from livekit import api

        return (
            api.AccessToken(self.livekit_api_key, self.livekit_api_secret)
            .with_ttl(timedelta(seconds=TOKEN_TTL_SECONDS))
            .with_identity(client.id)
            .with_name(client.nickname)
            .with_grants(
                api.VideoGrants(
                    room_join=True,
                    room=self.livekit_room_name,
                    can_publish=self._client_has_permission(client, "voice.send"),
                    can_subscribe=True,
                    can_publish_data=False,
                )
            )
            .to_jwt()
        )

    @property
    def items(self) -> dict[str, WorldItem]:
        """Expose current item map owned by the item service."""

        return self.item_service.items

    def _persist_client_position(
        self, client: ClientConnection, *, force: bool = False
    ) -> None:
        """Persist one authenticated client's last known position with debounce."""

        if not client.user_id:
            return
        now_ms = self.item_service.now_ms()
        if not force:
            last_saved_ms = self._last_position_persist_ms_by_user.get(
                client.user_id, 0
            )
            if now_ms - last_saved_ms < POSITION_PERSIST_DEBOUNCE_MS:
                return
        position = (
            self.item_runtime.elevator.recovery_position(client)
            if client.elevator_id
            else self.incline_service.nearest_endpoint(client)
            or (client.x, client.y, client.z)
        )
        self.auth_service.set_last_position(
            client.user_id, *position, client.facing_deg
        )
        self._last_position_persist_ms_by_user[client.user_id] = now_ms

    def _persist_client_last_seen(
        self, client: ClientConnection, *, force: bool = False
    ) -> None:
        """Persist one authenticated client's grid presence with debounce."""

        if not client.user_id:
            return
        now_ms = self.item_service.now_ms()
        client.last_seen_at_ms = now_ms
        if not force:
            last_saved_ms = self._last_seen_persist_ms_by_user.get(client.user_id, 0)
            if now_ms - last_saved_ms < LAST_SEEN_PERSIST_DEBOUNCE_MS:
                return
        self.auth_service.touch_last_seen(client.user_id, now_ms)
        self._last_seen_persist_ms_by_user[client.user_id] = now_ms

    def _auth_policy(self) -> dict[str, int]:
        """Return server-auth policy limits advertised to clients."""

        return {
            "usernameMinLength": self.auth_service.username_min_length,
            "usernameMaxLength": self.auth_service.username_max_length,
            "passwordMinLength": self.auth_service.password_min_length,
            "passwordMaxLength": self.auth_service.password_max_length,
        }

    @staticmethod
    def _normalize_base_path(value: str) -> str:
        """Normalize one instance base path to leading/trailing slash form."""

        text = str(value).strip()
        if not text or text == "/":
            return "/"
        return f"/{text.strip('/')}/"

    def _base_path_join(self, suffix: str) -> str:
        """Join one instance-relative route suffix to the configured base path."""

        token = suffix.lstrip("/")
        if self.base_path == "/":
            return f"/{token}"
        return f"{self.base_path}{token}"

    @staticmethod
    def _session_cookie_name_for_base_path(base_path: str) -> str:
        """Return one deterministic session cookie name for the configured instance path."""

        if base_path == "/":
            return AUTH_SESSION_COOKIE_NAME
        suffix = re.sub(r"[^a-z0-9]+", "_", base_path.strip("/").casefold()).strip("_")
        if not suffix:
            return AUTH_SESSION_COOKIE_NAME
        return f"chgrid_session_{suffix}"

    def _session_cookie_secure(self, request: HttpRequest | None = None) -> bool:
        """Return True when session cookies should be marked Secure."""

        if self._ssl_context is not None:
            return True
        if request is None:
            return False
        forwarded = (
            str(request.headers.get("X-Forwarded-Proto", ""))
            .split(",", 1)[0]
            .strip()
            .lower()
        )
        return forwarded == "https"

    def _session_cookie_header(
        self, token: str, *, request: HttpRequest | None = None
    ) -> str:
        """Build Set-Cookie header value for a valid session token."""

        secure = "; Secure" if self._session_cookie_secure(request) else ""
        return (
            f"{self.auth_session_cookie_name}={token}; Path={self.base_path}; HttpOnly; SameSite=Lax; "
            f"Max-Age={AUTH_SESSION_COOKIE_MAX_AGE_SECONDS}{secure}"
        )

    def _clear_session_cookie_header(
        self, *, request: HttpRequest | None = None
    ) -> str:
        """Build Set-Cookie header value that expires the session cookie."""

        secure = "; Secure" if self._session_cookie_secure(request) else ""
        return f"{self.auth_session_cookie_name}=; Path={self.base_path}; HttpOnly; SameSite=Lax; Max-Age=0{secure}"

    def _origin_allowed(self, request: HttpRequest) -> bool:
        """Return whether one auth helper HTTP request comes from the configured app origin."""

        if not self.host_origin:
            return False
        raw_origin = str(request.headers.get("Origin", "")).strip()
        if raw_origin:
            try:
                origin = normalize_origin(raw_origin)
            except ValueError:
                return False
            return origin == self.host_origin

        fetch_site = str(request.headers.get("Sec-Fetch-Site", "")).strip().lower()
        if fetch_site == "same-origin":
            return True

        raw_referer = str(request.headers.get("Referer", "")).strip()
        if not raw_referer:
            return False
        try:
            parts = urlsplit(raw_referer)
            referer_origin = urlunsplit((parts.scheme, parts.netloc, "", "", ""))
            return (
                normalize_origin(referer_origin, field_name="referer")
                == self.host_origin
            )
        except ValueError:
            return False

    @staticmethod
    def _cookie_value(cookie_header: str, name: str) -> str:
        """Extract one cookie value by name from a Cookie header."""

        for segment in cookie_header.split(";"):
            key, separator, raw_value = segment.strip().partition("=")
            if separator and key == name:
                return raw_value.strip()
        return ""

    async def _process_http_request(
        self, _connection: object, request: HttpRequest
    ) -> HttpResponse | None:
        """Serve public login branding and same-origin session cookie helpers."""

        path = request.path.split("?", 1)[0]
        if path == self._base_path_join("auth/session/branding"):
            branding = self._grid_branding().model_dump_json(exclude={"type"})
            headers = Headers()
            headers["Content-Type"] = "application/json; charset=utf-8"
            headers["Cache-Control"] = "no-store"
            return HttpResponse(200, "OK", headers, branding.encode("utf-8"))
        auth_paths = {
            self.auth_session_cookie_set_path,
            self.auth_session_cookie_clear_path,
            self.auth_session_cookie_check_path,
        }
        if path == self.websocket_path:
            return None
        if path not in auth_paths:
            headers = Headers()
            headers["Content-Type"] = "text/plain; charset=utf-8"
            headers["Cache-Control"] = "no-store"
            return HttpResponse(404, "Not Found", headers, b"not found")

        headers = Headers()
        headers["Content-Type"] = "text/plain; charset=utf-8"
        headers["Cache-Control"] = "no-store"
        client_header = str(
            request.headers.get(AUTH_SESSION_COOKIE_CLIENT_HEADER, "")
        ).strip()
        if client_header != "1":
            return HttpResponse(400, "Bad Request", headers, b"missing client header")
        if not self._origin_allowed(request):
            return HttpResponse(403, "Forbidden", headers, b"origin not allowed")

        if path == self.auth_session_cookie_check_path:
            cookie_header = str(request.headers.get("Cookie", "")).strip()
            token = self._cookie_value(cookie_header, self.auth_session_cookie_name)
            if not token:
                return HttpResponse(401, "Unauthorized", headers, b"missing session")
            try:
                self.auth_service.resume(token)
            except AuthError:
                return HttpResponse(401, "Unauthorized", headers, b"invalid session")
            return HttpResponse(204, "No Content", headers, b"")

        if path == self.auth_session_cookie_clear_path:
            authorization = str(request.headers.get("Authorization", "")).strip()
            clear_cookie = True
            if authorization.lower().startswith("bearer "):
                cookie_header = str(request.headers.get("Cookie", "")).strip()
                cookie_token = self._cookie_value(
                    cookie_header, self.auth_session_cookie_name
                )
                clear_cookie = self.auth_service.revoke_reconnect(
                    authorization[7:].strip(), cookie_token=cookie_token
                )
            if clear_cookie:
                headers["Set-Cookie"] = self._clear_session_cookie_header(
                    request=request
                )
            return HttpResponse(200, "OK", headers, b"cleared")

        authorization = str(request.headers.get("Authorization", "")).strip()
        if not authorization.lower().startswith("bearer "):
            return HttpResponse(400, "Bad Request", headers, b"missing bearer token")
        token = authorization[7:].strip()
        if not token:
            return HttpResponse(400, "Bad Request", headers, b"missing bearer token")
        try:
            session = self.auth_service.resume(token)
        except AuthError:
            return HttpResponse(401, "Unauthorized", headers, b"invalid session")
        headers["Set-Cookie"] = self._session_cookie_header(
            session.token, request=request
        )
        return HttpResponse(200, "OK", headers, b"ok")

    def _session_token_from_websocket_cookie(self, websocket: object) -> str:
        """Read session token from websocket handshake Cookie header."""

        request = getattr(websocket, "request", None)
        headers = getattr(request, "headers", None)
        if headers is None:
            return ""
        cookie_header = str(headers.get("Cookie", "")).strip()
        if not cookie_header:
            return ""
        return self._cookie_value(cookie_header, self.auth_session_cookie_name)

    def _build_admin_menu_actions_for_client(
        self, client: ClientConnection | None
    ) -> list[dict[str, str]]:
        """Build server-authored admin menu actions allowed for one client."""

        if client is None:
            return []
        client_permissions = client.permissions or set()
        return [
            {"id": action["id"], "label": action["label"], "tooltip": action["tooltip"]}
            for action in ADMIN_MENU_ACTION_DEFINITIONS
            if action["permission"] in client_permissions
        ]

    @staticmethod
    def _sorted_permissions(values: set[str] | tuple[str, ...] | None) -> list[str]:
        """Return deterministic sorted permission list."""

        if not values:
            return []
        return sorted(str(value) for value in values if str(value).strip())

    def _client_has_permission(self, client: ClientConnection, key: str) -> bool:
        """Return whether one authenticated client currently has a permission key."""

        if client.revoked or not client.authenticated or not client.user_id:
            return False
        if client.permissions is None:
            client.permissions = self.auth_service.get_user_permissions(client.user_id)
        return key in client.permissions

    def _refresh_client_permissions(self, client: ClientConnection) -> list[str]:
        """Refresh one client's role/permissions from auth storage and return permissions list."""

        if not client.user_id:
            client.permissions = set()
            return []
        user = self.auth_service.get_user_by_id(client.user_id)
        if user is None or user.status != "active":
            client.permissions = set()
            return []
        client.role = user.role
        client.permissions = set(user.permissions)
        return self._sorted_permissions(client.permissions)

    async def _send_auth_permissions(self, client: ClientConnection) -> None:
        """Push one authenticated client's current role + permission set."""

        permissions = self._refresh_client_permissions(client)
        self._sync_media_permission(client)
        await self.delivery.send(
            client,
            AuthPermissionsPacket(
                type="auth_permissions",
                role=client.role,
                voiceSendAllowed=self._client_has_permission(client, "voice.send"),
                commandAccess=command_palette.command_access(self, client),
                builderMenu=builder_menu(set(permissions)),
                checkpointUi=checkpoint_ui(set(permissions)),
                userActions=user_actions(
                    self._client_has_permission(client, "chat.send")
                ),
                adminMenuActions=self._build_admin_menu_actions_for_client(client),
            ),
        )
        await self.item_runtime.piano.refresh_controls(client)

    def _sync_media_permission(self, client: ClientConnection) -> None:
        """Track media grants separately from signaling permission cache refreshes."""
        allowed = self._client_has_permission(client, "voice.send")
        if (
            client.media_publish_allowed is not None
            and client.media_publish_allowed != allowed
        ):
            self.media_authorization.change(
                client.id, allowed, client.media_token_expires_at
            )
        if client.media_token_expires_at:
            client.media_publish_allowed = allowed

    def _connections_for_user(self, user_id: str) -> list[ClientConnection]:
        """Return every authenticated connection for one user, joined or not."""

        return [
            connection
            for connection in self.authenticated_clients.values()
            if connection.user_id == user_id
        ]

    async def _close_with_auth_failure(
        self, client: ClientConnection, message: str
    ) -> None:
        """Tell one connection its account is no longer usable, then close it."""

        await self.delivery.send(
            client, AuthResultPacket(type="auth_result", ok=False, message=message)
        )
        await client.websocket.close()

    async def _revoke_user_connections(self, user_id: str, message: str) -> None:
        """Revoke every connection for one user, then notify and close each one."""

        connections = self._connections_for_user(user_id)
        for connection in connections:
            connection.revoked = True
            self.media_authorization.change(
                connection.id, None, connection.media_token_expires_at
            )
        results = await asyncio.gather(
            *(
                self._close_with_auth_failure(connection, message)
                for connection in connections
            ),
            return_exceptions=True,
        )
        for connection, result in zip(connections, results):
            if isinstance(result, Exception):
                LOGGER.warning(
                    "revoked connection close failed id=%s: %s", connection.id, result
                )

    async def _sync_permissions_for_user_ids(self, user_ids: list[str]) -> None:
        """Refresh and push permissions for authenticated clients matching user ids."""

        wanted = {str(user_id) for user_id in user_ids}
        if not wanted:
            return
        for active in list(self.authenticated_clients.values()):
            if not active.user_id or active.user_id not in wanted:
                continue
            await self._send_auth_permissions(active)

    def _flush_state_save(self) -> None:
        """Immediately flush pending item/structure state and clear debounce state."""

        if self._pending_state_save_handle is not None:
            self._pending_state_save_handle.cancel()
            self._pending_state_save_handle = None
        self._pending_state_save_started_at = None
        self.world_store.save()

    def _request_state_save(self) -> None:
        """Debounce/coalesce world-state persistence to reduce write churn."""

        loop = asyncio.get_running_loop()
        now = loop.time()
        if self._pending_state_save_started_at is None:
            self._pending_state_save_started_at = now
        elapsed_ms = int((now - self._pending_state_save_started_at) * 1000)
        if elapsed_ms >= self.state_save_max_delay_ms:
            self._flush_state_save()
            return
        if self._pending_state_save_handle is not None:
            self._pending_state_save_handle.cancel()
        remaining_ms = max(0, self.state_save_max_delay_ms - elapsed_ms)
        delay_ms = min(self.state_save_debounce_ms, remaining_ms)
        self._pending_state_save_handle = loop.call_later(
            delay_ms / 1000, self._flush_state_save
        )

    def _is_nickname_taken(
        self, nickname: str, exclude_client_id: str | None = None
    ) -> bool:
        """Check active and authenticated reservations using the canonical lookup key."""

        wanted = nickname_key(nickname)
        for other in {**self.clients, **self.authenticated_clients}.values():
            if other.revoked:
                continue
            if exclude_client_id is not None and other.id == exclude_client_id:
                continue
            if nickname_key(other.nickname) == wanted:
                return True
        return False

    @staticmethod
    def _peer_ip(client: ClientConnection) -> str | None:
        """Return the normalized socket peer before considering forwarding headers."""
        address = getattr(client.websocket, "remote_address", None)
        if isinstance(address, tuple) and address:
            address = address[0]
        return SignalingServer._normalized_ip(address)

    @staticmethod
    def _client_ip(client: ClientConnection) -> str:
        """Return the client address used for audit logs and authentication limits."""
        peer_ip = SignalingServer._peer_ip(client)
        if peer_ip is None:
            return "unknown"
        if not (client.trusted_proxy or ipaddress.ip_address(peer_ip).is_loopback):
            return peer_ip

        request = getattr(client.websocket, "request", None)
        headers = getattr(request, "headers", None)
        if headers is None:
            return peer_ip
        try:
            forwarded = str(headers.get("X-Forwarded-For", "")).strip()
        except MultipleValuesError:
            return peer_ip
        if not forwarded:
            return peer_ip
        # Only the nearest forwarded address was supplied by the trusted hop.
        # A malformed final address must not expose an earlier client-supplied value.
        return SignalingServer._normalized_ip(forwarded.rsplit(",", 1)[-1]) or peer_ip

    async def _identify_proxy(self, client: ClientConnection) -> None:
        """Trust a connection only when its peer matches the configured proxy host."""
        if not self.trusted_proxy_host:
            return
        peer_ip = self._peer_ip(client)
        if peer_ip is None or ipaddress.ip_address(peer_ip).is_loopback:
            return
        try:
            async with asyncio.timeout(3):
                addresses = await asyncio.get_running_loop().getaddrinfo(
                    self.trusted_proxy_host, None, type=socket.SOCK_STREAM
                )
        except OSError:
            LOGGER.warning(
                "Could not resolve trusted proxy host %s", self.trusted_proxy_host
            )
            return
        client.trusted_proxy = any(
            self._normalized_ip(info[4][0]) == peer_ip for info in addresses
        )

    @staticmethod
    def _normalized_ip(value: object) -> str | None:
        """Return normalized IP text or None when input is invalid."""

        if value is None:
            return None
        text = str(value).strip()
        if not text:
            return None
        if text.startswith("[") and text.endswith("]"):
            text = text[1:-1]
        try:
            address = ipaddress.ip_address(text)
            if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
                return str(address.ipv4_mapped)
            return str(address).split("%", 1)[0]
        except ValueError:
            return None

    @staticmethod
    def _prune_failure_window(bucket: deque[float], now_s: float) -> None:
        """Drop expired auth-failure timestamps outside the active limit window."""

        threshold = now_s - AUTH_RATE_LIMIT_WINDOW_S
        while bucket and bucket[0] < threshold:
            bucket.popleft()

    def _auth_identity_key(self, client: ClientConnection, packet: ClientPacket) -> str:
        """Build username/IP scoped key used for auth failure throttling."""

        if isinstance(packet, (AuthLoginPacket, AuthRegisterPacket)):
            username = normalize_username(packet.username)
        elif isinstance(packet, AuthResumePacket):
            username = "resume"
        elif isinstance(packet, AuthReconnectPacket):
            username = "reconnect"
        else:
            username = "unknown"
        return f"{self._client_ip(client)}::{username}"

    def _is_auth_rate_limited(
        self, client: ClientConnection, packet: ClientPacket
    ) -> bool:
        """Return True when recent auth failures exceed IP or identity thresholds."""

        now_s = time.monotonic()
        ip_key = self._client_ip(client)
        identity_key = self._auth_identity_key(client, packet)

        ip_bucket = self._auth_failures_by_ip.setdefault(ip_key, deque())
        identity_bucket = self._auth_failures_by_identity.setdefault(
            identity_key, deque()
        )
        self._prune_failure_window(ip_bucket, now_s)
        self._prune_failure_window(identity_bucket, now_s)

        return (
            len(ip_bucket) >= AUTH_RATE_LIMIT_PER_IP
            or len(identity_bucket) >= AUTH_RATE_LIMIT_PER_IDENTITY
        )

    def _record_auth_failure(
        self, client: ClientConnection, packet: ClientPacket
    ) -> None:
        """Record a failed auth attempt for IP and identity-scoped throttling."""

        now_s = time.monotonic()
        ip_key = self._client_ip(client)
        identity_key = self._auth_identity_key(client, packet)
        self._auth_failures_by_ip.setdefault(ip_key, deque()).append(now_s)
        self._auth_failures_by_identity.setdefault(identity_key, deque()).append(now_s)

    def _clear_auth_failures(
        self, client: ClientConnection, packet: ClientPacket
    ) -> None:
        """Clear identity-scoped auth failures after a successful authentication."""

        now_s = time.monotonic()
        identity_key = self._auth_identity_key(client, packet)
        bucket = self._auth_failures_by_identity.get(identity_key)
        if not bucket:
            return
        bucket.clear()
        self._prune_failure_window(bucket, now_s)

    async def _sleep_auth_failure_jitter(self) -> None:
        """Apply small randomized delay to reduce high-resolution auth timing probes."""

        await asyncio.sleep(
            SYSTEM_RANDOM.uniform(
                AUTH_FAILURE_JITTER_MIN_MS, AUTH_FAILURE_JITTER_MAX_MS
            )
        )

    async def _run_auth_hash_task(self, func, /, *args, **kwargs):
        """Run auth service call in a worker thread behind bounded hash concurrency."""

        async with self._auth_hash_semaphore:
            return await asyncio.to_thread(func, *args, **kwargs)

    def _is_in_bounds(self, x: int, y: int) -> bool:
        """Check whether a coordinate is inside server-authoritative world bounds."""

        return any(
            platform.startX <= x <= platform.endX
            and platform.startY <= y <= platform.endY
            for platform in self.platform_service.platforms.values()
        )

    def _floor_name(self, x: int, y: int, z: int) -> str:
        """Name the standing surface at an item's specific landing."""
        platform = self.platform_service.platform_at(x, y, z)
        return platform.name if platform else f"open air at z {z}"

    def _consume_movement_budget(
        self,
        client: ClientConnection,
        now_ms: int,
        requested_delta: int,
        interval_ms: int,
    ) -> bool:
        """Limit accepted steps to the surface cadence with a bounded burst budget."""
        deadline = client.next_movement_at_ms
        if client.last_movement_at_ms is not None:
            deadline = max(deadline, client.last_movement_at_ms + interval_ms)
        # Keep a small allowance for transport jitter while retaining the
        # accumulated deadline, so early packets cannot increase sustained speed.
        jitter_ms = min(20, interval_ms // 10)
        tolerance = (
            interval_ms * (self.movement_max_steps_per_tick - requested_delta)
            + jitter_ms
        )
        if now_ms + tolerance < deadline:
            return False
        client.next_movement_at_ms = (
            max(now_ms, deadline) + interval_ms * requested_delta
        )
        client.last_movement_at_ms = now_ms
        client.last_movement_interval_ms = interval_ms
        return True

    def _consume_rate_limit(
        self, client: ClientConnection, name: RateLimitName
    ) -> bool:
        """Count one action against a per-client fixed window; return whether it is allowed."""

        limit, window_ms = self.rate_limits[name]
        window_index = self.item_service.now_ms() // window_ms
        used_window, used = client.rate_limit_windows.get(name, (window_index, 0))
        if used_window != window_index:
            used = 0
        if used >= limit:
            return False
        client.rate_limit_windows[name] = (window_index, used + 1)
        return True

    def _new_walk_contact(
        self,
        client: ClientConnection,
        contact: tuple[str, int, int],
        *,
        interval_ms: int | None = None,
    ) -> bool:
        """Play contact once while a direction is held, or again after a pause."""
        now = self.item_service.now_ms()
        if interval_ms is None:
            interval_ms = (
                client.projected_movement_policy[0]
                if client.projected_movement_policy is not None
                else self._movement_policy(client).walkMs
            )
        contact_interval_ms = max(interval_ms, client.last_movement_interval_ms)
        changed = (
            client.blocked_walk_contact != contact
            or now - client.blocked_walk_at_ms > contact_interval_ms * 2
        )
        client.blocked_walk_contact = contact
        client.blocked_walk_at_ms = now
        return changed

    async def _apply_climb(
        self, client: ClientConnection, direction: Literal["up", "down"]
    ) -> None:
        """Step along the incline a Page key asks for, or say why there is none.

        A refusal is spoken once per square and reason while the key is held.
        A held key that just landed at the end of a flight stays quiet; a fresh
        press explains.
        """
        if self.item_runtime.is_teleporting(client) or client.elevator_id is not None:
            await self.delivery.send(client, client_position_packet(client))
            return
        policy = client.projected_movement_policy
        if policy is None:
            current = self._movement_policy(client)
            interval_ms = (
                current.climbUpMs if direction == "up" else current.climbDownMs
            )
        else:
            interval_ms = policy[1 if direction == "up" else 2]
        try:
            dx, dy = self.incline_service.climb_step(client, direction)
        except InclineError as exc:
            if self._new_walk_contact(
                client, (str(exc), client.x, client.y), interval_ms=interval_ms
            ):
                await self.delivery.send(client, ClimbRefusedPacket(message=str(exc)))
            return
        await self._apply_position(client, dx, dy, climbing=True)
        try:
            self.incline_service.climb_step(client, direction)
        except InclineError as exc:
            self._new_walk_contact(
                client, (str(exc), client.x, client.y), interval_ms=interval_ms
            )

    async def _apply_position(
        self,
        client: ClientConnection,
        dx: int,
        dy: int,
        *,
        travelator_id: str | None = None,
        climbing: bool = False,
    ) -> None:
        """Validate and publish walking, incline and automatic belt steps through one path."""
        if dx == 0 and dy == 0:
            return
        next_x, next_y = client.x + dx, client.y + dy
        travelator_step = travelator_id is not None
        if self.item_runtime.is_teleporting(client):
            await self.delivery.send(client, client_position_packet(client))
            return
        if client.elevator_id is not None:
            await self.delivery.send(
                client,
                client_position_packet(client),
            )
            return
        incline_step = (
            self.incline_service.plan_step(client, dx, dy)
            if climbing and not travelator_step
            else None
        )
        if incline_step is None:
            next_z = client.z
            wall_floors = [client.z]
            supported = self.incline_service.position(
                client
            ) is None and self.platform_service.valid_step(
                client.x, client.y, client.z, next_x, next_y
            )
        else:
            incline, origin_progress, target = (
                incline_step.incline,
                incline_step.origin,
                incline_step.target,
            )
            supported = target is not None
            next_z = incline.z_at(target) if target is not None else client.z
            wall_floors = (
                incline.edge_floors(origin_progress, target)
                if target is not None
                else []
            )
        if not supported:
            contact = ("platform-edge", dx, dy)
            if travelator_step:
                if client.blocked_travelator_contact != contact:
                    client.blocked_travelator_contact = contact
                    await self._broadcast_edge_contact(client)
                return
            if self._new_walk_contact(client, contact):
                await self._broadcast_edge_contact(client)
            PACKET_LOGGER.warning(
                "unsupported step ignored id=%s x=%d y=%d z=%d on_incline=%s",
                client.id,
                next_x,
                next_y,
                client.z,
                incline_step.incline.id if incline_step is not None else None,
            )
            await self.delivery.send(
                client,
                client_position_packet(client),
            )
            return
        now_ms = self.item_service.now_ms()
        requested_delta = max(abs(dx), abs(dy))
        platform = self.platform_service.platform_at(client.x, client.y, client.z)
        interval_ms = (
            incline_step.incline.travelTimeMs
            if incline_step is not None
            else platform.travelTimeMs
            if platform is not None
            else self.movement_tick_ms
        )
        movement_allowed = travelator_step or self._consume_movement_budget(
            client, now_ms, requested_delta, interval_ms
        )
        if not movement_allowed:
            PACKET_LOGGER.warning(
                "position rate limit ignored id=%s from=%d,%d to=%d,%d interval_ms=%d",
                client.id,
                client.x,
                client.y,
                next_x,
                next_y,
                interval_ms,
            )
            await self.delivery.send(
                client,
                client_position_packet(client),
            )
            return
        crossed_walls = [
            wall
            for floor in wall_floors
            for wall in self.structure_service.walls_crossed_for_move(
                x=client.x,
                y=client.y,
                z=floor,
                next_x=next_x,
                next_y=next_y,
            )
        ]
        blocking_wall = next(
            (
                wall
                for floor in wall_floors
                if (
                    wall := self.structure_service.blocking_wall_for_move(
                        x=client.x,
                        y=client.y,
                        z=floor,
                        next_x=next_x,
                        next_y=next_y,
                    )
                )
                is not None
            ),
            None,
        )
        if blocking_wall is not None:
            contact = (blocking_wall.id, dx, dy)
            if travelator_step and client.blocked_travelator_contact == contact:
                return
            client.blocked_travelator_contact = contact if travelator_step else None
            if self._new_walk_contact(client, contact):
                await self._play_wall_contact(blocking_wall, client)
            await self.delivery.send(client, client_position_packet(client))
            return
        client.blocked_travelator_contact = None
        client.blocked_walk_contact = None
        origin = (client.x, client.y, client.z)
        moved = (client.x, client.y) != (next_x, next_y)
        client.x = next_x
        client.y = next_y
        client.z = next_z
        landed = incline_step is not None and incline_step.target in (
            0,
            incline_step.incline.length,
        )
        client.incline_id = (
            incline_step.incline.id if incline_step is not None and not landed else None
        )
        client.landed_from_incline_id = (
            incline_step.incline.id if incline_step is not None and landed else None
        )
        client.last_position_update_ms = now_ms
        self._persist_client_position(client)
        boarded = self.travelator_runtime.observe(client, now_ms)
        position_packet = client_position_packet(client)
        position_packet.travelatorId = travelator_id
        if moved:
            position_packet.movement = "travelator" if travelator_step else "walk"
        movement_audio = landing_sounds(
            self, client, origin, walking=not travelator_step, boarded=boarded
        )
        await self.delivery.send(
            client,
            position_packet,
        )
        await self.delivery.broadcast(
            position_packet,
            exclude=client,
        )
        for sound in movement_audio:
            await self.delivery.broadcast(sound)
        for crossed_wall in crossed_walls:
            await self._play_wall_contact(crossed_wall, client)
        await self.item_runtime.sync_carried_items(client)
        return

    async def _broadcast_edge_contact(self, client: ClientConnection) -> None:
        """Play the shared contact sound for a step past a platform or incline edge."""
        await self.delivery.broadcast(
            WorldSoundPacket(
                type="world_sound",
                sound="/sounds/wall.ogg",
                x=client.x,
                y=client.y,
                z=client.z,
                acousticZoneId=client_acoustic_zone_id(client),
            )
        )

    async def _publish_travelator_position(self, client: ClientConnection) -> None:
        """Publish boarding changes even when a blocked rider has not moved."""
        audio = landing_sounds(
            self, client, (client.x, client.y, client.z), walking=False, boarded=True
        )
        await self.delivery.broadcast(client_position_packet(client))
        for sound in audio:
            await self.delivery.broadcast(sound)

    async def _publish_movement_audio(
        self,
        client: ClientConnection,
        origin: tuple[int, int, int],
        *,
        walking: bool = False,
        boarded: bool = False,
    ) -> None:
        """Deliver the same canonical landing and boarding recordings to every listener."""
        for packet in landing_sounds(
            self, client, origin, walking=walking, boarded=boarded
        ):
            await self.delivery.broadcast(packet)

    async def _advance_travelator(
        self, client: ClientConnection, belt: Travelator
    ) -> None:
        """Push one rider without consuming the independent manual walking budget."""
        dx, dy = belt.direction
        await self._apply_position(client, dx, dy, travelator_id=belt.id)

    @staticmethod
    def _turn_facing(
        facing_deg: FacingDeg, direction: Literal["left", "right"]
    ) -> FacingDeg:
        """Apply one canonical 45-degree relative turn with clockwise wraparound."""

        offset = 1 if direction == "right" else -1
        index = FACING_DEGREES.index(facing_deg)
        return FACING_DEGREES[(index + offset) % len(FACING_DEGREES)]

    async def start(self) -> None:
        """Start websocket serving and run until cancelled."""

        protocol = "wss" if self._ssl_context else "ws"
        LOGGER.info(
            "starting signaling server on %s://%s:%d", protocol, self.host, self.port
        )
        self.item_runtime.start()
        self.door_runtime.start()
        self.travelator_runtime.start()
        self.media_authorization.start()
        try:
            async with serve(
                self._handle_client,
                self.host,
                self.port,
                ssl=self._ssl_context,
                max_size=self.max_message_size,
                origins=[Origin(self.host_origin)] if self.host_origin else None,
                process_request=self._process_http_request,
            ):
                await asyncio.Future()
        finally:
            await self.media_authorization.stop()
            for retirement in list(self._session_retirement_tasks):
                retirement.cancel()
            await asyncio.gather(
                *self._session_retirement_tasks, return_exceptions=True
            )
            await self.travelator_runtime.stop()
            await self.door_runtime.stop()
            await self.item_runtime.shutdown()
            if self._pending_reboot_task is not None:
                self._pending_reboot_task.cancel()
                with suppress(asyncio.CancelledError):
                    await self._pending_reboot_task
                self._pending_reboot_task = None
            self._flush_state_save()
            self.auth_service.close()

    async def _handle_client(self, websocket: ServerConnection) -> None:
        """Handle one websocket client's connect/message/disconnect lifecycle."""

        client = ClientConnection(websocket=websocket, id=str(uuid.uuid4()))
        LOGGER.info("websocket opened id=%s", client.id)

        try:
            request = getattr(websocket, "request", None)
            request_path = str(getattr(request, "path", "")).split("?", 1)[0]
            if request_path != self.websocket_path:
                await websocket.close()
                return
            await self._identify_proxy(client)
            explicit_credentials = "credentials" in parse_qs(
                urlsplit(str(getattr(request, "path", ""))).query
            ).get("auth", [])
            cookie_token = (
                ""
                if explicit_credentials
                else self._session_token_from_websocket_cookie(websocket)
            )
            if cookie_token:
                await self._handle_auth_packet(
                    client,
                    AuthResumePacket(type="auth_resume", sessionToken=cookie_token),
                    cookie_handshake=True,
                )
            if not client.authenticated:
                await self._send_auth_required(client)
            async for raw_message in websocket:
                if isinstance(raw_message, bytes):
                    raw_message = raw_message.decode("utf-8", errors="replace")
                await self._handle_message(client, raw_message)
        except Exception:
            LOGGER.exception(
                "client message loop error id=%s ip=%s",
                client.id,
                self._client_ip(client),
            )
        finally:
            client.revoked = True
            async with self._world_gate.operation():
                await self._disconnect_client(client)

    async def _disconnect_client(self, client: ClientConnection) -> None:
        """Retire presence/runtime state exactly once while holding the world gate."""

        self.media_authorization.change(client.id, None, client.media_token_expires_at)
        self._door_action_snapshots.pop(client.id, None)
        if self.authenticated_clients.get(client.websocket) is client:
            self.authenticated_clients.pop(client.websocket, None)
        websocket = client.websocket
        client.authenticated = False
        client.permissions = set()
        if websocket in self.clients:
            disconnected = self.clients.pop(websocket)
            # Like an elevator rider, leave from the nearest endpoint so dropped
            # items and the saved position rest on a platform. Resolve it before
            # the first await: once off the roster, the incline may be deleted.
            landing = self.incline_service.nearest_endpoint(disconnected)
            if landing is not None:
                disconnected.x, disconnected.y, disconnected.z = landing
            disconnected.incline_id = None
            dropped: list[WorldItem] = []
            try:
                dropped = self.item_runtime.release_carried_items(disconnected)
            except Exception:
                LOGGER.exception(
                    "disconnect carried-item drop failed id=%s", disconnected.id
                )
            self.travelator_runtime.release_client(disconnected)
            # Each step is guarded so one failure cannot skip the rest or
            # stop other users from hearing that this user left.
            try:
                self.door_runtime.release_client(disconnected)
                await self.item_runtime.prepare_client_disconnect(disconnected)
            except Exception:
                LOGGER.exception(
                    "disconnect item release failed id=%s", disconnected.id
                )
            try:
                self._persist_client_position(disconnected, force=True)
            except Exception:
                LOGGER.exception(
                    "disconnect position save failed id=%s", disconnected.id
                )
            try:
                self._persist_client_last_seen(disconnected, force=True)
            except Exception:
                LOGGER.exception(
                    "disconnect last-seen save failed id=%s", disconnected.id
                )
            if disconnected.user_id:
                self._last_position_persist_ms_by_user.pop(disconnected.user_id, None)
                self._last_seen_persist_ms_by_user.pop(disconnected.user_id, None)
            try:
                await self.item_runtime.finish_client_disconnect(dropped)
            except Exception:
                LOGGER.exception(
                    "disconnect carried-item publish failed id=%s", disconnected.id
                )
            LOGGER.info(
                "client disconnected id=%s nickname=%s total=%d",
                disconnected.id,
                disconnected.nickname,
                len(self.clients),
            )
            await self.delivery.broadcast(
                UserLeftPacket(type="user_left", id=disconnected.id),
                exclude=disconnected,
            )
            await self.delivery.broadcast(
                BroadcastChatMessagePacket(
                    type="chat_message",
                    message=f"{disconnected.nickname} has logged out.",
                    system=True,
                ),
                exclude=disconnected,
            )

    async def _send_welcome(self, client: ClientConnection) -> None:
        """Send a complete world snapshot and optional voice credentials."""

        await self.door_runtime.expire()
        packet = self._welcome_packet(client)
        if not await self.delivery.try_send(client, packet):
            return
        await self._send_livekit_token(client)

    def _welcome_packet(self, client: ClientConnection) -> WelcomePacket:
        """Capture a detached world snapshot without waiting on any transport."""

        users = [
            RemoteUser(
                id=other.id,
                userId=other.user_id,
                nickname=other.nickname,
                x=other.x,
                y=other.y,
                z=other.z,
                facingDeg=other.facing_deg,
                acousticZoneId=client_acoustic_zone_id(other),
                ridingTravelatorId=other.riding_travelator_id,
            )
            for ws, other in self.clients.items()
            if ws is not client.websocket
        ]
        door_actions = self.door_runtime.available_actions(client)
        self._door_action_snapshots[client.id] = door_actions
        self._reset_projected_ownership(client)
        capabilities = [
            "chat_submit",
            "command_menu",
            "command_text_request",
            "move",
            "climb",
            "teleport_to",
            "travelator_motion",
            "travelator_authoring",
            "incline_authoring",
            "builder_action_ids",
            "piano_demo",
            "door_interact",
            "builder_authoring",
            "item_actions",
        ]
        if self.livekit_enabled:
            capabilities.append("livekit_voice")
        return WelcomePacket(
            type="welcome",
            doorActions=door_actions,
            id=client.id,
            player=RemoteUser(
                id=client.id,
                userId=client.user_id,
                nickname=client.nickname,
                x=client.x,
                y=client.y,
                z=client.z,
                facingDeg=client.facing_deg,
                acousticZoneId=client_acoustic_zone_id(client),
                ridingTravelatorId=client.riding_travelator_id,
            ),
            users=users,
            **public_world(self),
            worldConfig={
                "gridSize": self.grid_size,
                "textPolicy": TEXT_POLICY,
                "chatDeliveryPolicy": CHAT_DELIVERY_POLICY,
                "movementTickMs": self.movement_tick_ms,
                "movementPolicy": self._movement_policy(client).model_dump(
                    exclude={"type"}
                ),
                "hearingRadius": self.hearing_radius,
                "elevatorAcoustics": {
                    "soundTransmission": 0.25,
                    "occlusionLowpassHz": 800,
                },
                "movementMaxStepsPerTick": self.movement_max_steps_per_tick,
                "floors": [
                    platform.model_dump(include={"id", "name", "z"})
                    for platform in self.platform_service.platforms.values()
                ],
                "structurePresets": self.structure_service.preset_snapshot(),
                "ambianceTypes": self.ambiance_service.ambiance_type_snapshot(),
                "footstepSets": [
                    entry.model_dump() for entry in self.platform_service.footstep_sets
                ],
            },
            uiDefinitions=self._build_ui_definitions(client),
            serverInfo={
                "instanceId": self.instance_id,
                "capabilities": capabilities,
                "serverVersion": self.server_version,
                # Cached 0.1.x pages use this key to request their first refresh.
                "expectedClientRevision": self.server_version,
                "gridName": self.grid_name,
                "welcomeMessage": self.welcome_message,
                "motd": self.motd,
            },
            auth={
                "authenticated": client.authenticated,
                "userId": client.user_id,
                "username": client.username,
                "role": client.role if client.authenticated else None,
                "voiceSendAllowed": self._client_has_permission(client, "voice.send"),
                "policy": self._auth_policy(),
            },
        )

    async def _send_livekit_token(
        self, client: ClientConnection, *, request: bool = False
    ) -> None:
        """Send fresh voice credentials only to this authenticated browser."""

        if not client.authenticated or client.revoked:
            return
        if not self.livekit_enabled:
            if request and client.world_ready:
                await self.delivery.send(client, LiveKitUnavailablePacket())
            return
        token = self._generate_livekit_token(client)
        client.media_token_expires_at = time.monotonic() + TOKEN_TTL_SECONDS
        self._sync_media_permission(client)
        await self.delivery.send(
            client,
            LiveKitTokenPacket(type="livekit_token", token=token, url=self.livekit_url),
        )

    def _prepare_client_nickname(self, client: ClientConnection) -> None:
        """Reserve and persist canonical spelling before any identity packet is sent."""
        try:
            nickname = normalize_nickname(client.nickname)
        except ValueError:
            nickname = normalize_nickname(client.username or "User")
        base = nickname
        suffix = 1
        while self._is_nickname_taken(nickname, exclude_client_id=client.id):
            suffix += 1
            ending = f" ({suffix})"
            nickname = base[: NICKNAME_MAX_LENGTH - len(ending)] + ending
        if nickname != client.nickname and client.user_id:
            self.auth_service.set_last_nickname(client.user_id, nickname)
        client.nickname = nickname

    async def _send_authenticated_welcome(self, client: ClientConnection) -> None:
        """Prepare identity and send only version preflight before world admission."""

        self._prepare_client_nickname(client)
        saved_x = getattr(client, "saved_x", None)
        saved_y = getattr(client, "saved_y", None)
        saved_z = getattr(client, "saved_z", None)
        saved_facing_deg = getattr(client, "saved_facing_deg", None)
        if (
            isinstance(saved_x, int)
            and isinstance(saved_y, int)
            and isinstance(saved_z, int)
            and self.platform_service.contains(saved_x, saved_y, saved_z)
        ):
            client.x = saved_x
            client.y = saved_y
            client.z = saved_z
        else:
            client.x, client.y, client.z = self.platform_service.spawn()
        client.facing_deg = (
            saved_facing_deg
            if isinstance(saved_facing_deg, int) and saved_facing_deg in FACING_DEGREES
            else 0
        )
        now_ms = self.item_service.now_ms()
        self._refresh_client_permissions(client)
        client.last_position_update_ms = now_ms
        client.next_movement_at_ms = 0
        client.last_movement_at_ms = None
        client.last_movement_interval_ms = 0
        client.world_ready = False
        await self.delivery.send(
            client,
            WelcomePacket(
                type="welcome",
                preflight=True,
                id=client.id,
                player=RemoteUser(
                    id=client.id,
                    userId=client.user_id,
                    nickname=client.nickname,
                    x=client.x,
                    y=client.y,
                    z=client.z,
                    facingDeg=client.facing_deg,
                    acousticZoneId=client_acoustic_zone_id(client),
                ),
                users=[],
                serverInfo={
                    "instanceId": self.instance_id,
                    "serverVersion": self.server_version,
                    "expectedClientRevision": self.server_version,
                },
            ),
        )

    def _activate_authenticated_client(
        self, client: ClientConnection
    ) -> WelcomePacket | None:
        """Capture admission and enroll a pending recipient under the exclusive gate."""

        if client.revoked:
            return None
        if (
            client.websocket in self.clients
            or client.websocket in self.delivery.pending_admissions
        ):
            return None
        # Reserve this recipient's first write before enabling broadcasts.
        self._refresh_client_permissions(client)
        if not self.platform_service.contains(client.x, client.y, client.z):
            client.x, client.y, client.z = self.platform_service.spawn()
            self._persist_client_position(client, force=True)
        snapshot = self._welcome_packet(client)
        client.admission_barrier = asyncio.Event()
        self.delivery.pending_admissions[client.websocket] = client
        return snapshot

    async def _publish_authenticated_client(self, client: ClientConnection) -> None:
        """Announce admitted presence and voice credentials outside the admission gate."""

        if client.revoked:
            return
        # Pending recipients receive map changes but do not participate in
        # occupant relocation until their first snapshot is delivered.
        if not self.platform_service.contains(client.x, client.y, client.z):
            client.x, client.y, client.z = self.platform_service.spawn()
            self._persist_client_position(client, force=True)
            await self.delivery.send(client, client_position_packet(client))
        self._persist_client_last_seen(client, force=True)
        LOGGER.info(
            "client authenticated id=%s user_id=%s username=%s total=%d",
            client.id,
            client.user_id,
            client.username,
            len(self.clients),
        )
        await self.delivery.broadcast(
            client_position_packet(client),
            exclude=client,
        )

        await self._send_livekit_token(client)
        await self.delivery.broadcast(
            BroadcastNicknamePacket(
                type="update_nickname", id=client.id, nickname=client.nickname
            ),
            exclude=client,
        )
        await self.delivery.broadcast(
            BroadcastChatMessagePacket(
                type="chat_message",
                message=f"{client.nickname} has logged in.",
                system=True,
            ),
            exclude=client,
        )

    def _grid_branding(self) -> GridBrandingPacket:
        return GridBrandingPacket(
            gridName=self.grid_name, welcomeMessage=self.welcome_message
        )

    async def _publish_grid_branding(self) -> None:
        """Update the title of active sessions after a saved branding edit."""
        await self.delivery.broadcast(self._grid_branding())

    async def _send_auth_required(self, client: ClientConnection) -> None:
        """Keep unauthenticated transports open for an intentional credential login."""

        await self.delivery.send(
            client,
            AuthRequiredPacket(
                type="auth_required",
                message="Authentication required.",
                authPolicy=self._auth_policy(),
                gridName=self.grid_name,
                welcomeMessage=self.welcome_message,
                serverVersion=self.server_version or None,
                # Cached 0.1.x pages use this key to request their first refresh.
                expectedClientRevision=self.server_version or None,
            ),
        )

    @staticmethod
    def _socket_open(client: ClientConnection) -> bool:
        """Reject completed hash work after the requesting transport has closed."""

        return getattr(
            client.websocket, "state", State.OPEN
        ) == State.OPEN and not getattr(client.websocket, "closed", False)

    async def _close_replaced_session(self, client: ClientConnection) -> None:
        """Notify an already-retired connection, then close without blocking its winner."""

        try:
            await self.delivery.send(client, SessionReplacedPacket())
        finally:
            await client.websocket.close()

    def _schedule_session_close(self, client: ClientConnection) -> None:
        """Track terminal shutdown separately from canonical world cleanup."""

        task = asyncio.create_task(self._close_replaced_session(client))
        self._session_retirement_tasks.add(task)

        def finished(done: asyncio.Task[None]) -> None:
            self._session_retirement_tasks.discard(done)
            if not done.cancelled() and done.exception() is not None:
                LOGGER.warning(
                    "replaced session close failed id=%s: %s",
                    client.id,
                    done.exception(),
                )

        task.add_done_callback(finished)

    async def _admit_authentication(
        self,
        client: ClientConnection,
        session: AuthSession | None,
        proof: VerifiedLogin | None,
        resume_token: str | None = None,
        reconnect_token: str | None = None,
    ) -> AuthSession:
        """Serialize session claims with world operations and fully retire old presence."""

        async with self._world_gate.operation(exclusive=True):
            if client.revoked or not self._socket_open(client):
                raise AuthError("Connection closed before authentication completed.")
            if proof is not None:
                session = self.auth_service.create_login_session(proof)
            elif reconnect_token:
                session = self.auth_service.claim_reconnect(reconnect_token)
            elif session is not None:
                session = replace(
                    self.auth_service.resume(session.token),
                    reconnect_token=session.reconnect_token,
                )
            elif resume_token:
                session = self.auth_service.resume(resume_token)
            else:
                raise AuthError("Missing authentication result.")
            previous = [
                old
                for old in self._connections_for_user(session.user.id)
                if old is not client
            ]
            if (
                proof is None
                and not reconnect_token
                and any(not old.revoked and self._socket_open(old) for old in previous)
            ):
                raise AuthError(
                    "This account is already signed in. Use password login to replace it.",
                    clear_resume_hint=True,
                )
            # No await between durable token replacement and refusing old requests.
            for old in previous:
                old.revoked = True
                old.permissions = set()
                if proof is not None or reconnect_token:
                    old.session_replaced = True
            for old in previous:
                await self._disconnect_client(old)
                if proof is not None or reconnect_token:
                    self._schedule_session_close(old)
            # Cleanup can restore an elevator landing and drop carried items. Load
            # the final canonical position only after that state has been persisted.
            if previous:
                user = self.auth_service.get_user_by_id(session.user.id)
                if user is None or user.status != "active":
                    raise AuthError("Account is disabled.")
                session = AuthSession(
                    session.session_id,
                    session.token,
                    user,
                    session.reconnect_token,
                )
            if client.revoked or not self._socket_open(client):
                if proof is not None or reconnect_token:
                    if reconnect_token:
                        self.auth_service.revoke_session_and_reconnect(session.token)
                    else:
                        self.auth_service.revoke(session.token)
                raise AuthError("Connection closed before authentication completed.")
            client.authenticated = True
            self.authenticated_clients[client.websocket] = client
            client.user_id = session.user.id
            client.username = session.user.username
            client.role = session.user.role
            client.permissions = set(session.user.permissions)
            client.session_token = session.token
            client.nickname = session.user.last_nickname or client.nickname
            self._prepare_client_nickname(client)
            client.saved_x = session.user.last_x
            client.saved_y = session.user.last_y
            client.saved_z = session.user.last_z
            client.saved_facing_deg = session.user.last_facing_deg
            return session

    async def _handle_auth_packet(
        self,
        client: ClientConnection,
        packet: ClientPacket,
        *,
        cookie_handshake: bool = False,
    ) -> bool:
        """Handle pre-auth packets; returns True when packet was an auth command."""

        if client.authenticated and isinstance(
            packet,
            (
                AuthLoginPacket,
                AuthRegisterPacket,
                AuthResumePacket,
                AuthReconnectPacket,
            ),
        ):
            await self.delivery.send(
                client,
                AuthResultPacket(
                    type="auth_result",
                    ok=False,
                    message="Already authenticated.",
                    authPolicy=self._auth_policy(),
                ),
            )
            return True

        if isinstance(
            packet,
            (
                AuthLoginPacket,
                AuthRegisterPacket,
                AuthResumePacket,
                AuthReconnectPacket,
            ),
        ) and self._is_auth_rate_limited(client, packet):
            LOGGER.warning(
                "auth rate limited id=%s ip=%s packet=%s",
                client.id,
                self._client_ip(client),
                packet.type,
            )
            await self._sleep_auth_failure_jitter()
            await self.delivery.send(
                client,
                AuthResultPacket(
                    type="auth_result",
                    ok=False,
                    message="Too many authentication attempts. Try again shortly.",
                    authPolicy=self._auth_policy(),
                ),
            )
            return True

        try:
            session: AuthSession | None = None
            proof: VerifiedLogin | None = None
            resume_token: str | None = None
            reconnect_token: str | None = None
            if isinstance(packet, AuthRegisterPacket):
                session = await self._run_auth_hash_task(
                    self.auth_service.register,
                    packet.username,
                    packet.password,
                    email=packet.email,
                )
            elif isinstance(packet, AuthLoginPacket):
                proof = await self._run_auth_hash_task(
                    self.auth_service.verify_login, packet.username, packet.password
                )
            elif isinstance(packet, AuthResumePacket):
                resume_token = packet.sessionToken
            elif isinstance(packet, AuthReconnectPacket):
                reconnect_token = packet.reconnectToken
            elif isinstance(packet, AuthLogoutPacket):
                self.media_authorization.change(
                    client.id, None, client.media_token_expires_at
                )
                if client.session_token:
                    self.auth_service.revoke_session_and_reconnect(client.session_token)
                    client.session_token = None
                client.permissions = set()
                LOGGER.info(
                    "auth logout id=%s ip=%s username=%s",
                    client.id,
                    self._client_ip(client),
                    client.username,
                )
                await self.delivery.send(
                    client,
                    AuthResultPacket(
                        type="auth_result",
                        ok=True,
                        message="Logged out.",
                        authPolicy=self._auth_policy(),
                    ),
                )
                await client.websocket.close()
                return True
            else:
                return False
            # Once issuance starts, finish canonical cleanup even if this websocket
            # disappears. Cancelled Argon verification never reaches this operation.
            admission = asyncio.create_task(
                self._admit_authentication(
                    client, session, proof, resume_token, reconnect_token
                )
            )
            interrupted = False
            while not admission.done():
                try:
                    await asyncio.shield(admission)
                except asyncio.CancelledError:
                    interrupted = True
            session = admission.result()
            if interrupted:
                raise asyncio.CancelledError
            LOGGER.info(
                "auth %s success id=%s ip=%s username=%s user_id=%s",
                packet.type.removeprefix("auth_"),
                client.id,
                self._client_ip(client),
                session.user.username,
                session.user.id,
            )
        except AuthError as exc:
            if isinstance(
                packet,
                (
                    AuthLoginPacket,
                    AuthRegisterPacket,
                    AuthResumePacket,
                    AuthReconnectPacket,
                ),
            ):
                self._record_auth_failure(client, packet)
                await self._sleep_auth_failure_jitter()
            response_message = str(exc)
            if isinstance(packet, AuthLoginPacket):
                response_message = AUTH_LOGIN_FAILURE_MESSAGE
            elif isinstance(packet, AuthResumePacket):
                response_message = (
                    AUTH_RESUME_FAILURE_MESSAGE
                    if exc.clear_resume_hint
                    else "We couldn't restore your session. Please try connecting again."
                )
            elif isinstance(packet, AuthReconnectPacket) and exc.clear_resume_hint:
                response_message = "That reconnect token is invalid or expired."
            LOGGER.warning(
                "auth failure id=%s ip=%s packet=%s reason=%s",
                client.id,
                self._client_ip(client),
                packet.type,
                str(exc),
            )
            await self.delivery.send(
                client,
                AuthResultPacket(
                    type="auth_result",
                    ok=False,
                    message=response_message,
                    clearResumeHint=(
                        isinstance(packet, (AuthResumePacket, AuthReconnectPacket))
                        and exc.clear_resume_hint
                    ),
                    authPolicy=self._auth_policy(),
                ),
            )
            if isinstance(packet, AuthResumePacket) and not cookie_handshake:
                await self._send_auth_required(client)
            return True
        except Exception:
            if isinstance(
                packet,
                (
                    AuthLoginPacket,
                    AuthRegisterPacket,
                    AuthResumePacket,
                    AuthReconnectPacket,
                ),
            ):
                self._record_auth_failure(client, packet)
                await self._sleep_auth_failure_jitter()
            LOGGER.exception(
                "auth unexpected error id=%s ip=%s packet=%s",
                client.id,
                self._client_ip(client),
                packet.type,
            )
            await self.delivery.send(
                client,
                AuthResultPacket(
                    type="auth_result",
                    ok=False,
                    message="Authentication failed due to a server error. Please try again.",
                    authPolicy=self._auth_policy(),
                ),
            )
            if isinstance(packet, AuthResumePacket) and not cookie_handshake:
                await self._send_auth_required(client)
            return True

        if isinstance(
            packet,
            (
                AuthLoginPacket,
                AuthRegisterPacket,
                AuthResumePacket,
                AuthReconnectPacket,
            ),
        ):
            self._clear_auth_failures(client, packet)

        if client.revoked:
            return True
        await self.delivery.send(
            client,
            AuthResultPacket(
                type="auth_result",
                ok=True,
                message="Authenticated.",
                sessionToken=session.token,
                reconnectToken=session.reconnect_token,
                username=session.user.username,
                role=session.user.role,
                voiceSendAllowed=self._client_has_permission(client, "voice.send"),
                adminMenuActions=self._build_admin_menu_actions_for_client(client),
                nickname=client.nickname,
                authPolicy=self._auth_policy(),
            ),
        )
        async with self._world_gate.operation():
            if not client.revoked:
                await self._send_authenticated_welcome(client)
        return True

    def _build_ui_definitions(self, client: ClientConnection | None = None) -> dict:
        """Build server-owned UI definitions for item/menu rendering."""

        item_types: list[dict] = []
        for item_type in ITEM_TYPE_SEQUENCE:
            editable = list(ITEM_TYPE_EDITABLE_PROPERTIES.get(item_type, ("title",)))
            item_types.append(
                {
                    "type": item_type,
                    "label": ITEM_TYPE_LABELS.get(item_type, item_type),
                    "tooltip": ITEM_TYPE_TOOLTIPS.get(item_type),
                    "capabilities": list(get_item_definition(item_type).capabilities),
                    "editableProperties": editable,
                    "propertyMetadata": ITEM_TYPE_PROPERTY_METADATA.get(item_type, {}),
                    "interactionMetadata": get_item_interaction_metadata(item_type),
                    "globalProperties": get_item_global_properties(item_type),
                }
            )
        return {
            "builderCatalog": {
                **builder_catalog(
                    self.platform_service.footstep_sets,
                    wall_presets=self.structure_service.preset_snapshot(),
                    ambiance_types=self.ambiance_service.ambiance_type_snapshot(),
                ),
                "root": builder_menu(
                    (client.permissions or set()) if client else set()
                ),
            },
            "itemTypeOrder": list(ITEM_TYPE_SEQUENCE),
            "itemTypes": item_types,
            "facingLabels": FACING_LABELS,
            "commandMetadata": {"mainModeActions": command_palette.COMMANDS},
            "commandAccess": command_palette.command_access(self, client)
            if client
            else {},
            "userActions": user_actions(
                client is not None and self._client_has_permission(client, "chat.send")
            ),
            "checkpointUi": checkpoint_ui(
                (client.permissions or set()) if client else set()
            ),
            "itemManagement": {"actions": list(ITEM_MANAGEMENT_ACTION_DEFINITIONS)},
            "adminMenu": {"actions": self._build_admin_menu_actions_for_client(client)},
        }

    async def _send_admin_action_result(
        self,
        client: ClientConnection,
        *,
        ok: bool,
        action: AdminActionName,
        message: str,
        permission_value: RolePermissionValue | None = None,
        request_id: str | None = None,
    ) -> None:
        """Send one structured admin action result packet to caller."""

        await self.delivery.send(
            client,
            AdminActionResultPacket(
                type="admin_action_result",
                ok=ok,
                action=action,
                message=message,
                permissionValue=permission_value,
                requestId=request_id,
            ),
        )

    async def _handle_structure_packet(
        self, client: ClientConnection, packet: ClientPacket
    ) -> bool:
        """Handle permission-gated live World Builder mutations."""

        if not isinstance(
            packet,
            (
                StructureAddWallPacket,
                StructureResizeWallPacket,
                StructureSlideWallPacket,
                StructureRotateWallPacket,
                StructureUpdateWallPacket,
                StructureDeletePacket,
            ),
        ):
            return False
        action: Literal["add", "resize", "slide", "rotate", "update", "delete"] = (
            "add"
            if isinstance(packet, StructureAddWallPacket)
            else "resize"
            if isinstance(packet, StructureResizeWallPacket)
            else "slide"
            if isinstance(packet, StructureSlideWallPacket)
            else "rotate"
            if isinstance(packet, StructureRotateWallPacket)
            else "update"
            if isinstance(packet, StructureUpdateWallPacket)
            else "delete"
        )
        if not self._client_has_permission(client, "world.structure.edit"):
            await self.delivery.send(
                client,
                StructureActionResultPacket(
                    requestId=packet.requestId,
                    type="structure_action_result",
                    ok=False,
                    action=action,
                    message="Not authorized to edit world structures.",
                ),
            )
            return True
        try:
            if isinstance(packet, StructureAddWallPacket):
                wall = self.structure_service.add_wall(
                    client, preset_id=packet.preset, direction=packet.direction
                )
                result_message = f"Added {wall.title}."
            elif isinstance(
                packet,
                (
                    StructureResizeWallPacket,
                    StructureSlideWallPacket,
                    StructureRotateWallPacket,
                    StructureUpdateWallPacket,
                ),
            ):
                raise StructureError("Use the current wall property editor.")
            else:
                current = self.structure_service.structures.get(packet.structureId)
                if current is None:
                    raise StructureError("Wall not found.")
                if packet.expectedRevision != builder_authoring.revision(current):
                    raise StructureError(
                        "This object changed. Review its current values and try again."
                    )
                wall = self.structure_service.remove(packet.structureId)
                self._request_state_save()
                await self.delivery.broadcast(
                    StructureRemovePacket(type="structure_remove", structureId=wall.id)
                )
                await self.delivery.send(
                    client,
                    StructureActionResultPacket(
                        requestId=packet.requestId,
                        type="structure_action_result",
                        ok=True,
                        action=action,
                        message=f"Deleted {wall.title}.",
                        structureId=wall.id,
                    ),
                )
                return True
        except StructureError as exc:
            await self.delivery.send(
                client,
                StructureActionResultPacket(
                    requestId=packet.requestId,
                    type="structure_action_result",
                    ok=False,
                    action=action,
                    message=str(exc),
                ),
            )
            return True

        self._request_state_save()
        await self.delivery.broadcast(
            StructureUpsertPacket(
                type="structure_upsert",
                structure=builder_list.public_wall(self.structure_service, wall),
            )
        )
        await self.delivery.send(
            client,
            StructureActionResultPacket(
                requestId=packet.requestId,
                type="structure_action_result",
                ok=True,
                action=action,
                message=result_message,
                structureId=wall.id,
            ),
        )
        return True

    async def _handle_ambiance_packet(
        self, client: ClientConnection, packet: ClientPacket
    ) -> bool:
        """Handle permission-gated live ambiance region mutations."""

        if not isinstance(
            packet,
            (
                AmbianceAddPacket,
                AmbianceUpdatePacket,
                AmbianceResizePacket,
                AmbianceSlidePacket,
                AmbianceDeletePacket,
            ),
        ):
            return False
        action: AmbianceActionName = (
            "add"
            if isinstance(packet, AmbianceAddPacket)
            else "update"
            if isinstance(packet, AmbianceUpdatePacket)
            else "resize"
            if isinstance(packet, AmbianceResizePacket)
            else "slide"
            if isinstance(packet, AmbianceSlidePacket)
            else "delete"
        )
        if not self._client_has_permission(client, "world.structure.edit"):
            await self.delivery.send(
                client,
                AmbianceActionResultPacket(
                    requestId=packet.requestId,
                    type="ambiance_action_result",
                    ok=False,
                    action=action,
                    message="Not authorized to edit world ambiances.",
                ),
            )
            return True

        try:
            if isinstance(packet, AmbianceAddPacket):
                ambiance = self.ambiance_service.add_ambiance(client)
                result_message = f"Added {ambiance.name}."
            elif isinstance(
                packet,
                (AmbianceUpdatePacket, AmbianceResizePacket, AmbianceSlidePacket),
            ):
                raise AmbianceError("Use the current ambiance property editor.")
            else:
                current = self.ambiance_service.ambiances.get(packet.ambianceId)
                if current is None:
                    raise AmbianceError("Ambiance not found.")
                if packet.expectedRevision != builder_authoring.revision(current):
                    raise AmbianceError(
                        "This object changed. Review its current values and try again."
                    )
                removed = self.ambiance_service.remove(packet.ambianceId)
                self._request_state_save()
                await self.delivery.broadcast(
                    AmbianceRemovePacket(type="ambiance_remove", ambianceId=removed.id)
                )
                await self.delivery.send(
                    client,
                    AmbianceActionResultPacket(
                        requestId=packet.requestId,
                        type="ambiance_action_result",
                        ok=True,
                        action=action,
                        message=f"Deleted {removed.name}.",
                        ambianceId=removed.id,
                    ),
                )
                return True
        except AmbianceError as exc:
            await self.delivery.send(
                client,
                AmbianceActionResultPacket(
                    requestId=packet.requestId,
                    type="ambiance_action_result",
                    ok=False,
                    action=action,
                    message=str(exc),
                ),
            )
            return True

        self._request_state_save()
        await self.delivery.broadcast(
            AmbianceUpsertPacket(
                type="ambiance_upsert",
                ambiance=builder_list.with_sort_key(ambiance),
            )
        )
        await self.delivery.send(
            client,
            AmbianceActionResultPacket(
                requestId=packet.requestId,
                type="ambiance_action_result",
                ok=True,
                action=action,
                message=result_message,
                ambianceId=ambiance.id,
            ),
        )
        return True

    def _validate_platform_world(
        self, geometry: PlatformService, *, relocate_players: bool
    ) -> None:
        """Reject geometry changes that remove required standing or authored support."""
        if not relocate_players and not geometry.contains(
            *self.platform_service.spawn()
        ):
            raise PlatformError("The world's spawn needs platform support.")
        for client in self.clients.values():
            if (
                not relocate_players
                and client.elevator_id is None
                and self.incline_service.position(client) is None
                and not geometry.contains(client.x, client.y, client.z)
            ):
                raise PlatformError(
                    f"{client.nickname} is standing on the affected platform."
                )
        for item in self.items.values():
            if item.type == "elevator":
                validate_shaft_support(item, geometry)
                continue
            end_x = getattr(item, "endX", None)
            end_y = getattr(item, "endY", None)
            width = (item.x if end_x is None else end_x) - item.x + 1
            depth = (item.y if end_y is None else end_y) - item.y + 1
            if item.carrierId:
                rest_x, rest_y, rest_z = self.item_service.resting_positions.get(
                    item.id, (item.x, item.y, item.z)
                )
                if not geometry.covers_rectangle(
                    rest_x, rest_y, rest_x + width - 1, rest_y + depth - 1, rest_z
                ):
                    raise PlatformError(
                        f"{item.title}'s saved resting location needs platform support."
                    )
                continue
            if not geometry.covers_rectangle(
                item.x, item.y, item.x + width - 1, item.y + depth - 1, item.z
            ):
                raise PlatformError(f"{item.title} needs platform support.")
            if item.type == "teleporter":
                destination = parse_destination(
                    item.params.get("destination", "0, 0, 0")
                )
                if not geometry.contains(*destination):
                    raise PlatformError(f"{item.title}'s destination needs a platform.")
        staged = StructureService(
            state_file=None,
            grid_size=self.grid_size,
            presets=self.structure_service.presets,
            geometry=geometry,
        )
        staged.restore_state(self.structure_service.dump_state())
        for belt in self.travelator_service.travelators.values():
            if not geometry.covers_rectangle(
                min(belt.startX, belt.endX),
                min(belt.startY, belt.endY),
                max(belt.startX, belt.endX),
                max(belt.startY, belt.endY),
                belt.floorZ,
            ):
                raise PlatformError(f"{belt.name} needs platform support.")
        for incline in self.incline_service.inclines.values():
            if not InclineService.supported(incline, geometry):
                raise PlatformError(f"{incline.name} needs platform support.")
        for region in self.region_service.regions.values():
            if region.floorZ not in geometry.elevations:
                raise PlatformError(
                    f"{region.name} needs an elevation with a platform."
                )
        for ambiance in self.ambiance_service.ambiances.values():
            if ambiance.floorZ not in geometry.elevations:
                raise PlatformError(
                    f"{ambiance.name} needs an elevation with a platform."
                )
        if self.item_runtime.teleport.active_client_ids:
            raise PlatformError(
                "Wait for active teleports to finish before editing platforms."
            )

    async def _handle_platform_packet(
        self, client: ClientConnection, packet: ClientPacket
    ) -> bool:
        """Apply permission-gated geometry changes after complete support validation."""
        if not isinstance(
            packet,
            (
                PlatformNewPacket,
                PlatformAddPacket,
                PlatformUpdatePacket,
                PlatformDeletePacket,
            ),
        ):
            return False
        if not self._client_has_permission(client, "world.platform.edit"):
            await self.delivery.send(
                client,
                PlatformActionResultPacket(
                    type="platform_action_result",
                    requestId=packet.requestId,
                    ok=False,
                    message="Not authorized to edit platforms.",
                ),
            )
            return True
        if isinstance(packet, PlatformNewPacket):
            draft, fields = rectangle_editor.new_platform_draft(
                self, client.x, client.y, client.z
            )
            await self.delivery.send(
                client,
                PlatformActionResultPacket(
                    type="platform_action_result",
                    requestId=packet.requestId,
                    ok=True,
                    message="",
                    draft=draft,
                    fields=fields,
                ),
            )
            return True
        budget: RateLimitName = (
            "item_updates"
            if isinstance(packet, PlatformUpdatePacket)
            else "item_changes"
        )
        if not self._consume_rate_limit(client, budget):
            await self.delivery.send(
                client,
                PlatformActionResultPacket(
                    type="platform_action_result",
                    requestId=packet.requestId,
                    ok=False,
                    message="You are changing platforms too quickly. Please wait a moment.",
                ),
            )
            return True
        try:
            values = packet.model_dump(
                exclude_none=True,
                exclude={
                    "type",
                    "platformId",
                    "requestId",
                    "field",
                    "value",
                    "operation",
                    "expectedRevision",
                },
            )
            platform_id = getattr(packet, "platformId", None)
            removed = isinstance(packet, PlatformDeletePacket)
            previous = self.platform_service.platforms.get(platform_id or "")
            if isinstance(packet, PlatformUpdatePacket):
                if packet.field is None:
                    raise ValueError("Use the current platform property editor.")
                if previous is None:
                    raise ValueError("Platform not found.")
                values = rectangle_editor.set_field(
                    self,
                    previous,
                    packet.field,
                    packet.value,
                    packet.expectedRevision,
                    packet.operation,
                )
            elif isinstance(packet, PlatformDeletePacket):
                if previous is None:
                    raise ValueError("Platform not found.")
                rectangle_editor.check_revision(previous, packet.expectedRevision)
            relocate_players = previous is not None and (
                removed or values.get("z", previous.z) == previous.z
            )
            platform = self.platform_service.mutate(
                platform_id,
                values,
                delete=removed,
                validate_world=lambda geometry: self._validate_platform_world(
                    geometry, relocate_players=relocate_players
                ),
            )
            relocated = []
            removed_support = previous is not None and (
                removed
                or platform.z != previous.z
                or platform.startX > previous.startX
                or platform.startY > previous.startY
                or platform.endX < previous.endX
                or platform.endY < previous.endY
            )
            retained_players = [
                occupant
                for occupant in self.clients.values()
                if removed_support
                and previous is not None
                and self.incline_service.position(occupant) is None
                and previous.contains(occupant.x, occupant.y, occupant.z)
                and self.platform_service.contains(occupant.x, occupant.y, occupant.z)
            ]
            if previous is not None and relocate_players:
                destination = self.platform_service.spawn()
                for occupant in self.clients.values():
                    if (
                        occupant.elevator_id is None
                        and self.incline_service.position(occupant) is None
                        and previous.contains(occupant.x, occupant.y, occupant.z)
                        and (
                            removed
                            or not platform.contains(occupant.x, occupant.y, occupant.z)
                        )
                    ):
                        occupant.x, occupant.y, occupant.z = destination
                        self._persist_client_position(occupant, force=True)
                        relocated.append(occupant)
            self._request_state_save()
            broadcast = (
                PlatformRemovePacket(type="platform_remove", platformId=platform.id)
                if removed
                else PlatformUpsertPacket(
                    type="platform_upsert",
                    platform=rectangle_editor.public_entity(self, platform),
                )
            )
            await self.delivery.broadcast(broadcast)
            # A client may cancel list travel after this geometry change even
            # when its authoritative standing cell still exists.
            for occupant in retained_players:
                await self.delivery.send(occupant, client_position_packet(occupant))
            for occupant in relocated:
                await self.delivery.broadcast(client_position_packet(occupant))
                await self.item_runtime.sync_carried_items(occupant)
            message = (
                f"Deleted {platform.name}."
                if removed
                else f"Added {platform.name}."
                if platform_id is None
                else rectangle_editor.accepted_field_value(
                    self, platform, packet.field, values.get(packet.field)
                )
                if isinstance(packet, PlatformUpdatePacket) and packet.field is not None
                else ""
            )
            await self.delivery.send(
                client,
                PlatformActionResultPacket(
                    type="platform_action_result",
                    requestId=packet.requestId,
                    ok=True,
                    message=message,
                    platformId=platform.id,
                ),
            )
        except (ValueError, TypeError) as exc:
            current = self.platform_service.platforms.get(
                getattr(packet, "platformId", "")
            )
            if current is not None:
                await self.delivery.send(
                    client,
                    PlatformUpsertPacket(
                        type="platform_upsert",
                        platform=rectangle_editor.public_entity(self, current),
                    ),
                )
            await self.delivery.send(
                client,
                PlatformActionResultPacket(
                    type="platform_action_result",
                    requestId=packet.requestId,
                    ok=False,
                    message=str(exc),
                    platformId=getattr(packet, "platformId", None),
                ),
            )
        return True

    def _guard_ridden_incline(self, current: Incline, edited: Incline | None) -> None:
        """Allow presentation and timing edits while preserving occupied geometry."""
        if edited is not None and {
            **entity_authoring.draft_values(edited),
            "name": current.name,
            "travelTimeMs": current.travelTimeMs,
        } == entity_authoring.draft_values(current):
            return
        riders = self.incline_service.riders(current.id, self.clients.values())
        if riders:
            raise InclineError(f"{riders[0].nickname} is on {current.name}.")

    async def _handle_travelator_packet(
        self, client: ClientConnection, packet: ClientPacket
    ) -> bool:
        """Apply authorized belt edits through the shared world save schedule."""
        if isinstance(packet, TravelatorDeletePacket):
            await entity_authoring.delete(
                self,
                client,
                self.travelator_authoring_kind,
                entity_id=packet.travelatorId,
                expected_revision=packet.expectedRevision,
                request_id=packet.requestId,
            )
            return True
        if not isinstance(packet, (TravelatorAddPacket, TravelatorUpdatePacket)):
            return False
        action: Literal["add", "update"] = (
            "add" if isinstance(packet, TravelatorAddPacket) else "update"
        )
        belt_id = getattr(packet, "travelatorId", None)
        try:
            if not self._client_has_permission(client, "world.structure.edit"):
                raise TravelatorError("Not authorized to edit world travelators.")
            budget: RateLimitName = (
                "item_updates"
                if isinstance(packet, TravelatorUpdatePacket)
                else "item_changes"
            )
            if not self._consume_rate_limit(client, budget):
                raise TravelatorError(
                    "You are changing travelators too quickly. Please wait a moment."
                )
            if isinstance(packet, TravelatorUpdatePacket):
                raise TravelatorError("Use the current travelator property editor.")
            values = packet.model_dump(
                exclude_none=True, exclude={"type", "requestId", "travelatorId"}
            )
            belt = self.travelator_service.add(values)
            message = f"Added {belt.name}."
            belt_id = belt.id
            self._request_state_save()
            await self.delivery.broadcast(
                TravelatorUpsertPacket(
                    type="travelator_upsert",
                    travelator=builder_list.with_sort_key(belt),
                )
            )
        except TravelatorError as exc:
            await self.delivery.send(
                client,
                TravelatorActionResultPacket(
                    type="travelator_action_result",
                    ok=False,
                    action=action,
                    message=str(exc),
                    travelatorId=belt_id,
                    requestId=packet.requestId,
                ),
            )
            return True
        await self.delivery.send(
            client,
            TravelatorActionResultPacket(
                type="travelator_action_result",
                ok=True,
                action=action,
                message=message,
                travelatorId=belt_id,
                requestId=packet.requestId,
            ),
        )
        return True

    async def _handle_region_packet(
        self, client: ClientConnection, packet: ClientPacket
    ) -> bool:
        """Handle permission-gated live named region mutations."""

        if not isinstance(
            packet,
            (
                RegionAddPacket,
                RegionUpdatePacket,
                RegionResizePacket,
                RegionSlidePacket,
                RegionDeletePacket,
            ),
        ):
            return False
        action: RegionActionName = (
            "add"
            if isinstance(packet, RegionAddPacket)
            else "update"
            if isinstance(packet, RegionUpdatePacket)
            else "resize"
            if isinstance(packet, RegionResizePacket)
            else "slide"
            if isinstance(packet, RegionSlidePacket)
            else "delete"
        )
        if not self._client_has_permission(client, "world.structure.edit"):
            await self.delivery.send(
                client,
                RegionActionResultPacket(
                    requestId=packet.requestId,
                    type="region_action_result",
                    ok=False,
                    action=action,
                    message="Not authorized to edit world regions.",
                ),
            )
            return True

        try:
            if isinstance(packet, RegionAddPacket):
                region = self.region_service.add_region(client)
                result_message = f"Added {region.name}."
            elif isinstance(packet, RegionUpdatePacket) and packet.field is not None:
                current = self.region_service.regions.get(packet.regionId)
                if current is None:
                    raise RegionError("Region not found.")
                values = rectangle_editor.set_field(
                    self,
                    current,
                    packet.field,
                    packet.value,
                    packet.expectedRevision,
                    packet.operation,
                )
                region = self.region_service.update_properties(packet.regionId, values)
                row = next(
                    row
                    for row in rectangle_editor.project(self, region).fields
                    if row["id"] == packet.field
                )
                result_message = str(row.get("displayValue", row.get("value", "")))
            elif isinstance(packet, RegionUpdatePacket):
                raise RegionError("Use the current region property editor.")
            elif isinstance(packet, RegionResizePacket):
                raise RegionError("Use the current region property editor.")
            elif isinstance(packet, RegionSlidePacket):
                raise RegionError("Use the current region property editor.")
            else:
                current = self.region_service.regions.get(packet.regionId)
                if current is None:
                    raise RegionError("Region not found.")
                rectangle_editor.check_revision(current, packet.expectedRevision)
                removed = self.region_service.remove(packet.regionId)
                self._request_state_save()
                await self.delivery.broadcast(
                    RegionRemovePacket(type="region_remove", regionId=removed.id)
                )
                await self.delivery.send(
                    client,
                    RegionActionResultPacket(
                        requestId=packet.requestId,
                        type="region_action_result",
                        ok=True,
                        action=action,
                        message=f"Deleted {removed.name}.",
                        regionId=removed.id,
                    ),
                )
                return True
        except (ValueError, TypeError) as exc:
            current = self.region_service.regions.get(getattr(packet, "regionId", ""))
            if current is not None:
                await self.delivery.send(
                    client,
                    RegionUpsertPacket(
                        type="region_upsert",
                        region=rectangle_editor.public_entity(self, current),
                    ),
                )
            await self.delivery.send(
                client,
                RegionActionResultPacket(
                    requestId=packet.requestId,
                    type="region_action_result",
                    ok=False,
                    action=action,
                    message=str(exc),
                ),
            )
            return True

        self._request_state_save()
        await self.delivery.broadcast(
            RegionUpsertPacket(
                type="region_upsert",
                region=rectangle_editor.public_entity(self, region),
            )
        )
        await self.delivery.send(
            client,
            RegionActionResultPacket(
                requestId=packet.requestId,
                type="region_action_result",
                ok=True,
                action=action,
                message=result_message,
                regionId=region.id,
            ),
        )
        return True

    @staticmethod
    def _format_duration(total_seconds: int) -> str:
        """Format a duration value as compact human-readable text."""

        seconds = max(0, int(total_seconds))
        days, remainder = divmod(seconds, 24 * 60 * 60)
        hours, remainder = divmod(remainder, 60 * 60)
        minutes, secs = divmod(remainder, 60)
        parts: list[str] = []
        if days:
            parts.append(f"{days}d")
        if hours:
            parts.append(f"{hours}h")
        if minutes:
            parts.append(f"{minutes}m")
        if secs or not parts:
            parts.append(f"{secs}s")
        return " ".join(parts)

    def _format_uptime(self) -> str:
        """Return current server uptime text."""

        elapsed_seconds = int(max(0.0, time.monotonic() - self._started_at_monotonic))
        return self._format_duration(elapsed_seconds)

    async def _run_delayed_reboot(self, requested_by: str, message: str) -> None:
        """Wait for reboot delay, then terminate process for supervisor restart."""

        try:
            await asyncio.sleep(5)
        except asyncio.CancelledError:
            return
        LOGGER.warning(
            "server reboot requested by=%s message=%s", requested_by, message
        )
        os.kill(os.getpid(), signal.SIGTERM)

    def _schedule_reboot(self, requested_by: str, message: str) -> bool:
        """Schedule one delayed reboot; return False when one is already pending."""

        if (
            self._pending_reboot_task is not None
            and not self._pending_reboot_task.done()
        ):
            return False
        self._pending_reboot_task = asyncio.create_task(
            self._run_delayed_reboot(requested_by, message)
        )
        return True

    @staticmethod
    def _is_private_chat_command(message: str) -> bool:
        """Recognize private compose prefixes before any public delivery."""

        text = message.lstrip()
        return text.startswith("'") or (
            bool(text) and text.split(maxsplit=1)[0].casefold() == "/msg"
        )

    async def _handle_chat_command(
        self, client: ClientConnection, message: str
    ) -> bool:
        """Handle slash commands in chat input; return True when handled."""

        if not message.startswith("/"):
            return False
        command_line = message[1:]
        command_token, separator, remainder = command_line.partition(" ")
        command = command_token.casefold()
        if command == "me":
            if not separator or remainder == "":
                await self.delivery.send(
                    client,
                    BroadcastChatMessagePacket(
                        type="chat_message",
                        message="Usage: /me <action>",
                        system=True,
                    ),
                )
                return True
            await self.delivery.broadcast(
                BroadcastChatMessagePacket(
                    type="chat_message",
                    message=f"{client.nickname} {remainder}",
                    senderId=client.id,
                    senderNickname=client.nickname,
                    system=False,
                    action=True,
                )
            )
            return True
        if command == "up":
            await self.delivery.send(
                client,
                BroadcastChatMessagePacket(
                    type="chat_message",
                    message=f"Server uptime: {self._format_uptime()}",
                    system=True,
                ),
            )
            return True
        if command == "version":
            await self.delivery.send(
                client,
                BroadcastChatMessagePacket(
                    type="chat_message",
                    message=f"Server version: {self.server_version or 'unknown'}",
                    system=True,
                ),
            )
            return True
        if command == "motd":
            await self.delivery.send(
                client,
                BroadcastChatMessagePacket(
                    type="chat_message",
                    message=self.motd or "No message of the day is set.",
                    system=True,
                ),
            )
            return True
        if command == "reboot":
            if not self._client_has_permission(client, "server.allow_reboot"):
                await self.delivery.send(
                    client,
                    BroadcastChatMessagePacket(
                        type="chat_message",
                        message="Not authorized to reboot server.",
                        system=True,
                    ),
                )
                return True
            reboot_message = remainder if separator else ""
            if not self._schedule_reboot(
                client.username or client.nickname, reboot_message
            ):
                await self.delivery.send(
                    client,
                    BroadcastChatMessagePacket(
                        type="chat_message",
                        message="Server reboot already in progress.",
                        system=True,
                    ),
                )
                return True
            announcement = "Server rebooting in 5 seconds."
            if reboot_message:
                announcement = f"{announcement} {reboot_message}"
            await self.delivery.broadcast(
                BroadcastChatMessagePacket(
                    type="chat_message",
                    message=announcement,
                    system=True,
                )
            )
            return True
        await self.delivery.send(
            client,
            BroadcastChatMessagePacket(
                type="chat_message",
                message=f"Unknown command: /{command_token}",
                system=True,
            ),
        )
        return True

    def private_recipient(
        self, client: ClientConnection, target_id: str
    ) -> tuple[ClientConnection | None, str | None]:
        """Resolve a live direct-message target on opening and sending."""
        recipient = self._find_by_id(target_id)
        if recipient is client:
            return None, "Choose another person to send a private message."
        if (
            recipient is None
            or not recipient.authenticated
            or not recipient.world_ready
            or recipient.revoked
        ):
            return None, "That person is no longer connected."
        return recipient, None

    async def _handle_private_message(
        self, client: ClientConnection, packet: PrivateMessagePacket
    ) -> str | None:
        """Deliver privately, returning any rejection to the caller."""
        recipient, rejection = self.private_recipient(client, packet.targetId)
        if not packet.message.strip():
            rejection = "A private message cannot be empty."
        elif recipient is not None:
            delivered = await self.delivery.try_send(
                recipient,
                PrivateMessageDeliveryPacket(
                    type="private_message",
                    direction="incoming",
                    peerNickname=client.nickname,
                    message=packet.message,
                ),
            )
            if delivered:
                await self.delivery.send(
                    client,
                    PrivateMessageDeliveryPacket(
                        type="private_message",
                        direction="outgoing",
                        peerNickname=recipient.nickname,
                        message=packet.message,
                    ),
                )
                return None
            rejection = "That person could not receive your private message."
        return rejection

    async def _handle_admin_packet(
        self, client: ClientConnection, packet: ClientPacket
    ) -> bool:
        """Handle role/user administration packets with permission checks."""

        if not isinstance(
            packet,
            (
                AdminRolesListPacket,
                AdminRoleCreatePacket,
                AdminRoleUpdatePermissionsPacket,
                AdminRoleDeletePacket,
                AdminUsersListPacket,
                AdminUserSetRolePacket,
                AdminUserBanPacket,
                AdminUserUnbanPacket,
                AdminUserDeletePacket,
            ),
        ):
            return False

        async def deny(action: AdminActionName, message: str) -> None:
            await self._send_admin_action_result(
                client,
                ok=False,
                action=action,
                message=message,
                request_id=getattr(packet, "requestId", None),
            )

        role_choices: dict[str, AdminRoleSummary] = {}
        if isinstance(
            packet,
            (
                AdminRolesListPacket,
                AdminRoleUpdatePermissionsPacket,
                AdminRoleDeletePacket,
                AdminUserSetRolePacket,
                AdminRoleCreatePacket,
            ),
        ) or (isinstance(packet, AdminUsersListPacket) and packet.action == "set_role"):
            # Another administrator may have changed the actor's role while a
            # menu was open. Read committed grants before offering or applying a choice.
            self._refresh_client_permissions(client)
            for record in self.auth_service.list_roles_with_counts():
                summary = AdminRoleSummary.model_validate(record)
                if client.role == "admin" or (
                    summary.name != "admin"
                    and set(summary.permissions).issubset(client.permissions or set())
                ):
                    role_choices[summary.name] = summary

        roles_by_id = {role.id: role for role in role_choices.values()}

        if isinstance(packet, AdminRolesListPacket):
            if not (
                self._client_has_permission(client, "role.manage")
                or self._client_has_permission(client, "user.change_role")
            ):
                await deny("role_update_permissions", "Not authorized.")
                return True
            roles = list(role_choices.values())
            if packet.userId is not None:
                target = self.auth_service.get_user_by_id(packet.userId)
                if (
                    not self._client_has_permission(client, "user.change_role")
                    or not target
                    or target.role not in role_choices
                ):
                    await deny(
                        "user_set_role", "That role assignment is outside your grants."
                    )
                    return True
                if self.auth_service.is_last_active_admin(target.role, target.status):
                    roles = [role for role in roles if role.name == "admin"]
            elif self._client_has_permission(client, "role.manage"):
                for choice in roles:
                    if not choice.deleteAction.unavailableMessage:
                        choice.replacementRoles = [
                            name for name in role_choices if name != choice.name
                        ]
                        if not choice.replacementRoles:
                            choice.deleteAction.unavailableMessage = (
                                "No replacement role available."
                            )
            await self.delivery.send(
                client,
                AdminRolesListResultPacket(
                    type="admin_roles_list",
                    requestId=packet.requestId,
                    roles=roles,
                    permissionKeys=self._sorted_permissions(
                        client.permissions or set()
                    ),
                    permissionTooltips=self.auth_service.list_all_permission_descriptions(),
                    roleActions=ADMIN_ROLE_ACTIONS,
                ),
            )
            return True

        if isinstance(packet, AdminUsersListPacket):
            action_permissions: dict[str | None, tuple[str, AdminActionName]] = {
                None: ("user.list", "user_list"),
                "set_role": ("user.change_role", "user_set_role"),
                "ban": ("user.ban_unban", "user_ban"),
                "unban": ("user.ban_unban", "user_unban"),
                "delete_account": ("account.delete.any", "user_delete"),
            }
            required_permission, denied_action = action_permissions[packet.action]
            if not self._client_has_permission(client, required_permission):
                await deny(denied_action, "Not authorized.")
                return True
            users = self.auth_service.list_users_for_admin()
            online_user_ids = {
                connected.user_id
                for connected in self.clients.values()
                if connected.world_ready and connected.user_id
            }
            for entry in users:
                entry["online"] = str(entry["id"]) in online_user_ids
            if packet.action == "ban":
                users = [
                    entry for entry in users if str(entry.get("status")) == "active"
                ]
            elif packet.action == "unban":
                users = [
                    entry for entry in users if str(entry.get("status")) == "disabled"
                ]
            elif packet.action == "set_role":
                users = [entry for entry in users if entry.get("role") in role_choices]
            if packet.action in {"ban", "delete_account"}:
                users = [
                    entry
                    for entry in users
                    if not self.auth_service.is_last_active_admin(
                        str(entry["role"]), str(entry["status"])
                    )
                ]
            now_ms = self.auth_service.now_ms()
            user_summaries = []
            for entry in users:
                presence = presence_label(
                    bool(entry["online"]), int(entry["lastSeenAt"]), now_ms
                )
                user_summaries.append(
                    AdminUserSummary.model_validate(
                        {
                            **entry,
                            "label": f"{entry['username']}, {entry['role']}, {entry['status']}, {presence}",
                            "deleteConfirmation": account_deletion(
                                str(entry["username"])
                            )
                            if packet.action == "delete_account"
                            else None,
                        }
                    )
                )
            await self.delivery.send(
                client,
                AdminUsersListResultPacket(
                    type="admin_users_list",
                    users=user_summaries,
                    requestId=packet.requestId,
                ),
            )
            return True

        if isinstance(packet, AdminRoleCreatePacket):
            if not self._client_has_permission(client, "role.manage"):
                await deny("role_create", "Not authorized.")
                return True
            try:
                created = self.auth_service.create_role(packet.name)
            except AuthError as exc:
                await deny("role_create", str(exc))
                return True
            LOGGER.info(
                "role created actor=%s role=%s", client.user_id, created["name"]
            )
            await self._send_admin_action_result(
                client,
                ok=True,
                request_id=packet.requestId,
                action="role_create",
                message=f"Created role {created['name']}.",
            )
            return True

        if isinstance(packet, AdminRoleUpdatePermissionsPacket):
            if not self._client_has_permission(client, "role.manage"):
                await deny("role_update_permissions", "Not authorized.")
                return True
            role = roles_by_id.get(packet.roleId)
            if role is None or not self._client_has_permission(
                client, packet.permission
            ):
                await deny(
                    "role_update_permissions",
                    "That permission or role is outside your grants.",
                )
                return True
            enabled = packet.permission in role.permissions
            if packet.expectedEnabled != enabled:
                await self._send_admin_action_result(
                    client,
                    ok=False,
                    action="role_update_permissions",
                    message="This permission changed. Review its current value.",
                    request_id=packet.requestId,
                    permission_value=RolePermissionValue(
                        role=role.name, permission=packet.permission, enabled=enabled
                    ),
                )
                return True
            enabled = not enabled
            affected_user_ids = self.auth_service.list_connected_user_ids_for_role(
                role.name
            )
            try:
                self.auth_service.set_role_permission(
                    role.name, packet.permission, enabled
                )
            except AuthError as exc:
                await deny("role_update_permissions", str(exc))
                return True
            LOGGER.info(
                "role permission updated actor=%s role=%s permission=%s enabled=%s",
                client.user_id,
                role.name,
                packet.permission,
                enabled,
            )
            await self._sync_permissions_for_user_ids(affected_user_ids)
            await self._send_admin_action_result(
                client,
                ok=True,
                request_id=packet.requestId,
                action="role_update_permissions",
                message=f"Updated permissions for {role.name}.",
                permission_value=RolePermissionValue(
                    role=role.name,
                    permission=packet.permission,
                    enabled=enabled,
                ),
            )
            return True

        if isinstance(packet, AdminRoleDeletePacket):
            if not self._client_has_permission(client, "role.manage"):
                await deny("role_delete", "Not authorized.")
                return True
            role = roles_by_id.get(packet.roleId)
            replacement_role = roles_by_id.get(packet.replacementRoleId)
            if role is None or replacement_role is None:
                await deny(
                    "role_delete", "That role or replacement is outside your grants."
                )
                return True
            try:
                affected_usernames, replacement = self.auth_service.delete_role(
                    role.name, replacement_role.name
                )
            except AuthError as exc:
                await deny("role_delete", str(exc))
                return True
            affected_ids = [
                user_id
                for username in affected_usernames
                for user_id in [self.auth_service.get_user_id_by_username(username)]
                if user_id is not None
            ]
            await self._sync_permissions_for_user_ids(affected_ids)
            LOGGER.info(
                "role deleted actor=%s role=%s replacement=%s affected=%d",
                client.user_id,
                role.name,
                replacement,
                len(affected_usernames),
            )
            await self._send_admin_action_result(
                client,
                ok=True,
                request_id=packet.requestId,
                action="role_delete",
                message=f"Deleted role {role.name}; reassigned {len(affected_usernames)} users to {replacement}.",
            )
            return True

        if isinstance(packet, AdminUserSetRolePacket):
            if not self._client_has_permission(client, "user.change_role"):
                await deny("user_set_role", "Not authorized.")
                return True
            target_id = packet.userId
            target = self.auth_service.get_user_by_id(target_id)
            if target is None:
                await deny("user_set_role", "This account is no longer available.")
                return True
            role = roles_by_id.get(packet.roleId)
            if role is None or (target.role not in role_choices):
                await deny(
                    "user_set_role", "That role assignment is outside your grants."
                )
                return True
            try:
                username = self.auth_service.set_user_role(
                    target.username, role.name, actor_user_id=client.user_id
                )
            except AuthError as exc:
                await deny("user_set_role", str(exc))
                return True
            if target_id:
                await self._sync_permissions_for_user_ids([target_id])
            LOGGER.info(
                "user role changed actor=%s target=%s role=%s",
                client.user_id,
                username,
                role.name,
            )
            await self._send_admin_action_result(
                client,
                ok=True,
                request_id=packet.requestId,
                action="user_set_role",
                message=f"Set role for {username} to {role.name}.",
            )
            return True

        if isinstance(packet, AdminUserBanPacket):
            if not self._client_has_permission(client, "user.ban_unban"):
                await deny("user_ban", "Not authorized.")
                return True
            target_id = packet.userId
            target = self.auth_service.get_user_by_id(target_id)
            if target is None:
                await deny("user_ban", "This account is no longer available.")
                return True
            if target.status != "active":
                await deny("user_ban", "Account status changed. Refresh the user list.")
                return True
            try:
                username = self.auth_service.set_user_status(
                    target.username, "disabled"
                )
            except AuthError as exc:
                await deny("user_ban", str(exc))
                return True
            if target_id:
                await self._revoke_user_connections(target_id, "Account is disabled.")
            LOGGER.info("user banned actor=%s target=%s", client.user_id, username)
            await self._send_admin_action_result(
                client,
                ok=True,
                request_id=packet.requestId,
                action="user_ban",
                message=f"Banned {username}.",
            )
            return True

        if isinstance(packet, AdminUserUnbanPacket):
            if not self._client_has_permission(client, "user.ban_unban"):
                await deny("user_unban", "Not authorized.")
                return True
            target_id = packet.userId
            target = self.auth_service.get_user_by_id(target_id)
            if target is None:
                await deny("user_unban", "This account is no longer available.")
                return True
            if target.status != "disabled":
                await deny(
                    "user_unban", "Account status changed. Refresh the user list."
                )
                return True
            try:
                username = self.auth_service.set_user_status(target.username, "active")
            except AuthError as exc:
                await deny("user_unban", str(exc))
                return True
            if target_id:
                await self._sync_permissions_for_user_ids([target_id])
            LOGGER.info("user unbanned actor=%s target=%s", client.user_id, username)
            await self._send_admin_action_result(
                client,
                ok=True,
                request_id=packet.requestId,
                action="user_unban",
                message=f"Unbanned {username}.",
            )
            return True

        if isinstance(packet, AdminUserDeletePacket):
            if not self._client_has_permission(client, "account.delete.any"):
                await deny("user_delete", "Not authorized.")
                return True
            target_id = packet.userId
            target = self.auth_service.get_user_by_id(target_id)
            if target is None:
                await deny("user_delete", "This account is no longer available.")
                return True
            try:
                username = self.auth_service.delete_user(
                    target.username, actor_user_id=client.user_id
                )
            except AuthError as exc:
                await deny("user_delete", str(exc))
                return True
            if target_id:
                await self._revoke_user_connections(target_id, "Account deleted.")
            LOGGER.info("user deleted actor=%s target=%s", client.user_id, username)
            await self._send_admin_action_result(
                client,
                ok=True,
                request_id=packet.requestId,
                action="user_delete",
                message=f"Deleted account {username}.",
            )
            return True

        return True

    def _can_manage_checkpoint(self, client: ClientConnection, action: str) -> bool:
        """Check both operation authority and required preview visibility."""

        permission = {
            "capture": "world.checkpoint.capture",
            "list": "world.checkpoint.view",
            "preview": "world.checkpoint.view",
            "restore": "world.checkpoint.restore",
        }[action]
        return self._client_has_permission(client, permission) and (
            action != "restore"
            or self._client_has_permission(client, "world.checkpoint.view")
        )

    async def _handle_checkpoint_packet(
        self, client: ClientConnection, packet: CheckpointActionPacket
    ) -> None:
        """Perform one authorized checkpoint operation under the world mutation gate."""

        result = CheckpointResultPacket(
            type="checkpoint_result",
            requestId=packet.requestId,
            action=packet.action,
            ok=False,
            message="Not authorized to manage world checkpoints.",
            checkpointUi=checkpoint_ui(client.permissions or set()),
        )
        if not self._can_manage_checkpoint(client, packet.action):
            await self.delivery.send(client, result)
            return
        creator = client.username or client.nickname
        try:
            if packet.action == "capture":
                captured = self.world_store.capture(packet.label.strip(), creator)
                result.checkpoints = [
                    project_summary(CheckpointSummary.model_validate(captured))
                ]
                result.message = "Checkpoint saved."
            elif packet.action == "list":
                page = self.world_store.list_checkpoints(packet.page)
                result.checkpoints = [
                    project_summary(CheckpointSummary.model_validate(entry))
                    for entry in page["checkpoints"]
                ]
                result.page = packet.page
                result.hasNext = (packet.page + 1) * PAGE_SIZE < page["total"]
                result.message = "World checkpoints."
            elif packet.action == "preview":
                if packet.checkpointId is None:
                    raise CheckpointError("Choose a checkpoint to preview.")
                result.preview = project_preview(
                    CheckpointPreview.model_validate(
                        self.world_store.preview(packet.checkpointId)
                    )
                )
                result.message = "Checkpoint preview ready."
            else:
                if packet.checkpointId is None or packet.worldRevision is None:
                    raise CheckpointError(
                        "Preview this checkpoint before restoring it."
                    )
                current_preview = project_preview(
                    CheckpointPreview.model_validate(
                        self.world_store.preview(packet.checkpointId)
                    )
                )
                if current_preview.worldRevision != packet.worldRevision:
                    result.preview = current_preview
                    raise CheckpointError(
                        "The world changed since preview. Review the updated preview and confirm again."
                    )
                landings = incline_landings(self)
                restored = self.world_store.restore(
                    packet.checkpointId,
                    packet.worldRevision,
                    creator,
                )
                if self._pending_state_save_handle is not None:
                    self._pending_state_save_handle.cancel()
                    self._pending_state_save_handle = None
                self._pending_state_save_started_at = None
                await reconcile_world_restore(self, landings)
                summary = project_summary(
                    CheckpointSummary.model_validate(restored["checkpoint"])
                )
                result.checkpoints = [summary]
                result.message = f"Restored checkpoint {summary.label or summary.id}."
                if not restored["durable"]:
                    result.message += " The live world was restored, but saving the selection to disk could not be confirmed."
                await self.delivery.broadcast(
                    BroadcastChatMessagePacket(
                        type="chat_message",
                        message=result.message,
                        system=True,
                    ),
                    exclude=client,
                )
                LOGGER.info(
                    "world restored actor=%s checkpoint=%s", client.user_id, summary.id
                )
            result.ok = True
        except CheckpointError as exc:
            result.message = str(exc)
        except OSError:
            LOGGER.exception(
                "checkpoint operation failed action=%s actor=%s",
                packet.action,
                client.user_id,
            )
            result.message = "Checkpoint storage failed. Please check the server log."
        await self.delivery.send(client, result)

    async def _handle_message(self, client: ClientConnection, raw_message: str) -> None:
        """Decode, validate, and route one inbound client packet."""

        if client.revoked:
            return
        try:
            payload = json.loads(raw_message)
        except json.JSONDecodeError:
            PACKET_LOGGER.warning("non-json packet from id=%s", client.id)
            return

        try:
            packet = CLIENT_PACKET_ADAPTER.validate_python(payload)
        except ValidationError as exc:
            private_payload = isinstance(payload, dict) and (
                payload.get("type") == "private_message"
                or (
                    payload.get("type") == "chat_message"
                    and isinstance(payload.get("message"), str)
                    and self._is_private_chat_command(payload["message"])
                )
            )
            if isinstance(payload, dict) and payload.get("type") == "chat_submit":
                PACKET_LOGGER.warning("invalid chat submission from id=%s", client.id)
                request_id = payload.get("requestId")
                if isinstance(request_id, str) and 1 <= len(request_id) <= 128:
                    await self.delivery.send(
                        client,
                        ChatSubmitResultPacket(
                            requestId=request_id,
                            ok=False,
                            message="Message submission is invalid.",
                        ),
                    )
            elif private_payload:
                PACKET_LOGGER.warning("invalid private message from id=%s", client.id)
                await self.delivery.send(
                    client,
                    BroadcastChatMessagePacket(
                        type="chat_message",
                        message="A private message needs a recipient and 1 to 500 characters of text.",
                        system=True,
                    ),
                )
            elif isinstance(payload, dict) and payload.get("type") == "item_update":
                PACKET_LOGGER.warning("invalid item field intent from id=%s", client.id)
                request_id = payload.get("requestId")
                await self.item_runtime.send_result(
                    client,
                    False,
                    "update",
                    "Submit one valid item field edit.",
                    payload.get("itemId")
                    if isinstance(payload.get("itemId"), str)
                    else None,
                    request_id=request_id
                    if isinstance(request_id, str) and len(request_id) <= 128
                    else None,
                )
            elif (
                isinstance(payload, dict) and payload.get("type") == "builder_authoring"
            ):
                PACKET_LOGGER.warning("invalid builder packet from id=%s", client.id)
                request_id = payload.get("requestId")
                kind = payload.get("kind")
                action = payload.get("action")
                if (
                    isinstance(request_id, str)
                    and 1 <= len(request_id) <= 128
                    and isinstance(kind, str)
                    and kind in {"wall", "door", "ambiance"}
                    and isinstance(action, str)
                    and action in {"inspect", "set", "create"}
                ):
                    await self.delivery.send(
                        client,
                        BuilderAuthoringResultPacket(
                            requestId=request_id,
                            kind=cast(Literal["wall", "door", "ambiance"], kind),
                            action=cast(Literal["inspect", "set", "create"], action),
                            ok=False,
                            message="Builder action is invalid.",
                        ),
                    )
            elif isinstance(payload, dict) and payload.get("type") == "grid_settings":
                PACKET_LOGGER.warning(
                    "invalid grid settings packet from id=%s", client.id
                )
                request_id = payload.get("requestId")
                action = payload.get("action")
                if (
                    isinstance(request_id, str)
                    and 1 <= len(request_id) <= 128
                    and isinstance(action, str)
                    and action in {"inspect", "set"}
                ):
                    await self.delivery.send(
                        client,
                        GridSettingsResultPacket(
                            requestId=request_id,
                            action=cast(Literal["inspect", "set"], action),
                            ok=False,
                            message="Grid settings action is invalid.",
                        ),
                    )
            elif isinstance(payload, dict) and payload.get("type") == "door_action":
                PACKET_LOGGER.warning("invalid door packet from id=%s", client.id)
            else:
                PACKET_LOGGER.warning("invalid packet from id=%s: %s", client.id, exc)
            return

        if await self._handle_auth_packet(client, packet):
            return
        if not client.authenticated:
            await self.delivery.send(
                client,
                AuthResultPacket(
                    type="auth_result",
                    ok=False,
                    message="Authenticate before sending gameplay actions.",
                ),
            )
            return

        if isinstance(packet, WelcomeReadyPacket):
            rejection = None
            snapshot = None
            await self.door_runtime.expire()
            async with self._world_gate.operation(exclusive=True):
                if client.revoked:
                    return
                user = self.auth_service.get_user_by_id(client.user_id or "")
                if user is None:
                    rejection = "Account deleted."
                elif user.status != "active":
                    rejection = "Account is disabled."
                else:
                    snapshot = self._activate_authenticated_client(client)
            if rejection is not None:
                await self._close_with_auth_failure(client, rejection)
            elif snapshot is not None:
                try:
                    admitted = await self.delivery.admit(client, snapshot)
                finally:
                    if not client.world_ready:
                        self.clients.pop(client.websocket, None)
                if admitted:
                    await self._publish_authenticated_client(client)
            return

        if isinstance(packet, PingPacket):
            if client.world_ready:
                self._persist_client_last_seen(client)
            await self.delivery.send(
                client,
                PongPacket(type="pong", clientSentAt=packet.clientSentAt),
            )
            return

        if not client.world_ready:
            PACKET_LOGGER.info(
                "ignoring pre-ready packet id=%s type=%s", client.id, packet.type
            )
            return

        if isinstance(packet, WorldReadoutPacket):
            await self.delivery.send(client, readout(self, client, packet))
            return

        if isinstance(packet, LocatePacket):
            result = locate(
                client,
                packet.kind,
                self.clients.values(),
                self.items.values(),
            )
            if result.target is not None:
                target = result.target
                target.description = readout_entry(
                    self, client, packet.kind, target.id, target.x, target.y, target.z
                ).description
            await self.delivery.send(client, result)
            return

        checkpoint = isinstance(
            packet,
            (
                CheckpointActionPacket,
                PlatformAddPacket,
                PlatformUpdatePacket,
                PlatformDeletePacket,
            ),
        )
        if isinstance(packet, CheckpointActionPacket):
            rejection = None
            if not self._can_manage_checkpoint(client, packet.action):
                rejection = "Not authorized to manage world checkpoints."
            elif not self._consume_rate_limit(client, "item_changes"):
                rejection = "You are requesting checkpoints too quickly. Please wait."
            if rejection is not None:
                await self.delivery.send(
                    client,
                    CheckpointResultPacket(
                        type="checkpoint_result",
                        requestId=packet.requestId,
                        action=packet.action,
                        ok=False,
                        message=rejection,
                        checkpointUi=checkpoint_ui(client.permissions or set()),
                    ),
                )
                return
        async with self._world_gate.operation(exclusive=checkpoint):
            if checkpoint:
                # Keep the exclusive gate until a published restore has finished
                # reconciling every client, even if the requesting connection leaves.
                operation = asyncio.create_task(
                    self._handle_world_packet(client, packet)
                )
                interrupted = False
                while not operation.done():
                    try:
                        await asyncio.shield(operation)
                    except asyncio.CancelledError:
                        interrupted = True
                operation.result()
                if interrupted:
                    raise asyncio.CancelledError
            else:
                await self._handle_world_packet(client, packet)

    def _apply_grid_settings(self) -> None:
        """Apply durable settings to the live services that consume them."""
        values = self.grid_settings.values()
        self.grid_name = values["gridName"]
        self.welcome_message = values["welcomeMessage"]
        self.motd = values["motd"]
        self.world_store.source_grid = self.grid_name
        self.platform_service.set_start_square(self.grid_settings.start_square)

    async def _handle_grid_settings(
        self, client: ClientConnection, packet: GridSettingsPacket
    ) -> None:
        """Recheck the actor's current grant and accept one versioned settings edit."""
        result = GridSettingsResultPacket(
            requestId=packet.requestId,
            action=packet.action,
            ok=False,
            message="Not authorized to edit grid settings.",
        )
        self._refresh_client_permissions(client)
        if not self._client_has_permission(client, "server.manage_settings"):
            await self.delivery.send(client, result)
            return
        result.message = "Grid settings."
        result.ok = True
        if packet.action == "set":
            try:
                if (
                    self.world_store.original_state_file
                    and self.grid_settings.path is None
                ):
                    raise ValueError("Grid settings storage is unavailable.")
                value = self.grid_settings.set(
                    packet.field or "", packet.value, packet.expectedRevision
                )
                self._apply_grid_settings()
                field = next(
                    entry
                    for entry in self.grid_settings.fields()
                    if entry["id"] == packet.field
                )
                result.message = f"{field['label']}: {value or 'blank'}."
                if packet.field in {"gridName", "welcomeMessage"}:
                    await self._publish_grid_branding()
            except ValueError as exc:
                result.ok = False
                result.message = str(exc)
            except OSError:
                LOGGER.exception("grid settings save failed actor=%s", client.user_id)
                result.ok = False
                result.message = "Grid settings could not be saved. Please try again."
        result.revision = self.grid_settings.revision
        result.fields = self.grid_settings.fields()
        result.values = self.grid_settings.values()
        await self.delivery.send(client, result)

    async def _handle_world_packet(
        self, client: ClientConnection, packet: ClientPacket
    ) -> None:
        """Serialize gameplay mutations with checkpoint publication and restore."""

        if client.revoked:
            return

        if isinstance(packet, GridSettingsPacket):
            await self._handle_grid_settings(client, packet)
            return

        if isinstance(packet, CommandTextRequestPacket):
            await self.delivery.send(
                client, command_palette.text_prompt(self, client, packet)
            )
            return

        if isinstance(packet, CommandMenuRequestPacket):
            await self.delivery.send(
                client, command_palette.project(self, client, packet)
            )
            return

        if isinstance(packet, CheckpointActionPacket):
            await self._handle_checkpoint_packet(client, packet)
            return

        if isinstance(packet, LiveKitTokenRequestPacket):
            if client.world_ready:
                await self._send_livekit_token(client, request=True)
            return

        if isinstance(packet, TurnPacket):
            if self.item_runtime.is_teleporting(client):
                await self.delivery.send(client, client_position_packet(client))
                return
            client.facing_deg = self._turn_facing(client.facing_deg, packet.direction)
            self._persist_client_position(client, force=True)
            position_packet = client_position_packet(client)
            await self.delivery.send(client, position_packet)
            await self.delivery.broadcast(position_packet, exclude=client)
            return

        if await self._handle_admin_packet(client, packet):
            return

        if isinstance(packet, BuilderAuthoringPacket):
            await builder_authoring.handle(self, client, packet)
            return
        if isinstance(packet, DoorActionPacket):
            try:
                if packet.action not in {
                    "interact",
                    "remove",
                    "keypad_digit",
                    "keypad_submit",
                    "keypad_cancel",
                }:
                    raise StructureError(
                        "Use the current door controls or property editor."
                    )
                if packet.action in {"interact", "remove"} and packet.revision is None:
                    raise StructureError(
                        "Door changed. Review its current controls and try again."
                    )
                if not self._consume_rate_limit(client, "item_updates"):
                    raise StructureError(
                        "You are changing doors too quickly. Please wait."
                    )
                result = await self.door_runtime.handle(
                    client,
                    packet,
                    can_edit=lambda: self._client_has_permission(
                        client, "world.structure.edit"
                    ),
                )
            except StructureError as exc:
                result = DoorActionResultPacket(
                    type="door_action_result",
                    ok=False,
                    action=packet.action,
                    message=str(exc),
                    structureId=packet.structureId,
                    doorId=packet.doorId,
                    requestId=packet.requestId,
                    keypadSessionId=packet.keypadSessionId,
                )
            await self.delivery.send(client, result)
            return
        if await self._handle_structure_packet(client, packet):
            return

        if await self._handle_region_packet(client, packet):
            return

        if isinstance(packet, TravelatorAuthoringPacket):
            await entity_authoring.handle(
                self,
                client,
                self.travelator_authoring_kind,
                packet,
                packet.travelatorId,
            )
            return

        if isinstance(packet, InclineAuthoringPacket):
            await entity_authoring.handle(
                self, client, self.incline_authoring_kind, packet, packet.inclineId
            )
            return

        if isinstance(packet, InclineDeletePacket):
            await entity_authoring.delete(
                self,
                client,
                self.incline_authoring_kind,
                entity_id=packet.inclineId,
                expected_revision=packet.expectedRevision,
                request_id=packet.requestId,
            )
            return

        if await self._handle_travelator_packet(client, packet):
            return

        if await self._handle_platform_packet(client, packet):
            return

        if await self._handle_ambiance_packet(client, packet):
            return

        if isinstance(packet, MovePacket):
            dx, dy = resolve_walk_step(
                packet.dx, packet.dy, client.facing_deg, packet.relativeToFacing
            )
            await self._apply_position(client, dx, dy)
            return

        if isinstance(packet, ClimbPacket):
            await self._apply_climb(client, packet.direction)
            return

        if isinstance(packet, TeleportToPacket):
            await self.teleport_targets.handle(client, packet)
            return

        if isinstance(packet, UpdateNicknamePacket):
            if not self._client_has_permission(client, "profile.update_nickname"):
                await self.delivery.send(
                    client,
                    NicknameResultPacket(
                        type="nickname_result",
                        accepted=False,
                        requestedNickname=packet.nickname,
                        effectiveNickname=client.nickname,
                        reason="Not authorized to change nickname.",
                    ),
                )
                return
            try:
                requested_nickname = normalize_nickname(packet.nickname)
            except ValueError as exc:
                await self.delivery.send(
                    client,
                    NicknameResultPacket(
                        type="nickname_result",
                        accepted=False,
                        requestedNickname=packet.nickname,
                        effectiveNickname=client.nickname,
                        reason=str(exc),
                    ),
                )
                return
            old_nickname = client.nickname
            if self._is_nickname_taken(requested_nickname, exclude_client_id=client.id):
                await self.delivery.send(
                    client,
                    NicknameResultPacket(
                        type="nickname_result",
                        accepted=False,
                        requestedNickname=requested_nickname,
                        effectiveNickname=client.nickname,
                        reason="Nickname already in use.",
                    ),
                )
                return
            if requested_nickname == old_nickname:
                await self.delivery.send(
                    client,
                    NicknameResultPacket(
                        type="nickname_result",
                        accepted=True,
                        requestedNickname=requested_nickname,
                        effectiveNickname=client.nickname,
                    ),
                )
                return
            client.nickname = requested_nickname
            if client.user_id:
                self.auth_service.set_last_nickname(client.user_id, client.nickname)
            if old_nickname == "user...":
                LOGGER.info("user login id=%s nickname=%s", client.id, client.nickname)
            else:
                LOGGER.info(
                    "nickname change id=%s old=%s new=%s",
                    client.id,
                    old_nickname,
                    client.nickname,
                )
            await self.delivery.send(
                client,
                NicknameResultPacket(
                    type="nickname_result",
                    accepted=True,
                    requestedNickname=requested_nickname,
                    effectiveNickname=client.nickname,
                ),
            )
            await self.delivery.broadcast(
                BroadcastNicknamePacket(
                    type="update_nickname", id=client.id, nickname=client.nickname
                ),
                exclude=client,
            )
            if old_nickname == "user...":
                await self.delivery.broadcast(
                    BroadcastChatMessagePacket(
                        type="chat_message",
                        message=f"{client.nickname} has logged in.",
                        system=True,
                    ),
                    exclude=client,
                )
            else:
                await self.delivery.broadcast(
                    BroadcastChatMessagePacket(
                        type="chat_message",
                        message=f"{old_nickname} is now known as {client.nickname}.",
                        system=True,
                    ),
                    exclude=client,
                )
            self_message = (
                f"Welcome. Logged in as {client.nickname}."
                if old_nickname == "user..."
                else f"You are now known as {client.nickname}."
            )
            await self.delivery.send(
                client,
                BroadcastChatMessagePacket(
                    type="chat_message",
                    message=self_message,
                    system=True,
                ),
            )
            return

        if isinstance(packet, ChatSubmitPacket):
            await self._handle_chat_submission(client, packet)
            return

        if isinstance(
            packet, (ItemAddPacket, ItemDuplicatePacket)
        ) and not self._consume_rate_limit(client, "item_changes"):
            await self.item_runtime.send_result(
                client,
                False,
                "duplicate" if isinstance(packet, ItemDuplicatePacket) else "add",
                ITEM_CHANGE_RATE_LIMIT_MESSAGE,
            )
            return
        if isinstance(packet, ItemDeletePacket) and not self._consume_rate_limit(
            client, "item_changes"
        ):
            await self.item_runtime.send_result(
                client, False, "delete", ITEM_CHANGE_RATE_LIMIT_MESSAGE, packet.itemId
            )
            return
        if isinstance(packet, ItemUpdatePacket) and not self._consume_rate_limit(
            client, "item_updates"
        ):
            await self.item_runtime.send_result(
                client,
                False,
                "update",
                ITEM_CHANGE_RATE_LIMIT_MESSAGE,
                packet.itemId,
                request_id=packet.requestId,
            )
            return
        if await self.item_runtime.handle_packet(client, packet):
            return

    async def _play_wall_contact(
        self, wall: WallStructure, mover: ClientConnection
    ) -> None:
        """Play a wall's contact sound for the mover and on the wall's floor for others.

        On an incline the wall's floor can be far below or above the mover, so
        the mover hears it at their own position while listeners hear it at
        the wall.
        """

        sound = str(wall.contactSound).strip()
        if not sound:
            return
        await self.delivery.send(
            mover,
            WorldSoundPacket(
                type="world_sound",
                sound=sound,
                x=mover.x,
                y=mover.y,
                z=mover.z,
                acousticZoneId=client_acoustic_zone_id(mover),
            ),
        )
        await self.delivery.broadcast(
            WorldSoundPacket(
                type="world_sound",
                sound=sound,
                x=mover.x,
                y=mover.y,
                z=wall.floorZ,
                acousticZoneId=floor_acoustic_zone_id(wall.floorZ),
            ),
            exclude=mover,
        )

    def _chat_rejection(self, client: ClientConnection) -> str | None:
        """Check current permission and quota before canonical compose parsing."""
        if not self._client_has_permission(client, "chat.send"):
            return "You are not allowed to send chat messages."
        if not self._consume_rate_limit(client, "chat"):
            return CHAT_RATE_LIMIT_MESSAGE
        return None

    async def _deliver_chat_packet(
        self, client: ClientConnection, packet: ChatMessagePacket | PrivateMessagePacket
    ) -> str | None:
        """Deliver an authorized line exactly once through existing chat behaviors."""
        if isinstance(packet, PrivateMessagePacket):
            return await self._handle_private_message(client, packet)
        if not await self._handle_chat_command(client, packet.message):
            await self.delivery.broadcast(
                BroadcastChatMessagePacket(
                    type="chat_message",
                    message=packet.message,
                    senderId=client.id,
                    senderNickname=client.nickname,
                    system=False,
                )
            )
        return None

    async def _handle_chat_submission(
        self, client: ClientConnection, packet: ChatSubmitPacket
    ) -> None:
        """Parse, resolve and deliver one compose request before acknowledging its draft."""
        result = ChatSubmitResultPacket(requestId=packet.requestId, ok=False)
        rejection = self._chat_rejection(client)
        if rejection is not None:
            result.message = rejection
        else:
            try:
                submission = parse_chat_submission(
                    packet.message,
                    private_only=packet.privateOnly,
                    target_id=packet.targetId,
                )
                result.private = submission.private
                delivery: ChatMessagePacket | PrivateMessagePacket
                if submission.private:
                    target_id = submission.target_id
                    if submission.nickname is not None:
                        recipient, error = self._resolve_private_recipient(
                            client, submission.nickname
                        )
                        if error is not None or recipient is None:
                            raise ValueError(error or "That user is not online.")
                        target_id = recipient.id
                    if target_id is None:
                        raise ValueError("Choose a recipient.")
                    delivery = PrivateMessagePacket(
                        type="private_message",
                        targetId=target_id,
                        message=submission.message,
                    )
                else:
                    result.action = bool(
                        re.match(r"^/me(?:\s|$)", submission.message, re.IGNORECASE)
                    )
                    delivery = ChatMessagePacket(
                        type="chat_message", message=submission.message
                    )
                rejection = await self._deliver_chat_packet(client, delivery)
                if rejection is not None:
                    raise ValueError(rejection)
                result.ok = True
            except ValueError as exc:
                result.message = str(exc)
        await self.delivery.send(client, result)

    def _resolve_private_recipient(
        self, client: ClientConnection, nickname: str
    ) -> tuple[ClientConnection | None, str | None]:
        """Match one full current nickname using the shared canonical name rules."""
        try:
            wanted = nickname_key(normalize_nickname(nickname))
        except ValueError as exc:
            return None, str(exc)
        matches = [
            peer
            for peer in self.clients.values()
            if peer.authenticated
            and peer.world_ready
            and not peer.revoked
            and nickname_key(peer.nickname) == wanted
        ]
        if not matches:
            return None, "That user is not online."
        if len(matches) > 1:
            return None, "More than one user has that nickname."
        if matches[0] is client:
            return None, "Choose another person to send a private message."
        return matches[0], None

    def _find_by_id(self, client_id: str) -> ClientConnection | None:
        """Resolve a client id to an active connection."""

        for client in self.clients.values():
            if client.id == client_id:
                return client
        return None

    @staticmethod
    def _build_ssl_context(cert: str | None, key: str | None) -> ssl.SSLContext | None:
        """Create TLS server context when cert/key are configured."""

        if not cert or not key:
            return None
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(certfile=Path(cert), keyfile=Path(key))
        return context


def run() -> None:
    """CLI entrypoint for running the signaling server process."""

    parser = argparse.ArgumentParser(description="chgrid signaling server")
    parser.add_argument("--config", default="config.toml")
    parser.add_argument("--host", default=None)
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument("--ssl-cert", default=None)
    parser.add_argument("--ssl-key", default=None)
    parser.add_argument("--allow-insecure-ws", action="store_true", default=None)
    parser.add_argument("--bootstrap-admin", action="store_true", default=False)
    args = parser.parse_args()

    config_path = Path(args.config) if args.config else None
    if config_path and not config_path.exists() and args.config == "config.toml":
        config_path = None
    config = load_config(config_path)

    host = args.host or config.server.bind_ip
    port = args.port or config.server.port
    allow_insecure_ws = config.network.allow_insecure_ws
    if args.allow_insecure_ws is True:
        allow_insecure_ws = True

    ssl_cert = (
        args.ssl_cert if args.ssl_cert is not None else config.tls.cert_file or None
    )
    ssl_key = args.ssl_key if args.ssl_key is not None else config.tls.key_file or None
    state_file, auth_db_path = resolve_storage_paths(config, config_path)

    if not allow_insecure_ws and (not ssl_cert or not ssl_key):
        raise SystemExit(
            "TLS is required when insecure ws is disabled. Set tls.cert_file/tls.key_file in config.toml."
        )

    auth_secret = os.getenv("CHGRID_AUTH_SECRET", "").strip()
    if not auth_secret:
        raise SystemExit("CHGRID_AUTH_SECRET is required.")
    host_origin = os.getenv("CHGRID_HOST_ORIGIN", "").strip()
    if not host_origin:
        raise SystemExit("CHGRID_HOST_ORIGIN is required.")
    try:
        host_origin = normalize_origin(host_origin, field_name="CHGRID_HOST_ORIGIN")
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc
    livekit_url = os.getenv("LIVEKIT_URL", "").strip()
    if not livekit_url:
        raise SystemExit("LIVEKIT_URL is required.")
    livekit_api_key = os.getenv("LIVEKIT_API_KEY", "").strip()
    livekit_api_secret = os.getenv("LIVEKIT_API_SECRET", "").strip()
    if not livekit_api_key or not livekit_api_secret:
        raise SystemExit("LIVEKIT_API_KEY and LIVEKIT_API_SECRET are required.")
    auth_db_path.parent.mkdir(parents=True, exist_ok=True)

    logging.basicConfig(
        level=getattr(logging, config.logging.level.upper(), logging.INFO),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    if args.bootstrap_admin:
        auth_service = AuthService(
            db_path=auth_db_path,
            token_hash_secret=auth_secret,
            password_min_length=config.auth.password_min_length,
            password_max_length=config.auth.password_max_length,
            username_min_length=config.auth.username_min_length,
            username_max_length=config.auth.username_max_length,
        )
        try:
            print(
                "Username rules: "
                f"{auth_service.username_min_length}-{auth_service.username_max_length} chars, "
                "lowercase letters, numbers, underscore, dash."
            )
            print(
                "Password rules: "
                f"{auth_service.password_min_length}-{auth_service.password_max_length} chars."
            )
            if auth_service.has_admin():
                print("An admin account already exists.")
                return

            def prompt_create_admin() -> bool:
                while True:
                    username = input("Admin username: ").strip()
                    normalized_username = normalize_username(username)
                    try:
                        auth_service._validate_username(normalized_username)
                    except AuthError as exc:
                        print(f"Invalid username: {exc}")
                        continue

                    password = getpass("Admin password: ")
                    try:
                        auth_service._validate_password(password)
                    except AuthError as exc:
                        print(f"Invalid password: {exc}")
                        continue

                    password_confirm = getpass("Re-enter admin password: ")
                    if password != password_confirm:
                        print("Passwords do not match.")
                        continue

                    email = input("Admin email (optional): ").strip() or None
                    try:
                        created = auth_service.bootstrap_admin(
                            normalized_username, password, email=email
                        )
                        print(f"Admin created: {created.username}")
                        return True
                    except AuthError as exc:
                        print(f"Could not create admin: {exc}")
                        if auth_service.has_admin():
                            return False

            def prompt_promote_existing_admin() -> bool:
                users = auth_service.list_users_for_admin()
                if not users:
                    print("No existing users found; create a new admin instead.")
                    return False
                print("Existing users:")
                for user in users:
                    print(f"  - {user['username']} ({user['role']}, {user['status']})")
                while True:
                    username = input("Existing username to promote: ").strip()
                    if not username:
                        print("Username is required.")
                        continue
                    try:
                        normalized = normalize_username(username)
                        auth_service.set_user_role(normalized, "admin")
                        print(f"Admin promoted: {normalized}")
                        return True
                    except AuthError as exc:
                        print(f"Could not promote user: {exc}")

            if auth_service.list_users_for_admin():
                print("No admin account found. Choose bootstrap mode:")
                print("  1) Promote existing account to admin")
                print("  2) Create new admin account")
                while True:
                    choice = input("Select [1/2]: ").strip()
                    if choice == "1":
                        if prompt_promote_existing_admin():
                            break
                        print("Falling back to new admin creation.")
                        if prompt_create_admin():
                            break
                        continue
                    if choice == "2":
                        if prompt_create_admin():
                            break
                        continue
                    print("Please select 1 or 2.")
            else:
                prompt_create_admin()
        finally:
            auth_service.close()
        return
    server = SignalingServer(
        host,
        port,
        ssl_cert,
        ssl_key,
        auth_db_path=auth_db_path,
        auth_token_hash_secret=auth_secret,
        password_min_length=config.auth.password_min_length,
        password_max_length=config.auth.password_max_length,
        username_min_length=config.auth.username_min_length,
        username_max_length=config.auth.username_max_length,
        max_message_size=config.network.max_message_bytes,
        state_file=state_file,
        grid_size=config.world.grid_size,
        start_square=config.world.start_square,
        motd=config.server.motd,
        hearing_radius=config.world.hearing_radius,
        structure_presets={
            preset_id: {
                "title": preset.title,
                "movementBlocked": preset.movement_blocked,
                "soundTransmission": preset.sound_transmission,
                "occlusionLowpassHz": preset.occlusion_lowpass_hz,
                "height": preset.height,
                "contactSound": preset.contact_sound,
            }
            for preset_id, preset in config.world.structure_presets.items()
        },
        state_save_debounce_ms=config.storage.state_save_debounce_ms,
        state_save_max_delay_ms=config.storage.state_save_max_delay_ms,
        host_origin=host_origin,
        base_path=config.server.base_path,
        grid_name=config.server.grid_name,
        welcome_message=config.server.welcome_message,
        livekit_url=livekit_url,
        livekit_api_key=livekit_api_key,
        livekit_api_secret=livekit_api_secret,
        livekit_room_name=config.livekit.room_name,
        max_carried_items=config.items.max_carried_items,
        max_items_per_user=config.items.max_items_per_user,
        rate_limits=config.rate_limits,
    )
    asyncio.run(server.start())
