import { handleListControlKey, handleMenuRowKey } from './listController';
import { getEditSessionAction } from './editSession';
import { handleYesNoMenuInput, YES_NO_OPTIONS } from './yesNoMenu';
import type { IncomingMessage, OutgoingMessage } from '../network/protocol';
import type { GameMode } from '../state/gameState';
import { formatLastSeen } from '../ui/lastSeen';
import { announcePropertyValue, formatPropertyRow } from './propertyControls';

export type AdminMenuAction = {
  id: string;
  label: string;
  tooltip?: string;
};

export type AdminRoleSummary = {
  id: number;
  name: string;
  isSystem: boolean;
  userCount: number;
  permissions: string[];
  deleteAction: { label: string; tooltip: string; unavailableMessage?: string };
};

type AdminRoleActions = Extract<IncomingMessage, { type: 'admin_roles_list' }>['roleActions'];

export type AdminUserSummary = {
  id: string;
  username: string;
  role: string;
  status: 'active' | 'disabled';
  lastSeenAt: number;
  online: boolean;
};

function adminUserLabel(user: AdminUserSummary): string {
  return `${user.username}, ${user.role}, ${user.status}, ${formatLastSeen(user.lastSeenAt, user.online)}`;
}

export type AdminPendingUserMutation =
  | { action: 'set_role'; username: string; role: string }
  | { action: 'ban'; username: string }
  | { action: 'unban'; username: string }
  | { action: 'delete_account'; username: string };

type AdminPendingUserAction = 'set_role' | 'ban' | 'unban' | 'delete_account' | null;
type PendingAdminList = { id: string; type: 'users'; action: AdminPendingUserAction; mode: GameMode } | { id: string; type: 'roles'; forUser: boolean; mode: GameMode } | null;

type AdminControllerDeps = {
  state: {
    mode: GameMode;
    nicknameInput: string;
    cursorPos: number;
  };
  signalingSend: (message: OutgoingMessage) => void;
  announceMenuEntry: (title: string, firstOption: string) => void;
  updateStatus: (message: string) => void;
  sfxUiBlip: () => void;
  sfxUiCancel: () => void;
  applyTextInputEdit: (code: string, key: string, maxLength: number, ctrlKey?: boolean, allowReplaceOnNextType?: boolean) => void;
  setReplaceTextOnNextType: (value: boolean) => void;
};

/**
 * Creates the admin menu/runtime controller so `main.ts` can treat admin flows as one subsystem.
 */
