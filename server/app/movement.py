"""Canonical one-square walking directions shared by movement intent handlers."""

from __future__ import annotations

COMPASS_NAMES = (
    "north",
    "northeast",
    "east",
    "southeast",
    "south",
    "southwest",
    "west",
    "northwest",
)
FACING_LABELS = {str(index * 45): name for index, name in enumerate(COMPASS_NAMES)}

COMPASS_STEPS = (
    (0, 1),
    (1, 1),
    (1, 0),
    (1, -1),
    (0, -1),
    (-1, -1),
    (-1, 0),
    (-1, 1),
)


def resolve_walk_step(
    dx: int, dy: int, facing_deg: int, relative_to_facing: bool
) -> tuple[int, int]:
    """Rotate a validated compass input into the canonical eight-way heading."""
    if not relative_to_facing or (dx, dy) == (0, 0):
        return dx, dy
    octant = COMPASS_STEPS.index((dx, dy))
    return COMPASS_STEPS[(octant + facing_deg // 45) % len(COMPASS_STEPS)]
