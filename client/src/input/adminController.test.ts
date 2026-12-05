import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GameMode } from '../state/gameState';
import { createAdminController } from './adminController';

function createDeps() {
  return {
    state: {
      mode: 'normal' as GameMode,
      nicknameInput: '',
      cursorPos: 0,
    },
    signalingSend: vi.fn(),
    announceMenuEntry: vi.fn(),
    updateStatus: vi.fn(),
    sfxUiBlip: vi.fn(),
    sfxUiCancel: vi.fn(),
    applyTextInputEdit: vi.fn(),
    setReplaceTextOnNextType: vi.fn(),
  };
}

function receiveRoles(controller: ReturnType<typeof createAdminController>, deps: ReturnType<typeof createDeps>, roles: Parameters<typeof controller.handleAdminRolesList>[0]): void {
  controller.setServerAdminMenuActions([{ id: 'manage_roles', label: 'Manage roles' }]);
  controller.openAdminMenu();
  controller.handleAdminMenuModeInput('Enter', 'Enter');
  const request = deps.signalingSend.mock.calls.at(-1)?.[0] as { requestId?: string };
  controller.handleAdminRolesList({ ...roles, requestId: request.requestId });
}

describe('admin controller registered-user list', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ['list_users', 'List users', 'Loading users...'],
    ['manage_roles', 'Manage roles', 'Loading roles...'],
  ])('announces loading for %s only while a matching slow request is still open', (id, label, loading) => {
    vi.useFakeTimers();
    const deps = createDeps();
    const controller = createAdminController(deps);
    controller.setServerAdminMenuActions([{ id, label }]);
    controller.openAdminMenu();
    controller.handleAdminMenuModeInput('Enter', 'Enter');
    expect(deps.updateStatus).not.toHaveBeenCalled();
    vi.advanceTimersByTime(499);
    expect(deps.updateStatus).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(deps.updateStatus).toHaveBeenCalledExactlyOnceWith(loading);
    controller.openAdminMenu();
    controller.handleAdminMenuModeInput('Enter', 'Enter');
    controller.handleAdminMenuModeInput('Escape', 'Escape');
    deps.updateStatus.mockClear();
    vi.advanceTimersByTime(500);
    expect(deps.updateStatus).not.toHaveBeenCalled();
  });

  it('opens the read-only list from the server-authored Shift+Z action', () => {
    vi.useFakeTimers();
    const deps = createDeps();
    const controller = createAdminController(deps);
    controller.setServerAdminMenuActions([
      {
        id: 'list_users',
        label: 'List users',
        tooltip: 'List registered users.',
      },
    ]);

    controller.openAdminMenu();
    expect(deps.announceMenuEntry).toHaveBeenCalledWith('Administration', 'List users');
    controller.handleAdminMenuModeInput('Space', ' ');
    expect(deps.updateStatus).toHaveBeenLastCalledWith('List registered users.');
    expect(deps.signalingSend).not.toHaveBeenCalled();

    controller.handleAdminMenuModeInput('Enter', 'Enter');
    expect(deps.signalingSend).toHaveBeenCalledWith(expect.objectContaining({ type: 'admin_users_list', requestId: expect.any(String) }));
    const listRequest = deps.signalingSend.mock.calls.at(-1)?.[0] as { requestId?: string };

    controller.handleAdminUsersList({
      type: 'admin_users_list',
      requestId: listRequest.requestId,
      users: [
        {
          id: 'user-1',
          username: 'alpha',
          role: 'user',
          status: 'active',
          lastSeenAt: 1_800_000_000_000,
          label: 'Alpha is here',
          online: true,
        },
      ],
    });
    expect(deps.state.mode).toBe('adminUserList');
    expect(deps.announceMenuEntry).toHaveBeenLastCalledWith('Users', 'Alpha is here');
    vi.advanceTimersByTime(500);
    expect(deps.updateStatus).not.toHaveBeenCalledWith('Loading users...');

    controller.handleAdminUserListModeInput('Enter', 'Enter');
    expect(deps.signalingSend).toHaveBeenCalledTimes(1);
  });

  it('ignores a cancelled late list response and only accepts the matching replacement request', () => {
    const deps = createDeps();
    const controller = createAdminController(deps);
    controller.setServerAdminMenuActions([{ id: 'list_users', label: 'List users' }]);
    controller.openAdminMenu();
    controller.handleAdminMenuModeInput('Enter', 'Enter');
    const oldRequest = deps.signalingSend.mock.calls.at(-1)?.[0] as { requestId?: string };
    controller.handleAdminMenuModeInput('Escape', 'Escape');
    controller.handleAdminUsersList({ type: 'admin_users_list', requestId: oldRequest.requestId, users: [] });
    expect(deps.state.mode).toBe('normal');
    controller.openAdminMenu();
    controller.handleAdminMenuModeInput('Enter', 'Enter');
    const currentRequest = deps.signalingSend.mock.calls.at(-1)?.[0] as { requestId?: string };
    controller.handleAdminUsersList({ type: 'admin_users_list', requestId: oldRequest.requestId, users: [] });
    expect(deps.state.mode).toBe('adminMenu');
    controller.handleAdminUsersList({ type: 'admin_users_list', requestId: currentRequest.requestId, users: [] });
    expect(deps.state.mode).toBe('normal');
  });
});

