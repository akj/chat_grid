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
    item: WorldItem, action: str, text: str | None, entry_id: str | None
) -> list[dict[str, str]]:
    """Apply one append or removal to the latest entries without changing other messages."""

    entries = list(item.params.get("entries", []))
    if action == "add":
        if text is None or not text.strip():
            raise ValueError("A message cannot be empty.")
        if len(text) > MAX_MESSAGE_LENGTH:
            raise ValueError(
                f"Messages can have up to {MAX_MESSAGE_LENGTH} characters."
            )
        if len(entries) >= MAX_ENTRIES:
            raise ValueError(f"The whiteboard is full ({MAX_ENTRIES} messages).")
        entries.append({"id": uuid4().hex, "text": text.strip()})
        return entries
    if not entry_id or not any(entry["id"] == entry_id for entry in entries):
        raise ValueError("That message has already been removed.")
    return [entry for entry in entries if entry["id"] != entry_id]
