"""Durable grid settings and the server-owned editor projection."""

from __future__ import annotations

import json
from pathlib import Path

from .items.types.teleporter.definition import MAX_DESTINATION_LENGTH
from .items.types.teleporter.validator import format_destination, parse_destination
from .models import COORDINATE_LIMIT
from .platform_service import PlatformService
from .state_files import read_state_text, write_json_atomic

FIELDS: tuple[dict, ...] = (
    {
        "id": "gridName",
        "label": "Grid title",
        "tooltip": "Name shown on the login screen and in the connected grid.",
        "maxLength": 80,
        "minLength": 1,
    },
    {
        "id": "welcomeMessage",
        "label": "Description",
        "tooltip": "Welcome text shown before a player logs in. Leave blank to clear it.",
        "maxLength": 2000,
        "minLength": 0,
    },
    {
        "id": "motd",
        "label": "Message of the day",
        "tooltip": "Message shown after login. Leave blank to clear it.",
        "maxLength": 2000,
        "minLength": 0,
    },
    {
        "id": "startSquare",
        "label": "Start square",
        "tooltip": "Enter x, y, z as three integers on a platform. New accounts and players without a supported saved position start here.",
        "maxLength": MAX_DESTINATION_LENGTH,
        "minLength": 1,
    },
)


class GridSettings:
    """Keep TOML defaults and durable live overrides outside world checkpoints."""

    def __init__(
        self,
        path: Path | None,
        geometry: PlatformService,
        *,
        grid_name: str,
        welcome_message: str,
        motd: str,
        start_square: tuple[int, int, int] | None,
    ) -> None:
        """Load overrides while preserving configuration defaults for untouched fields."""
        self.path = path
        self.geometry = geometry
        self.revision = 0
        self._defaults = {
            "gridName": grid_name.strip() or "Chat Grid",
            "welcomeMessage": welcome_message.strip(),
            "motd": motd.strip(),
        }
        self._default_start = start_square
        self._overrides: dict[str, str] = {}
        if path is not None:
            source = read_state_text(path)
            if source is not None:
                try:
                    stored = json.loads(source)
                    revision = stored["revision"]
                    values = stored["values"]
                    if (
                        type(revision) is not int
                        or revision < 0
                        or not isinstance(values, dict)
                    ):
                        raise ValueError("Invalid settings record.")
                    self._overrides = {
                        key: self._normalize(key, value, require_support=False)
                        for key, value in values.items()
                    }
                    self.revision = revision
                except (KeyError, TypeError, ValueError) as exc:
                    raise ValueError(
                        "Saved grid settings cannot be read. Repair them before starting the grid."
                    ) from exc

    @property
    def start_square(self) -> tuple[int, int, int] | None:
        """Return the configured start, including a live override when present."""
        value = self._overrides.get("startSquare")
        return parse_destination(value) if value is not None else self._default_start

    def values(self) -> dict[str, str]:
        """Project current values, using a supported default when no start was set."""
        return {
            **self._defaults,
            **self._overrides,
            "startSquare": format_destination(
                self.start_square or self.geometry.spawn()
            ),
        }

    def fields(self) -> list[dict]:
        """Supply ordered text fields with the same limits enforced on submit."""
        return [{**field, "valueType": "text", "editable": True} for field in FIELDS]

    def set(self, field: str, value: object, expected_revision: int | None) -> str:
        """Validate and durably accept one edit against its displayed revision."""
        if expected_revision != self.revision:
            raise ValueError(
                "Grid settings changed. Review the current values and try again."
            )
        normalized = self._normalize(field, value, require_support=True)
        next_values = {**self._overrides, field: normalized}
        next_revision = self.revision + 1
        if self.path is not None:
            write_json_atomic(
                self.path, {"revision": next_revision, "values": next_values}
            )
        self._overrides = next_values
        self.revision = next_revision
        return normalized

    def _normalize(self, field: str, value: object, *, require_support: bool) -> str:
        definition = next((entry for entry in FIELDS if entry["id"] == field), None)
        if definition is None or not isinstance(value, str):
            raise ValueError("Choose a valid grid setting and enter text.")
        value = value.strip()
        if not definition["minLength"] <= len(value) <= definition["maxLength"]:
            raise ValueError(
                f"{definition['label']} requires {definition['minLength']} to {definition['maxLength']} characters."
            )
        if field == "startSquare":
            point = parse_destination(value)
            if any(abs(coordinate) > COORDINATE_LIMIT for coordinate in point):
                raise ValueError(
                    f"Coordinates must be between {-COORDINATE_LIMIT} and {COORDINATE_LIMIT}."
                )
            if require_support and not self.geometry.contains(*point):
                raise ValueError("The start square must be on a platform.")
            value = format_destination(point)
        return value
