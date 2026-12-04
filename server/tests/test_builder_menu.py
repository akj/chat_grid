"""The welcome catalog and permission updates use the same builder categories."""

from app.builder_catalog import builder_menu


def test_builder_menu_selects_categories_in_canonical_order():
    assert builder_menu(set()) == []
    assert [r["id"] for r in builder_menu({"world.platform.edit"})] == ["platform"]
    for permission in ("world.checkpoint.capture", "world.checkpoint.view"):
        assert [r["id"] for r in builder_menu({permission})] == ["checkpoints"]
    assert [r["id"] for r in builder_menu({"world.structure.edit"})] == [
        "wall",
        "ambiance",
        "region",
        "travelator",
        "incline",
    ]
