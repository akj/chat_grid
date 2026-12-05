"""Project the normal-mode command list from canonical world state on menu entry."""

import json
from pathlib import Path
from typing import TYPE_CHECKING

from .builder_catalog import builder_menu
from .door_actions import available_actions as door_actions
from .item_geometry import list_item_point, nearest_item_cell
from .item_targets import nearby_items
from .locate import locatable_users
from .models import (
    LIVEKIT_UNAVAILABLE_MESSAGE,
    CommandAccess,
    CommandMenuRequestPacket,
    CommandMenuResultPacket,
    CommandTextPrompt,
    CommandTextRequestPacket,
    CommandTextResultPacket,
)
from .names import CHAT_COMPOSE_MAX_LENGTH, CHAT_MESSAGE_MAX_LENGTH

if TYPE_CHECKING:
    from .client import ClientConnection
    from .server import SignalingServer

COMMANDS: list[dict] = json.loads(
    Path(__file__).with_name("main_commands.json").read_text(encoding="utf-8")
)


def command_access(
    server: "SignalingServer", actor: "ClientConnection"
) -> CommandAccess:
    """Return each installed command's session grant or the reason to announce."""
    access: CommandAccess = {}
    for row in COMMANDS:
        command = row["id"]
        permission = row.get("permission")
        if permission and not server._client_has_permission(actor, permission):
            access[command] = row["denied"]
        elif command == "toggleMute" and not server.livekit_enabled:
            access[command] = LIVEKIT_UNAVAILABLE_MESSAGE
        elif command == "addItem":
            access[command] = server.item_runtime.creation_error(actor) or True
        elif command == "openWorldBuilder" and not builder_menu(
            actor.permissions or set()
        ):
            access[command] = "World Builder permission required."
        elif (
            command == "openAdminMenu"
            and not server._build_admin_menu_actions_for_client(actor)
        ):
            access[command] = "No user or admin actions available."
        else:
            access[command] = True
    return access


def text_prompt(
    server: "SignalingServer",
    actor: "ClientConnection",
    request: CommandTextRequestPacket,
) -> CommandTextResultPacket:
    """Open a text editor with the actor's live grant and current nickname."""
    command = request.commandId
    grant = command_access(server, actor)[command]
    if grant is not True:
        return CommandTextResultPacket(
            requestId=request.requestId, commandId=command, ok=False, message=grant
        )
    title, label = {
        "editNickname": ("Nickname", "Nickname"),
        "openChat": ("Chat", "Message"),
        "openPrivateChat": (
            "Private message",
            "Enter the full nickname, then your message.",
        ),
    }[command]
    is_name = command == "editNickname"
    maximum = CHAT_COMPOSE_MAX_LENGTH
    if request.targetId is not None:
        peer, denial = server.private_recipient(actor, request.targetId)
        if command != "openPrivateChat" or peer is None:
            return CommandTextResultPacket(
                requestId=request.requestId,
                commandId=command,
                ok=False,
                message=denial or "This command does not accept a recipient.",
            )
        title, label = f"Private message to {peer.nickname}", "Message"
        maximum = CHAT_MESSAGE_MAX_LENGTH
    return CommandTextResultPacket(
        requestId=request.requestId,
        commandId=command,
        ok=True,
        prompt=CommandTextPrompt(
            title=title,
            label=label,
            initial=actor.nickname if is_name else "",
            maxLength=maximum,
            submitLabel="Save" if is_name else "Send",
        ),
    )


def project(
    server: "SignalingServer",
    actor: "ClientConnection",
    request: CommandMenuRequestPacket,
) -> CommandMenuResultPacket:
    """Trust only local help/history facts, and filter to the client's supported actions."""
    items = tuple(server.items.values())
    near = nearby_items(items, actor, on_incline=server.item_runtime.on_incline(actor))
    near_actions = {
        action.id
        for item in near
        for action in server.item_runtime.available_actions(actor, item)
    }
    doors = door_actions(server.structure_service, actor)
    peers = [
        peer
        for peer in server.clients.values()
        if peer is not actor and peer.world_ready and not peer.revoked
    ]
    access = command_access(server, actor)
    facts = {
        "mainHelpAvailable": request.localFacts.get("mainHelpAvailable", False),
        "chatMessageCount": request.localFacts.get("chatMessageCount", False),
        "visibleItemCount": any(
            item.carrierId is None
            and nearest_item_cell(item, actor.x, actor.y, actor.z) is not None
            for item in items
        ),
        "userCount": bool(peers),
        "nearestUserCount": any(locatable_users(actor, peers, server.incline_service)),
        "listedItemCount": any(
            list_item_point(item, actor.x, actor.y, actor.z) is not None
            for item in items
        ),
        "hasCarriedItem": "drop" in near_actions,
        "squareItemCount": "pickup" in near_actions,
        "usableItemCount": "use" in near_actions,
        "secondaryItemCount": "secondary_use" in near_actions,
        "nearbyDoorCount": bool(doors),
        "nearbyKeypad": any("secondaryLabel" in door for door in doors),
        "manageableItemCount": bool(
            near_actions.intersection({"delete", "duplicate", "transfer", "hand"})
        ),
        "hasEditableItemTarget": "edit" in near_actions,
        "hasInspectableItemTarget": bool(near),
        "inElevator": bool(actor.elevator_id and actor.elevator_id in server.items),
    }
    supported = set(request.supportedIds)
    rows = [
        {key: row[key] for key in ("id", "label", "shortcut", "tooltip", "section")}
        for row in COMMANDS
        if row["id"] in supported
        and access[row["id"]] is True
        and (not row["whenAny"] or any(facts.get(key, False) for key in row["whenAny"]))
    ]
    return CommandMenuResultPacket(requestId=request.requestId, actions=rows)
