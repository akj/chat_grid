"""Canonical read-only world descriptions, target ordering and arrival discovery."""

from __future__ import annotations

import math
from typing import TYPE_CHECKING

from .acoustic_zones import client_acoustic_zone_id
from .movement import COMPASS_NAMES
from .client import ClientConnection
from .door_actions import available_actions
from .item_catalog import ITEM_TYPE_LABELS
from .item_geometry import nearest_item_cell
from .incline_service import Place
from .item_targets import nearby_items
from .models import (
    BroadcastPositionPacket,
    ItemRemovePacket,
    ItemUpsertPacket,
    Incline,
    LocationArrivalPacket,
    WelcomePacket,
    WorldItem,
    WorldReadoutEntry,
    WorldReadoutPacket,
    WorldReadoutResultPacket,
    WorldRestoredPacket,
)

if TYPE_CHECKING:
    from .server import SignalingServer


def location(
    server: SignalingServer, x: int, y: int, z: int, incline: Incline | None = None
) -> str:
    """Name containing regions smallest first, then the platform after coordinates.

    A traveler on an incline's interior belongs to its lower floor for regions,
    and the incline name takes the place of the platform name.
    """
    floor = z if incline is None else incline.lowerZ
    regions = [
        region
        for region in server.region_service.regions.values()
        if region.floorZ == floor
        and region.startX <= x <= region.endX
        and region.startY <= y <= region.endY
    ]
    regions.sort(
        key=lambda r: (
            (r.endX - r.startX + 1) * (r.endY - r.startY + 1),
            r.name.casefold(),
            r.id,
        )
    )
    elevation = str(z)
    if incline is not None and (progress := incline.progress_at(x, y)) is not None:
        elevation = f"{incline.tenths_at(progress) / 10:.1f}".removesuffix(".0")
    parts = [str(x), str(y), elevation, *(region.name for region in regions)]
    platform = (
        incline if incline is not None else server.platform_service.platform_at(x, y, z)
    )
    if platform:
        parts.append(platform.name)
    return ", ".join(parts)


def incline_of(server: SignalingServer, person: ClientConnection) -> Incline | None:
    """Return the incline whose interior this person stands on."""
    riding = server.incline_service.position(person)
    return riding[0] if riding is not None else None


def relative(actor: Place, target: Place) -> str:
    """Describe horizontal direction on this elevation using the shared compass.

    "here" is reserved for a shared place. A different surface at the same
    square and exact height is the "same square"; otherwise a ramp square over
    a floor square with the same coordinates is directly above it.
    """
    same_incline = (
        actor.incline_id is not None and actor.incline_id == target.incline_id
    )
    if actor.z != target.z and not same_incline:
        return "different floor"
    dx, dy = target.x - actor.x, target.y - actor.y
    if not dx and not dy:
        if target == actor:
            return "here"
        if target.tenths == actor.tenths:
            return "same square"
        return "directly above" if target.tenths > actor.tenths else "directly below"
    if dx == 0:
        direction = "directly north" if dy > 0 else "directly south"
    elif dy == 0:
        direction = "directly east" if dx > 0 else "directly west"
    else:
        direction = ""
    octant = math.floor(math.atan2(dx, dy) / (math.pi / 4) + 0.5) % 8
    distance = math.floor(math.hypot(dx, dy) + 0.5)
    direction = direction or COMPASS_NAMES[octant]
    if same_incline and target.tenths != actor.tenths:
        direction += ", uphill" if target.tenths > actor.tenths else ", downhill"
    return f"{distance} {'square' if distance == 1 else 'squares'} {direction}"


def item_label(item: WorldItem) -> str:
    """Describe the item using the canonical catalog label."""
    return f"{item.title} ({ITEM_TYPE_LABELS.get(item.type, item.type)})"


def format_titles(titles: list[str]) -> str:
    """Preserve the shared English carrying announcement."""
    if len(titles) < 2:
        return "".join(titles)
    if len(titles) == 2:
        return " and ".join(titles)
    return ", ".join(titles[:-1]) + ", and " + titles[-1]


