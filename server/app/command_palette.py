"""Project the normal-mode command list from canonical world state on menu entry."""

import json
from pathlib import Path
from typing import TYPE_CHECKING

from .builder_catalog import builder_menu
from .door_actions import available_actions as door_actions
from .item_geometry import nearest_item_cell
from .item_targets import nearby_items
from .models import CommandMenuRequestPacket, CommandMenuResultPacket

if TYPE_CHECKING:
    from .client import ClientConnection
    from .server import SignalingServer

COMMANDS: list[dict] = json.loads(
    Path(__file__).with_name("main_commands.json").read_text(encoding="utf-8")
)


def project(
    server: "SignalingServer",
    actor: "ClientConnection",
    request: CommandMenuRequestPacket,
) -> CommandMenuResultPacket:
    """Trust only local help/history facts, and filter to the client's supported actions."""
    items = tuple(server.items.values())
    near = nearby_items(items, actor)
    near_actions = {
        action.id
        for item in near
        for action in server.item_runtime.available_actions(actor, item)
    }
    doors = door_actions(server.structure_service, actor)
    world_actions: set[str] = set()
    for item in items:
        world_actions.update(
            action.id for action in server.item_runtime.available_actions(actor, item)
        )
        if "edit" in world_actions and world_actions.intersection(
            {"delete", "duplicate", "transfer", "hand"}
        ):
            break
    peers = [
        peer
        for peer in server.clients.values()
        if peer is not actor and peer.world_ready and not peer.revoked
    ]
    can_create = server._client_has_permission(actor, "item.create") and (
        not actor.user_id
        or server.item_runtime._owned_item_count(actor.user_id)
        < server.max_items_per_user
    )
    facts = {
        "mainHelpAvailable": request.localFacts.get("mainHelpAvailable", False),
        "chatMessageCount": request.localFacts.get("chatMessageCount", False),
        "voiceSendAllowed": server._client_has_permission(actor, "voice.send"),
        "hasAdminActions": bool(server._build_admin_menu_actions_for_client(actor)),
        "hasWorldBuilder": bool(builder_menu(actor.permissions or set())),
        "itemTypeCount": can_create,
        "visibleItemCount": any(
            item.carrierId is None
            and nearest_item_cell(item, actor.x, actor.y, actor.z) is not None
            for item in items
        ),
        "userCount": bool(peers),
        "nearestUserCount": any(peer.z == actor.z for peer in peers),
        "hasCarriedItem": "drop" in near_actions,
        "squareItemCount": "pickup" in near_actions,
        "usableItemCount": "use" in near_actions,
        "secondaryItemCount": "secondary_use" in near_actions,
        "nearbyDoorCount": bool(doors),
        "nearbyKeypad": any("secondaryLabel" in door for door in doors),
        "manageableItemCount": bool(
            world_actions.intersection({"delete", "duplicate", "transfer", "hand"})
        ),
        "hasEditableItemTarget": "edit" in world_actions,
        "hasInspectableItemTarget": bool(near),
        "inElevator": bool(
            actor.elevator_id
            and actor.elevator_id in server.items
            and server._client_has_permission(actor, "item.use")
        ),
    }
    supported = set(request.supportedIds)
    rows = [
        {key: row[key] for key in ("id", "label", "shortcut", "tooltip", "section")}
        for row in COMMANDS
        if row["id"] in supported
        and (
            not row.get("permission")
            or server._client_has_permission(actor, row["permission"])
        )
        and (not row["whenAny"] or any(facts.get(key, False) for key in row["whenAny"]))
    ]
    return CommandMenuResultPacket(requestId=request.requestId, actions=rows)
