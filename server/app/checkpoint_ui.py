"""Project checkpoint controls and human-readable world comparisons for clients."""

from .models import CHECKPOINT_LABEL_MAX_LENGTH, CheckpointPreview, CheckpointSummary
from .world_state import PAGE_SIZE


def _row(identifier: str, label: str, tooltip: str) -> dict[str, str]:
    return {"id": identifier, "label": label, "tooltip": tooltip}


def checkpoint_ui(permissions: set[str]) -> dict:
    """Return current choices and input constraints, including an explicit empty offer."""
    view = "world.checkpoint.view" in permissions
    restore = view and "world.checkpoint.restore" in permissions
    home = []
    if "world.checkpoint.capture" in permissions:
        home.append(
            _row(
                "save",
                "Save checkpoint",
                "Save the current world layout, items and recorded songs together.",
            )
        )
    if view:
        home.append(
            _row(
                "browse",
                "Browse checkpoints",
                "Browse saved checkpoints and preview their changes before restoring.",
            )
        )
    preview = (
        [_row("summary", "Preview changes", "Read the reviewed world changes.")]
        if view
        else []
    )
    if restore:
        preview.append(
            _row(
                "restore",
                "Restore this checkpoint",
                "Replace the authored world for everyone. A recovery checkpoint is saved before restore.",
            )
        )
    return {
        "pages": {
            "home": home,
            "list": [
                _row(
                    "previous",
                    "Previous page",
                    f"Show the previous {PAGE_SIZE} checkpoints.",
                ),
                _row("next", "Next page", f"Show the next {PAGE_SIZE} checkpoints."),
                _row(
                    "empty",
                    "No saved checkpoints.",
                    "Escape returns to World checkpoints.",
                ),
            ]
            if view
            else [],
            "preview": preview,
            "confirm": [
                _row("no", "No", "Keep the current world."),
                _row(
                    "yes",
                    "Yes, restore for everyone",
                    "Restore the reviewed checkpoint.",
                ),
            ]
            if restore
            else [],
        },
        "titles": {
            "home": "World checkpoints",
            "list": "Checkpoints",
            "preview": "Checkpoint preview",
            "confirm": "Confirm world restore",
        },
        "labelField": {
            "id": "label",
            "label": "Checkpoint label",
            "tooltip": "Checkpoint label. Enter saves.",
            "valueType": "text",
            "maxLength": CHECKPOINT_LABEL_MAX_LENGTH,
        },
    }


def project_summary(value: CheckpointSummary) -> CheckpointSummary:
    """Attach the server's dataset names and entry help, leaving time formatting local."""
    value.displayLabel = ", ".join(
        [
            value.label or "Unnamed checkpoint",
            *[f"{count} {_dataset(key)}" for key, count in value.counts.items()],
        ]
    )
    value.tooltip = f"Saved by {value.createdBy}. Press Enter to preview changes."
    return value


def _dataset(key: str) -> str:
    return {"structures": "walls", "piano_songs": "recorded songs"}.get(key, key)


def project_preview(value: CheckpointPreview) -> CheckpointPreview:
    """Attach canonical comparison text and the exact confirmation question."""
    project_summary(value.checkpoint)
    changes = [
        f"{_dataset(key)}: {change.added} added, {change.removed} removed, {change.modified} modified"
        for key, change in value.changes.items()
    ]
    value.summary = ". ".join(
        [value.checkpoint.displayLabel, *(changes or ["No changes"]), *value.warnings]
    )
    value.confirmationPrompt = f"Restore {value.checkpoint.label or 'this checkpoint'} for everyone? {value.summary}"
    return value
