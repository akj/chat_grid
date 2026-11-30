"""Ordered World Builder rows shared by clients during the authenticated welcome."""

import json
from pathlib import Path

from .models import FootstepSet

_FIELDS = {
    path.stem: json.loads(path.read_text("utf-8"))
    for path in sorted(Path(__file__).with_name("builder_fields").glob("*.json"))
}


def builder_catalog(footsteps: list[FootstepSet]) -> dict[str, list[dict]]:
    """Present the configured grid's sound choices alongside its platform controls."""
    options = [{"id": entry.id, "label": entry.title} for entry in footsteps]
    return {
        kind: [
            {**field, "options": options}
            if kind == "platform" and field["id"] == "footstepSet"
            else field
            for field in fields
        ]
        for kind, fields in _FIELDS.items()
    }
