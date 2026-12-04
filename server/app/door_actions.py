"""Project nearby door controls and discovery labels from canonical world state."""

from .client import ClientConnection
from .structure_service import StructureError, StructureService


def available_actions(
    structures: StructureService, client: ClientConnection
) -> list[dict]:
    """Inspect only the four neighboring edges and return their applicable door actions."""
    if client.elevator_id is not None:
        return []
    targets = []
    seen = set()
    for dx, dy, floor in structures.reachable_edges(client):
        for edge_wall in structures.walls_crossed_for_move(
            x=client.x,
            y=client.y,
            z=floor,
            next_x=client.x + dx,
            next_y=client.y + dy,
        ):
            if edge_wall.id in seen:
                continue
            seen.add(edge_wall.id)
            wall = structures.structures[edge_wall.id]
            offset = (
                client.x - wall.startX
                if wall.orientation == "horizontal"
                else client.y - wall.startY
            )
            door = next((door for door in wall.doors if door.offset == offset), None)
            if door is None:
                continue
            try:
                side = structures.door_side(wall, door, client)
            except StructureError:
                continue
            direction = (
                ("north" if side == "negative" else "south")
                if wall.orientation == "horizontal"
                else ("east" if side == "negative" else "west")
            )
            label = f"{door.title}, {direction}"
            discovery = f"Door {direction}"
            if door.title.strip().casefold() != "door":
                discovery += f" ({door.title})"
            target = {
                "structureId": wall.id,
                "doorId": door.id,
                "revision": door.revision,
                "direction": direction,
                "label": label,
                "discoveryLabel": discovery,
            }
            if (
                door.unlockMode == "keypad"
                and door.hasPin
                and (door.isLocked or not door.isOpen)
            ):
                operation = "Unlock" if door.isLocked else "Lock"
                target["secondaryLabel"] = f"{operation} {label}"
            targets.append(target)
    return targets
