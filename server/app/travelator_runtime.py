"""Server-owned moving-sidewalk boarding and independent timed movement."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
import logging

from .client import ClientConnection
from .models import Travelator
from .runtime_tasks import cancel_and_join
from .travelator_service import TravelatorService
from .world_gate import WorldMutationGate

LOGGER = logging.getLogger("chgrid.server.travelators")


@dataclass
class _Rider:
    """Keep one belt clock independent of the player's manual walking budget."""

    belt_id: str | None
    last_step_ms: int
    generation: int


class TravelatorRuntime:
    """Observe canonical landings and push riders through normal world validation."""

    def __init__(
        self,
        service: TravelatorService,
        *,
        clients: Callable[[], Iterable[ClientConnection]],
        now_ms: Callable[[], int],
        eligible: Callable[[ClientConnection], bool],
        advance: Callable[[ClientConnection, Travelator], Awaitable[None]],
        publish: Callable[[ClientConnection], Awaitable[None]],
        gate: WorldMutationGate,
    ) -> None:
        """Bind the shared world rules and delivery, with injectable test time."""
        self.service = service
        self.clients = clients
        self.now_ms = now_ms
        self.eligible = eligible
        self.advance = advance
        self.publish = publish
        self.gate = gate
        self._riders: dict[str, _Rider] = {}
        self._task: asyncio.Task[None] | None = None

    @property
    def running(self) -> bool:
        """Whether periodic movement is running."""
        return self._task is not None and not self._task.done()

    def start(self) -> None:
        """Start one server clock for all riders."""
        if not self.running:
            self._task = asyncio.create_task(self._run())

    def stop(self) -> Awaitable[None]:
        """Retire movement and clear transient boarding on shutdown or restore."""
        task, self._task = self._task, None
        self._riders.clear()
        for client in self.clients():
            client.riding_travelator_id = None
        return cancel_and_join([task] if task is not None else [])

    def release_client(self, client: ClientConnection) -> None:
        """Forget transient movement when a connection leaves the world."""
        self._riders.pop(client.id, None)
        client.riding_travelator_id = None

    def observe(self, client: ClientConnection, now_ms: int) -> bool:
        """Reconcile boarding after any canonical move; return whether it changed."""
        previous = client.riding_travelator_id
        rider = self._riders.get(client.id)
        if rider is None or rider.generation != client.motion_generation:
            rider = _Rider(None, now_ms, client.motion_generation)
            self._riders[client.id] = rider
        belt = (
            self.service.at(client.x, client.y, client.z)
            if self.eligible(client)
            else None
        )
        entrance = belt is not None and (client.x, client.y) == (
            belt.startX,
            belt.startY,
        )
        active_id = (
            belt.id
            if belt is not None and (rider.belt_id == belt.id or not entrance)
            else None
        )
        if active_id != rider.belt_id:
            client.blocked_travelator_contact = None
            rider.belt_id = active_id
            rider.last_step_ms = now_ms
        client.riding_travelator_id = active_id
        return previous != active_id

    async def tick(self) -> None:
        """Try at most one due step per rider, never catching up missed time."""
        async with self.gate.operation():
            await self._tick()

    async def _tick(self) -> None:
        now = self.now_ms()
        clients = list(self.clients())
        present = {client.id for client in clients}
        for client_id in self._riders.keys() - present:
            del self._riders[client_id]
        for client in clients:
            if self.observe(client, now):
                await self.publish(client)
            rider = self._riders.get(client.id)
            if rider is None:
                continue
            belt = self.service.travelators.get(rider.belt_id or "")
            if belt is None or now - rider.last_step_ms < round(
                belt.secondsPerSquare * 1000
            ):
                continue
            rider.last_step_ms = now
            await self.advance(client, belt)

    async def _run(self) -> None:
        while True:
            await asyncio.sleep(0.02)
            try:
                await self.tick()
            except Exception:
                LOGGER.exception("Travelator tick failed")
