"""Canonical ordering for World Builder entity lists."""

import json
from pathlib import Path

from app.ambiance_service import AmbianceService
from app.builder_list import sort_key, with_sort_key
from app.models import (
    AmbianceRegion,
    NamedRegion,
    Platform,
    Travelator,
    WallStructure,
    WallDoor,
)
from app.builder_authoring import revision
from app.platform_service import PlatformService
from app.region_service import RegionService
from app.structure_service import StructureService
from app.travelator_service import TravelatorService


def test_shared_builder_descriptions_and_door_edges():
    examples = json.loads(
        (
            Path(__file__).parents[2]
            / "client/src/input/builderPresentation.fixture.json"
        ).read_text()
    )
    kinds = {
        "platform": Platform,
        "region": NamedRegion,
        "wall": WallStructure,
        "ambiance": AmbianceRegion,
        "travelator": Travelator,
    }
    for example in examples:
        entity = kinds[example["kind"]].model_validate(example["entity"])
        projected = with_sort_key(entity)
        assert projected.listEntry == example["listEntry"]
        assert entity.listEntry is None
        assert revision(projected) == revision(entity)
        if isinstance(projected, WallStructure):
            assert projected.doors[0].listEntry == example["doorEntry"]
            assert entity.doors[0].listEntry is None


def test_sort_key_orders_elevation_names_and_stable_ids() -> None:
    assert sort_key(-1, "Hall", "a") < sort_key(0, "Étage", "a")
    assert sort_key(0, "Étage", "a") > sort_key(0, "Zulu", "a")
    assert sort_key(0, "Art", "b") < sort_key(0, "Artist", "a")
    assert sort_key(0, "Same", "a") < sort_key(0, "Same", "b")
    assert sort_key(0, "\U00010000", "a") > sort_key(0, "\ue000", "a")


def test_sort_keys_are_transient_in_service_dumps(tmp_path) -> None:
    platform = Platform(
        id="platform", name="Floor", startX=0, startY=0, endX=4, endY=4, z=0
    )
    region = NamedRegion(
        id="region", name="Hall", floorZ=0, startX=0, startY=0, endX=0, endY=0
    )
    wall = WallStructure(
        id="wall",
        floorZ=0,
        startX=0,
        startY=0,
        orientation="horizontal",
        length=1,
        doors=[WallDoor(id="door", offset=0)],
    )
    ambiance = AmbianceRegion(
        id="ambiance",
        name="Rain",
        soundId="rain",
        floorZ=0,
        startX=0,
        startY=0,
        endX=0,
        endY=0,
    )
    travelator = Travelator(
        id="belt", name="Belt", floorZ=0, startX=0, startY=0, endX=1, endY=0
    )

    platforms = PlatformService(state_file=None, grid_size=5)
    platforms.platforms = {platform.id: with_sort_key(platform)}
    regions = RegionService(state_file=None, grid_size=5)
    regions.regions = {region.id: with_sort_key(region)}
    structures = StructureService(state_file=None, grid_size=5, presets={})
    structures.structures = {wall.id: with_sort_key(wall)}
    ambiances = AmbianceService(
        state_file=None, grid_size=5, sounds_dir=tmp_path / "sounds"
    )
    ambiances.ambiances = {ambiance.id: with_sort_key(ambiance)}
    travelators = TravelatorService(state_file=None, geometry=platforms)
    travelators.travelators = {travelator.id: with_sort_key(travelator)}

    assert with_sort_key(platform).sortKey is not None
    assert with_sort_key(region).sortKey is not None
    assert with_sort_key(wall).sortKey is not None
    assert with_sort_key(ambiance).sortKey is not None
    assert with_sort_key(travelator).sortKey is not None
    assert platform.sortKey is None
    assert region.sortKey is None
    assert wall.sortKey is None
    assert ambiance.sortKey is None
    assert travelator.sortKey is None
    durable = [
        platforms.dump_state(),
        regions.dump_state(),
        structures.dump_state(),
        ambiances.dump_state(),
        travelators.dump_state(),
    ]
    assert all(
        "sortKey" not in entry and "listEntry" not in entry
        for dataset in durable
        for entry in dataset
    )
    assert "listEntry" not in structures.dump_state()[0]["doors"][0]
