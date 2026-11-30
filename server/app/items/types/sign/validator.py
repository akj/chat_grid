"""Sign text validation."""

from __future__ import annotations

from ....models import WorldItem
from .definition import MAX_TEXT_LENGTH


def validate_update(item: WorldItem, next_params: dict) -> dict:
    """Accept plain text within the sign's length limit."""

    text = next_params.get("text", item.params.get("text", ""))
    if not isinstance(text, str):
        raise ValueError("Sign text must be a string.")
    if len(text) > MAX_TEXT_LENGTH:
        raise ValueError(f"Sign text must be {MAX_TEXT_LENGTH} characters or less.")
    return {"text": text}