describe('admin controller role mutations', () => {
  it('renders the server role catalog Add and replacement label/help', () => {
    const deps = createDeps();
    const controller = createAdminController(deps);
    const role = (id: number, name: string) => ({
      id, name, isSystem: false, userCount: 0, permissions: [], replacementRoles: name === 'custom' ? ['target'] : [],
      deleteAction: { label: `Delete role ${name}`, tooltip: 'Role delete help.' },
    });
    const catalog = {
      type: 'admin_roles_list' as const,
      roles: [role(1, 'custom'), role(2, 'target'), role(3, 'not-offered')],
      permissionKeys: [],
      roleActions: {
        add: { maxLength: 12, fieldLabel: 'Role name', label: 'New role from catalog', tooltip: 'Server create-role guidance.' },
        replacement: { label: 'Choose successor', tooltip: 'Server replacement guidance.' },
      },
    };
    receiveRoles(controller, deps, catalog);

    catalog.roles.forEach(() => controller.handleAdminRoleListModeInput('ArrowDown', 'ArrowDown'));
    expect(deps.updateStatus).toHaveBeenLastCalledWith('New role from catalog');
    controller.handleAdminRoleListModeInput('Space', ' ');
    expect(deps.updateStatus).toHaveBeenLastCalledWith('Server create-role guidance.');

    receiveRoles(controller, deps, catalog);
    controller.handleAdminRoleListModeInput('Enter', 'Enter');
    controller.handleAdminRolePermissionListModeInput('Enter', 'Enter');
    expect(deps.updateStatus).toHaveBeenLastCalledWith('Choose successor: target.');
    controller.handleAdminRoleDeleteReplacementModeInput('Space', ' ');
    expect(deps.updateStatus).toHaveBeenLastCalledWith('Server replacement guidance.');
  });

  it('uses projected delete availability and help without checking role names', () => {
    const deps = createDeps();
    const controller = createAdminController(deps);
    receiveRoles(controller, deps, {
      type: 'admin_roles_list',
      roles: [{ id: 1, name: 'custom-locked', isSystem: false, userCount: 1, permissions: [], replacementRoles: [], deleteAction: {
        label: 'Delete role custom-locked', tooltip: 'Delete the current role and reassign affected users.',
        unavailableMessage: 'This role cannot be deleted.',
      } }],
      permissionKeys: [],
      roleActions: {
        add: { maxLength: 12, fieldLabel: 'Role name', label: 'Add role', tooltip: 'Create a new role.' },
        replacement: { label: 'Replacement role', tooltip: 'Reassign affected users to this role.' },
      },
    });
    deps.signalingSend.mockClear();
    controller.handleAdminRoleListModeInput('Enter', 'Enter');
    controller.handleAdminRolePermissionListModeInput('Space', ' ');
    expect(deps.updateStatus).toHaveBeenLastCalledWith('Delete the current role and reassign affected users.');
    controller.handleAdminRolePermissionListModeInput('Enter', 'Enter');
    expect(deps.updateStatus).toHaveBeenLastCalledWith('This role cannot be deleted.');
    expect(deps.signalingSend).not.toHaveBeenCalled();
    expect(deps.state.mode).not.toBe('adminRoleDeleteReplacement');
  });

  it('announces the permission while navigating and only its value when toggling', () => {
    const deps = createDeps();
    const controller = createAdminController(deps);
    receiveRoles(controller, deps, {
      type: 'admin_roles_list',
      roles: [{ id: 1, name: 'builder', isSystem: false, userCount: 0, permissions: ['build'], replacementRoles: [], deleteAction: { label: 'Delete role builder', tooltip: 'Delete the current role and reassign affected users.' } }],
      permissionKeys: ['build', 'chat'],
      permissionTooltips: { build: 'Create and edit world structures.' },
      roleActions: {
        add: { maxLength: 12, fieldLabel: 'Role name', label: 'Add role', tooltip: 'Create a new role.' },
        replacement: { label: 'Replacement role', tooltip: 'Reassign affected users to this role.' },
      },
    });
    deps.signalingSend.mockClear();
    controller.handleAdminRoleListModeInput('Enter', 'Enter');
    deps.sfxUiBlip.mockClear();
    controller.handleAdminRolePermissionListModeInput('Space', ' ');
    expect(deps.updateStatus).toHaveBeenLastCalledWith('Create and edit world structures.');
    expect(deps.sfxUiBlip).toHaveBeenCalledOnce();
    expect(deps.signalingSend).not.toHaveBeenCalled();
    controller.handleAdminRolePermissionListModeInput('Enter', 'Enter');
    expect(deps.signalingSend).toHaveBeenLastCalledWith({
      type: 'admin_role_update_permissions', roleId: 1, permission: 'build', expectedEnabled: true, requestId: expect.any(String),
    });
    expect(deps.updateStatus).not.toHaveBeenLastCalledWith('off');
    const result = { type: 'admin_action_result', action: 'role_update_permissions', requestId: deps.signalingSend.mock.lastCall![0].requestId } as const;
    controller.handleAdminActionResult({ ...result, ok: true, message: '', permissionValue: {
      role: 'builder', permission: 'build', enabled: false,
    } });
    expect(deps.updateStatus).toHaveBeenLastCalledWith('off');
    controller.handleAdminRolePermissionListModeInput('ArrowDown', 'ArrowDown');
    expect(deps.updateStatus).toHaveBeenLastCalledWith('chat: off');
    controller.handleAdminRolePermissionListModeInput('Enter', 'Enter');
    expect(deps.signalingSend).toHaveBeenLastCalledWith({
      type: 'admin_role_update_permissions', roleId: 1, permission: 'chat', expectedEnabled: false, requestId: expect.any(String),
    });
    deps.updateStatus.mockClear();
    controller.handleAdminActionResult({ ...result, ok: true, message: '', permissionValue: {
      role: 'builder', permission: 'build', enabled: false,
    } });
    expect(deps.updateStatus).not.toHaveBeenCalled();
    controller.handleAdminActionResult({ ...result, requestId: deps.signalingSend.mock.lastCall![0].requestId, ok: false, message: 'Not authorized.' });
    expect(deps.updateStatus).toHaveBeenCalledWith('Not authorized.');
  });

  it('ignores mutation completions from closed editors', () => {
    const deps = createDeps();
    const controller = createAdminController(deps);
    controller.handleAdminActionResult({ type: 'admin_action_result', requestId: 'abandoned',
      ok: true, action: 'role_create', message: 'Created role moderator.' });
    expect(deps.signalingSend).not.toHaveBeenCalled();
    expect(deps.updateStatus).not.toHaveBeenCalled();
  });
});
