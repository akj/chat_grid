"""Whiteboard operations preserve existing messages using stable entry IDs."""

from typing import Callable
from uuid import uuid4

from ....item_types import ItemInteractionResult, ItemUseResult
from ....models import (
    ItemInteractionAction as Action,
    ItemInteractionRow as Row,
    ItemInteractionView as View,
    WorldItem,
)
from .definition import MAX_ENTRIES, MAX_MESSAGE_LENGTH


def use_item(
    item: WorldItem, nickname: str, clock_formatter: Callable[[dict], str]
) -> ItemUseResult:
    """Keep reading private to the reader; the runtime opens its controls."""

    return ItemUseResult(
        self_message="",
        others_message="",
        play_use_sound=False,
        interaction=interact(item, Action(id="read"), None).view,
    )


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
        raise ValueError("That message has already been erased.")
    if (action == "replace" or expected_text is not None) and entries[index][
        "text"
    ] != expected_text:
        raise ValueError("That message has changed. Read it again and retry.")
    if action == "replace":
        entries[index] = {**entries[index], "text": cleaned_text}
    else:
        entries.pop(index)
    return entries


def secondary_use_item(
    item: WorldItem, nickname: str, clock_formatter: Callable[[dict], str]
) -> ItemUseResult:
    """Open the same server-authored writer as the list shortcut."""

    return ItemUseResult(
        self_message="",
        others_message="",
        play_use_sound=False,
        interaction=interact(item, Action(id="write"), None).view,
    )


def interact(
    item: WorldItem, action: Action, value: str | None
) -> ItemInteractionResult:
    """Describe navigation or apply a message change using opaque entry context."""

    entries = item.params.get("entries", [])
    read = Action(id="read")
    write = Row(
        id="add",
        label="Add message",
        tooltip=f"Write a message of up to {MAX_MESSAGE_LENGTH} characters.",
        shortcut="Shift+Enter",
        action=Action(id="write"),
    )
    if action.id == "read":
        rows = [
            Row(
                id=entry["id"],
                label=entry["text"],
                tooltip="Enter offers Replace message and Erase message.",
                action=Action(
                    id="entry",
                    data={"entryId": entry["id"], "expectedText": entry["text"]},
                ),
            )
            for entry in entries
        ]
        commands = [write] if len(entries) < MAX_ENTRIES else []
        return ItemInteractionResult(
            View(
                id="messages",
                kind="list",
                title=item.title,
                message="The whiteboard is empty." if not rows else "",
                rows=rows + commands,
                commands=commands,
                refresh=read,
            )
        )
    if action.id in ("add", "replace", "remove"):
        updated = change_entries(
            item,
            action.id,
            value,
            action.data.get("entryId"),
            action.data.get("expectedText"),
        )
        projected = item.model_copy(update={"params": {"entries": updated}})
        return ItemInteractionResult(
            interact(projected, read, None).view,
            message={
                "add": "Message added.",
                "replace": "Message replaced.",
                "remove": "Message erased.",
            }[action.id],
            updated_params={"entries": updated},
            play_use_sound=action.id != "remove",
        )
    if action.id == "write":
        if len(entries) >= MAX_ENTRIES:
            raise ValueError(f"The whiteboard is full ({MAX_ENTRIES} messages).")
        return ItemInteractionResult(
            View(
                id="add",
                kind="text",
                title="Whiteboard message",
                message="Add message",
                label="Message",
                maxLength=MAX_MESSAGE_LENGTH,
                submitLabel="Add message",
                back=read,
                submit=Action(id="add"),
            )
        )
    entry = next(
        (entry for entry in entries if entry["id"] == action.data.get("entryId")), None
    )
    if entry is None:
        raise ValueError("That message has already been erased.")
    if entry["text"] != action.data.get("expectedText"):
        raise ValueError("That message has changed. Read it again and retry.")
    context = action.data
    back = Action(id="entry", data=context)
    if action.id == "entry":
        return ItemInteractionResult(
            View(
                id="entry:" + entry["id"],
                kind="list",
                title="Message actions",
                back=read,
                rows=[
                    Row(
                        id="replace",
                        label="Replace message",
                        tooltip=f"Replace this message with up to {MAX_MESSAGE_LENGTH} characters.",
                        action=Action(id="edit", data=context),
                    ),
                    Row(
                        id="erase",
                        label="Erase message",
                        tooltip="Erase this message after confirmation.",
                        action=Action(id="erase", data=context),
                    ),
                ],
            )
        )
    if action.id == "edit":
        return ItemInteractionResult(
            View(
                id="edit:" + entry["id"],
                kind="text",
                title="Whiteboard message",
                message="Replace message",
                value=entry["text"],
                label="Message",
                maxLength=MAX_MESSAGE_LENGTH,
                submitLabel="Replace message",
                back=back,
                submit=Action(id="replace", data=context),
            )
        )
    if action.id == "erase":
        return ItemInteractionResult(
            View(
                id="erase:" + entry["id"],
                kind="confirm",
                title="Erase message?",
                message=f"Erase message {entry['text']}?",
                back=back,
                submit=Action(id="remove", data=context),
            )
        )
    raise ValueError("Unknown item interaction.")
