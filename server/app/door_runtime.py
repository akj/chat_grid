"""Door operations, PIN sessions and unlock deadlines for authored walls."""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
import logging
from typing import Literal
import uuid

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError

from .door_actions import available_actions as available_door_actions
from .runtime_tasks import cancel_and_join
from .client import ClientConnection
from .models import DoorActionPacket, DoorActionResultPacket, WallDoor, WallStructure
from .structure_service import StructureError, StructureService
from .door_policy import PIN_MAX_LENGTH, PIN_POLICY, KEYPAD_IDLE_TIMEOUT_MS, valid_pin

LOGGER = logging.getLogger("chgrid.server.doors")
KeypadAction = Literal["lock", "unlock"]


@dataclass
class KeypadSession:
    """Hold one player's partial input until submission or inactivity."""

    client: ClientConnection
    wall_id: str
    action: KeypadAction
    revision: int
    last_input_ms: int
    session_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    digits: str = field(default="", repr=False)
    checking: bool = False
    opening_request_id: str | None = None


class DoorRuntime:
    """Operate shared doors and keep temporary keypad input out of world state."""

    def __init__(
        self,
        structures: StructureService,
        *,
        now_ms: Callable[[], int],
        publish: Callable[[WallStructure], Awaitable[None]],
        notify: Callable[[ClientConnection, DoorActionResultPacket], Awaitable[None]],
        sound: Callable[
            [WallStructure, WallDoor, bool, ClientConnection], Awaitable[None]
        ],
    ) -> None:
        """Bind wall storage and existing delivery without owning a transport."""

        self.structures = structures
        self.now_ms = now_ms
        self.publish = publish
        self.notify = notify
        self.sound = sound
        self.sessions: dict[str, KeypadSession] = {}
        self.failures: dict[str, deque[int]] = {}
        self._task: asyncio.Task[None] | None = None
        # Short gameplay PINs have inherently low entropy. Keep only salted
        # verifiers in the private world file and bound online attempts below.
        self._hasher = PasswordHasher(time_cost=2, memory_cost=8192, parallelism=1)
        self._hash_slots = asyncio.Semaphore(2)

    @property
    def running(self) -> bool:
        """Whether the periodic deadline loop is active."""
        return self._task is not None and not self._task.done()

    def start(self) -> None:
        """Run deadline reconciliation while the server is serving."""

        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._run())

    def stop(self) -> Awaitable[None]:
        """Cancel transient keypad work before shutdown."""

        task = self._task
        self._task = None
        self.sessions.clear()
        return cancel_and_join([task] if task is not None else [])

    def release_client(self, client: ClientConnection) -> None:
        """Discard partial entry when a client disconnects."""

        for door_id, session in list(self.sessions.items()):
            if session.client is client:
                del self.sessions[door_id]

    async def _run(self) -> None:
        while True:
            await asyncio.sleep(0.25)
            try:
                await self.expire()
            except Exception:
                LOGGER.exception("door deadline reconciliation failed")

    def _find(
        self, wall_id: str, door_id: str | None
    ) -> tuple[WallStructure, WallDoor]:
        wall = self.structures.structures.get(wall_id)
        if wall is None:
            raise StructureError("Wall not found.")
        door = next((door for door in wall.doors if door.id == door_id), None)
        if door is None:
            raise StructureError("Door not found.")
        return wall, door

    def _result(
        self,
        packet: DoorActionPacket,
        message: str,
        *,
        ok: bool = True,
        keypad: KeypadAction | None = None,
        session_id: str | None = None,
    ) -> DoorActionResultPacket:
        session = self.sessions.get(packet.doorId or "")
        return DoorActionResultPacket(
            type="door_action_result",
            ok=ok,
            action=packet.action,
            message=message,
            structureId=packet.structureId,
            doorId=packet.doorId,
            requestId=packet.requestId,
            keypadSessionId=session_id,
            keypadActive=keypad is not None,
            keypadAction=keypad,
            keypadPolicy=PIN_POLICY if keypad else None,
            keypadDeadlineMs=session.last_input_ms + KEYPAD_IDLE_TIMEOUT_MS
            if keypad and session
            else None,
        )

    def available_actions(self, client: ClientConnection) -> list[dict]:
        """Return canonical adjacent door choices for one player."""
        return available_door_actions(self.structures, client)

    async def expire(self) -> None:
        """Release abandoned keypads and relock expired doors without moving them."""

        now = self.now_ms()
        for door_id, session in list(self.sessions.items()):
            try:
                wall, door = self._find(session.wall_id, door_id)
                self.structures.door_side(wall, door, session.client)
                active = (
                    session.revision == door.revision
                    and now - session.last_input_ms < KEYPAD_IDLE_TIMEOUT_MS
                )
            except StructureError:
                active = False
            if not active and self.sessions.get(door_id) is session:
                del self.sessions[door_id]
                await self.notify(
                    session.client,
                    DoorActionResultPacket(
                        type="door_action_result",
                        ok=False,
                        action="keypad_cancel",
                        message="Keypad timed out."
                        if now - session.last_input_ms >= KEYPAD_IDLE_TIMEOUT_MS
                        else "Keypad entry ended.",
                        structureId=session.wall_id,
                        doorId=door_id,
                        keypadSessionId=session.session_id,
                    ),
                )
        for wall in list(self.structures.structures.values()):
            if self.structures.structures.get(wall.id) is not wall:
                continue
            changed = False
            for door in wall.doors:
                if door.unlockDeadlineMs is not None and now >= door.unlockDeadlineMs:
                    door.isLocked = door.unlockMode == "keypad"
                    door.unlockDeadlineMs = None
                    door.revision += 1
                    changed = True
            if changed:
                await self.publish(wall)
        for key, failures in list(self.failures.items()):
            while failures and failures[0] <= now - 30_000:
                failures.popleft()
            if not failures:
                del self.failures[key]

    async def handle(
        self,
        client: ClientConnection,
        packet: DoorActionPacket,
        *,
        can_edit: Callable[[], bool],
    ) -> DoorActionResultPacket:
        """Validate one action and publish the canonical wall before its result."""

        await self.expire()
        if packet.action in {"add", "update", "remove"}:
            if not can_edit():
                raise StructureError("Not authorized to edit world structures.")
            return await self._edit(packet, can_edit)
        wall, door = self._find(packet.structureId, packet.doorId)
        side = self.structures.door_side(wall, door, client)
        if packet.revision is not None and packet.revision != door.revision:
            raise StructureError("Door changed. Try again.")
        if packet.action == "interact":
            if packet.manualLock:
                operation = "unlock" if door.isLocked else "lock"
            else:
                operation = "close" if door.isOpen else "open"
            packet = packet.model_copy(update={"action": operation})
        if packet.action == "keypad_cancel":
            session = self.sessions.get(door.id)
            if session is not None and session.client is client:
                supplied = packet.keypadSessionId or packet.interactionRequestId
                expected = (
                    session.session_id
                    if packet.keypadSessionId
                    else session.opening_request_id
                )
                if not supplied or supplied != expected:
                    raise StructureError("Keypad session changed. Try again.")
                del self.sessions[door.id]
            return self._result(packet, "Cancelled.", session_id=packet.keypadSessionId)
        if packet.action == "keypad_digit":
            return self._digit(packet, self._entry_session(client, packet, door))
        if packet.action == "keypad_submit":
            return await self._submit(
                client, packet, wall, door, self._entry_session(client, packet, door)
            )
        if packet.action == "open":
            protected = door.keypadSides in {"both", side}
            if door.isLocked and protected:
                if door.pinRequiredFor in {"both", "unlock"}:
                    return self._begin(client, packet, door, "unlock")
                self._set_lock(door, "unlock")
                await self.publish(wall)
                return self._result(packet, "Unlocked. Press Enter to open.")
            if not door.isOpen:
                door.isOpen = True
                door.revision += 1
                await self.publish(wall)
                await self.sound(wall, door, True, client)
            return self._result(packet, f"{door.title} open.")
        if packet.action == "close":
            if door.isOpen:
                door.isOpen = False
                door.revision += 1
                await self.publish(wall)
                await self.sound(wall, door, False, client)
            return self._result(packet, f"{door.title} closed.")
        if packet.action not in {"lock", "unlock", "keypad_begin"}:
            raise StructureError("Unknown door action.")
        action: KeypadAction = (
            packet.keypadAction or "unlock"
            if packet.action == "keypad_begin"
            else "lock"
            if packet.action == "lock"
            else "unlock"
        )
        if action == "lock" and door.isOpen:
            raise StructureError("Close the door before locking it.")
        if door.unlockMode != "keypad" or not door.hasPin:
            raise StructureError("This door has no keypad lock.")
        needs_pin = door.pinRequiredFor in {"both", action}
        if (
            action == "unlock"
            and side not in {door.keypadSides}
            and door.keypadSides != "both"
        ):
            needs_pin = False
        if needs_pin:
            return self._begin(client, packet, door, action)
        if door.isLocked == (action == "lock"):
            return self._result(
                packet, "Already locked." if door.isLocked else "Already unlocked."
            )
        self._set_lock(door, action)
        await self.publish(wall)
        return self._result(
            packet, "Locked." if action == "lock" else "Unlocked. Press Enter to open."
        )

    def _begin(
        self,
        client: ClientConnection,
        packet: DoorActionPacket,
        door: WallDoor,
        action: KeypadAction,
    ) -> DoorActionResultPacket:
        if not self._attempt_allowed(client, door):
            raise StructureError("Too many PIN attempts. Please wait.")
        current = self.sessions.get(door.id)
        if current is not None:
            if current.client is not client:
                raise StructureError("Keypad in use.")
            # Repeated Enter preserves the original inactivity deadline.
            current.opening_request_id = packet.requestId
            return self._result(
                packet,
                PIN_POLICY["entryPrompt"],
                keypad=current.action,
                session_id=current.session_id,
            )
        self.sessions[door.id] = KeypadSession(
            client,
            packet.structureId,
            action,
            door.revision,
            self.now_ms(),
            opening_request_id=packet.requestId,
        )
        return self._result(
            packet,
            PIN_POLICY["entryPrompt"],
            keypad=action,
            session_id=self.sessions[door.id].session_id,
        )

    def _attempt_allowed(self, client: ClientConnection, door: WallDoor) -> bool:
        owner_key = f"{door.id}:{client.user_id or client.id}"
        return (
            len(self.failures.get(owner_key, ())) < 5
            and len(self.failures.get(door.id, ())) < 20
        )

    def _entry_session(
        self,
        client: ClientConnection,
        packet: DoorActionPacket,
        door: WallDoor,
    ) -> KeypadSession:
        session = self.sessions.get(door.id)
        if session is None or session.client is not client:
            raise StructureError(
                "Start keypad entry first." if session is None else "Keypad in use."
            )
        if packet.keypadSessionId != session.session_id:
            raise StructureError("Keypad session changed. Try again.")
        if (
            not client.authenticated
            or not client.world_ready
            or session.revision != door.revision
        ):
            raise StructureError("Door or keypad session changed. Try again.")
        if session.checking:
            raise StructureError("PIN submission is already being checked.")
        return session

    def _digit(
        self, packet: DoorActionPacket, session: KeypadSession
    ) -> DoorActionResultPacket:
        if (
            packet.digit is None
            or len(packet.digit) != 1
            or packet.digit not in "0123456789"
        ):
            raise StructureError("Enter one digit.")
        if len(session.digits) >= PIN_MAX_LENGTH:
            return self._result(
                packet,
                "PIN is full. Submit it or cancel.",
                keypad=session.action,
                session_id=session.session_id,
            )
        session.digits += packet.digit
        session.last_input_ms = self.now_ms()
        return self._result(
            packet,
            "PIN is full. Submit it or cancel."
            if len(session.digits) == PIN_MAX_LENGTH
            else "Digit added.",
            keypad=session.action,
            session_id=session.session_id,
        )

    async def _submit(
        self,
        client: ClientConnection,
        packet: DoorActionPacket,
        wall: WallStructure,
        door: WallDoor,
        session: KeypadSession,
    ) -> DoorActionResultPacket:
        """Verify only on an explicit, session-scoped submit action."""
        if not valid_pin(session.digits):
            return self._result(
                packet,
                PIN_POLICY["invalidMessage"],
                ok=False,
                keypad=session.action,
                session_id=session.session_id,
            )
        if not self._attempt_allowed(client, door):
            self.sessions.pop(door.id, None)
            raise StructureError("Too many PIN attempts. Please wait.")
        session.checking = True
        try:
            async with self._hash_slots:
                await asyncio.to_thread(
                    self._hasher.verify,
                    self.structures.door_pins[door.id],
                    session.digits,
                )
        except (VerificationError, KeyError):
            if self.sessions.get(door.id) is session:
                del self.sessions[door.id]
            now = self.now_ms()
            for key in (door.id, f"{door.id}:{client.user_id or client.id}"):
                self.failures.setdefault(key, deque()).append(now)
            raise StructureError("Incorrect PIN.") from None
        if (
            self.sessions.get(door.id) is not session
            or self.structures.structures.get(wall.id) is not wall
            or door.revision != session.revision
            or not client.authenticated
            or not client.world_ready
        ):
            raise StructureError("Door or keypad session changed. Try again.")
        self.sessions.pop(door.id, None)
        self.structures.door_side(wall, door, client)
        if session.action == "lock" and door.isOpen:
            raise StructureError("Close the door before locking it.")
        self._set_lock(door, session.action)
        await self.publish(wall)
        return self._result(
            packet,
            "Locked." if session.action == "lock" else "Unlocked. Press Enter to open.",
            session_id=session.session_id,
        )

    def _set_lock(self, door: WallDoor, action: KeypadAction) -> None:
        door.isLocked = action == "lock"
        door.unlockDeadlineMs = (
            self.now_ms() + door.unlockTimeoutSeconds * 1000
            if action == "unlock" and door.unlockTimeoutSeconds > 0
            else None
        )
        door.revision += 1

    async def _edit(
        self, packet: DoorActionPacket, can_edit: Callable[[], bool]
    ) -> DoorActionResultPacket:
        wall = self.structures.structures.get(packet.structureId)
        if wall is None:
            raise StructureError("Wall not found.")
        before = wall.model_dump()
        updated = wall.model_copy(deep=True)
        if packet.action == "add":
            if packet.offset is None:
                raise StructureError("Choose a wall edge for the door.")
            door = WallDoor(
                id=str(uuid.uuid4()), offset=packet.offset, title=packet.title or "Door"
            )
            updated.doors.append(door)
        else:
            _, original = self._find(wall.id, packet.doorId)
            if packet.revision is not None and packet.revision != original.revision:
                raise StructureError("Door changed. Try again.")
            door = next(door for door in updated.doors if door.id == packet.doorId)
        if packet.action == "remove":
            updated.doors.remove(door)
            message = "Door removed."
        else:
            message = "Door saved."
            was_keypad = door.unlockMode == "keypad"
            had_pin = door.hasPin
            if packet.pin and not valid_pin(packet.pin):
                raise StructureError(PIN_POLICY["invalidMessage"])
            for name in (
                "title",
                "unlockMode",
                "keypadSides",
                "pinRequiredFor",
                "unlockTimeoutSeconds",
            ):
                value = getattr(packet, name)
                if value is not None:
                    if name == "title":
                        value = str(value).strip()
                        if not value:
                            raise StructureError("Enter a door name.")
                    setattr(door, name, value)
            if packet.pin is not None:
                door.hasPin = bool(packet.pin)
                door.unlockMode = "keypad" if packet.pin else "none"
            if door.unlockMode == "keypad" and not door.hasPin:
                raise StructureError(
                    f"Set a {PIN_POLICY['label'].lower()} before enabling keypad mode."
                )
            if door.unlockMode == "keypad" and not was_keypad:
                if (
                    not had_pin
                    and door.unlockTimeoutSeconds == 0
                    and packet.unlockTimeoutSeconds is None
                ):
                    door.unlockTimeoutSeconds = 10
                door.isLocked = True
                door.unlockDeadlineMs = None
                message = "Keypad enabled. Door locked."
            if door.unlockMode == "none":
                door.isLocked = False
                door.unlockDeadlineMs = None
            elif (
                door.unlockDeadlineMs is not None
                and packet.unlockTimeoutSeconds is not None
            ):
                door.unlockDeadlineMs = (
                    self.now_ms() + door.unlockTimeoutSeconds * 1000
                    if door.unlockTimeoutSeconds
                    else None
                )
            door.revision += 1
        self.structures.validate_doors(updated)
        verifier = None
        if packet.pin:
            async with self._hash_slots:
                verifier = await asyncio.to_thread(self._hasher.hash, packet.pin)
        current = self.structures.structures.get(wall.id)
        if not can_edit() or current is not wall or wall.model_dump() != before:
            raise StructureError("Wall or permission changed. Try again.")
        if packet.action == "remove":
            self.structures.door_pins.pop(door.id, None)
        elif packet.pin is not None:
            if packet.pin:
                self.structures.door_pins[door.id] = str(verifier)
            else:
                self.structures.door_pins.pop(door.id, None)
        self.sessions.pop(door.id, None)
        self.structures.structures[wall.id] = updated
        await self.publish(updated)
        result = self._result(packet, message)
        result.doorId = door.id
        return result
