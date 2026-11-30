"""Register the shared whiteboard item."""

from ..plugin_helpers import build_item_module
from . import actions, definition, validator

ITEM_TYPE_PLUGIN = {
    "type": "whiteboard",
    "order": 90,
    "module": build_item_module(
        definition,
        validate_update=validator.validate_update,
        use_item=actions.use_item,
        secondary_use_item=actions.use_item,
        include_emit_controls=False,
    ),
}
