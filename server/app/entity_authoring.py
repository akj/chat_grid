"""Shared revision-bound authoring flow for travelators and inclines.

Both kinds offer the same stateless draft previews, live edits of existing
entities bound to the revision the builder saw, creation from a draft and
confirmed deletion. Each kind supplies its own field projection and packets.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Generic, Literal, TypeVar

from pydantic import BaseModel

from . import builder_list
from .builder_authoring import revision
from .client import ClientConnection
from .models import (
    BasePacket,
    Incline,
    InclineAuthoringPacket,
    Travelator,
    TravelatorAuthoringPacket,
)

if TYPE_CHECKING:
    from .server import SignalingServer

Entity = TypeVar("Entity", Travelator, Incline)
AuthoringAction = Literal["new", "inspect", "set", "create"]


def draft_values(entity: BaseModel) -> dict[str, object]:
    """Share the live schema with previews, excluding identity and list presentation."""
    return entity.model_dump(exclude={"id", "sortKey", "listEntry"})


@dataclass(frozen=True)
class AuthoredKind(Generic[Entity]):
    """Everything the shared flow needs to author one kind of world entity.

    `guard` may reject an otherwise valid edit (`edited`) or deletion (`None`)
    of a live entity because of runtime state such as people standing on it.
    """

    noun: str
    error: type[ValueError]
    entities: Callable[[], Mapping[str, Entity]]
    add: Callable[[Mapping[str, object]], Entity]
    update: Callable[[str, Mapping[str, object]], Entity]
    remove: Callable[[str], Entity]
    candidate: Callable[[Mapping[str, object]], Entity]
    new_draft: Callable[[int, int, int], Entity]
    project: Callable[..., list[dict]]
    set_field: Callable[[Entity, str | None, object, str | None], Entity]
    upsert: Callable[[Entity], BasePacket]
    removed: Callable[[str], BasePacket]
    result: Callable[..., BasePacket]
    action_result: Callable[..., BasePacket]
    guard: Callable[[Entity, Entity | None], None] = lambda current, edited: None

    @property
    def plural(self) -> str:
        """Return the plural noun used in shared messages."""
        return f"{self.noun}s"


async def handle(
    server: SignalingServer,
    client: ClientConnection,
    kind: AuthoredKind[Entity],
    packet: TravelatorAuthoringPacket | InclineAuthoringPacket,
    entity_id: str | None,
) -> None:
    """Project stateless previews or persist one revision-bound semantic edit."""
    noun, error = kind.noun, kind.error
    title = noun.capitalize()
    entity: Entity | None = None
    existing = entity_id is not None
    ok = False
    message = ""
    try:
        if not server._client_has_permission(client, "world.structure.edit"):
            raise error(f"Not authorized to edit world {kind.plural}.")
        if entity_id is not None:
            entity = kind.entities().get(entity_id)
            if entity is None:
                raise error(f"{title} not found.")
        if packet.action == "new":
            if existing or packet.draft is not None:
                raise error(f"A new {noun} starts at your current position.")
            entity = kind.new_draft(client.x, client.y, client.z)
        elif packet.action == "inspect":
            if entity is None:
                raise error(f"Choose {_article(noun)} {noun} to inspect.")
        elif packet.action == "set":
            if entity is not None and packet.expectedRevision != revision(entity):
                raise error(
                    f"This {noun} changed. Review its current values and try again."
                )
            base = entity or kind.candidate(packet.draft or {})
            if entity is None:
                entity = base
            edited = kind.set_field(base, packet.field, packet.value, packet.operation)
            if entity_id is not None:
                kind.guard(base, edited)
                if not server._consume_rate_limit(client, "item_updates"):
                    raise error(
                        f"You are changing {kind.plural} too quickly. Please wait a moment."
                    )
                entity = kind.update(entity_id, draft_values(edited))
            else:
                entity = edited
        else:
            if existing:
                raise error(
                    f"Creating {_article(noun)} {noun} requires a draft, not an existing ID."
                )
            edited = kind.candidate(packet.draft or {})
            if not server._consume_rate_limit(client, "item_changes"):
                raise error(
                    f"You are changing {kind.plural} too quickly. Please wait a moment."
                )
            entity = kind.add(draft_values(edited))
            existing = True
        if existing and packet.action in ("set", "create"):
            server._request_state_save()
            await server.delivery.broadcast(
                kind.upsert(builder_list.with_sort_key(entity))
            )
        ok = True
    except (ValueError, TypeError) as exc:
        message = str(exc)
    target_id = entity.id if existing and entity is not None else entity_id
    if existing and entity is not None:
        # Broadcasting yields to other builders. Never return a projection
        # older than an upsert this caller could already have received.
        entity = kind.entities().get(entity.id)
        if entity is None:
            ok = False
            message = f"{title} no longer exists."
    await server.delivery.send(
        client,
        kind.result(
            action=packet.action,
            requestId=packet.requestId,
            ok=ok,
            message=message,
            entity_id=target_id,
            draft=draft_values(entity) if entity is not None else None,
            fields=kind.project(entity, existing=existing)
            if entity is not None
            else None,
            revision=revision(entity) if existing and entity is not None else None,
        ),
    )


async def delete(
    server: SignalingServer,
    client: ClientConnection,
    kind: AuthoredKind[Entity],
    *,
    entity_id: str,
    expected_revision: str | None,
    request_id: str | None,
) -> None:
    """Remove one entity the builder confirmed at its current revision."""
    try:
        if not server._client_has_permission(client, "world.structure.edit"):
            raise kind.error(f"Not authorized to edit world {kind.plural}.")
        if not server._consume_rate_limit(client, "item_changes"):
            raise kind.error(
                f"You are changing {kind.plural} too quickly. Please wait a moment."
            )
        current = kind.entities().get(entity_id)
        if current is None:
            raise kind.error(f"{kind.noun.capitalize()} not found.")
        if expected_revision != revision(current):
            raise kind.error(
                "This object changed. Review its current values and try again."
            )
        kind.guard(current, None)
        removed = kind.remove(entity_id)
        server._request_state_save()
        await server.delivery.broadcast(kind.removed(removed.id))
    except kind.error as exc:
        ok, message = False, str(exc)
    else:
        ok, message = True, f"Deleted {removed.name}."
    await server.delivery.send(
        client,
        kind.action_result(
            ok=ok,
            action="delete",
            message=message,
            entity_id=entity_id,
            requestId=request_id,
        ),
    )


def _article(noun: str) -> str:
    return "an" if noun[0] in "aeiou" else "a"