def entry(
    server: SignalingServer,
    actor: ClientConnection,
    kind: str,
    key: str,
    x: int,
    y: int,
    z: int,
) -> WorldReadoutEntry:
    """Resolve identity, naming and carried titles against the current world."""
    carrying = ""
    incline = None
    target = Place.square(x, y, z)
    if kind == "item":
        label = item_label(server.items[key])
    else:
        person = next(peer for peer in server.clients.values() if peer.id == key)
        label = person.nickname
        target = server.incline_service.place(person)
        incline = server.incline_service.inclines.get(target.incline_id or "")
        titles = [item.title for item in server.item_service.find_carried_items(key)]
        if titles:
            carrying = ", carrying " + format_titles(titles)
    place = location(server, x, y, z, incline)
    direction = relative(server.incline_service.place(actor), target)
    return WorldReadoutEntry(
        id=key,
        label=label,
        x=x,
        y=y,
        z=z,
        location=place,
        direction=direction,
        carrying=carrying,
        presence="last seen now" if kind == "user" else "",
        description=f"{label}, {direction}, {place}{carrying}",
    )


def readout(
    server: SignalingServer, actor: ClientConnection, packet: WorldReadoutPacket
) -> WorldReadoutResultPacket:
    """Compute one requested snapshot, never every player's list on each step."""
    result = WorldReadoutResultPacket(requestId=packet.requestId, kind=packet.kind)
    people = [
        person
        for person in server.clients.values()
        if person.authenticated and person.world_ready and not person.revoked
    ]
    if packet.kind == "users":
        result.entries = [
            entry(server, actor, "user", person.id, person.x, person.y, person.z)
            for person in sorted(people, key=lambda p: (p.nickname.casefold(), p.id))
            if person.id != actor.id
        ]
    elif packet.kind == "items":
        candidates = []
        for item in server.items.values():
            point = (
                None
                if item.carrierId
                else nearest_item_cell(item, actor.x, actor.y, actor.z)
            )
            if point:
                candidates.append((item, point))
        candidates.sort(
            key=lambda value: (
                (actor.x - value[1][0]) ** 2 + (actor.y - value[1][1]) ** 2
            )
        )
        result.entries = [
            entry(server, actor, "item", item.id, point[0], point[1], actor.z)
            for item, point in candidates
        ]
    elif packet.kind == "people":
        names = [actor.nickname] + [
            p.nickname
            for p in sorted(people, key=lambda p: (p.nickname.casefold(), p.id))
            if p.id != actor.id
        ]
        result.text = (
            f"{len(names)} {'user' if len(names) == 1 else 'users'}: "
            + ", ".join(names)
        )
    elif packet.kind == "held":
        titles = [
            item.title for item in server.item_service.find_carried_items(actor.id)
        ]
        result.text = (
            "You are holding " + format_titles(titles) + "."
            if titles
            else "You are holding nothing."
        )
    else:
        structures = []
        incline = incline_of(server, actor)
        edges = server.structure_service.reachable_edges(actor)
        # One edge can hold a wall on each floor of a one-square incline.
        doors = {
            target["structureId"]: target
            for target in available_actions(server.structure_service, actor)
        }
        for direction, dx, dy in (
            ("north", 0, 1),
            ("south", 0, -1),
            ("east", 1, 0),
            ("west", -1, 0),
        ):
            walls = [
                wall
                for edge_dx, edge_dy, floor in edges
                if (edge_dx, edge_dy) == (dx, dy)
                for wall in server.structure_service.walls_crossed_for_move(
                    x=actor.x,
                    y=actor.y,
                    z=floor,
                    next_x=actor.x + dx,
                    next_y=actor.y + dy,
                )
            ]
            for wall in walls:
                target = doors.get(wall.id)
                if target:
                    original = server.structure_service.structures[
                        target["structureId"]
                    ]
                    door = next(d for d in original.doors if d.id == target["doorId"])
                    structures.append(
                        f"{door.title}, {direction}, {'open' if door.isOpen else 'closed'}, {'locked' if door.isLocked else 'unlocked'}"
                    )
                else:
                    structures.append(f"{wall.title} {direction}")
        result.hasStructures = bool(structures)
        result.text = location(server, actor.x, actor.y, actor.z, incline) + "."
        if structures:
            result.text += " Structures: " + ", ".join(structures) + "."
    return result


