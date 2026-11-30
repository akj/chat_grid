"""Sign item metadata and defaults."""

from __future__ import annotations

LABEL = "sign"
TOOLTIP = (
    "Press Enter to read its text. The owner can change the text in item properties."
)
EDITABLE_PROPERTIES: tuple[str, ...] = ("title", "text")
CAPABILITIES: tuple[str, ...] = ("editable", "carryable", "deletable", "usable")
USE_SOUND: str | None = None
EMIT_SOUND: str | None = None
USE_COOLDOWN_MS = 0
EMIT_RANGE = 15
DIRECTIONAL = False
DEFAULT_TITLE = "Sign"
DEFAULT_PARAMS: dict = {"text": ""}
PARAM_KEYS: tuple[str, ...] = ("text",)
MAX_TEXT_LENGTH = 1000
PROPERTY_METADATA: dict[str, dict[str, object]] = {
    "title": {
        "valueType": "text",
        "tooltip": "Display name spoken and shown for this sign.",
        "maxLength": 80,
    },
    "text": {
        "valueType": "text",
        "label": "Text",
        "tooltip": "Text read when someone uses the sign. Up to 1000 characters.",
        "maxLength": MAX_TEXT_LENGTH,
    },
}
