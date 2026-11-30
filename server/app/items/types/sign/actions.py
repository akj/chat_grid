"""Sign read action."""

from __future__ import annotations

from typing import Callable

from ....item_types import ItemUseResult
from ....models import WorldItem


def use_item(
    item: WorldItem, _nickname: str, _clock_formatter: Callable[[dict], str]
) -> ItemUseResult:
    """Read the sign only to the person using it."""

    return ItemUseResult(
        self_message=item.params.get("text", "") or "This sign is blank.",
        others_message="",
    )
