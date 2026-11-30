import { applyServerItemUiDefinitions } from './itemRegistry';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState, type WorldItem } from '../state/gameState';
import { createConfirmationController } from '../input/confirmationController';
import { createWhiteboardController } from './whiteboardController';

function setup() {
  applyServerItemUiDefinitions({ itemTypes: [{ type: 'whiteboard', editableProperties: ['title'], interactionMetadata: { maxEntries: 20, maxMessageLength: 255 } }] });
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
  it('uses server interaction limits for entry availability and writing', () => {
    const { controller, input, state, applyTextInputEdit } = setup();
    applyServerItemUiDefinitions({ itemTypes: [{ type: 'whiteboard', interactionMetadata: { maxEntries: 2, maxMessageLength: 17 } }] });
    controller.open('board', 'read');
    input('Enter', '', true);
    expect(state.mode).toBe('whiteboardRead');
    applyServerItemUiDefinitions({ itemTypes: [{ type: 'whiteboard', interactionMetadata: { maxEntries: 3, maxMessageLength: 17 } }] });
    input('Enter', '', true);
    expect(controller.textEntry()?.maxLength).toBe(17);
    input('KeyX', 'x');
    expect(applyTextInputEdit).toHaveBeenLastCalledWith('KeyX', 'x', 17, false);
  });

  it('reads one selected row and offers message actions on Enter', () => {
    const { controller, status, input, send, state } = setup();
    controller.open('board', 'read');
    expect(status).toHaveBeenLastCalledWith('Hello');
    input('Enter');
    expect(state.mode).toBe('whiteboardActions');
    expect(status).toHaveBeenLastCalledWith('Replace message');
    input('Escape');
    expect(status).toHaveBeenLastCalledWith('Hello');
    input('ArrowDown');
    expect(status).toHaveBeenLastCalledWith('Welcome');
    input('Space');
    expect(status.mock.lastCall?.[0]).toContain('Erase message');
    expect(send).not.toHaveBeenCalled();
  });

  it('removes the selected stable ID only after a default-No confirmation', () => {
    const { controller, input, confirmation, send } = setup();
    controller.open('board', 'read');
    input('ArrowDown');
    controller.commands().find((entry) => entry.id === 'whiteboardRemove')?.run();
    confirmation.handleInput('Enter', '');
    expect(send).not.toHaveBeenCalled();
    controller.commands().find((entry) => entry.id === 'whiteboardRemove')?.run();
    confirmation.handleInput('ArrowDown', '');
    confirmation.handleInput('Enter', '');
    expect(send).toHaveBeenCalledWith({ type: 'whiteboard_action', itemId: 'board', action: 'remove', entryId: 'second', expectedText: 'Welcome', requestId: 'whiteboard-1' });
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
    input('ArrowDown');
    item.params.entries = [{ id: 'second', text: 'Welcome' }];
    controller.reconcile();
    input('Enter');
    expect(status.mock.lastCall?.[0]).toContain('Replace message');
  });

  it('shows one Add message row when room remains, including an empty board', () => {
    const { controller, item, input, status, state } = setup();
    controller.open('board', 'read');
    input('ArrowUp');
    expect(status).toHaveBeenLastCalledWith('Add message');
    input('Enter');
    expect(state.mode).toBe('whiteboardEdit');
    item.params.entries = [];
    controller.open('board', 'read');
    expect(status).toHaveBeenLastCalledWith('Add message');
    input('Enter');
    expect(controller.textEntry()?.submitLabel).toBe('Add message');
  });

  it('offers replacement on a full board and guards stale Add commands', () => {
    const { controller, item, input, state, status } = setup();
    controller.open('board', 'read');
    const oldAdd = controller.commands().find((command) => command.id === 'whiteboardAdd');
    item.params.entries = Array.from({ length: 20 }, (_, i) => ({ id: String(i), text: `Message ${i}` }));
    controller.open('board', 'read');
    expect(controller.commands().some((command) => command.id === 'whiteboardAdd')).toBe(false);
    input('ArrowUp');
    expect(status).toHaveBeenLastCalledWith('Message 19');
    oldAdd?.run();
    expect(state.mode).toBe('whiteboardRead');
    input('Enter', '', true);
    expect(state.mode).toBe('whiteboardRead');
    input('Enter');
    input('Enter');
    expect(state.mode).toBe('whiteboardEdit');
    expect(state.nicknameInput).toBe('Message 19');
  });

  it('opens a usable selection when Shift+Enter is requested on a full board', () => {
    const { controller, item, input, state } = setup();
    item.params.entries = Array.from({ length: 20 }, (_, i) => ({ id: String(i), text: `Message ${i}` }));
    controller.open('board', 'add');
    expect(state.mode).toBe('whiteboardRead');
    input('Enter');
    input('Enter');
    expect(state.nicknameInput).toBe('Message 0');
    expect(state.mode).toBe('whiteboardEdit');
  });

  it('returns to a usable Add row after removing the last message', () => {
    const { controller, item, state, confirmation, input, status } = setup();
    item.params.entries = [{ id: 'first', text: 'Hello' }];
    controller.open('board', 'read');
    controller.commands().find((command) => command.id === 'whiteboardRemove')?.run();
    confirmation.handleInput('ArrowDown', '');
    confirmation.handleInput('Enter', '');
    item.params.entries = [];
    controller.result({ type: 'whiteboard_result', itemId: 'board', requestId: 'whiteboard-1', ok: true, message: 'Message erased.' });
    expect(status).toHaveBeenLastCalledWith('Message erased. Add message');
    input('Enter');
    expect(state.mode).toBe('whiteboardEdit');
  });

  it('prefills replacement, pins its original contents and retains rejected drafts', () => {
    const { controller, input, state, send, item } = setup();
    controller.open('board', 'read');
    input('Enter');
    input('Enter');
    expect(controller.textEntry()).toMatchObject({ value: 'Hello', maxLength: 255, submitLabel: 'Replace message' });
    state.nicknameInput = 'Changed';
    item.params.entries = [{ id: 'first', text: 'Concurrent edit' }];
    input('Enter');
    expect(send).toHaveBeenLastCalledWith({ type: 'whiteboard_action', itemId: 'board', requestId: 'whiteboard-1', action: 'replace', entryId: 'first', expectedText: 'Hello', text: 'Changed' });
    controller.result({ type: 'whiteboard_result', itemId: 'board', requestId: 'whiteboard-1', ok: false, message: 'That message changed.' });
    expect(state.mode).toBe('whiteboardEdit');
    expect(state.nicknameInput).toBe('Changed');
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
    expect(status).toHaveBeenLastCalledWith('That message was erased. Read another message before choosing an action.');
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
    expect(status).toHaveBeenLastCalledWith('Message added. Add message');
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
