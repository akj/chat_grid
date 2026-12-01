"""Normal command rows use live server state and the client's supported action subset."""

import json
from pathlib import Path

from app.command_palette import COMMANDS, project
from app.models import CommandMenuRequestPacket, CommandMenuResultPacket, WallDoor


def request(ids=None, **facts):
    return CommandMenuRequestPacket(
        type="command_menu",
        requestId="menu",
        supportedIds=ids if ids is not None else [row["id"] for row in COMMANDS],
        localFacts=facts,
    )


def ids(world, actor, **facts):
    return {row["id"] for row in project(world.server, actor, request(**facts)).actions}


def test_shared_projection_preserves_server_order_and_supported_subsets(world):
    actor = world.join("owner")
    fixture = json.loads(
        (
            Path(__file__).parents[2] / "client/src/input/commandMenu.fixture.json"
        ).read_text()
    )
    response = project(
        world.server,
        actor,
        request([row["id"] for row in reversed(fixture)] + ["future"]),
    )
    assert response.actions == fixture
    assert project(world.server, actor, request([])).actions == []
    assert len({row["id"] for row in COMMANDS}) == len(COMMANDS)


def test_client_facts_cannot_invent_world_permissions_or_targets(world):
    actor = world.join("limited", permissions=set())
    available = ids(
        world,
        actor,
        itemTypeCount=True,
        hasAdminActions=True,
        hasEditableItemTarget=True,
        voiceSendAllowed=True,
        mainHelpAvailable=True,
        chatMessageCount=True,
    )
    assert not available.intersection(
        {
            "addItem",
            "editItem",
            "openAdminMenu",
            "openWorldBuilder",
            "openChat",
            "openPrivateChat",
            "openMicGainEdit",
        }
    )
    assert {"openHelp", "chatFirst"} <= available
    assert "openHelp" not in ids(world, actor)


def test_microphone_gain_uses_the_servers_grant_and_the_installed_action(world):
    actor = world.join("NativeUi", permissions={"voice.send"})
    request = CommandMenuRequestPacket(
        type="command_menu",
        requestId="gain",
        supportedIds=["openMicGainEdit"],
        localFacts={"voiceSendAllowed": False},
    )
    assert project(world.server, actor, request).actions == [
        {
            "id": "openMicGainEdit",
            "label": "Set microphone gain",
            "shortcut": "V",
            "tooltip": "Open microphone gain editing.",
            "section": "Audio",
        }
    ]
    actor.permissions.clear()
    request.localFacts["voiceSendAllowed"] = True
    assert project(world.server, actor, request).actions == []


def test_remote_actions_and_nearby_secondary_use_share_existing_server_rules(world):
    actor = world.join("owner")
    server = world.server
    item = server.item_service.default_item(actor, "widget")
    item.x, item.y = 1, 1
    server.item_service.add_item(item)
    available = ids(world, actor)
    assert {"editItem", "openItemManagement", "listItems"} <= available
    assert not available.intersection({"useItem", "inspectItem", "secondaryUseItem"})
    board = server.item_service.default_item(actor, "whiteboard")
    server.item_service.add_item(board)
    assert {"useItem", "secondaryUseItem", "inspectItem"} <= ids(world, actor)
    server.max_items_per_user = 0
    assert "addItem" not in ids(world, actor)


def test_door_keypad_and_user_elevations_use_canonical_targets(make_world):
    world = make_world(structure_presets={"brick": {"title": "Wall"}})
    actor = world.join("owner", x=4, y=4, permissions={"item.use"})
    wall = world.server.structure_service.add_wall(
        actor, preset_id="brick", direction="north"
    )
    door = WallDoor(id="studio", offset=0, title="Studio")
    wall.doors.append(door)
    assert "useItem" in ids(world, actor)
    assert "secondaryUseItem" not in ids(world, actor)
    door.unlockMode, door.hasPin = "keypad", True
    assert "secondaryUseItem" in ids(world, actor)
    peer = world.join("upper", z=40)
    available = ids(world, actor)
    assert "listUsers" in available and "locateNearestUser" not in available
    peer.z = actor.z
    assert "locateNearestUser" in ids(world, actor)
    car = world.server.item_service.default_item(actor, "elevator")
    world.server.item_service.add_item(car)
    actor.elevator_id = car.id
    assert "chooseElevatorFloor" in ids(world, actor)
    assert "secondaryUseItem" in ids(world, actor)


async def test_packet_route_requires_world_admission_and_returns_an_empty_projection(
    world,
):
    actor = world.join("owner")
    payload = json.dumps(request([]).model_dump())
    await world.server._handle_message(actor, payload)
    assert (
        world.transport.last_packet_of_type(actor, CommandMenuResultPacket).actions
        == []
    )
    actor.world_ready = False
    world.transport.clear()
    await world.server._handle_message(actor, payload)
    assert not world.transport.packets_to(actor)
