"""Ordered World Builder metadata with choices selected by the current server."""

import json
from collections.abc import Sequence
from pathlib import Path

from .models import FootstepSet
from .door_policy import PIN_MAX_LENGTH, PIN_POLICY

_MENU = json.loads(Path(__file__).with_name("builder_menu.json").read_text("utf-8"))


def builder_menu(permissions: set[str]) -> list[dict[str, str]]:
    """Return the ordered top-level actions available to this builder."""
    return [
        {key: row[key] for key in ("id", "label", "tooltip")}
        for row in _MENU
        if permissions.intersection(row["permissions"])
    ]


_FIELDS = {
    path.stem: json.loads(path.read_text("utf-8"))
    for path in sorted(Path(__file__).with_name("builder_fields").glob("*.json"))
}


def builder_catalog(
    footsteps: list[FootstepSet],
    *,
    wall_presets: Sequence[dict] = (),
    ambiance_types: Sequence[dict] = (),
) -> dict[str, list[dict]]:
    """Present configured sound and wall choices beside the canonical field rows."""
    choices = {
        ("platform", "footstepSet"): [
            {"id": entry.id, "label": entry.title} for entry in footsteps
        ],
        ("wall", "type"): [
            {
                "id": entry["id"],
                "label": entry["title"],
                "tooltip": (
                    f"{entry['title']}: "
                    f"{'blocks movement' if entry.get('movementBlocked', True) else 'can be passed through'}, "
                    f"{round(entry.get('soundTransmission', 0) * 100)} percent sound transmission, "
                    f"{entry.get('occlusionLowpassHz', 800)} hertz low-pass."
                ),
            }
            for entry in wall_presets
        ],
        ("ambiance", "type"): [
            {"id": entry["id"], "label": entry["title"]} for entry in ambiance_types
        ],
    }
    return {
        kind: [
            {
                **field,
                "minLength": PIN_POLICY["minLength"],
                "maxLength": PIN_MAX_LENGTH,
                "pinPolicy": PIN_POLICY,
                "tooltip": f"{PIN_POLICY['setupPrompt']} {PIN_POLICY['confirmationPrompt']} The existing PIN is never displayed.",
            }
            if kind == "door" and field["id"] == "pin"
            else {**field, "options": choices[(kind, field["id"])]}
            if (kind, field["id"]) in choices
            else field
            for field in fields
        ]
        for kind, fields in _FIELDS.items()
    }