export function createAdminController(deps: AdminControllerDeps): {
  setServerAdminMenuActions: (actions: Array<{ id: string; label: string; tooltip?: string }> | null | undefined) => void;
  getAvailableAdminActions: () => AdminMenuAction[];
  openAdminMenu: () => void;
  handleAdminRolesList: (message: Extract<IncomingMessage, { type: 'admin_roles_list' }>) => void;
  handleAdminUsersList: (message: Extract<IncomingMessage, { type: 'admin_users_list' }>) => void;
  handleAdminActionResult: (message: Extract<IncomingMessage, { type: 'admin_action_result' }>) => void;
  handleAdminMenuModeInput: (code: string, key: string) => void;
  handleAdminRoleListModeInput: (code: string, key: string) => void;
  handleAdminRolePermissionListModeInput: (code: string, key: string) => void;
  handleAdminRoleDeleteReplacementModeInput: (code: string, key: string) => void;
  handleAdminUserListModeInput: (code: string, key: string) => void;
  handleAdminUserRoleSelectModeInput: (code: string, key: string) => void;
  handleAdminUserDeleteConfirmModeInput: (code: string, key: string) => void;
  handleAdminRoleNameEditModeInput: (code: string, key: string, ctrlKey: boolean) => void;
  resetPendingLists: () => void;
} {
  const adminMenuActions: AdminMenuAction[] = [];
  let serverAdminMenuActions: AdminMenuAction[] = [];
  let adminMenuIndex = 0;
  let adminRoles: AdminRoleSummary[] = [];
  let adminRoleIndex = 0;
  let adminRoleActions: AdminRoleActions | null = null;
  let adminPermissionKeys: string[] = [];
  let adminPermissionTooltips: Record<string, string> = {};
  let adminRolePermissionIndex = 0;
  let adminRoleDeleteReplacementIndex = 0;
  let adminUsers: AdminUserSummary[] = [];
  let adminUserIndex = 0;
  let adminPendingUserAction: AdminPendingUserAction = null;
  let adminSelectedRoleName = '';
  let adminSelectedUsername = '';
  let adminPendingUserMutation: AdminPendingUserMutation | null = null;
  let adminDeleteConfirmIndex = 0;
  let pendingList: PendingAdminList = null;
  let listRequestSequence = 0;

  function requestRoles(forUser: boolean, mode: GameMode): void {
    const requestId = `admin-list-${++listRequestSequence}`;
    pendingList = { id: requestId, type: 'roles', forUser, mode };
    deps.signalingSend({ type: 'admin_roles_list', requestId });
  }

  function requestUsers(action: AdminPendingUserAction): void {
    const requestId = `admin-list-${++listRequestSequence}`;
    pendingList = { id: requestId, type: 'users', action, mode: deps.state.mode };
    deps.signalingSend({ type: 'admin_users_list', action: action ?? undefined, requestId });
    deps.updateStatus('Loading users...');
  }

  function resetPendingLists(): void {
    pendingList = null;
    adminPendingUserAction = null;
  }

  function setServerAdminMenuActions(actions: Array<{ id: string; label: string; tooltip?: string }> | null | undefined): void {
    serverAdminMenuActions = (actions || [])
      .map((entry) => ({
        id: String(entry.id || '').trim(),
        label: String(entry.label || '').trim(),
        tooltip: typeof entry.tooltip === 'string' && entry.tooltip.trim().length > 0 ? entry.tooltip.trim() : undefined,
      }))
      .filter((entry) => entry.id.length > 0 && entry.label.length > 0);
  }

  function getAvailableAdminActions(): AdminMenuAction[] {
    return [...serverAdminMenuActions];
  }

  function openAdminMenu(): void {
    resetPendingLists();
    const actions = getAvailableAdminActions();
    if (actions.length === 0) {
      deps.updateStatus('No user or admin actions available.');
      deps.sfxUiCancel();
      return;
    }
    adminMenuActions.splice(0, adminMenuActions.length, ...actions);
    adminMenuIndex = 0;
    deps.state.mode = 'adminMenu';
    deps.announceMenuEntry('Users', adminMenuActions[0].label);
  }

  function handleAdminRolesList(message: Extract<IncomingMessage, { type: 'admin_roles_list' }>): void {
    if (!pendingList || pendingList.type !== 'roles' || message.requestId !== pendingList.id || deps.state.mode !== pendingList.mode) return;
    const forUser = pendingList.forUser;
    pendingList = null;
    adminRoles = message.roles;
    adminRoleActions = message.roleActions;
    adminPermissionKeys = message.permissionKeys;
    adminPermissionTooltips = { ...(message.permissionTooltips ?? {}) };
    if (forUser && adminPendingUserAction === 'set_role' && adminSelectedUsername) {
      deps.state.mode = 'adminUserRoleSelect';
      const selectedUser = adminUsers.find((entry) => entry.username === adminSelectedUsername);
      const currentRoleIndex =
        selectedUser ? adminRoles.findIndex((entry) => entry.name === selectedUser.role) : -1;
      adminRoleIndex = currentRoleIndex >= 0 ? currentRoleIndex : 0;
      const first = adminRoles[0];
      if (first && adminRoles[adminRoleIndex]) {
        deps.announceMenuEntry('Roles', adminRoles[adminRoleIndex].name);
      } else {
        deps.updateStatus('No roles available.');
        deps.sfxUiCancel();
        deps.state.mode = 'normal';
        adminPendingUserAction = null;
        adminSelectedUsername = '';
      }
      return;
    }
    deps.state.mode = 'adminRoleList';
    adminRoleIndex = 0;
    const first = adminRoles[0];
    if (first) {
      deps.announceMenuEntry('Roles', `${first.name}, ${first.userCount}`);
    } else {
      deps.updateStatus('No roles found.');
      deps.sfxUiCancel();
    }
  }

  function handleAdminUsersList(message: Extract<IncomingMessage, { type: 'admin_users_list' }>): void {
    if (!pendingList || pendingList.type !== 'users' || message.requestId !== pendingList.id || deps.state.mode !== pendingList.mode) return;
    adminPendingUserAction = pendingList.action;
    pendingList = null;
    adminUsers = message.users;
    if (adminUsers.length === 0) {
      deps.updateStatus('No users available.');
      deps.sfxUiCancel();
      deps.state.mode = 'normal';
      adminPendingUserAction = null;
      return;
    }
    deps.state.mode = 'adminUserList';
    adminUserIndex = 0;
    const first = adminUsers[0];
    deps.announceMenuEntry('Users', adminUserLabel(first));
  }

  function handleAdminActionResult(message: Extract<IncomingMessage, { type: 'admin_action_result' }>): void {
    if (message.requestId) {
      if (!pendingList || pendingList.id !== message.requestId || deps.state.mode !== pendingList.mode) return;
      pendingList = null;
      adminPendingUserAction = null;
      deps.updateStatus(message.message);
      deps.sfxUiCancel();
      return;
    }
    if (message.ok && message.action === 'role_update_permissions') {
      const accepted = message.permissionValue;
      const role = adminRoles.find(entry => entry.name === accepted?.role);
      if (role && accepted) {
        role.permissions = role.permissions.filter(key => key !== accepted.permission);
        if (accepted.enabled) role.permissions.push(accepted.permission);
        if (deps.state.mode === 'adminRolePermissionList' && role.name === adminSelectedRoleName
          && adminPermissionKeys[adminRolePermissionIndex] === accepted.permission) {
          announcePropertyValue(deps.updateStatus, accepted.enabled);
          deps.sfxUiBlip();
        }
      }
      return;
    }
    const suppressStatusMessage =
      message.ok && message.action === 'user_set_role' && adminPendingUserMutation?.action === 'set_role';
    if (!suppressStatusMessage) {
      deps.updateStatus(message.message);
    }
    if (!message.ok) {
      adminPendingUserMutation = null;
      deps.sfxUiCancel();
      return;
    }

    const pendingUserMutation = adminPendingUserMutation;
    if (pendingUserMutation) {
      if (pendingUserMutation.action === 'set_role') {
        const target = adminUsers.find((entry) => entry.username === pendingUserMutation.username);
        if (target) {
          target.role = pendingUserMutation.role;
        }
        if (deps.state.mode === 'adminUserRoleSelect') {
          deps.state.mode = 'adminUserList';
          adminPendingUserAction = 'set_role';
          const userIndex = adminUsers.findIndex((entry) => entry.username === pendingUserMutation.username);
          if (userIndex >= 0) {
            adminUserIndex = userIndex;
            const selected = adminUsers[adminUserIndex];
            deps.updateStatus(`${adminUserLabel(selected)}.`);
          }
        }
      } else if (pendingUserMutation.action === 'ban') {
        adminUsers = adminUsers.filter((entry) => entry.username !== pendingUserMutation.username);
        if (deps.state.mode === 'adminUserList' && adminPendingUserAction === 'ban') {
          if (adminUsers.length > 0) {
            adminUserIndex = Math.max(0, Math.min(adminUserIndex, adminUsers.length - 1));
          } else {
            deps.state.mode = 'adminMenu';
            adminPendingUserAction = null;
          }
        }
      } else if (pendingUserMutation.action === 'unban') {
        adminUsers = adminUsers.filter((entry) => entry.username !== pendingUserMutation.username);
        if (deps.state.mode === 'adminUserList' && adminPendingUserAction === 'unban') {
          if (adminUsers.length > 0) {
            adminUserIndex = Math.max(0, Math.min(adminUserIndex, adminUsers.length - 1));
          } else {
            deps.state.mode = 'adminMenu';
            adminPendingUserAction = null;
          }
        }
      } else if (pendingUserMutation.action === 'delete_account') {
        adminUsers = adminUsers.filter((entry) => entry.username !== pendingUserMutation.username);
        if (deps.state.mode === 'adminUserList' && adminPendingUserAction === 'delete_account') {
          if (adminUsers.length > 0) {
            adminUserIndex = Math.max(0, Math.min(adminUserIndex, adminUsers.length - 1));
          } else {
            deps.state.mode = 'adminMenu';
            adminPendingUserAction = null;
          }
        }
      }
      adminPendingUserMutation = null;
    }

    if (message.action === 'role_create' || message.action === 'role_delete') {
      requestRoles(false, 'adminRoleList');
    }
  }

  function handleAdminMenuModeInput(code: string, key: string): void {
    if (adminMenuActions.length === 0) {
      deps.state.mode = 'normal';
      return;
    }
    const control = handleMenuRowKey(code, key, adminMenuActions, adminMenuIndex, {
      label: (entry) => entry.label,
      tooltip: (entry) => entry.tooltip,
      updateStatus: deps.updateStatus,
      blip: deps.sfxUiBlip,
      helpBlip: deps.sfxUiBlip,
    });
    if (control.type === 'move') {
      adminMenuIndex = control.index;
      return;
    }
    if (code === 'Space') return;
    if (control.type === 'select') {
      const selected = adminMenuActions[adminMenuIndex];
      if (!selected) return;
      if (selected.id === 'list_users') {
        requestUsers(null);
        return;
      }
      if (selected.id === 'manage_roles') {
        requestRoles(false, deps.state.mode);
        deps.updateStatus('Loading roles...');
        return;
      }
      if (selected.id === 'change_user_role') {
        requestUsers('set_role');
        return;
      }
      if (selected.id === 'ban_user') {
        requestUsers('ban');
        return;
      }
      if (selected.id === 'unban_user') {
        requestUsers('unban');
        return;
      }
      if (selected.id === 'delete_account') {
        requestUsers('delete_account');
      }
      return;
    }
    if (control.type === 'cancel') {
      deps.state.mode = 'normal';
      deps.updateStatus('Cancelled.');
      deps.sfxUiCancel();
    }
  }

  function handleAdminRoleListModeInput(code: string, key: string): void {
    const roleActions = adminRoleActions;
    if (!roleActions) return;
    const entries: Array<{ label: string; role?: AdminRoleSummary; tooltip: string }> = [
      ...adminRoles.map((role) => ({ label: `${role.name}, ${role.userCount}`, role, tooltip: '' })),
      { label: roleActions.add.label, tooltip: roleActions.add.tooltip },
    ];
    const control = handleMenuRowKey(code, key, entries, adminRoleIndex, {
      label: (entry) => entry.label,
      tooltip: (entry) => entry.tooltip,
      updateStatus: deps.updateStatus,
      blip: deps.sfxUiBlip,
      helpBlip: deps.sfxUiBlip,
    });
    if (control.type === 'move') {
      adminRoleIndex = control.index;
      return;
    }
    if (code === 'Space') return;
    if (control.type === 'select') {
      const selected = entries[adminRoleIndex];
      if (!selected) return;
      if (!selected.role) {
        deps.state.mode = 'adminRoleNameEdit';
        deps.state.nicknameInput = '';
        deps.state.cursorPos = 0;
        deps.setReplaceTextOnNextType(false);
        deps.updateStatus(`${roleActions.add.label}. New role name.`);
        deps.sfxUiBlip();
        return;
      }
      adminSelectedRoleName = selected.role.name;
      adminRolePermissionIndex = 0;
      deps.state.mode = 'adminRolePermissionList';
      deps.updateStatus(`${adminSelectedRoleName} permissions.`);
      deps.sfxUiBlip();
      return;
    }
    if (control.type === 'cancel') {
      deps.state.mode = 'normal';
      deps.updateStatus('Cancelled.');
      deps.sfxUiCancel();
    }
  }

  function handleAdminRolePermissionListModeInput(code: string, key: string): void {
    const role = adminRoles.find((entry) => entry.name === adminSelectedRoleName);
    if (!role || !adminRoleActions) {
      deps.state.mode = 'adminRoleList';
      return;
    }
    const entries = [...adminPermissionKeys, '__delete_role__'] as const;
    const control = handleMenuRowKey(code, key, entries, adminRolePermissionIndex, {
      label: (entry) => entry === '__delete_role__'
        ? role.deleteAction.label
        : formatPropertyRow(entry, role.permissions.includes(entry) ? 'on' : 'off'),
      tooltip: (entry) => entry === '__delete_role__'
        ? role.deleteAction.tooltip
        : adminPermissionTooltips[entry],
      updateStatus: deps.updateStatus,
      blip: deps.sfxUiBlip,
      helpBlip: deps.sfxUiBlip,
    });
    if (control.type === 'move') {
      adminRolePermissionIndex = control.index;
      return;
    }
    if (code === 'Space') return;
    if (control.type === 'select') {
      const value = entries[adminRolePermissionIndex];
      if (value === '__delete_role__') {
        if (role.deleteAction.unavailableMessage) {
          deps.updateStatus(role.deleteAction.unavailableMessage);
          deps.sfxUiCancel();
          return;
        }
        const replacementCandidates = adminRoles.filter((entry) => entry.name !== role.name);
        if (replacementCandidates.length === 0) {
          deps.updateStatus('No replacement role available.');
          deps.sfxUiCancel();
          return;
        }
        adminRoleDeleteReplacementIndex = 0;
        deps.state.mode = 'adminRoleDeleteReplacement';
        deps.updateStatus(`${adminRoleActions.replacement.label}: ${replacementCandidates[0].name}.`);
        deps.sfxUiBlip();
        return;
      }
      deps.signalingSend({
        type: 'admin_role_update_permissions', role: role.name,
        permission: value, enabled: !role.permissions.includes(value),
      });
      return;
    }
    if (control.type === 'cancel') {
      deps.state.mode = 'adminRoleList';
      deps.updateStatus('Roles.');
      deps.sfxUiCancel();
    }
  }

  function handleAdminRoleDeleteReplacementModeInput(code: string, key: string): void {
    const roleActions = adminRoleActions;
    if (!roleActions) return;
    const candidates = adminRoles.filter((entry) => entry.name !== adminSelectedRoleName);
    if (candidates.length === 0) {
      deps.state.mode = 'adminRolePermissionList';
      return;
    }
    const control = handleMenuRowKey(code, key, candidates, adminRoleDeleteReplacementIndex, {
      label: (entry) => entry.name,
      tooltip: () => roleActions.replacement.tooltip,
      updateStatus: deps.updateStatus,
      blip: deps.sfxUiBlip,
      helpBlip: deps.sfxUiBlip,
    });
    if (control.type === 'move') {
      adminRoleDeleteReplacementIndex = control.index;
      return;
    }
    if (code === 'Space') return;
    if (control.type === 'select') {
      const replacement = candidates[adminRoleDeleteReplacementIndex];
      deps.signalingSend({
        type: 'admin_role_delete',
        role: adminSelectedRoleName,
        replacementRole: replacement.name,
      });
      deps.state.mode = 'adminRoleList';
      deps.updateStatus(`Deleting ${adminSelectedRoleName}...`);
      return;
    }
    if (control.type === 'cancel') {
      deps.state.mode = 'adminRolePermissionList';
      deps.updateStatus(`${adminSelectedRoleName} permissions.`);
      deps.sfxUiCancel();
    }
  }

  function handleAdminUserListModeInput(code: string, key: string): void {
    if (adminUsers.length === 0) {
      deps.state.mode = 'normal';
      adminPendingUserAction = null;
      return;
    }
    const control = handleListControlKey(code, key, adminUsers, adminUserIndex, adminUserLabel);
    if (control.type === 'move') {
      adminUserIndex = control.index;
      const selected = adminUsers[adminUserIndex];
      deps.updateStatus(`${adminUserLabel(selected)}.`);
      deps.sfxUiBlip();
      return;
    }
    if (control.type === 'select') {
      const selected = adminUsers[adminUserIndex];
      if (!selected) return;
      adminSelectedUsername = selected.username;
      if (adminPendingUserAction === 'set_role') {
        requestRoles(true, deps.state.mode);
        deps.updateStatus(`Select new role for ${selected.username}.`);
        return;
      }
      if (adminPendingUserAction === 'ban') {
        adminPendingUserMutation = { action: 'ban', username: selected.username };
        deps.signalingSend({ type: 'admin_user_ban', username: selected.username });
        adminPendingUserAction = 'ban';
        return;
      }
      if (adminPendingUserAction === 'unban') {
        adminPendingUserMutation = { action: 'unban', username: selected.username };
        deps.signalingSend({ type: 'admin_user_unban', username: selected.username });
        adminPendingUserAction = 'unban';
        return;
      }
      if (adminPendingUserAction === 'delete_account') {
        adminDeleteConfirmIndex = 0;
        deps.state.mode = 'adminUserDeleteConfirm';
        deps.announceMenuEntry(`Delete account ${selected.username}?`, YES_NO_OPTIONS[adminDeleteConfirmIndex].label);
        return;
      }
      return;
    }
    if (control.type === 'cancel') {
      deps.state.mode = 'adminMenu';
      resetPendingLists();
      deps.updateStatus('Users.');
      deps.sfxUiCancel();
    }
  }

  function handleAdminUserRoleSelectModeInput(code: string, key: string): void {
    if (adminRoles.length === 0) {
      deps.state.mode = 'normal';
      adminPendingUserAction = null;
      return;
    }
    const control = handleListControlKey(code, key, adminRoles, adminRoleIndex, (entry) => entry.name);
    if (control.type === 'move') {
      adminRoleIndex = control.index;
      deps.updateStatus(adminRoles[adminRoleIndex].name);
      deps.sfxUiBlip();
      return;
    }
    if (control.type === 'select') {
      const selectedRole = adminRoles[adminRoleIndex];
      adminPendingUserMutation = { action: 'set_role', username: adminSelectedUsername, role: selectedRole.name };
      deps.signalingSend({ type: 'admin_user_set_role', username: adminSelectedUsername, role: selectedRole.name });
      return;
    }
    if (control.type === 'cancel') {
      deps.state.mode = 'adminUserList';
      deps.updateStatus('Select user.');
      deps.sfxUiCancel();
    }
  }

  function handleAdminUserDeleteConfirmModeInput(code: string, key: string): void {
    if (!adminSelectedUsername || adminPendingUserAction !== 'delete_account') {
      deps.state.mode = 'adminUserList';
      return;
    }
    const control = handleYesNoMenuInput(code, key, adminDeleteConfirmIndex);
    if (control.type === 'move') {
      adminDeleteConfirmIndex = control.index;
      deps.updateStatus(YES_NO_OPTIONS[adminDeleteConfirmIndex].label);
      deps.sfxUiBlip();
      return;
    }
    if (control.type === 'cancel') {
      deps.state.mode = 'adminUserList';
      const selected = adminUsers[adminUserIndex];
      if (selected) {
        deps.updateStatus(`${selected.username}, ${selected.role}, ${selected.status}.`);
      } else {
        deps.updateStatus('Select user.');
      }
      deps.sfxUiCancel();
      return;
    }
    if (control.type === 'select') {
      const choice = YES_NO_OPTIONS[adminDeleteConfirmIndex];
      if (choice.id === 'no') {
        deps.state.mode = 'adminUserList';
        const selected = adminUsers[adminUserIndex];
        if (selected) {
          deps.updateStatus(`${selected.username}, ${selected.role}, ${selected.status}.`);
        } else {
          deps.updateStatus('Select user.');
        }
        deps.sfxUiCancel();
        return;
      }
      deps.state.mode = 'adminUserList';
      deps.updateStatus(`Deleting account ${adminSelectedUsername}...`);
      adminPendingUserMutation = { action: 'delete_account', username: adminSelectedUsername };
      deps.signalingSend({ type: 'admin_user_delete', username: adminSelectedUsername });
    }
  }

  function handleAdminRoleNameEditModeInput(code: string, key: string, ctrlKey: boolean): void {
    const editAction = getEditSessionAction(code);
    if (editAction === 'submit') {
      const name = deps.state.nicknameInput.trim().toLowerCase();
      if (!name) {
        deps.updateStatus('Role name required.');
        deps.sfxUiCancel();
        return;
      }
      deps.signalingSend({ type: 'admin_role_create', name });
      deps.state.mode = 'adminRoleList';
      deps.state.nicknameInput = '';
      deps.state.cursorPos = 0;
      deps.setReplaceTextOnNextType(false);
      deps.updateStatus(`Creating role ${name}...`);
      return;
    }
    if (editAction === 'cancel') {
      deps.state.mode = 'adminRoleList';
      deps.state.nicknameInput = '';
      deps.state.cursorPos = 0;
      deps.setReplaceTextOnNextType(false);
      deps.updateStatus('Cancelled.');
      deps.sfxUiCancel();
      return;
    }
    deps.applyTextInputEdit(code, key, 32, ctrlKey, true);
  }

  return {
    resetPendingLists,
    setServerAdminMenuActions,
    getAvailableAdminActions,
    openAdminMenu,
    handleAdminRolesList,
    handleAdminUsersList,
    handleAdminActionResult,
    handleAdminMenuModeInput,
    handleAdminRoleListModeInput,
    handleAdminRolePermissionListModeInput,
    handleAdminRoleDeleteReplacementModeInput,
    handleAdminUserListModeInput,
    handleAdminUserRoleSelectModeInput,
    handleAdminUserDeleteConfirmModeInput,
    handleAdminRoleNameEditModeInput,
  };
}
