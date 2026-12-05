"""Deliver packet objects to individual clients or a shared client roster."""

from __future__ import annotations

import asyncio
import json
import logging
import inspect
from collections.abc import Awaitable
from typing import Callable, Protocol, TypeVar

from websockets.asyncio.server import ServerConnection

from .client import ClientConnection
from .models import SessionReplacedPacket

LOGGER = logging.getLogger(__name__)
T = TypeVar("T")


class Transport(Protocol):
    """Adapter that delivers one packet object to one client."""

    async def deliver(self, client: ClientConnection, packet: object) -> bool:
        """Return whether the packet was written to the given client."""
        ...


class WebsocketTransport:
    """Serialize packets to websockets while isolating per-client failures."""

    def __init__(self, send_timeout_seconds: float = 5.0) -> None:
        """Set how long one send may wait for a client to accept data."""

        self.send_timeout_seconds = send_timeout_seconds

    async def deliver(self, client: ClientConnection, packet: object) -> bool:
        """Send JSON and report whether the socket write completed.

        A send that cannot finish within the timeout means the client has
        stopped reading. Its connection is aborted so that broadcasts, which
        wait for every recipient, keep flowing to everyone else.
        """

        if client.websocket is None:
            LOGGER.debug("send skipped: client %s has no websocket", client.id)
            return False
        try:
            if hasattr(packet, "model_dump"):
                data = packet.model_dump(exclude_none=True)
            else:
                data = packet
            async with asyncio.timeout(self.send_timeout_seconds):
                await client.websocket.send(json.dumps(data))
            return True
        except TimeoutError:
            LOGGER.warning("send timed out; dropping stalled client %s", client.id)
            client.websocket.transport.abort()
        except Exception as exc:
            LOGGER.debug("send failure: %s", exc)
        return False


class RecordingTransport:
    """Record typed packet objects by recipient id and delivery order."""

    def __init__(self) -> None:
        """Start with no recorded deliveries."""

        self._packets: dict[str, list[object]] = {}
        self._deliveries: list[tuple[ClientConnection, object]] = []

    async def deliver(self, client: ClientConnection, packet: object) -> bool:
        """Record the packet as a successful write to the given client."""

        self._packets.setdefault(client.id, []).append(packet)
        self._deliveries.append((client, packet))
        return True

    def packets_to(self, client: ClientConnection) -> list[object]:
        """Return the client's packets in delivery order."""

        return list(self._packets.get(client.id, []))

    def packets_of_type(
        self, client: ClientConnection, packet_type: type[T]
    ) -> list[T]:
        """Return the client's packets matching the requested type in order."""

        return [
            packet
            for packet in self.packets_to(client)
            if isinstance(packet, packet_type)
        ]

    def last_packet_of_type(self, client: ClientConnection, packet_type: type[T]) -> T:
        """Return the last matching packet, asserting that one was delivered."""

        packets = self.packets_of_type(client, packet_type)
        if not packets:
            raise AssertionError("No packet of the requested type was delivered.")
        return packets[-1]

    def all_deliveries(self) -> list[tuple[ClientConnection, object]]:
        """Return recipient and packet pairs in delivery order."""

        return list(self._deliveries)

    def clear(self) -> None:
        """Discard all recipient and delivery records."""

        self._packets.clear()
        self._deliveries.clear()


class Delivery:
    """Send and broadcast through a transport using a shared roster reference."""

    def __init__(
        self,
        transport: Transport,
        roster: dict[ServerConnection, ClientConnection],
    ) -> None:
        """Bind a transport and the server-owned mutable roster."""

        self.transport = transport
        self.roster = roster
        self.pending_admissions: dict[ServerConnection, ClientConnection] = {}
        self._projections: dict[
            type,
            list[
                Callable[
                    [ClientConnection, object], object | Awaitable[object | None] | None
                ]
            ],
        ] = {}

    def register_projection(
        self,
        packet_types: tuple[type, ...],
        projector: Callable[
            [ClientConnection, object], object | Awaitable[object | None] | None
        ],
    ) -> None:
        """Attach recipient-specific follow-up state to explicitly selected events."""
        for packet_type in packet_types:
            self._projections.setdefault(packet_type, []).append(projector)

    async def send(self, client: ClientConnection, packet: object) -> None:
        """Deliver one packet, including to clients outside the roster."""

        await self.try_send(client, packet)

    async def try_send(self, client: ClientConnection, packet: object) -> bool:
        """Report whether a targeted packet's socket write completed."""

        barrier = client.admission_barrier
        if barrier is not None:
            await barrier.wait()
            if not client.world_ready and not isinstance(packet, SessionReplacedPacket):
                return False
        if client.session_replaced and not isinstance(packet, SessionReplacedPacket):
            return False
        delivered = await self.transport.deliver(client, packet)
        if delivered:
            await self._project(client, packet)
        return delivered

    async def admit(self, client: ClientConnection, packet: object) -> bool:
        """Write the reserved first snapshot before releasing this recipient's updates.

        Only the raw write holds the admission barrier. Projections can send
        further packets through ordinary delivery after that barrier is released.
        """
        barrier = client.admission_barrier
        if barrier is None:
            raise RuntimeError("Reserve admission before delivering its snapshot.")
        delivered = False
        try:
            delivered = await self.transport.deliver(client, packet)
        finally:
            client.world_ready = delivered and not client.revoked
            if client.world_ready:
                self.roster[client.websocket] = client
            self.pending_admissions.pop(client.websocket, None)
            client.admission_barrier = None
            barrier.set()
        if delivered and client.world_ready:
            await self._project(client, packet)
        return delivered and client.world_ready

    async def _project(self, client: ClientConnection, packet: object) -> None:
        for projector in tuple(self._projections.get(type(packet), ())):
            projected = projector(client, packet)
            if inspect.isawaitable(projected):
                projected = await projected
            if projected is not None and not client.session_replaced:
                await self.transport.deliver(client, projected)

    async def broadcast(
        self, packet: object, exclude: ClientConnection | None = None
    ) -> None:
        """Deliver concurrently to roster clients except the excluded object."""

        recipients = [
            client
            for client in (*self.roster.values(), *self.pending_admissions.values())
            if client is not exclude
        ]
        if not recipients:
            return
        await asyncio.gather(*(self.try_send(client, packet) for client in recipients))
