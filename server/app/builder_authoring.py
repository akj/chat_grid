"""Revision-bound semantic wall, embedded-door and ambiance authoring projections."""

from __future__ import annotations

from copy import deepcopy
import hashlib
import json
import math
from typing import TYPE_CHECKING, Literal, cast

from pydantic import BaseModel, ValidationError

from .builder_catalog import builder_catalog
from .client import ClientConnection
from .door_policy import valid_pin, PIN_POLICY
from .models import (
    AmbianceRegion,
    AmbianceUpsertPacket,
    BuilderAuthoringPacket,
    BuilderAuthoringResultPacket,
    COORDINATE_LIMIT,
    DoorActionPacket,
    WallDoor,
    WallStructure,
)
from .property_controls import resolve_adjustment
from .structure_service import StructureError
from .builder_list import public_wall, with_sort_key

if TYPE_CHECKING:
    from .server import SignalingServer

Entity = WallStructure | WallDoor | AmbianceRegion


def revision(entity: BaseModel, parent: WallStructure | None = None) -> str:
    """Bind a projection to its public values and any parent geometry it depends on."""
    values = entity.model_dump(
        exclude={
            "editor": True,
            "sortKey": True,
            "listEntry": True,
            "doorActions": True,
            "doors": {"__all__": {"listEntry"}},
        }
    )
    if parent is not None:
        values = {
            "door": values,
            "parent": parent.model_dump(
                exclude={"doors", "sortKey", "listEntry", "doorActions"}
            ),
        }
    return hashlib.sha256(
        json.dumps(values, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def _lookup(
    server: SignalingServer, packet: BuilderAuthoringPacket
) -> tuple[Entity, WallStructure | None]:
    if packet.kind == "ambiance":
        entity = server.ambiance_service.ambiances.get(packet.targetId or "")
        if entity is None:
            raise StructureError("Ambiance not found.")
        return entity, None
    wall = server.structure_service.structures.get(
        (packet.parentId if packet.kind == "door" else packet.targetId) or ""
    )
    if wall is None:
        raise StructureError("Wall not found.")
    if packet.kind == "wall":
        return wall, None
    door = next((door for door in wall.doors if door.id == packet.targetId), None)
    if door is None:
        raise StructureError("Door not found.")
    return door, wall


def _catalog(server: SignalingServer, kind: str) -> list[dict]:
    return deepcopy(
        builder_catalog(
            server.platform_service.footstep_sets,
            wall_presets=server.structure_service.preset_snapshot(),
            ambiance_types=server.ambiance_service.ambiance_type_snapshot(),
        )[kind]
    )


def project(
    server: SignalingServer, entity: Entity, parent: WallStructure | None = None
) -> list[dict]:
    """Adapt existing canonical descriptors with live values, axes, ranges and visibility."""
    kind = (
        "wall"
        if isinstance(entity, WallStructure)
        else "door"
        if isinstance(entity, WallDoor)
        else "ambiance"
    )
    values = entity.model_dump()
    if isinstance(entity, WallStructure):
        horizontal = entity.orientation == "horizontal"
        start = entity.startX if horizontal else entity.startY
        end = start + entity.length - 1
        values.update(
            type=entity.preset,
            setStart=start,
            setEnd=end,
            slide=entity.startY if horizontal else entity.startX,
        )
    elif isinstance(entity, AmbianceRegion):
        values.update(type=entity.soundId, slideX=entity.startX, slideY=entity.startY)
    result = []
    for row in _catalog(server, kind):
        key = row["id"]
        if row.get("context") in {"list", "draft"}:
            continue
        if isinstance(entity, WallDoor):
            if key == "clearPin" and not entity.hasPin:
                continue
            if (
                key in {"keypadSides", "pinRequiredFor", "unlockTimeoutSeconds"}
                and entity.unlockMode != "keypad"
            ):
                continue
            if key == "keypadSides" and parent is not None:
                horizontal = parent.orientation == "horizontal"
                row["options"] = [
                    {"id": "both", "label": "Both"},
                    {"id": "negative", "label": "South" if horizontal else "West"},
                    {"id": "positive", "label": "North" if horizontal else "East"},
                ]
            if key == "pin":
                row["displayValue"] = "Set" if entity.hasPin else "Unset"
        if key in values:
            row["value"] = values[key]
        if key == "delete":
            name = (
                entity.title
                if isinstance(entity, (WallStructure, WallDoor))
                else entity.name
            )
            row["confirmation"] = f"Delete {name}?"
            if isinstance(entity, WallStructure) and entity.doors:
                row["confirmation"] = (
                    f"Delete {name} and its {len(entity.doors)} attached doors?"
                )
        elif key == "clearPin":
            row["confirmation"] = "Clear this door's PIN?"
        if isinstance(entity, WallStructure):
            if key in {"setStart", "setEnd"}:
                coordinate = server.structure_service.wall_edge_anchor(
                    entity, "start" if key == "setStart" else "end"
                )
                row["displayValue"] = ", ".join(map(str, coordinate))
                if key == "setStart":
                    row["range"]["max"] = min(
                        [end] + [start + door.offset for door in entity.doors]
                    )
                else:
                    row["range"]["min"] = max(
                        [start] + [start + door.offset for door in entity.doors]
                    )
            elif key == "slide":
                row["label"] += " vertically" if horizontal else " horizontally"
        elif isinstance(entity, AmbianceRegion):
            if key in {"slideX", "slideY"}:
                first, last = (
                    (entity.startX, entity.endX)
                    if key == "slideX"
                    else (entity.startY, entity.endY)
                )
                row["range"] = {
                    "min": -COORDINATE_LIMIT,
                    "max": COORDINATE_LIMIT - (last - first),
                    "step": 1,
                    "anchor": 0,
                }
                row["displayValue"] = f"{first} to {last}"
            elif key in {"startX", "startY"}:
                row["range"]["max"] = values["end" + key[-1]]
            elif key in {"endX", "endY"}:
                row["range"]["min"] = values["start" + key[-1]]
        result.append(row)
    return result


def placement(
    server: SignalingServer, wall: WallStructure, client: ClientConnection
) -> dict:
    """Describe a new embedded door's absolute position using the parent wall axis."""
    row = next(row for row in _catalog(server, "door") if row["id"] == "position")
    horizontal = wall.orientation == "horizontal"
    start = wall.startX if horizontal else wall.startY
    end = start + wall.length - 1
    coordinate = min(end, max(start, client.x if horizontal else client.y))
    positions = server.structure_service.door_positions(wall)
    if positions:
        coordinate = min(positions, key=lambda value: abs(value - coordinate))
    row["range"].update(min=start, max=end)
    row["value"] = coordinate
    row["displayValue"] = (
        f"{coordinate if horizontal else wall.startX}, {wall.startY if horizontal else coordinate}, {wall.floorZ}"
    )
    row["options"] = [
        {
            "id": str(position),
            "label": (
                f"Edge {position - start + 1}, "
                f"{position if horizontal else wall.startX}, "
                f"{wall.startY if horizontal else position}"
            ),
        }
        for position in positions
    ]
    return row


def _validate_value(row: dict, value: object) -> None:
    kind = row.get("valueType")
    if kind == "number":
        if (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
        ):
            raise StructureError("Enter a finite number.")
        bounds = row.get("range", {})
        if (
            not bounds.get("min", -COORDINATE_LIMIT)
            <= value
            <= bounds.get("max", COORDINATE_LIMIT)
        ):
            raise StructureError("Keep the value within the current property limits.")
        if bounds.get("step", 1) >= 1 and value != int(value):
            raise StructureError("Enter a whole number for this property.")
    elif kind == "boolean":
        if not isinstance(value, bool):
            raise StructureError("Choose Yes or No for this property.")
    elif kind in {"text", "sound"}:
        if (
            not isinstance(value, str)
            or len(value) > row.get("maxLength", 1000)
            or len(value.strip()) < row.get("minLength", 0)
        ):
            raise StructureError("Enter text within the property length limit.")
    elif kind == "list":
        if not any(
            value == option.get("id", option) for option in row.get("options", [])
        ):
            raise StructureError("Choose one of this property's available options.")
    elif row["id"] not in {"pin", "clearPin"}:
        raise StructureError("This row is an action, not an editable property.")


def _set_wall(
    server: SignalingServer, wall: WallStructure, key: str, value: object
) -> WallStructure:
    service = server.structure_service
    if key in {"setStart", "setEnd"}:
        return service.set_wall_endpoint(
            wall.id,
            endpoint="start" if key == "setStart" else "end",
            coordinate=int(cast(int, value)),
        )
    if key == "slide":
        current = wall.startY if wall.orientation == "horizontal" else wall.startX
        return service.slide_wall(wall.id, delta=int(cast(int, value)) - current)
    if key == "orientation":
        return service.rotate_wall(
            wall.id, orientation=cast(Literal["horizontal", "vertical"], value)
        )
    return service.update_wall(
        wall.id,
        preset_id=cast(str, value) if key == "type" else None,
        sound_transmission=cast(float, value) if key == "soundTransmission" else None,
        occlusion_lowpass_hz=int(cast(int, value))
        if key == "occlusionLowpassHz"
        else None,
        contact_sound=cast(str, value) if key == "contactSound" else None,
    )


def _set_ambiance(
    server: SignalingServer, entity: AmbianceRegion, key: str, value: object
) -> AmbianceRegion:
    service = server.ambiance_service
    edges = {"startX": "west", "endX": "east", "startY": "south", "endY": "north"}
    if key in edges:
        return service.set_ambiance_edge(
            entity.id, edge=edges[key], coordinate=int(cast(int, value))
        )
    if key in {"slideX", "slideY"}:
        return service.slide_ambiance_to(
            entity.id, axis=key[-1].lower(), coordinate=int(cast(int, value))
        )
    return service.update_ambiance(
        entity.id,
        name=cast(str, value) if key == "name" else None,
        sound_id=cast(str, value) if key == "type" else None,
        volume=int(cast(int, value)) if key == "volume" else None,
        fade_distance=cast(float, value) if key == "fadeDistance" else None,
    )


async def handle(
    server: SignalingServer, client: ClientConnection, packet: BuilderAuthoringPacket
) -> None:
    """Validate a correlated intent and return a fresh projection without reflecting secrets."""
    ok, message = False, ""
    pin_setup_required = False
    entity: Entity | None = None
    parent: WallStructure | None = None

    def permitted() -> bool:
        return (
            client.authenticated
            and client.world_ready
            and server._client_has_permission(client, "world.structure.edit")
        )

    try:
        if not permitted():
            raise StructureError("Not authorized to edit world structures.")
        if packet.action == "create":
            if packet.kind != "door" or packet.targetId is not None:
                raise StructureError(
                    "Only a wall-attached door uses this creation action."
                )
            parent = server.structure_service.structures.get(packet.parentId or "")
            if parent is None:
                raise StructureError("Wall not found.")
            expected = revision(parent)
            if packet.expectedRevision != expected:
                raise StructureError(
                    "This wall changed. Review its current values and try again."
                )
            position = packet.value
            start = (
                parent.startX if parent.orientation == "horizontal" else parent.startY
            )
            if (
                isinstance(position, bool)
                or not isinstance(position, (int, float))
                or not math.isfinite(position)
                or position != int(position)
                or not start <= position < start + parent.length
            ):
                raise StructureError("Choose an occupied wall edge for the door.")
            if not server._consume_rate_limit(client, "item_changes"):
                raise StructureError("You are changing doors too quickly. Please wait.")
            creation_wall = parent

            def can_create() -> bool:
                current = server.structure_service.structures.get(creation_wall.id)
                return (
                    permitted()
                    and current is not None
                    and revision(current) == expected
                )

            result = await server.door_runtime.handle(
                client,
                DoorActionPacket(
                    type="door_action",
                    structureId=creation_wall.id,
                    action="add",
                    offset=int(position) - start,
                ),
                can_edit=can_create,
            )
            packet = packet.model_copy(update={"targetId": result.doorId})
        else:
            entity, parent = _lookup(server, packet)
            if packet.action == "set":
                if packet.expectedRevision != revision(entity, parent):
                    raise StructureError(
                        "This object changed. Review its current values and try again."
                    )
                row = next(
                    (
                        row
                        for row in project(server, entity, parent)
                        if row["id"] == packet.field
                    ),
                    None,
                )
                if row is None:
                    raise StructureError("This property is not currently editable.")
                value = (
                    resolve_adjustment(
                        row.get("value"), row, packet.operation, clamp=True
                    )
                    if packet.operation is not None
                    else packet.value
                )
                _validate_value(row, value)
                pin_setup_required = (
                    isinstance(entity, WallDoor)
                    and packet.field == "unlockMode"
                    and value == "keypad"
                    and not entity.hasPin
                )
                if not pin_setup_required and not server._consume_rate_limit(
                    client, "item_updates"
                ):
                    raise StructureError(
                        "You are changing properties too quickly. Please wait."
                    )
                # The confirmed PIN write enables keypad mode atomically.
                if not pin_setup_required:
                    if isinstance(entity, WallStructure):
                        entity = _set_wall(
                            server, entity, cast(str, packet.field), value
                        )
                        await server._publish_door_wall(entity)
                    elif isinstance(entity, AmbianceRegion):
                        entity = _set_ambiance(
                            server, entity, cast(str, packet.field), value
                        )
                        server._request_state_save()
                        await server.delivery.broadcast(
                            AmbianceUpsertPacket(
                                type="ambiance_upsert",
                                ambiance=with_sort_key(entity),
                            )
                        )
                    else:
                        expected = packet.expectedRevision

                        def can_edit() -> bool:
                            if not permitted():
                                return False
                            try:
                                current, wall = _lookup(server, packet)
                                return revision(current, wall) == expected
                            except StructureError:
                                return False

                        values = {packet.field: value}
                        if packet.field in {"pin", "clearPin"}:
                            values = {
                                "pin": packet.pin if packet.field == "pin" else ""
                            }
                            if packet.field == "pin" and (
                                packet.pin is None or not valid_pin(packet.pin)
                            ):
                                raise StructureError(PIN_POLICY["invalidMessage"])
                        await server.door_runtime.handle(
                            client,
                            DoorActionPacket.model_validate(
                                {
                                    "type": "door_action",
                                    "action": "update",
                                    "structureId": packet.parentId,
                                    "doorId": packet.targetId,
                                    "revision": entity.revision,
                                    **values,
                                }
                            ),
                            can_edit=can_edit,
                        )
        ok = True
    except (ValueError, TypeError) as exc:
        message = (
            str(exc.errors()[0]["msg"])
            if isinstance(exc, ValidationError)
            else str(exc)
        )
    entity, parent = None, None
    if permitted():
        try:
            entity, parent = _lookup(server, packet)
        except StructureError:
            pass
    await server.delivery.send(
        client,
        BuilderAuthoringResultPacket(
            requestId=packet.requestId,
            kind=packet.kind,
            action=packet.action,
            ok=ok,
            message=message,
            pinSetupRequired=pin_setup_required,
            targetId=packet.targetId,
            parentId=packet.parentId,
            entity=public_wall(server.structure_service, entity).model_dump()
            if isinstance(entity, WallStructure)
            else entity.model_dump()
            if entity
            else None,
            fields=project(server, entity, parent) if entity else None,
            revision=revision(entity, parent) if entity else None,
            placement=placement(server, entity, client)
            if isinstance(entity, WallStructure)
            else None,
        ),
    )
