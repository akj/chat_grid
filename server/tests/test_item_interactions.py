"""A second, test-only plugin exercises the ordinary interaction contract."""

import json
from pathlib import Path

import pytest

from app.item_type_handlers import ITEM_TYPE_HANDLERS
from app.item_types import ItemInteractionResult, ItemTypeHandler, ItemUseResult
from app.models import (
    ItemInteractionAction,
    ItemInteractionResultPacket,
    ItemInteractionView,
)


@pytest.fixture
def note_plugin(monkeypatch):
    """Install a tiny review-note plugin without adding any production item mode."""
    view = ItemInteractionView.model_validate(
        json.loads(
            (
                Path(__file__).parents[2]
                / "client/src/items/fixtures/ordinary-interaction.json"
            ).read_text()
        )
    )

    def interact(item, action, value):
        if action.id == "read":
            return ItemInteractionResult(view)
        if action.id == "write":
            return ItemInteractionResult(
                ItemInteractionView(
                    id="draft",
                    kind="text",
                    title="Review note",
                    label="Note",
                    maxLength=24,
                    submit=ItemInteractionAction(id="review"),
                    back=ItemInteractionAction(id="read"),
                )
            )
        if action.id == "review":
            if not value or len(value) > 24:
                raise ValueError("Write a note of up to 24 characters.")
            return ItemInteractionResult(
                ItemInteractionView(
                    id="confirm",
                    kind="confirm",
                    title="Save note?",
                    message=value,
                    submit=ItemInteractionAction(id="commit", data={"note": value}),
                    back=ItemInteractionAction(id="read"),
                )
            )
        if action.id == "commit":
            note = action.data.get("note", "")
            if not note or len(note) > 24:
                raise ValueError("Invalid note.")
            return ItemInteractionResult(
                view, message="Note saved.", updated_params={"note": note}
            )
        raise ValueError("Unknown action.")

    monkeypatch.setitem(
        ITEM_TYPE_HANDLERS,
        "widget",
        ItemTypeHandler(
            validate_update=lambda item, params: params,
            use=lambda *args: ItemUseResult(
                "", "", play_use_sound=False, interaction=view
            ),
            interact=interact,
        ),
    )
    return view


@pytest.mark.asyncio
async def test_second_plugin_reuses_use_list_text_confirmation_and_results(
    world, note_plugin
):
    actor = world.join("writer")
    item = world.server.item_service.default_item(actor, "widget")
    world.server.item_service.add_item(item)

    async def invoke(action, value=None):
        await world.server._handle_message(
            actor,
            json.dumps(
                {
                    "type": "item_interaction",
                    "itemId": item.id,
                    "requestId": "correlated",
                    "action": action.model_dump(),
                    "value": value,
                }
            ),
        )
        result = world.transport.last_packet_of_type(actor, ItemInteractionResultPacket)
        assert result.ok and result.requestId == "correlated"
        return result

    await world.server._handle_message(
        actor, json.dumps({"type": "item_use", "itemId": item.id})
    )
    first = world.transport.last_packet_of_type(actor, ItemInteractionResultPacket)
    assert first.view == note_plugin
    writer = await invoke(first.view.rows[0].action)
    assert writer.view.kind == "text" and writer.view.maxLength == 24
    confirm = await invoke(writer.view.submit, "Reusable controls")
    assert confirm.view.kind == "confirm"
    assert "note" not in item.params  # Rendering confirmation does not mutate.
    saved = await invoke(confirm.view.submit)
    assert saved.view == note_plugin and saved.message == "Note saved."
    assert item.params["note"] == "Reusable controls"


@pytest.mark.asyncio
async def test_read_only_interactions_do_not_spend_the_edit_budget(world, note_plugin):
    actor = world.join("reader")
    item = world.server.item_service.default_item(actor, "widget")
    world.server.item_service.add_item(item)
    world.server.rate_limits["item_updates"] = (1, 10000)
    world.server._consume_rate_limit(actor, "item_updates")
    await world.server._handle_message(
        actor,
        json.dumps(
            {
                "type": "item_interaction",
                "itemId": item.id,
                "requestId": "read",
                "action": {"id": "read"},
            }
        ),
    )
    assert world.transport.last_packet_of_type(actor, ItemInteractionResultPacket).ok
