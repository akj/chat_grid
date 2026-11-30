"""Keep shared region/travelator editor metadata aligned with server validation."""

import pytest
from pydantic import TypeAdapter, ValidationError

from app.builder_catalog import builder_catalog
from app.models import RegionUpdatePacket, TravelatorSecondsPerSquare, WorldCoordinate


def field(kind: str, field_id: str) -> dict:
    return next(row for row in builder_catalog([])[kind] if row["id"] == field_id)


def test_region_text_limit_matches_the_update_packet() -> None:
    limit = field("region", "name")["maxLength"]
    RegionUpdatePacket(type="region_update", regionId="region", name="a" * limit)
    with pytest.raises(ValidationError):
        RegionUpdatePacket(
            type="region_update", regionId="region", name="a" * (limit + 1)
        )


def test_travelator_speed_choices_match_server_numeric_validation() -> None:
    speed = field("travelator", "secondsPerSquare")
    adapter = TypeAdapter(TravelatorSecondsPerSquare)
    for value in [speed["default"], speed["range"]["min"], speed["range"]["max"]]:
        adapter.validate_python(value)
    for value in [
        speed["range"]["min"] - speed["range"]["step"],
        speed["range"]["max"] + speed["range"]["step"],
    ]:
        with pytest.raises(ValidationError):
            adapter.validate_python(value)


@pytest.mark.parametrize(
    "kind,ids",
    [
        ("region", ["startX", "startY", "endX", "endY"]),
        ("travelator", ["setStart", "setEnd", "slide", "floorZ"]),
    ],
)
def test_coordinate_help_matches_server_coordinate_limits(
    kind: str, ids: list[str]
) -> None:
    adapter = TypeAdapter(WorldCoordinate)
    for field_id in ids:
        limits = field(kind, field_id)["range"]
        adapter.validate_python(limits["min"])
        adapter.validate_python(limits["max"])
        for value in [limits["min"] - limits["step"], limits["max"] + limits["step"]]:
            with pytest.raises(ValidationError):
                adapter.validate_python(value)
