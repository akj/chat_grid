import { handleListControlKey, handleMenuRowKey, restoreMenuRowIndex } from './listController';
import { getEditSessionAction } from './editSession';
import type { IncomingMessage, OutgoingMessage } from '../network/protocol';
import type { GameMode } from '../state/gameState';
import { announcePropertyValue, formatPropertyRow } from './propertyControls';
import { createPendingAnnouncement } from './pendingAnnouncement';

export type AdminMenuAction = {
  id: string;
  label: string;
  tooltip?: string;
};

export type AdminRoleSummary = Extract<IncomingMessage, { type: 'admin_roles_list' }>['roles'][number];

type AdminRoleActions = Extract<IncomingMessage, { type: 'admin_roles_list' }>['roleActions'];

export type AdminUserSummary = Extract<IncomingMessage, { type: 'admin_users_list' }>['users'][number];

type AdminMutation = Extract<OutgoingMessage, { type: 'admin_role_create' | 'admin_role_delete' | 'admin_role_update_permissions' | 'admin_user_set_role' | 'admin_user_ban' | 'admin_user_unban' | 'admin_user_delete' }>;

type AdminPendingUserAction = 'set_role' | 'ban' | 'unban' | 'delete_account' | null;
type PendingAdminList = { id: string; type: 'users'; action: AdminPendingUserAction; mode: GameMode; anchor?: string; index: number } | { id: string; type: 'roles'; forUser: boolean; mode: GameMode } | null;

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
  openGridSettings?: () => void;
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
  roleNameField: () => AdminRoleActions['add'] | undefined;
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
  let adminSelectedUserId = '';
  const mutations = new Map<string, { packet: AdminMutation; mode: GameMode }>();
  let selectedRoot = '';
  let adminDeleteConfirmIndex = 0;
  let pendingList: PendingAdminList = null;
  let listRequestSequence = 0;
  const loading = createPendingAnnouncement(deps.updateStatus);

  function requestRoles(forUser: boolean, mode: GameMode): void {
    const requestId = `admin-list-${++listRequestSequence}`;
    pendingList = { id: requestId, type: 'roles', forUser, mode };
    loading.start('Loading roles...', () => pendingList?.id === requestId && deps.state.mode === mode);
    deps.signalingSend({ type: 'admin_roles_list', requestId, ...(forUser && { userId: adminSelectedUserId }) });
  }

  function requestUsers(action: AdminPendingUserAction, refresh = false): void {
    const requestId = `admin-list-${++listRequestSequence}`;
    pendingList = { id: requestId, type: 'users', action, mode: deps.state.mode, anchor: refresh ? adminUsers[adminUserIndex]?.id : undefined, index: refresh ? adminUserIndex : 0 };
    const mode = deps.state.mode;
    loading.start('Loading users...', () => pendingList?.id === requestId && deps.state.mode === mode);
    deps.signalingSend({ type: 'admin_users_list', action: action ?? undefined, requestId });
  }

  function mutate(packet: AdminMutation, mode: GameMode = deps.state.mode): void {
    const requestId = 'admin-edit-' + ++listRequestSequence;
    mutations.set(requestId, { packet, mode });
    deps.signalingSend({ ...packet, requestId });
  }

  function resetPendingLists(): void {
    loading.cancel();
    mutations.clear();
    selectedRoot = '';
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
    if (deps.state.mode.startsWith('admin')) {
      const previous = adminMenuActions[adminMenuIndex]?.id;
      adminMenuActions.splice(0, adminMenuActions.length, ...serverAdminMenuActions);
      adminMenuIndex = Math.max(0, adminMenuActions.findIndex(action => action.id === previous));
      if (!adminMenuActions.length || (selectedRoot && !adminMenuActions.some(action => action.id === selectedRoot))) {
        resetPendingLists();
        deps.state.mode = adminMenuActions.length ? 'adminMenu' : 'normal';
      }
    }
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
    deps.announceMenuEntry('Administration', adminMenuActions[0].label);
  }

  function handleAdminRolesList(message: Extract<IncomingMessage, { type: 'admin_roles_list' }>): void {
    if (!pendingList || pendingList.type !== 'roles' || message.requestId !== pendingList.id || deps.state.mode !== pendingList.mode) return;
    const forUser = pendingList.forUser;
    loading.cancel();
    pendingList = null;
    adminRoles = message.roles;
    adminRoleActions = message.roleActions;
    adminPermissionKeys = message.permissionKeys;
    adminPermissionTooltips = { ...(message.permissionTooltips ?? {}) };
    if (forUser && adminPendingUserAction === 'set_role' && adminSelectedUserId) {
      deps.state.mode = 'adminUserRoleSelect';
      const selectedUser = adminUsers.find((entry) => entry.id === adminSelectedUserId);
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
        adminSelectedUserId = '';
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
    adminUserIndex = restoreMenuRowIndex(message.users, pendingList.anchor, pendingList.index);
    loading.cancel();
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
    deps.announceMenuEntry('Users', adminUsers[adminUserIndex].label);
  }

  function handleAdminActionResult(message: Extract<IncomingMessage, { type: 'admin_action_result' }>): void {
    if (message.requestId && pendingList?.id === message.requestId) {
      if (!pendingList || pendingList.id !== message.requestId || deps.state.mode !== pendingList.mode) return;
      loading.cancel();
      pendingList = null;
      adminPendingUserAction = null;
      deps.updateStatus(message.message);
      deps.sfxUiCancel();
      return;
    }
    const edit = message.requestId && mutations.get(message.requestId);
    if (!edit || !message.requestId) return;
    mutations.delete(message.requestId);
    if (edit.mode !== deps.state.mode) return;
    if (message.action === 'role_update_permissions' && message.permissionValue) {
      const accepted = message.permissionValue;
      if (edit.packet.type !== 'admin_role_update_permissions') return;
      const { roleId } = edit.packet;
      const role = adminRoles.find(entry => entry.id === roleId && entry.name === accepted.role);
      if (role && accepted) {
        role.permissions = role.permissions.filter(key => key !== accepted.permission);
        if (accepted.enabled) role.permissions.push(accepted.permission);
        if (deps.state.mode === 'adminRolePermissionList' && role.name === adminSelectedRoleName
          && adminPermissionKeys[adminRolePermissionIndex] === accepted.permission) {
          if (!message.ok) deps.updateStatus(message.message);
          announcePropertyValue(deps.updateStatus, accepted.enabled);
          deps.sfxUiBlip();
        }
      }
      return;
    }
    deps.updateStatus(message.message);
    if (!message.ok) {
      deps.sfxUiCancel();
      return;
    }
    if (message.action === 'role_create' || message.action === 'role_delete') {
      requestRoles(false, deps.state.mode);
    } else if (adminPendingUserAction) {
      requestUsers(adminPendingUserAction, true);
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
      selectedRoot = selected.id;
      if (selected.id === 'grid_settings') {
        deps.openGridSettings?.();
        return;
      }
      if (selected.id === 'list_users') {
        requestUsers(null);
        return;
      }
      if (selected.id === 'manage_roles') {
        requestRoles(false, deps.state.mode);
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
        const replacementCandidates = role.replacementRoles;
        if (replacementCandidates.length === 0) {
          deps.updateStatus('No replacement role available.');
          deps.sfxUiCancel();
          return;
        }
        adminRoleDeleteReplacementIndex = 0;
        deps.state.mode = 'adminRoleDeleteReplacement';
        deps.updateStatus(`${adminRoleActions.replacement.label}: ${replacementCandidates[0]}.`);
        deps.sfxUiBlip();
        return;
      }
      if (role.permissionEditDenial) {
        deps.updateStatus(role.permissionEditDenial);
        deps.sfxUiCancel();
        return;
      }
      mutate({
        type: 'admin_role_update_permissions', roleId: role.id,
        permission: value, expectedEnabled: role.permissions.includes(value),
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
    const selected = adminRoles.find(role => role.name === adminSelectedRoleName);
    const candidates = selected?.replacementRoles ?? [];
    if (candidates.length === 0) {
      deps.state.mode = 'adminRolePermissionList';
      return;
    }
    const control = handleMenuRowKey(code, key, candidates, adminRoleDeleteReplacementIndex, {
      label: (name) => name,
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
      const replacement = adminRoles.find(role => role.name === candidates[adminRoleDeleteReplacementIndex]);
      if (!selected || !replacement) return;
      mutate({
        type: 'admin_role_delete',
        roleId: selected.id,
        replacementRoleId: replacement.id,
      }, 'adminRoleList');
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
    const control = handleListControlKey(code, key, adminUsers, adminUserIndex, (user) => user.label);
    if (control.type === 'move') {
      adminUserIndex = control.index;
      const selected = adminUsers[adminUserIndex];
      deps.updateStatus(`${selected.label}.`);
      deps.sfxUiBlip();
      return;
    }
    if (control.type === 'select') {
      const selected = adminUsers[adminUserIndex];
      if (!selected) return;
      adminSelectedUserId = selected.id;
      if (adminPendingUserAction === 'set_role') {
        requestRoles(true, deps.state.mode);
        deps.updateStatus(`Select new role for ${selected.username}.`);
        return;
      }
      if (adminPendingUserAction === 'ban') {
        mutate({ type: 'admin_user_ban', userId: selected.id });
        adminPendingUserAction = 'ban';
        return;
      }
      if (adminPendingUserAction === 'unban') {
        mutate({ type: 'admin_user_unban', userId: selected.id });
        adminPendingUserAction = 'unban';
        return;
      }
      if (adminPendingUserAction === 'delete_account') {
        if (!selected.deleteConfirmation?.choices.length) return;
        adminDeleteConfirmIndex = 0;
        deps.state.mode = 'adminUserDeleteConfirm';
        deps.announceMenuEntry(selected.deleteConfirmation.title, selected.deleteConfirmation.choices[0].label);
        return;
      }
      return;
    }
    if (control.type === 'cancel') {
      deps.state.mode = 'adminMenu';
      resetPendingLists();
      deps.updateStatus('Administration.');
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
      mutate({ type: 'admin_user_set_role', userId: adminSelectedUserId, roleId: selectedRole.id });
      return;
    }
    if (control.type === 'cancel') {
      deps.state.mode = 'adminUserList';
      deps.updateStatus('Select user.');
      deps.sfxUiCancel();
    }
  }

  function handleAdminUserDeleteConfirmModeInput(code: string, key: string): void {
    const user = adminUsers[adminUserIndex];
    const choices = user?.deleteConfirmation?.choices;
    if (user?.id !== adminSelectedUserId || adminPendingUserAction !== 'delete_account' || !choices?.length) {
      deps.state.mode = 'adminUserList';
      return;
    }
    const control = handleMenuRowKey(code, key, choices, adminDeleteConfirmIndex, {
      label: row => row.label, tooltip: row => row.tooltip, updateStatus: deps.updateStatus, blip: deps.sfxUiBlip,
    });
    if (control.type === 'move') {
      adminDeleteConfirmIndex = control.index;
    } else if (control.type === 'cancel' || control.type === 'select') {
      deps.state.mode = 'adminUserList';
      if (control.type === 'select' && choices[adminDeleteConfirmIndex]?.id === 'yes') {
        mutate({ type: 'admin_user_delete', userId: user.id });
      } else {
        deps.updateStatus(user.label);
        deps.sfxUiCancel();
      }
    }
  }

  function handleAdminRoleNameEditModeInput(code: string, key: string, ctrlKey: boolean): void {
    const editAction = getEditSessionAction(code);
    if (editAction === 'submit') {
      const name = deps.state.nicknameInput.trim();
      if (!name) {
        deps.updateStatus('Role name required.');
        deps.sfxUiCancel();
        return;
      }
      mutate({ type: 'admin_role_create', name }, 'adminRoleList');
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
    if (adminRoleActions) deps.applyTextInputEdit(code, key, adminRoleActions.add.maxLength, ctrlKey, true);
  }

  return {
    resetPendingLists,
    roleNameField: () => adminRoleActions?.add,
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
