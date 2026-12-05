"""Normal command rows use live server state and the client's supported action subset."""

import json
from pathlib import Path

from app.command_palette import COMMANDS, command_access, project
from app.models import (
    CommandAccessPacket,
    CommandMenuRequestPacket,
    CommandMenuResultPacket,
    CommandTextResultPacket,
    ItemActionResultPacket,
    WallDoor,
    WorldRestoredPacket,
)
from app.world_restore import public_world


def request(ids=None, **facts):
    return CommandMenuRequestPacket(
        type="command_menu",
        requestId="menu",
        supportedIds=ids if ids is not None else [row["id"] for row in COMMANDS],
        localFacts=facts,
    )


async def test_text_editors_use_live_grants_and_recheck_the_submitted_edit(world):
    actor = world.join("Editor", permissions={"profile.update_nickname", "chat.send"})

    async def prompt(command, **target):
        await world.server._handle_message(
            actor,
            json.dumps(
                {
                    "type": "command_text_request",
                    "commandId": command,
                    "requestId": "prompt-test",
                    **target,
                }
            ),
        )
        return world.transport.last_packet_of_type(actor, CommandTextResultPacket)

    for command in ("openChat", "openPrivateChat", "editNickname"):
        result = await prompt(command)
        assert result.ok and result.prompt
        assert result.commandId == command and result.requestId == "prompt-test"
        assert result.prompt.initial == (
            actor.nickname if command == "editNickname" else ""
        )
        assert result.prompt.maxLength > 0
    peer = world.join("Recipient")
    direct = await prompt("openPrivateChat", targetId=peer.id)
    assert (
        direct.prompt and direct.prompt.title == f"Private message to {peer.nickname}"
    )
    assert direct.prompt.maxLength < result.prompt.maxLength
    peer.world_ready = False
    closed = await prompt("openPrivateChat", targetId=peer.id)
    assert not closed.ok and closed.prompt is None
    previous = actor.nickname
    actor.permissions.clear()
    await world.server._handle_message(
        actor, json.dumps({"type": "update_nickname", "nickname": "stale"})
    )
    assert actor.nickname == previous
    result = await prompt("editNickname")
    assert not result.ok and result.prompt is None
    assert result.message == command_access(world.server, actor)["editNickname"]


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
    installed = json.loads(
        (Path(__file__).parents[2] / "client/src/input/mainCommands.json").read_text()
    )
    assert set(installed) <= command_access(world.server, actor).keys()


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


def test_grid_settings_grant_offers_the_admin_menu_without_user_management(world):
    actor = world.join("settings editor", permissions={"server.manage_settings"})
    actions = world.server._build_admin_menu_actions_for_client(actor)
    assert [action["id"] for action in actions] == ["grid_settings"]
    assert actions[0]["label"] == "Grid settings"
    assert actions[0]["tooltip"]
    assert command_access(world.server, actor)["openAdminMenu"] is True
    assert "openAdminMenu" in ids(world, actor)

    actor.permissions.clear()
    assert world.server._build_admin_menu_actions_for_client(actor) == []
    assert command_access(world.server, actor)["openAdminMenu"] is not True
    assert "openAdminMenu" not in ids(world, actor)


def test_microphone_gain_uses_the_servers_grant_and_the_installed_action(world):
    actor = world.join("listener", permissions={"voice.send"})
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


def test_item_list_offer_includes_a_remote_elevation_while_locate_stays_local(world):
    actor = world.join("observer", z=0)
    item = world.server.item_service.default_item(actor, "widget")
    item.z = 40
    world.server.item_service.add_item(item)
    available = ids(world, actor)
    assert "listItems" in available and "locateNearestItem" not in available
    item.carrierId = actor.id
    assert "listItems" not in ids(world, actor)


def test_normal_commands_use_the_same_nearby_targets_as_their_shortcuts(world):
    actor = world.join("owner")
    server = world.server
    item = server.item_service.default_item(actor, "widget")
    item.x, item.y = 1, 1
    server.item_service.add_item(item)
    available = ids(world, actor)
    assert "listItems" in available
    assert not available.intersection({"editItem", "openItemManagement"})
    assert "edit" in {
        action.id for action in server.item_runtime.available_actions(actor, item)
    }
    assert not available.intersection({"useItem", "inspectItem", "secondaryUseItem"})
    board = server.item_service.default_item(actor, "whiteboard")
    server.item_service.add_item(board)
    assert {
        "editItem",
        "openItemManagement",
        "useItem",
        "secondaryUseItem",
        "inspectItem",
    } <= ids(world, actor)
    server.max_items_per_user = 0
    assert "addItem" not in ids(world, actor)


async def test_grants_menu_and_writes_agree_across_live_quota_and_permission_changes(
    make_world,
):
    cases = json.loads(
        (
            Path(__file__).parents[2] / "client/src/input/commandAccess.fixture.json"
        ).read_text()
    )
    world = make_world(max_items_per_user=1)
    actor = world.join("creator")
    other = world.join("observer")
    server = world.server

    def check(case, grants):
        assert {key: grants[key] for key in cases[case]} == cases[case]
        assert ("addItem" in ids(world, actor)) == (grants["addItem"] is True)
        assert set(grants) == {row["id"] for row in COMMANDS}

    async def intent(kind, **fields):
        await server._handle_message(actor, json.dumps({"type": kind, **fields}))
        return world.transport.last_packet_of_type(actor, ItemActionResultPacket)

    check("granted", server._build_ui_definitions(actor)["commandAccess"])
    placed = await intent("item_add", itemType="widget")
    assert placed.ok
    check(
        "atQuota",
        world.transport.last_packet_of_type(actor, CommandAccessPacket).commandAccess,
    )
    assert not world.transport.packets_of_type(other, CommandAccessPacket)
    for kind, fields in [
        ("item_add", {"itemType": "widget"}),
        ("item_duplicate", {"itemId": placed.itemId}),
    ]:
        result = await intent(kind, **fields)
        assert not result.ok and result.message == cases["atQuota"]["addItem"]
    assert (await intent("item_delete", itemId=placed.itemId)).ok
    check(
        "granted",
        world.transport.last_packet_of_type(actor, CommandAccessPacket).commandAccess,
    )
    actor.permissions.clear()
    check("revoked", command_access(server, actor))
    assert (await intent("item_add", itemType="widget")).message == cases["revoked"][
        "addItem"
    ]


async def test_quota_updates_both_owners_after_transfer_and_restore(make_world):
    world = make_world(max_items_per_user=1)
    owner = world.join("owner", user_id="1")
    receiver = world.join("receiver", user_id="2")
    server = world.server
    await server._handle_message(
        owner, json.dumps({"type": "item_add", "itemType": "widget"})
    )
    item_id = world.transport.last_packet_of_type(owner, ItemActionResultPacket).itemId
    await server._handle_message(
        owner,
        json.dumps(
            {
                "type": "item_transfer",
                "itemId": item_id,
                "targetUserId": receiver.user_id,
            }
        ),
    )

    def add_grant(client):
        return world.transport.last_packet_of_type(
            client, CommandAccessPacket
        ).commandAccess["addItem"]

    assert add_grant(owner) is True
    assert add_grant(receiver) == server.item_runtime.creation_error(receiver)
    assert isinstance(add_grant(receiver), str)
    server.items.clear()
    await server.delivery.broadcast(
        WorldRestoredPacket(type="world_restored", **public_world(server))
    )
    assert add_grant(receiver) is True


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