def project_arrival(
    server: SignalingServer, actor: ClientConnection, event: object
) -> LocationArrivalPacket | None:
    """Project only the moved recipient, remembering feature identities server-side."""
    if isinstance(event, (ItemUpsertPacket, ItemRemovePacket)):
        key = event.item.id if isinstance(event, ItemUpsertPacket) else event.itemId
        feature = f"item/{key}"
        current = set(actor.discovery_features)
        item = server.items.get(key)
        if (
            item is not None
            and item.carrierId is None
            and nearby_items(
                [item], actor, on_incline=server.item_runtime.on_incline(actor)
            )
        ):
            current.add(feature)
        else:
            current.discard(feature)
        actor.discovery_features = frozenset(current)
        return None
    # A ramp square can share coordinates with the floor below it, so being on
    # an incline is part of where the actor is.
    here = server.incline_service.place(actor)
    on = here.incline_id
    if isinstance(event, (WelcomePacket, WorldRestoredPacket)):
        position = (actor.x, actor.y, actor.z, client_acoustic_zone_id(actor), on)
        baseline = True
    elif isinstance(event, BroadcastPositionPacket) and event.id == actor.id:
        position = (event.x, event.y, event.z, event.acousticZoneId, on)
        baseline = actor.discovery_position is None
    else:
        return None
    landed_from, actor.landed_from_incline_id = actor.landed_from_incline_id, None
    if actor.discovery_position == position and not baseline:
        return None
    features = _incline_features(server, actor, landed_from)
    features.update(
        {
            f"item/{item.id}": ("item", item_label(item))
            for item in nearby_items(
                server.items.values(),
                actor,
                on_incline=server.item_runtime.on_incline(actor),
            )
            if not item.carrierId
        }
    )
    for target in available_actions(server.structure_service, actor):
        features[
            f"door/{target['doorId']}/{target['direction']}/{target['discoveryLabel']}"
        ] = ("door", target["discoveryLabel"])
    for peer in server.clients.values():
        if (
            peer.id != actor.id
            and peer.authenticated
            and peer.world_ready
            and not peer.revoked
            and server.incline_service.place(peer) == here
            and client_acoustic_zone_id(peer) == position[3]
        ):
            features[f"user/{peer.id}"] = ("user", peer.nickname)
    previous = actor.discovery_features
    actor.discovery_position = position
    actor.discovery_features = frozenset(features)
    if baseline:
        return None
    fresh = [value for key, value in features.items() if key not in previous]
    if not fresh:
        return None
    return LocationArrivalPacket(
        x=position[0],
        y=position[1],
        z=position[2],
        acousticZoneId=position[3],
        labels=[label for _, label in fresh],
        hasItem=any(kind == "item" for kind, _ in fresh),
        hasDoor=any(kind == "door" for kind, _ in fresh),
        hasUser=any(kind == "user" for kind, _ in fresh),
    )


def _incline_features(
    server: SignalingServer, actor: ClientConnection, landed_from: str | None
) -> dict[str, tuple[str, str]]:
    """Name the incline while on it; on an endpoint, the landing and its entrances.

    The landing platform is named only on the step that arrives from an
    incline, and that incline's own entrance here is left out.
    """
    incline = incline_of(server, actor)
    if incline is not None:
        return {f"incline/{incline.id}": ("incline", incline.name)}
    features: dict[str, tuple[str, str]] = {}
    platform = server.platform_service.platform_at(actor.x, actor.y, actor.z)
    if landed_from is not None and platform is not None:
        features[f"landing/{platform.id}"] = ("landing", platform.name)
    if actor.elevator_id is None:
        for entrance in server.incline_service.entrances_at(actor.x, actor.y, actor.z):
            if entrance.incline.id != landed_from:
                # Keyed by what is said, so a wide staircase built from
                # parallel one-square inclines reads once along its foot.
                features[f"entrance/{entrance.label}"] = (
                    "entrance",
                    entrance.label,
                )
    return features
