import { describe, expect, it, vi } from 'vitest';
import { createInitialState, type WorldItem } from '../state/gameState';
import { createConfirmationController } from '../input/confirmationController';
import { createWhiteboardController } from './whiteboardController';

function setup() {
  const state = createInitialState();
  state.player.id = 'self';
  const item: WorldItem = {
    id: 'board', type: 'whiteboard', title: 'Notes', x: state.player.x, y: state.player.y, z: state.player.z,
    params: { entries: [{ id: 'first', text: 'Hello' }, { id: 'second', text: 'Welcome' }] },
    capabilities: ['usable'], occupiedOffsets: [{ x: 0, y: 0 }], createdBy: 'other', updatedBy: 'other', createdAt: 0, updatedAt: 0, version: 1,
  };
  state.items.set(item.id, item);
  const status = vi.fn();
  const send = vi.fn();
  const confirmation = createConfirmationController({
    state, announceMenuEntry: vi.fn(), updateStatus: status, blip: vi.fn(), cancel: vi.fn(),
  });
  const applyTextInputEdit = vi.fn();
  const controller = createWhiteboardController({
    state, send, status, confirm: confirmation.open, closeConfirmation: confirmation.close, blip: vi.fn(), cancel: vi.fn(),
    applyTextInputEdit, setReplaceTextOnNextType: vi.fn(),
  });
  const input = (code: string, key = '', shiftKey = false) => controller.handleInput(state.mode, { code, key, shiftKey, ctrlKey: false });
  return { state, item, controller, status, send, input, confirmation, applyTextInputEdit };
}

describe('whiteboard controls', () => {
  it('reads messages in sequence with Enter and arrows without removing anything', () => {
    const { controller, status, input, send } = setup();
    controller.open('board', 'read');
    expect(status).toHaveBeenLastCalledWith('Hello');
    input('Enter');
    expect(status).toHaveBeenLastCalledWith('Welcome');
    input('Enter');
    expect(status).toHaveBeenLastCalledWith('Hello');
    input('ArrowUp');
    expect(status).toHaveBeenLastCalledWith('Welcome');
    input('Space');
    expect(status.mock.lastCall?.[0]).toContain('Remove current message');
    expect(send).not.toHaveBeenCalled();
  });

  it('removes the selected stable ID only after a default-No confirmation', () => {
    const { controller, input, confirmation, send } = setup();
    controller.open('board', 'read');
    input('Enter');
    controller.commands().find((entry) => entry.id === 'whiteboardRemove')?.run();
    confirmation.handleInput('Enter', '');
    expect(send).not.toHaveBeenCalled();
    controller.commands().find((entry) => entry.id === 'whiteboardRemove')?.run();
    confirmation.handleInput('ArrowDown', '');
    confirmation.handleInput('Enter', '');
    expect(send).toHaveBeenCalledWith({ type: 'whiteboard_action', itemId: 'board', action: 'remove', entryId: 'second', requestId: 'whiteboard-1' });
  });

  it('shares the keyboard and mobile add editor and waits for the server result', () => {
    const { controller, input, state, send, item } = setup();
    controller.open('board', 'read');
    input('Enter', '', true);
    expect(controller.textEntry()).toMatchObject({ maxLength: 255, label: 'Whiteboard message' });
    state.nicknameInput = 'A new message';
    input('Enter');
    input('Enter');
    expect(send).toHaveBeenCalledTimes(1);
    expect(state.mode).toBe('whiteboardEdit');
    controller.result({ type: 'whiteboard_result', itemId: 'board', requestId: 'whiteboard-1', ok: false, message: 'The board is full.' });
    expect(state.nicknameInput).toBe('A new message');
    input('Enter');
    item.params.entries = [...item.params.entries as object[], { id: 'third', text: 'A new message' }];
    controller.result({ type: 'whiteboard_result', itemId: 'board', requestId: 'whiteboard-2', ok: true, message: 'Message added.' });
    expect(state.mode).toBe('whiteboardRead');
    expect(state.nicknameInput).toBe('');
  });

  it('preserves the highlighted message when another entry is removed', () => {
    const { controller, item, input, status } = setup();
    controller.open('board', 'read');
    input('Enter');
    item.params.entries = [{ id: 'second', text: 'Welcome' }];
    controller.reconcile();
    input('Enter');
    expect(status).toHaveBeenLastCalledWith('Welcome');
  });

  it.each(['before menu', 'while menu is open'])('keeps Remove pinned when the message disappears %s', (when) => {
    const { controller, item, send, status } = setup();
    controller.open('board', 'read');
    const priorCommands = controller.commands();
    item.params.entries = [{ id: 'second', text: 'Welcome' }];
    controller.reconcile();
    const commands = when === 'before menu' ? controller.commands() : priorCommands;
    commands.find((entry) => entry.id === 'whiteboardRemove')?.run();
    expect(send).not.toHaveBeenCalled();
    expect(status).toHaveBeenLastCalledWith('That message was removed. Read another message before choosing Remove.');
  });

  it('closes its confirmation if the board disappears and ignores the old confirmation', () => {
    const { controller, state, confirmation, send } = setup();
    controller.open('board', 'read');
    controller.commands().find((entry) => entry.id === 'whiteboardRemove')?.run();
    expect(state.mode).toBe('confirmYesNo');
    state.items.delete('board');
    controller.reconcile();
    expect(state.mode).toBe('normal');
    confirmation.handleInput('ArrowDown', '');
    confirmation.handleInput('Enter', '');
    expect(send).not.toHaveBeenCalled();
  });

  it('confirms an add without reading a concurrent writer’s newer entry', () => {
    const { controller, state, item, input, status } = setup();
    controller.open('board', 'add');
    state.nicknameInput = 'Mine';
    input('Enter');
    item.params.entries = [{ id: 'mine', text: 'Mine' }, { id: 'other', text: 'Other writer' }];
    controller.result({ type: 'whiteboard_result', itemId: 'board', requestId: 'whiteboard-1', ok: true, message: 'Message added.' });
    expect(status).toHaveBeenLastCalledWith('Message added.');
  });

  it('keeps a changed native text draft when the previous add completes', () => {
    const { controller, state, input } = setup();
    controller.open('board', 'add');
    state.nicknameInput = 'First';
    input('Enter');
    state.nicknameInput = 'Next message';
    controller.result({ type: 'whiteboard_result', itemId: 'board', requestId: 'whiteboard-1', ok: true, message: 'Message added.' });
    expect(state.mode).toBe('whiteboardEdit');
    expect(state.nicknameInput).toBe('Next message');
  });

  it('closes an unavailable board and ignores late responses after cancellation', () => {
    const { controller, input, state, status } = setup();
    controller.open('board', 'add');
    state.nicknameInput = 'hello';
    input('Enter');
    input('Escape');
    controller.result({ type: 'whiteboard_result', itemId: 'board', requestId: 'whiteboard-1', ok: true, message: 'Message added.' });
    expect(status).not.toHaveBeenLastCalledWith(expect.stringContaining('Message added.'));
    state.items.delete('board');
    controller.reconcile();
    expect(state.mode).toBe('normal');
    expect(controller.commands()).toEqual([]);
  });
});
