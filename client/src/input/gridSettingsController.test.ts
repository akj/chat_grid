import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GameMode } from '../state/gameState';
import { gridSettingsResultSchema } from '../network/protocol';
import { createAdminController } from './adminController';
import { createGridSettingsController } from './gridSettingsController';

function setup() {
  const state = { mode: 'normal' as GameMode, nicknameInput: '', cursorPos: 0 };
  const send = vi.fn();
  const status = vi.fn();
  const back = vi.fn(() => { state.mode = 'adminMenu'; });
  const controller = createGridSettingsController({
    state, send, status, back, blip: vi.fn(), cue: vi.fn(), focusGrid: vi.fn(),
    applyTextInputEdit: vi.fn(), setReplaceTextOnNextType: vi.fn(),
  });
  const snapshot = {
    type: 'grid_settings_result' as const, action: 'inspect' as const,
    requestId: '', ok: true, message: 'Grid settings.', revision: 3,
    fields: [
      { id: 'startSquare', label: 'Start square', tooltip: 'Enter x, y, z on a supported platform.', valueType: 'text', minLength: 1, maxLength: 100, editable: true },
      { id: 'motd', label: 'Message of the day', tooltip: 'Shown once when a player joins.', valueType: 'text', minLength: 0, maxLength: 2000, editable: true },
    ],
    values: { startSquare: '3, 4, 0', motd: '' },
  };
  const reply = (changes = {}) => controller.result(gridSettingsResultSchema.parse({ ...snapshot, requestId: send.mock.lastCall?.[0].requestId, ...changes }));
  return { state, send, status, back, controller, reply };
}

afterEach(() => { vi.useRealTimers(); });

it('keeps fast settings requests quiet and cancels delayed feedback when closed', () => {
  vi.useFakeTimers();
  const test = setup();
  test.controller.setAvailable(true);
  test.controller.open();
  expect(test.status).not.toHaveBeenCalled();
  test.reply();
  vi.advanceTimersByTime(500);
  expect(test.status).not.toHaveBeenCalledWith('Loading grid settings...');
  test.controller.open();
  vi.advanceTimersByTime(500);
  expect(test.status).toHaveBeenLastCalledWith('Loading grid settings...');
  test.controller.open();
  test.controller.handleInput('Escape', 'Escape');
  test.status.mockClear();
  vi.advanceTimersByTime(500);
  expect(test.status).not.toHaveBeenCalled();
});

