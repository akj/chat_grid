"""Whiteboard operations preserve existing messages using stable entry IDs."""

from typing import Callable
from uuid import uuid4

from ....item_types import ItemUseResult
from ....models import WorldItem
from .definition import MAX_ENTRIES, MAX_MESSAGE_LENGTH


def use_item(
    item: WorldItem, nickname: str, clock_formatter: Callable[[dict], str]
) -> ItemUseResult:
    """Keep reading private to the reader; the runtime opens its controls."""

    return ItemUseResult(self_message="", others_message="", play_use_sound=False)


def change_entries(
    item: WorldItem,
    action: str,
    text: str | None,
    entry_id: str | None,
    expected_text: str | None = None,
) -> list[dict[str, str]]:
    """Apply one change by ID while preserving other messages and stale drafts."""

    entries = list(item.params.get("entries", []))
    cleaned_text = ""
    if action in ("add", "replace"):
        if text is None or not text.strip():
            raise ValueError("A message cannot be empty.")
        if len(text) > MAX_MESSAGE_LENGTH:
            raise ValueError(
                f"Messages can have up to {MAX_MESSAGE_LENGTH} characters."
            )
        cleaned_text = text.strip()
    if action == "add":
        if len(entries) >= MAX_ENTRIES:
            raise ValueError(f"The whiteboard is full ({MAX_ENTRIES} messages).")
        entries.append({"id": uuid4().hex, "text": cleaned_text})
        return entries
    index = next(
        (i for i, entry in enumerate(entries) if entry["id"] == entry_id), None
    )
    if index is None:
        raise ValueError("That message has already been removed.")
    if (action == "replace" or expected_text is not None) and entries[index][
        "text"
    ] != expected_text:
        raise ValueError("That message has changed. Read it again and retry.")
    if action == "replace":
        entries[index] = {**entries[index], "text": cleaned_text}
    else:
        entries.pop(index)
    return entries
