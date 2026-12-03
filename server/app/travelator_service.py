"""Authoritative moving-sidewalk authoring, geometry and durable state."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Mapping
import uuid

from pydantic import ValidationError

from .models import Travelator
from .platform_service import PlatformService
from .state_files import read_state_text, set_aside_unreadable, write_json_atomic

MAX_TRAVELATORS = 1000


class TravelatorError(ValueError):
    """Describe rejected travelator geometry or a missing authored belt."""


class TravelatorService:
    """Own directed straight belts using shared platform and save codecs."""

    def __init__(self, *, state_file: Path | None, geometry: PlatformService) -> None:
        """Load travelators against the active standing-platform geometry."""
        self.state_file = state_file
        self.geometry = geometry
        self.travelators: dict[str, Travelator] = {}
        if state_file is not None:
            try:
                raw = read_state_text(state_file)
                if raw is not None:
                    self.restore_state(json.loads(raw))
            except Exception as exc:
                if not set_aside_unreadable(state_file, exc):
                    self.state_file = None

    def at(self, x: int, y: int, z: int) -> Travelator | None:
        """Return the unique belt occupying a world cell."""
        return next(
            (belt for belt in self.travelators.values() if belt.contains(x, y, z)), None
        )

    def add(self, values: Mapping[str, object]) -> Travelator:
        """Create one validated belt without inspecting blocking walls or doors."""
        if len(self.travelators) >= MAX_TRAVELATORS:
            raise TravelatorError("The world has reached its travelator limit.")
        belt = self._candidate({**values, "id": str(uuid.uuid4())})
        self.travelators[belt.id] = belt
        return belt

    def update(self, travelator_id: str, values: Mapping[str, object]) -> Travelator:
        """Validate the complete replacement before applying partial edits."""
        current = self._get(travelator_id)
        if not values:
            raise TravelatorError("No travelator property was supplied.")
        belt = self._candidate({**current.model_dump(), **values, "id": current.id})
        self.travelators[belt.id] = belt
        return belt

    def remove(self, travelator_id: str) -> Travelator:
        """Remove and return a complete authored belt."""
        belt = self._get(travelator_id)
        del self.travelators[travelator_id]
        return belt

    def dump_state(self) -> list[dict]:
        """Use one canonical representation for live saves and checkpoints."""
        return [
            belt.model_dump(mode="json", exclude={"editor", "sortKey", "listEntry"})
            for belt in self.travelators.values()
        ]

    def restore_state(self, raw: object) -> None:
        """Validate a whole dataset before replacing the live belts."""
        if not isinstance(raw, list) or len(raw) > MAX_TRAVELATORS:
            raise TravelatorError(
                "Travelator state must be a list within the world limit."
            )
        loaded: dict[str, Travelator] = {}
        for entry in raw:
            belt = Travelator.model_validate(entry)
            if belt.id in loaded:
                raise TravelatorError("Duplicate travelator id.")
            self.validate(belt, others=loaded)
            loaded[belt.id] = belt
        self.travelators = loaded

    def save_state(self) -> None:
        """Atomically persist the same representation captured by checkpoints."""
        if self.state_file is not None:
            write_json_atomic(self.state_file, self.dump_state())

    def validate(
        self, belt: Travelator, *, others: Mapping[str, Travelator] | None = None
    ) -> None:
        """Require straight distinct endpoints, full support and unique cells."""
        if (belt.startX == belt.endX) == (belt.startY == belt.endY):
            raise TravelatorError(
                "Travelators need at least two squares in a straight horizontal or vertical line."
            )
        x1, x2 = sorted((belt.startX, belt.endX))
        y1, y2 = sorted((belt.startY, belt.endY))
        if not self.geometry.covers_rectangle(x1, y1, x2, y2, belt.floorZ):
            raise TravelatorError("Every travelator square needs a platform.")
        for other in (self.travelators if others is None else others).values():
            if other.id == belt.id or other.floorZ != belt.floorZ:
                continue
            if (
                x1 <= max(other.startX, other.endX)
                and x2 >= min(other.startX, other.endX)
                and y1 <= max(other.startY, other.endY)
                and y2 >= min(other.startY, other.endY)
            ):
                raise TravelatorError("Travelators cannot overlap.")

    def _get(self, travelator_id: str) -> Travelator:
        belt = self.travelators.get(travelator_id)
        if belt is None:
            raise TravelatorError("Travelator not found.")
        return belt

    def _candidate(self, values: Mapping[str, object]) -> Travelator:
        values = dict(values)
        if isinstance(values.get("name"), str):
            values["name"] = str(values["name"]).strip()
        try:
            belt = Travelator.model_validate(values)
        except ValidationError as exc:
            raise TravelatorError(str(exc.errors()[0]["msg"])) from exc
        self.validate(belt)
        return belt
