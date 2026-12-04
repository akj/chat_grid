"""Server-authoritative wall geometry, validation, and persistence."""

from __future__ import annotations

from collections.abc import Callable, Mapping
import json
import logging
from pathlib import Path
from typing import Literal, cast
import uuid

from .client import ClientConnection
from .models import WallStructure, WallDoor
from .platform_service import PlatformService
from .state_files import read_state_text, set_aside_unreadable, write_json_atomic

LOGGER = logging.getLogger("chgrid.server.structures")


def own_floor_edges(client: ClientConnection) -> list[tuple[int, int, int]]:
    """Return (dx, dy, floor) for the four edges of a square on its own floor."""
    return [(dx, dy, client.z) for dx, dy in ((0, 1), (1, 0), (0, -1), (-1, 0))]


class StructureError(ValueError):
    """Describe a rejected World Builder structure mutation."""


class StructureService:
    """Own wall runs and their unit-edge collision index."""

    def __init__(
        self,
        *,
        state_file: Path | None,
        grid_size: int,
        presets: Mapping[str, Mapping[str, object]],
        geometry: PlatformService | None = None,
        reachable_edges: Callable[
            [ClientConnection], list[tuple[int, int, int]]
        ] = own_floor_edges,
    ) -> None:
        """Load structures and normalize editable server preset definitions.

        `reachable_edges` returns (dx, dy, floor) for every wall edge bordering
        a player's square. A player on a platform reaches the four edges on
        their floor, plus the other floor's edge at a one-square incline they
        stand on; an incline rider reaches only an endpoint edge.
        """

        self.state_file = state_file
        self.reachable_edges = reachable_edges
        self.grid_size = max(1, int(grid_size))
        self.geometry = geometry
        self.presets = {str(key): dict(value) for key, value in presets.items()}
        self.structures: dict[str, WallStructure] = {}
        self._edges: dict[tuple[int, str, int, int], str] = {}
        self.door_pins: dict[str, str] = {}
        self.load_state()

    def preset_snapshot(self) -> list[dict[str, object]]:
        """Return deterministic client-safe World Builder preset definitions."""

        return [
            {"id": preset_id, **values}
            for preset_id, values in sorted(self.presets.items())
        ]

    @staticmethod
    def wall_edges(wall: WallStructure) -> list[tuple[int, str, int, int]]:
        """Expand one editable run into canonical unit-edge keys."""

        return [
            (
                wall.floorZ,
                wall.orientation,
                wall.startX + (offset if wall.orientation == "horizontal" else 0),
                wall.startY + (offset if wall.orientation == "vertical" else 0),
            )
            for offset in range(wall.length)
        ]

    def add_wall(
        self, client: ClientConnection, *, preset_id: str, direction: str
    ) -> WallStructure:
        """Create a one-edge wall beside the requesting builder."""

        preset = self.presets.get(preset_id)
        if preset is None:
            raise StructureError("Unknown wall preset.")
        placement = {
            "north": (client.x, client.y + 1, "horizontal"),
            "south": (client.x, client.y, "horizontal"),
            "east": (client.x + 1, client.y, "vertical"),
            "west": (client.x, client.y, "vertical"),
        }.get(direction)
        if placement is None:
            raise StructureError("Unknown wall direction.")
        start_x, start_y, orientation = placement
        wall = WallStructure(
            id=str(uuid.uuid4()),
            floorZ=client.z,
            startX=start_x,
            startY=start_y,
            orientation=cast(Literal["horizontal", "vertical"], orientation),
            length=1,
            title=str(preset.get("title", "Wall")),
            movementBlocked=bool(preset.get("movementBlocked", True)),
            soundTransmission=self._preset_number(preset, "soundTransmission", 0.0),
            occlusionLowpassHz=int(
                self._preset_number(preset, "occlusionLowpassHz", 800)
            ),
            height=int(self._preset_number(preset, "height", 40)),
            preset=preset_id,
            contactSound=str(preset.get("contactSound", "/sounds/wall.ogg")),
        )
        self._validate_wall(wall)
        self._insert(wall)
        return wall

    def resize_wall(
        self, structure_id: str, *, endpoint: str, delta: int
    ) -> WallStructure:
        """Move one wall endpoint by one edge and return the updated wall."""

        if delta not in {-1, 1}:
            raise StructureError("Wall resize delta must be -1 or 1.")
        wall = self.structures.get(structure_id)
        if wall is None:
            raise StructureError("Wall not found.")
        start = wall.startX if wall.orientation == "horizontal" else wall.startY
        coordinate = start if endpoint == "start" else start + wall.length - 1
        return self.set_wall_endpoint(
            structure_id, endpoint=endpoint, coordinate=coordinate + delta
        )

    def set_wall_endpoint(
        self, structure_id: str, *, endpoint: str, coordinate: int
    ) -> WallStructure:
        """Atomically move an endpoint to an absolute edge and retain door positions."""
        wall = self.structures.get(structure_id)
        if wall is None:
            raise StructureError("Wall not found.")
        start = wall.startX if wall.orientation == "horizontal" else wall.startY
        values = wall.model_dump()
        if endpoint == "start":
            delta = coordinate - start
            values["startX" if wall.orientation == "horizontal" else "startY"] = (
                coordinate
            )
            values["length"] -= delta
            for door in values["doors"]:
                door["offset"] -= delta
            if any(door["offset"] < 0 for door in values["doors"]):
                raise StructureError("Remove the door before trimming that wall edge.")
        elif endpoint == "end":
            values["length"] = coordinate - start + 1
        else:
            raise StructureError("Unknown wall endpoint.")
        if values["length"] < 1:
            raise StructureError("A wall must remain at least one square long.")
        resized = WallStructure.model_validate(values)
        self._validate_wall(resized, exclude_id=wall.id)
        self._remove_from_index(wall)
        self._insert(resized)
        return resized

    @staticmethod
    def wall_edge_anchor(
        wall: WallStructure, endpoint: Literal["start", "end"]
    ) -> tuple[int, int, int]:
        """Return the first or last occupied unit-edge anchor coordinate."""

        if endpoint == "start":
            return wall.startX, wall.startY, wall.floorZ
        end_offset = wall.length - 1
        return (
            wall.startX + (end_offset if wall.orientation == "horizontal" else 0),
            wall.startY + (end_offset if wall.orientation == "vertical" else 0),
            wall.floorZ,
        )

    def slide_wall(self, structure_id: str, *, delta: int) -> WallStructure:
        """Translate a complete wall run by one perpendicular grid edge."""

        wall = self.structures.get(structure_id)
        if wall is None:
            raise StructureError("Wall not found.")
        values = wall.model_dump()
        values["startY" if wall.orientation == "horizontal" else "startX"] += delta
        moved = WallStructure.model_validate(values)
        self._validate_wall(moved, exclude_id=wall.id)
        self._remove_from_index(wall)
        self._insert(moved)
        return moved

    def rotate_wall(
        self, structure_id: str, *, orientation: Literal["horizontal", "vertical"]
    ) -> WallStructure:
        """Rotate a wall around its start coordinate when the new run fits."""

        wall = self.structures.get(structure_id)
        if wall is None:
            raise StructureError("Wall not found.")
        if wall.orientation == orientation:
            return wall
        values = wall.model_dump()
        values["orientation"] = orientation
        rotated = WallStructure.model_validate(values)
        self._validate_wall(rotated, exclude_id=wall.id)
        self._remove_from_index(wall)
        self._insert(rotated)
        return rotated

    def update_wall(
        self,
        structure_id: str,
        *,
        preset_id: str | None,
        sound_transmission: float | None,
        occlusion_lowpass_hz: int | None,
        contact_sound: str | None,
    ) -> WallStructure:
        """Update explicit properties or reapply a preset to one wall run."""

        wall = self.structures.get(structure_id)
        if wall is None:
            raise StructureError("Wall not found.")
        if all(
            value is None
            for value in (
                preset_id,
                sound_transmission,
                occlusion_lowpass_hz,
                contact_sound,
            )
        ):
            raise StructureError("No wall property was supplied.")
        values = wall.model_dump()
        if preset_id is not None:
            preset = self.presets.get(preset_id)
            if preset is None:
                raise StructureError("Unknown wall preset.")
            values.update(
                {
                    "title": str(preset.get("title", "Wall")),
                    "movementBlocked": bool(preset.get("movementBlocked", True)),
                    "soundTransmission": self._preset_number(
                        preset, "soundTransmission", 0.0
                    ),
                    "occlusionLowpassHz": int(
                        self._preset_number(preset, "occlusionLowpassHz", 800)
                    ),
                    "height": int(self._preset_number(preset, "height", 40)),
                    "preset": preset_id,
                    "contactSound": str(preset.get("contactSound", "/sounds/wall.ogg")),
                }
            )
        if sound_transmission is not None:
            values["soundTransmission"] = sound_transmission
        if occlusion_lowpass_hz is not None:
            values["occlusionLowpassHz"] = occlusion_lowpass_hz
        if contact_sound is not None:
            values["contactSound"] = contact_sound.strip()
        updated = WallStructure.model_validate(values)
        self.structures[wall.id] = updated
        return updated

    def remove(self, structure_id: str) -> WallStructure:
        """Remove and return one complete wall structure."""

        wall = self.structures.get(structure_id)
        if wall is None:
            raise StructureError("Wall not found.")
        self._remove_from_index(wall)
        del self.structures[structure_id]
        for door in wall.doors:
            self.door_pins.pop(door.id, None)
        return wall

    def blocking_wall_for_move(
        self, *, x: int, y: int, z: int, next_x: int, next_y: int
    ) -> WallStructure | None:
        """Return a blocking wall under the agreed cardinal/diagonal corner rule."""

        dx = next_x - x
        dy = next_y - y
        if abs(dx) > 1 or abs(dy) > 1 or (dx == 0 and dy == 0):
            return None
        if dx and dy:
            line_x = x + (1 if dx > 0 else 0)
            line_y = y + (1 if dy > 0 else 0)

            def blocking_at(edge: tuple[int, str, int, int]) -> WallStructure | None:
                wall = self._wall_at(edge)
                return wall if wall is not None and wall.movementBlocked else None

            x_first_route_wall = blocking_at((z, "vertical", line_x, y)) or blocking_at(
                (z, "horizontal", next_x, line_y)
            )
            y_first_route_wall = blocking_at(
                (z, "horizontal", x, line_y)
            ) or blocking_at((z, "vertical", line_x, next_y))
            return (
                x_first_route_wall
                if x_first_route_wall and y_first_route_wall
                else None
            )

        crossed = [
            wall
            for wall in self.walls_crossed_for_move(
                x=x, y=y, z=z, next_x=next_x, next_y=next_y
            )
            if wall.movementBlocked
        ]
        return crossed[0] if crossed else None

    def walls_crossed_for_move(
        self, *, x: int, y: int, z: int, next_x: int, next_y: int
    ) -> list[WallStructure]:
        """Return all wall edges crossed by one valid adjacent-cell move."""

        dx = next_x - x
        dy = next_y - y
        if abs(dx) > 1 or abs(dy) > 1 or (dx == 0 and dy == 0):
            return []
        crossed: list[WallStructure] = []
        if dx:
            key = (z, "vertical", x + (1 if dx > 0 else 0), y)
            wall = self._wall_at(key)
            if wall:
                crossed.append(wall)
        if dy:
            key = (z, "horizontal", x, y + (1 if dy > 0 else 0))
            wall = self._wall_at(key)
            if wall:
                crossed.append(wall)
        return crossed

    def dump_state(self) -> list[dict]:
        """Encode walls and private PIN verifiers for durable world storage."""

        payload = []
        for wall in self.structures.values():
            entry = wall.model_dump(
                exclude={
                    "editor": True,
                    "sortKey": True,
                    "listEntry": True,
                    "doorActions": True,
                    "doors": {"__all__": {"listEntry"}},
                }
            )
            entry["doorPins"] = {
                door.id: self.door_pins[door.id]
                for door in wall.doors
                if door.id in self.door_pins
            }
            payload.append(entry)
        return payload

    def restore_state(self, raw: object) -> None:
        """Validate all walls and lock verifiers before replacing live geometry."""

        if not isinstance(raw, list):
            raise StructureError("Structure state must be a list.")
        staged = StructureService(
            state_file=None,
            grid_size=self.grid_size,
            presets=self.presets,
            geometry=self.geometry,
        )
        for entry in raw:
            wall = WallStructure.model_validate(entry)
            if wall.id in staged.structures:
                raise StructureError("Duplicate wall id.")
            staged._validate_wall(wall)
            pins = entry.get("doorPins", {})
            if not isinstance(pins, dict):
                raise StructureError("Door PIN state is invalid.")
            for door in wall.doors:
                if door.hasPin:
                    verifier = pins.get(door.id)
                    if not isinstance(verifier, str) or not verifier.startswith(
                        "$argon2"
                    ):
                        raise StructureError("Door PIN verifier is missing.")
                    staged.door_pins[door.id] = verifier
            staged._insert(wall)
        self.structures = staged.structures
        self._edges = staged._edges
        self.door_pins = staged.door_pins

    def save_state(self) -> None:
        """Persist structures independently from world item state."""

        if self.state_file is None:
            return
        try:
            payload = self.dump_state()
            write_json_atomic(self.state_file, payload)
        except Exception as exc:
            LOGGER.warning(
                "failed to persist structures to %s: %s", self.state_file, exc
            )

    def load_state(self) -> None:
        """Load valid, non-overlapping wall runs from persistent storage."""

        if self.state_file is None:
            return
        try:
            text = read_state_text(self.state_file)
            if text is None:
                return
            raw = json.loads(text)
            self.restore_state(raw)
            LOGGER.info(
                "loaded %d structures from %s", len(self.structures), self.state_file
            )
        except Exception as exc:
            self.structures.clear()
            self._edges.clear()
            self.door_pins.clear()
            if not set_aside_unreadable(self.state_file, exc):
                self.state_file = None

    @staticmethod
    def _preset_number(
        preset: Mapping[str, object], key: str, default: int | float
    ) -> int | float:
        """Return one numeric preset value or reject malformed service input."""

        value = preset.get(key, default)
        if not isinstance(value, (int, float)):
            raise StructureError(f"Wall preset {key} must be numeric.")
        return value

    def _validate_wall(
        self, wall: WallStructure, exclude_id: str | None = None
    ) -> None:
        """Validate bounds and canonical edge uniqueness for one run."""

        if wall.orientation == "horizontal":
            in_bounds = (
                0 <= wall.startX < self.grid_size
                and 0 <= wall.startY <= self.grid_size
                and wall.startX + wall.length <= self.grid_size
            )
        else:
            in_bounds = (
                0 <= wall.startX <= self.grid_size
                and 0 <= wall.startY < self.grid_size
                and wall.startY + wall.length <= self.grid_size
            )
        if self.geometry is not None:
            in_bounds = all(
                self.geometry.contains(x, y, z)
                or self.geometry.contains(
                    x - (orientation == "vertical"),
                    y - (orientation == "horizontal"),
                    z,
                )
                for z, orientation, x, y in self.wall_edges(wall)
            )
        if not in_bounds:
            raise StructureError("Wall would extend outside the world.")
        offsets: set[int] = set()
        ids: set[str] = set()
        for door in wall.doors:
            if door.offset >= wall.length or door.offset in offsets or door.id in ids:
                raise StructureError("Remove the door before trimming that wall edge.")
            offsets.add(door.offset)
            ids.add(door.id)
            if any(
                door.id == other.id
                for existing in self.structures.values()
                if existing.id != exclude_id
                for other in existing.doors
            ):
                raise StructureError("Door identity is already in use.")
            if door.unlockMode == "keypad" and not door.hasPin:
                raise StructureError("A keypad door needs a PIN verifier.")
            if door.isLocked and (not door.hasPin or door.unlockMode != "keypad"):
                raise StructureError("A door needs a keypad PIN before it can lock.")
            if not self._door_supported(wall, door.offset):
                raise StructureError("A door needs walkable tiles on both sides.")
        for edge in self.wall_edges(wall):
            existing = self._edges.get(edge)
            if existing is not None and existing != exclude_id:
                raise StructureError("A wall already occupies part of that edge.")

    def _door_supported(self, wall: WallStructure, offset: int) -> bool:
        horizontal = wall.orientation == "horizontal"
        if self.geometry is None:
            return 0 < (wall.startY if horizontal else wall.startX) < self.grid_size
        x = wall.startX + (offset if horizontal else 0)
        y = wall.startY + (offset if not horizontal else 0)
        return self.geometry.contains(x, y, wall.floorZ) and self.geometry.contains(
            x - (not horizontal), y - horizontal, wall.floorZ
        )

    def door_positions(self, wall: WallStructure) -> list[int]:
        """Return free absolute wall edges with support on both approach sides."""
        occupied = {door.offset for door in wall.doors}
        start = wall.startX if wall.orientation == "horizontal" else wall.startY
        return [
            start + offset
            for offset in range(wall.length)
            if offset not in occupied and self._door_supported(wall, offset)
        ]

    def _insert(self, wall: WallStructure) -> None:
        """Insert a validated wall and all of its unit edges."""

        self.structures[wall.id] = wall
        for edge in self.wall_edges(wall):
            self._edges[edge] = wall.id

    def _remove_from_index(self, wall: WallStructure) -> None:
        """Remove the unit edges belonging to one wall from the collision index."""

        for edge in self.wall_edges(wall):
            if self._edges.get(edge) == wall.id:
                del self._edges[edge]

    def _wall_at(self, edge: tuple[int, str, int, int]) -> WallStructure | None:
        """Resolve a canonical edge key to its wall, if present."""

        structure_id = self._edges.get(edge)
        wall = self.structures.get(structure_id) if structure_id else None
        if wall is None:
            return None
        offset = (
            edge[2] - wall.startX
            if wall.orientation == "horizontal"
            else edge[3] - wall.startY
        )
        door = next((door for door in wall.doors if door.offset == offset), None)
        if door is None:
            return wall
        return wall.model_copy(
            update={
                "movementBlocked": not door.isOpen,
                "contactSound": "",
                "title": door.title,
                "soundTransmission": 1.0 if door.isOpen else wall.soundTransmission,
                "occlusionLowpassHz": 20_000
                if door.isOpen
                else wall.occlusionLowpassHz,
            }
        )

    def validate_doors(self, wall: WallStructure) -> None:
        """Validate a complete wall after an atomic door edit."""

        self._validate_wall(wall, exclude_id=wall.id)

    def door_side(
        self, wall: WallStructure, door: WallDoor, client: ClientConnection
    ) -> str:
        """Resolve the approach side, rejecting players who cannot reach the edge."""

        x = wall.startX + (door.offset if wall.orientation == "horizontal" else 0)
        y = wall.startY + (door.offset if wall.orientation == "vertical" else 0)
        horizontal = wall.orientation == "horizontal"
        negative = (x, y - 1) if horizontal else (x - 1, y)
        if (client.x, client.y) == negative:
            side, step = "negative", ((0, 1) if horizontal else (1, 0))
        elif (client.x, client.y) == (x, y):
            side, step = "positive", ((0, -1) if horizontal else (-1, 0))
        else:
            side, step = "", (0, 0)
        reachable = self.reachable_edges(client)
        if side and client.elevator_id is None and (*step, wall.floorZ) in reachable:
            return side
        # Only an incline rider lacks the ordinary edges of their own floor.
        if not set(own_floor_edges(client)) <= set(reachable):
            raise StructureError("Step off the incline to use doors.")
        raise StructureError("Stand beside the door to use it.")
