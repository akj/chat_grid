from pydantic import ValidationError, TypeAdapter
import pytest

from app.models import ClientPacket


def test_teleport_intent_accepts_targets_and_rejects_absolute_completion() -> None:
    adapter: TypeAdapter[ClientPacket] = TypeAdapter(ClientPacket)
    packet = adapter.validate_python(
        {"type": "teleport_to", "targetKind": "user", "targetId": "peer"}
    )
    assert packet.type == "teleport_to"
    with pytest.raises(ValidationError):
        adapter.validate_python(
            {"type": "teleport_complete", "x": 10, "y": 12, "z": 40}
        )


@pytest.mark.parametrize(
    "packet",
    [
        {"type": "update_position", "x": 1, "y": 1, "z": 0},
        {"type": "update_facing", "facingDeg": 315},
    ],
)
def test_clients_cannot_publish_absolute_pose(packet) -> None:
    with pytest.raises(ValidationError):
        TypeAdapter(ClientPacket).validate_python(packet)


def test_turn_validates_relative_direction() -> None:
    adapter: TypeAdapter[ClientPacket] = TypeAdapter(ClientPacket)

    assert adapter.validate_python({"type": "turn", "direction": "left"}).type == "turn"
    assert (
        adapter.validate_python({"type": "turn", "direction": "right"}).type == "turn"
    )
    with pytest.raises(ValidationError):
        adapter.validate_python({"type": "turn", "direction": "north"})


def test_unknown_type_rejected() -> None:
    adapter: TypeAdapter[ClientPacket] = TypeAdapter(ClientPacket)
    try:
        adapter.validate_python({"type": "unknown"})
    except ValidationError:
        return
    assert False, "validation should fail"


def test_item_add_accepts_piano_type() -> None:
    adapter: TypeAdapter[ClientPacket] = TypeAdapter(ClientPacket)
    packet = adapter.validate_python({"type": "item_add", "itemType": "piano"})
    assert packet.type == "item_add"


def test_item_piano_recording_packet_validates() -> None:
    adapter: TypeAdapter[ClientPacket] = TypeAdapter(ClientPacket)
    packet = adapter.validate_python(
        {
            "type": "item_piano_recording",
            "itemId": "p1",
            "sessionId": "opening",
            "action": "toggle_record",
        }
    )
    assert packet.type == "item_piano_recording"
    stop_packet = adapter.validate_python(
        {
            "type": "item_piano_recording",
            "itemId": "p1",
            "sessionId": "opening",
            "action": "stop_record",
        }
    )
    assert stop_packet.type == "item_piano_recording"


def test_item_transfer_packet_validates() -> None:
    adapter: TypeAdapter[ClientPacket] = TypeAdapter(ClientPacket)
    packet = adapter.validate_python(
        {"type": "item_transfer", "itemId": "i1", "targetUserId": "u2"}
    )
    assert packet.type == "item_transfer"


def test_item_hand_packets_validate() -> None:
    adapter: TypeAdapter[ClientPacket] = TypeAdapter(ClientPacket)
    packet = adapter.validate_python(
        {"type": "item_hand", "itemId": "i1", "targetUserId": "u2"}
    )
    assert packet.type == "item_hand"
    targets_packet = adapter.validate_python(
        {"type": "item_hand_targets", "itemId": "i1"}
    )
    assert targets_packet.type == "item_hand_targets"


def test_admin_user_delete_packet_validates() -> None:
    adapter: TypeAdapter[ClientPacket] = TypeAdapter(ClientPacket)
    packet = adapter.validate_python({"type": "admin_user_delete", "userId": "2"})
    assert packet.type == "admin_user_delete"


@pytest.mark.parametrize(
    "fields",
    [
        {"dx": 2, "dy": 0},
        {"dx": True, "dy": 0},
        {"dx": 0.5, "dy": 0},
        {"dx": 0, "dy": -2},
        {"dx": 0, "dy": 1, "relativeToFacing": "false"},
    ],
)
def test_move_intent_rejects_invalid_input(fields) -> None:
    with pytest.raises(ValidationError):
        TypeAdapter(ClientPacket).validate_python({"type": "move", **fields})
