"""Authoritative walkable inclines: validation, durable state and rider lookup."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
import json
from pathlib import Path
from typing import Literal, Mapping
import uuid

from pydantic import ValidationError

from .client import ClientConnection
from .models import CARDINAL_VECTORS, COORDINATE_LIMIT, Incline
from .platform_service import PlatformService
from .structure_service import own_floor_edges
from .state_files import read_state_text, set_aside_unreadable, write_json_atomic
from .movement import COMPASS_STEPS

MAX_INCLINES = 1000


class InclineError(ValueError):
    """Describe rejected incline geometry or a missing authored incline."""


@dataclass(frozen=True)
class Place:
    """Where a person stands: their square and, on an incline, which one.

    A shallow ramp's squares share integer x, y and z with the floor beneath
    them, so people share a place only when their incline membership matches
    too. Compare people with places, never with bare coordinates.
    """

    x: int
    y: int
    z: int
    incline_id: str | None
    tenths: int

    @classmethod
    def square(cls, x: int, y: int, z: int) -> Place:
        """Return the place of a floor square."""
        return cls(x, y, z, None, 10 * z)

    @property
    def level(self) -> tuple[int, str | None]:
        """Return the elevation and incline, which together say who is alongside."""
        return (self.z, self.incline_id)


@dataclass(frozen=True)
class InclineEntrance:
    """One end of an incline that a traveler standing there can walk onto."""

    incline: Incline
    end: Literal["lower", "upper"]

    @property
    def step(self) -> tuple[int, int]:
        """Return the walking step that enters the incline from this end."""
        dx, dy = self.incline.vector
        return (dx, dy) if self.end == "lower" else (-dx, -dy)

    @property
    def label(self) -> str:
        """Describe the entrance as "<name>, up <uphill>" or "<name>, down <downhill>"."""
        if self.end == "lower":
            return f"{self.incline.name}, up {self.incline.direction}"
        dx, dy = self.incline.vector
        downhill = next(
            name for name, vector in CARDINAL_VECTORS.items() if vector == (-dx, -dy)
        )
        return f"{self.incline.name}, down {downhill}"


@dataclass(frozen=True)
class InclineStep:
    """One planned walking step that starts on, ends on, or crosses an incline.

    `origin` and `target` are progress values in squares from the lower
    endpoint. `target` is None when the step would leave the incline's side.
    """

    incline: Incline
    origin: int
    target: int | None


class InclineService:
    """Own straight inclines whose two endpoints rest on platforms."""

    def __init__(self, *, state_file: Path | None, geometry: PlatformService) -> None:
        """Load inclines against the active standing-platform geometry."""
        self.state_file = state_file
        self.geometry = geometry
        self.inclines: dict[str, Incline] = {}
        # Entrances keyed by endpoint square, so per-step lookups never scan.
        self._entrances: dict[tuple[int, int, int], list[InclineEntrance]] = {}
        if state_file is not None:
            try:
                raw = read_state_text(state_file)
                if raw is not None:
                    self.restore_state(json.loads(raw))
            except Exception as exc:
                if not set_aside_unreadable(state_file, exc):
                    self.state_file = None

    def add(self, values: Mapping[str, object]) -> Incline:
        """Create one validated incline."""
        if len(self.inclines) >= MAX_INCLINES:
            raise InclineError("The world has reached its incline limit.")
        incline = self._candidate({**values, "id": str(uuid.uuid4())})
        self.inclines[incline.id] = incline
        self._index()
        return incline

    def update(self, incline_id: str, values: Mapping[str, object]) -> Incline:
        """Validate the complete replacement before applying partial edits."""
        current = self._get(incline_id)
        if not values:
            raise InclineError("No incline property was supplied.")
        incline = self._candidate({**current.model_dump(), **values, "id": current.id})
        self.inclines[incline.id] = incline
        self._index()
        return incline

    def remove(self, incline_id: str) -> Incline:
        """Remove and return a complete authored incline."""
        incline = self._get(incline_id)
        del self.inclines[incline_id]
        self._index()
        return incline

    def dump_state(self) -> list[dict]:
        """Use one canonical representation for live saves and checkpoints."""
        return [
            incline.model_dump(mode="json", exclude={"sortKey", "listEntry"})
            for incline in self.inclines.values()
        ]

    def restore_state(self, raw: object) -> None:
        """Validate a whole dataset before replacing the live inclines."""
        if not isinstance(raw, list) or len(raw) > MAX_INCLINES:
            raise InclineError("Incline state must be a list within the world limit.")
        loaded: dict[str, Incline] = {}
        for entry in raw:
            incline = Incline.model_validate(entry)
            if incline.id in loaded:
                raise InclineError("Duplicate incline id.")
            self.validate(incline, others=loaded)
            loaded[incline.id] = incline
        self.inclines = loaded
        self._index()

    def _index(self) -> None:
        entrances: dict[tuple[int, int, int], list[InclineEntrance]] = {}
        for incline in sorted(
            self.inclines.values(), key=lambda value: (value.name.casefold(), value.id)
        ):
            upper_z = incline.upperZ
            entrances.setdefault(
                (incline.lowerX, incline.lowerY, incline.lowerZ), []
            ).append(InclineEntrance(incline, "lower"))
            if upper_z is not None:
                entrances.setdefault(
                    (incline.upperX, incline.upperY, upper_z), []
                ).append(InclineEntrance(incline, "upper"))
        self._entrances = entrances

    def save_state(self) -> None:
        """Atomically persist the same representation captured by checkpoints."""
        if self.state_file is not None:
            write_json_atomic(self.state_file, self.dump_state())

    @staticmethod
    def supported(incline: Incline, geometry: PlatformService) -> bool:
        """Return whether both endpoints meet a platform at their elevations."""
        return (
            incline.upperZ is not None
            and geometry.contains(incline.lowerX, incline.lowerY, incline.lowerZ)
            and geometry.contains(incline.upperX, incline.upperY, incline.upperZ)
        )

    def validate(
        self, incline: Incline, *, others: Mapping[str, Incline] | None = None
    ) -> None:
        """Require a whole upper elevation, supported endpoints and unique entries."""
        upper_z = incline.upperZ
        if upper_z is None:
            raise InclineError("The upper endpoint must reach a whole elevation.")
        if max(abs(incline.upperX), abs(incline.upperY), abs(upper_z)) > (
            COORDINATE_LIMIT
        ):
            raise InclineError("Keep the upper endpoint within the coordinate range.")
        if not self.supported(incline, self.geometry):
            raise InclineError(
                "Both incline endpoints need a platform at their elevations."
            )
        entries = set(incline.entries())
        for other in (self.inclines if others is None else others).values():
            if other.id != incline.id and entries.intersection(other.entries()):
                raise InclineError(
                    f"{other.name} already starts at that endpoint in the same direction."
                )

    def position(self, client: ClientConnection) -> tuple[Incline, int] | None:
        """Return the incline and progress of a rider on an interior square.

        Endpoints are ordinary platform cells, so they never count. A stale
        identity left behind by a forced relocation is ignored because the
        rider's coordinates must still match the incline's derived height.
        """
        incline = self.inclines.get(client.incline_id or "")
        if incline is None or client.elevator_id is not None:
            return None
        progress = incline.progress_at(client.x, client.y)
        if (
            progress is None
            or not 0 < progress < incline.length
            or client.z != incline.z_at(progress)
        ):
            return None
        return incline, progress

    def place(self, client: ClientConnection) -> Place:
        """Return where a person stands, including the incline they are on."""
        riding = self.position(client)
        if riding is None:
            return Place.square(client.x, client.y, client.z)
        incline, progress = riding
        return Place(
            client.x, client.y, client.z, incline.id, incline.tenths_at(progress)
        )

    def endpoint_edges(self, client: ClientConnection) -> list[tuple[int, int, int]]:
        """Return (dx, dy, floor) for each walled edge the client's square touches.

        Off an incline these are the four edges on the client's own floor. On
        an incline interior, only the squares next to an endpoint touch one:
        the edge toward that endpoint, on its floor. Other interior squares have
        none. On an endpoint of a one-square incline, its single edge is walled
        on both endpoint floors, so that edge on the other floor is added.
        """
        riding = self.position(client)
        if riding is not None:
            incline, progress = riding
            dx, dy = incline.vector
            return [
                (step * dx, step * dy, floor)
                for step in (-1, 1)
                for floor in incline.edge_floors(progress, progress + step)
            ]
        own = own_floor_edges(client)
        if client.elevator_id is not None:
            return own
        return own + [
            (*entrance.step, entrance.incline.z_at(1 if entrance.end == "lower" else 0))
            for entrance in self.entrances_at(client.x, client.y, client.z)
            if entrance.incline.length == 1
        ]

    def nearest_endpoint(self, client: ClientConnection) -> tuple[int, int, int] | None:
        """Return the closer endpoint of the incline a rider is on, else None."""
        riding = self.position(client)
        return riding[0].nearest_endpoint(riding[1]) if riding is not None else None

    def riders(
        self, incline_id: str, clients: Iterable[ClientConnection]
    ) -> list[ClientConnection]:
        """Return the given clients currently on this incline's interior."""
        return [
            client
            for client in clients
            if (riding := self.position(client)) is not None
            and riding[0].id == incline_id
        ]

    def entrances_at(self, x: int, y: int, z: int) -> list[InclineEntrance]:
        """Return the incline entrances at one endpoint square, ordered by name."""
        return list(self._entrances.get((x, y, z), ()))

    def plan_step(
        self, client: ClientConnection, dx: int, dy: int
    ) -> InclineStep | None:
        """Resolve one walking step against inclines; None means ordinary walking."""
        riding = self.position(client)
        if riding is not None:
            incline, progress = riding
            vx, vy = incline.vector
            if (dx, dy) == (vx, vy):
                return InclineStep(incline, progress, progress + 1)
            if (dx, dy) == (-vx, -vy):
                return InclineStep(incline, progress, progress - 1)
            return InclineStep(incline, progress, None)
        for entrance in self.entrances_at(client.x, client.y, client.z):
            if entrance.step != (dx, dy):
                continue
            incline = entrance.incline
            if entrance.end == "lower":
                return InclineStep(incline, 0, 1)
            return InclineStep(incline, incline.length, incline.length - 1)
        return None

    def climb_step(
        self, client: ClientConnection, direction: Literal["up", "down"]
    ) -> tuple[int, int]:
        """Return the walking step that climbs or descends from the client's place.

        On an incline, up is its uphill direction and down the reverse. On a
        landing, it is the step onto the one incline whose entrance here goes
        that way. Facing selects between multiple entrances. If there is no
        matching flight, explain which directions are available.
        """
        riding = self.position(client)
        if riding is not None:
            dx, dy = riding[0].vector
            return (dx, dy) if direction == "up" else (-dx, -dy)
        end = "lower" if direction == "up" else "upper"
        entrances = [
            entrance
            for entrance in self.entrances_at(client.x, client.y, client.z)
            if entrance.end == end
        ]
        if not entrances:
            raise InclineError(f"No incline goes {direction} from here.")
        if len(entrances) > 1:
            facing = COMPASS_STEPS[client.facing_deg // 45]
            selected = [entrance for entrance in entrances if entrance.step == facing]
            if len(selected) == 1:
                return selected[0].step
            choices = "; ".join(entrance.label for entrance in entrances)
            raise InclineError(
                f"More than one incline goes {direction} from here. {choices}. "
                "Use Q or E to face the incline, then press Page Up or Page Down."
            )
        return entrances[0].step

    def _get(self, incline_id: str) -> Incline:
        incline = self.inclines.get(incline_id)
        if incline is None:
            raise InclineError("Incline not found.")
        return incline

    def _candidate(self, values: Mapping[str, object]) -> Incline:
        try:
            incline = Incline.model_validate(values)
        except ValidationError as exc:
            raise InclineError(str(exc.errors()[0]["msg"])) from exc
        self.validate(incline)
        return incline
