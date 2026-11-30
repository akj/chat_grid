from __future__ import annotations

import asyncio

import pytest

from app.item_catalog import get_item_definition
from app.models import Platform
from app.server import SignalingServer


def test_platform_builder_catalog_matches_validation_and_installed_sounds(
    world,
) -> None:
    """Both clients receive the same controls and the running grid's footstep options."""
    rows = world.server._build_ui_definitions()["builderCatalog"]["platform"]
    fields = {row["id"]: row for row in rows}
    schema = Platform.model_json_schema()["properties"]
    assert list(fields) == [
        "add",
        "name",
        "startX",
        "startY",
        "endX",
        "endY",
        "z",
        "footstepSet",
        "teleportable",
        "create",
        "delete",
    ]
    assert fields["name"]["maxLength"] == schema["name"]["maxLength"]
    for key in ("startX", "startY", "endX", "endY", "z"):
        assert fields[key]["range"] == {
            "min": schema[key]["minimum"],
            "max": schema[key]["maximum"],
            "step": 1,
            "anchor": 0,
        }
    for key in ("footstepSet", "teleportable"):
        assert fields[key]["default"] == schema[key]["default"]
    assert fields["footstepSet"]["options"] == [
        {"id": s.id, "label": s.title}
        for s in world.server.platform_service.footstep_sets
    ]


def test_ui_definitions_are_complete_for_all_item_types() -> None:
    server = SignalingServer("127.0.0.1", 8765, None, None)
    definitions = server._build_ui_definitions()

    item_type_order = definitions.get("itemTypeOrder")
    item_types = definitions.get("itemTypes")
    assert isinstance(item_type_order, list)
    assert isinstance(item_types, list)
    assert item_type_order
    assert len(item_types) == len(item_type_order)
    assert [entry.get("type") for entry in item_types] == item_type_order
    assert {"sign", "whiteboard"}.issubset(item_type_order)
    labels = [entry["label"] for entry in item_types]
    assert labels == sorted(labels, key=str.casefold)

    required_global_property_keys = {
        "useSound",
        "emitSound",
        "useCooldownMs",
        "emitRange",
        "directional",
        "emitSoundSpeed",
        "emitSoundTempo",
        "emitInitialDelay",
        "emitLoopDelay",
    }
    required_system_metadata_keys = {
        "type",
        "x",
        "y",
        "z",
        "carrierId",
        "version",
        "createdBy",
        "updatedBy",
        "createdAt",
        "updatedAt",
        "capabilities",
    }

    for entry in item_types:
        assert isinstance(entry.get("type"), str)
        assert isinstance(entry.get("label"), str)
        assert isinstance(entry.get("editableProperties"), list)
        assert isinstance(entry.get("capabilities"), list)
        assert isinstance(entry.get("propertyMetadata"), dict)
        assert isinstance(entry.get("globalProperties"), dict)

        editable_properties = entry["editableProperties"]
        capabilities = entry["capabilities"]
        property_metadata = entry["propertyMetadata"]
        global_properties = entry["globalProperties"]
        item_type = entry["type"]

        assert capabilities
        assert required_global_property_keys.issubset(set(global_properties.keys()))
        assert required_system_metadata_keys.issubset(set(property_metadata.keys()))
        exposed_properties = (
            required_system_metadata_keys
            | set(global_properties)
            | set(editable_properties)
            | set(get_item_definition(item_type).default_params)
        )
        for property_key in exposed_properties:
            assert property_key in property_metadata
            metadata = property_metadata[property_key]
            assert isinstance(metadata, dict)
            assert isinstance(metadata.get("tooltip"), str)
            assert metadata["tooltip"].strip()
            if metadata.get("valueType") == "list":
                options = metadata.get("options")
                assert isinstance(options, list)
                assert options


@pytest.mark.asyncio
async def test_state_save_requests_are_debounced(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    server = SignalingServer("127.0.0.1", 8765, None, None)
    save_calls: list[str] = []

    def fake_save_state() -> None:
        save_calls.append("saved")

    monkeypatch.setattr(server.world_store, "save", fake_save_state)

    server._request_state_save()
    server._request_state_save()
    server._request_state_save()
    await asyncio.sleep(0.25)
    assert len(save_calls) == 1

    server._request_state_save()
    await asyncio.sleep(0.25)
    assert len(save_calls) == 2
