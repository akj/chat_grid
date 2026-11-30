"""Validate stored whiteboard content while keeping message mutations in actions."""

from ....models import WorldItem
from .definition import MAX_ENTRIES, MAX_MESSAGE_LENGTH


def validate_update(item: WorldItem, next_params: dict) -> dict:
    """Preserve content during property edits and reject malformed stored entries."""

    entries = next_params.get("entries", [])
    if entries != item.params.get("entries", []):
        raise ValueError(
            "Use the whiteboard's add, replace, and erase actions to change messages."
        )
    if not isinstance(entries, list) or len(entries) > MAX_ENTRIES:
        raise ValueError("Invalid whiteboard messages.")
    ids: set[str] = set()
    for entry in entries:
        if (
            not isinstance(entry, dict)
            or not isinstance(entry.get("id"), str)
            or not entry["id"]
            or entry["id"] in ids
        ):
            raise ValueError("Invalid whiteboard message ID.")
        text = entry.get("text")
        if (
            not isinstance(text, str)
            or not text.strip()
            or len(text) > MAX_MESSAGE_LENGTH
        ):
            raise ValueError("Invalid whiteboard message text.")
        ids.add(entry["id"])
    return {"entries": entries}
