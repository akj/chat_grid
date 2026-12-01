"""Server-owned UI metadata for menus and server-backed command surfaces."""

from __future__ import annotations

from typing import TypedDict

from .models import AdminRoleActions, AdminRoleMenuAction


class AdminMenuActionDefinition(TypedDict):
    """Server-authored metadata for one admin root action."""

    id: str
    label: str
    tooltip: str
    permission: str


class ItemManagementActionDefinition(TypedDict):
    """Server-authored metadata for one item-management action."""

    id: str
    label: str
    tooltip: str
    anyPermission: str
    ownPermission: str


ADMIN_ROLE_ACTIONS = AdminRoleActions(
    add=AdminRoleMenuAction(label="Add role", tooltip="Create a new role."),
    replacement=AdminRoleMenuAction(
        label="Replacement role", tooltip="Reassign affected users to this role."
    ),
)


ADMIN_MENU_ACTION_DEFINITIONS: tuple[AdminMenuActionDefinition, ...] = (
    {
        "id": "list_users",
        "label": "List users",
        "tooltip": "List registered users with role, status, and last-seen presence.",
        "permission": "user.list",
    },
    {
        "id": "manage_roles",
        "label": "Role management",
        "tooltip": "Manage roles and their permission sets.",
        "permission": "role.manage",
    },
    {
        "id": "change_user_role",
        "label": "Change user role",
        "tooltip": "Change a user's assigned role.",
        "permission": "user.change_role",
    },
    {
        "id": "ban_user",
        "label": "Ban user",
        "tooltip": "Disable a user account.",
        "permission": "user.ban_unban",
    },
    {
        "id": "unban_user",
        "label": "Unban user",
        "tooltip": "Re-enable a disabled user account.",
        "permission": "user.ban_unban",
    },
    {
        "id": "delete_account",
        "label": "Delete account",
        "tooltip": "Delete a user account permanently.",
        "permission": "account.delete.any",
    },
)

_USER_ACTIONS = (
    {
        "id": "mute",
        "label": "Mute voice for me",
        "tooltip": "Turn off this person's voice for you.",
    },
    {
        "id": "unmute",
        "label": "Unmute voice for me",
        "tooltip": "Turn on this person's voice for you.",
    },
    {
        "id": "teleport",
        "label": "Teleport",
        "tooltip": "Travel to this user's location.",
    },
    {
        "id": "message",
        "label": "Send private message",
        "tooltip": "Send a message only to this person.",
    },
)


def user_actions(can_chat: bool) -> list[dict[str, str]]:
    """Describe user-list actions for the listener's current grants."""
    return [row for row in _USER_ACTIONS if can_chat or row["id"] != "message"]


ITEM_MANAGEMENT_ACTION_DEFINITIONS: tuple[ItemManagementActionDefinition, ...] = (
    {
        "id": "duplicate",
        "label": "Duplicate here",
        "tooltip": "Create an independent copy on your square. You own the copy.",
        "anyPermission": "item.create",
        "ownPermission": "item.create",
    },
    {
        "id": "transfer",
        "label": "Transfer ownership",
        "tooltip": "Transfer ownership of this item to another user.",
        "anyPermission": "item.transfer.any",
        "ownPermission": "item.transfer.own",
    },
    {
        "id": "hand",
        "label": "Hand to user",
        "tooltip": "Hand this item to a nearby user.",
        "anyPermission": "item.pickup_drop.any",
        "ownPermission": "item.pickup_drop.own",
    },
    {
        "id": "delete",
        "label": "Delete item",
        "tooltip": "Delete this item from the world.",
        "anyPermission": "item.delete.any",
        "ownPermission": "item.delete.own",
    },
)