describe('grid settings', () => {
  it('opens only the server-offered admin action and consumes its fields and help', () => {
    const test = setup();
    test.controller.open();
    expect(test.send).not.toHaveBeenCalled();
    const admin = createAdminController({
      state: test.state, signalingSend: test.send, updateStatus: test.status,
      announceMenuEntry: vi.fn(), sfxUiBlip: vi.fn(), sfxUiCancel: vi.fn(),
      applyTextInputEdit: vi.fn(), setReplaceTextOnNextType: vi.fn(),
      openGridSettings: () => test.controller.open(),
    });
    test.controller.setAvailable(true);
    admin.setServerAdminMenuActions([{ id: 'grid_settings', label: 'Grid settings' }]);
    admin.openAdminMenu();
    admin.handleAdminMenuModeInput('Enter', 'Enter');
    expect(test.send.mock.lastCall?.[0]).toMatchObject({ type: 'grid_settings', action: 'inspect' });
    test.reply();
    expect(test.status).toHaveBeenLastCalledWith('Grid settings. Start square, 3, 4, 0');
    test.controller.handleInput('Space', ' ');
    expect(test.status.mock.lastCall?.[0]).toContain('Enter x, y, z on a supported platform.');
    test.controller.handleInput('Enter', 'Enter');
    expect(test.controller.getTextEntry()).toMatchObject({ label: 'Start square', value: '3, 4, 0', maxLength: 100 });
  });

  it('submits typed coordinates with the inspected revision and preserves them after a server rejection', () => {
    const test = setup();
    test.controller.setAvailable(true);
    test.controller.open();
    test.reply();
    test.controller.handleInput('Enter', 'Enter');
    test.state.nicknameInput = '-5, 20, 40';
    test.controller.handleInput('Enter', 'Enter');
    expect(test.send.mock.lastCall?.[0]).toMatchObject({ action: 'set', field: 'startSquare', value: '-5, 20, 40', expectedRevision: 3 });
    test.reply({ action: 'set', ok: false, revision: 3, message: 'That square has no platform.' });
    expect(test.state.mode).toBe('adminGridSettingsEdit');
    expect(test.controller.getTextEntry()?.value).toBe('-5, 20, 40');
    expect(test.status).toHaveBeenLastCalledWith('That square has no platform.');
    test.controller.handleInput('Enter', 'Enter');
    expect(test.send.mock.lastCall?.[0].expectedRevision).toBe(3);
    test.status.mockClear();
    test.reply({ action: 'set', revision: 5, values: { startSquare: '-5, 20, 40', motd: '' } });
    expect(test.state.mode).toBe('adminGridSettings');
    expect(test.status).toHaveBeenCalledExactlyOnceWith('-5, 20, 40');
  });

  it('ignores late cancelled replies and removes the editor when permission is revoked', () => {
    const test = setup();
    test.controller.setAvailable(true);
    test.controller.open();
    test.controller.handleInput('Escape', 'Escape');
    test.reply();
    expect(test.state.mode).toBe('adminMenu');
    test.controller.open();
    test.reply();
    test.controller.handleInput('ArrowDown', 'ArrowDown');
    test.controller.handleInput('Enter', 'Enter');
    expect(test.controller.getTextEntry()?.label).toBe('Message of the day');
    // The admin controller processes the revoked root action first.
    test.state.mode = 'adminMenu';
    test.controller.setAvailable(false);
    expect(test.state.mode).toBe('normal');
    expect(test.controller.getTextEntry()).toBeNull();
    expect(test.state.nicknameInput).toBe('');
    expect(test.status).toHaveBeenLastCalledWith('Grid settings are no longer available.');
  });

  it('returns stale edits to the accepted row so Enter reviews the current value', () => {
    const test = setup();
    test.controller.setAvailable(true);
    test.controller.open();
    test.reply();
    test.controller.handleInput('Enter', 'Enter');
    test.state.nicknameInput = '9, 9, 0';
    test.controller.handleInput('Enter', 'Enter');
    test.reply({ action: 'set', ok: false, revision: 4, message: 'Settings changed.', values: { startSquare: '8, 8, 0', motd: '' } });
    expect(test.state.mode).toBe('adminGridSettings');
    expect(test.status).toHaveBeenLastCalledWith('Settings changed. Start square, 8, 8, 0');
    const sent = test.send.mock.calls.length;
    test.controller.handleInput('Enter', 'Enter');
    expect(test.send).toHaveBeenCalledTimes(sent);
    expect(test.controller.getTextEntry()?.value).toBe('8, 8, 0');
  });

  it('uses the result after leaving a submitted field and announces a successful clear', () => {
    const test = setup();
    test.controller.setAvailable(true);
    test.controller.open();
    test.reply();
    test.controller.handleInput('ArrowDown', 'ArrowDown');
    test.controller.handleInput('Enter', 'Enter');
    test.state.nicknameInput = '';
    test.controller.handleInput('Enter', 'Enter');
    test.controller.handleInput('Escape', 'Escape');
    test.reply({ action: 'set', revision: 4, message: 'Message of the day cleared.' });
    expect(test.status).toHaveBeenLastCalledWith('Message of the day cleared.');
    test.controller.handleInput('Enter', 'Enter');
    test.state.nicknameInput = 'Hello';
    test.controller.handleInput('Enter', 'Enter');
    expect(test.send.mock.lastCall?.[0].expectedRevision).toBe(4);
  });
});
