import reusableView from './fixtures/ordinary-interaction.json';
import { describe, it, expect, vi } from 'vitest';
import { createInitialState, type WorldItem } from '../state/gameState';
import { itemInteractionViewSchema } from '../network/protocol';
import { createConfirmationController } from '../input/confirmationController';
import { createInteractionController } from './interactionController';
import { closeItemSessionUi } from '../input/itemSessionLifecycle';
import { handleListControlKey } from '../input/listController';
function setup(kind = 'whiteboard') {
  const state = createInitialState();
  state.player.id = 'self';
  const item = { id: 'item', type: kind, title: 'Example', x: state.player.x, y: state.player.y, z: state.player.z, params: {}, version: 1, occupiedOffsets: [{ x: 0, y: 0 }] } as WorldItem;
  state.items.set(item.id, item);
  const status = vi.fn(), send = vi.fn(), applyTextInputEdit = vi.fn();
  const confirmation = createConfirmationController({ state, announceMenuEntry: status, updateStatus: status, blip: vi.fn(), cancel: vi.fn() });
  const controller = createInteractionController({ state, send, status, confirm: confirmation.open, closeConfirmation: confirmation.close, blip: vi.fn(), cancel: vi.fn(), applyTextInputEdit, setReplaceTextOnNextType: vi.fn() });
  const show = (view: unknown, requestId?: string, ok = true, message = '') => controller.result({ type: 'item_interaction_result', itemId: 'item', requestId, ok, message, sessionId: 'session', view: view ? itemInteractionViewSchema.parse(view) : null, close: false });
  const input = (code: string, key = '', shiftKey = false) => controller.handleInput(state.mode, { code, key, shiftKey, ctrlKey: false });
  return { state, item, status, send, controller, show, input, confirmation, applyTextInputEdit };
}
const action = { id: 'write', data: {} };
const row = { id: 'add', label: 'Add message', tooltip: 'Write a message.', action, shortcut: 'Shift+Enter' };
const list = { id: 'messages', kind: 'list', title: 'Notes', rows: [row], commands: [row] };
const editor = { id: 'draft', kind: 'text', title: 'Message', maxLength: 17, submit: { id: 'save', data: { expected: 'original' } }, back: { id: 'read' }, value: 'Original', submitLabel: 'Write' };
describe('server-authored ordinary interactions', () => {
  it.each(['whiteboard', 'second-fixture'])('reuses list, text, confirmation and results for %s', kind => {
    const t = setup(kind);
    t.show(list);
    expect(t.state.mode).toBe('itemInteraction');
    t.input('Space');
    expect(t.status).toHaveBeenLastCalledWith('Write a message.');
    t.input('Enter', '', true);
    expect(t.send).toHaveBeenLastCalledWith(expect.objectContaining({ action }));
    t.show(editor, 'interaction-1');
    expect(t.controller.textEntry()?.maxLength).toBe(17);
    t.input('KeyX', 'x');
    expect(t.applyTextInputEdit).toHaveBeenCalledWith('KeyX', 'x', 17, false);
    t.state.nicknameInput = 'New';
    t.input('Enter');
    expect(t.send).toHaveBeenLastCalledWith(expect.objectContaining({ value: 'New', action: editor.submit }));
    t.show({ id: 'confirm', kind: 'confirm', title: 'Save?', message: 'Confirm this change?', submit: { id: 'commit' }, back: { id: 'read' } }, 'interaction-2');
    expect(t.state.mode).toBe('confirmYesNo');
    t.confirmation.handleInput('Enter', ''); // No is the default, so no commit.
    expect(t.send).toHaveBeenLastCalledWith(expect.objectContaining({ action: { id: 'read', data: {} } }));
    t.show(list, 'interaction-3');
    expect(t.state.mode).toBe('itemInteraction');
  });
  it('renders the same second-plugin fixture without a new item mode', () => { const t = setup('widget'); t.show(reusableView); t.input('Enter'); expect(t.send).toHaveBeenLastCalledWith(expect.objectContaining({ action: reusableView.rows[0].action })); });
  it('keeps drafts and opaque conflict context on rejection and ignores stale acknowledgements', () => {
    const t = setup();
    t.show(editor);
    t.state.nicknameInput = 'My draft';
    t.input('Enter');
    t.show(list, 'wrong');
    expect(t.state.mode).toBe('itemInteractionText');
    t.show(null, 'interaction-1', false, 'Changed.');
    expect(t.state.nicknameInput).toBe('My draft');
    t.input('Enter');
    expect(t.send).toHaveBeenLastCalledWith(expect.objectContaining({ value: 'My draft', action: editor.submit }));
  });
  it('does not refresh text or confirmations after another visitor edits', () => {
    const t = setup();
    t.show(editor);
    t.controller.reconcile();
    expect(t.send).not.toHaveBeenCalled();
    t.item.params = { entries: [] };
    t.item.version++;
    t.controller.reconcile();
    expect(t.send).not.toHaveBeenCalled();
  });
  it('closes the owned confirmation when access is lost', () => {
    const t = setup();
    t.show({ id: 'erase', kind: 'confirm', title: 'Erase?', submit: { id: 'erase' } });
    t.state.items.delete('item');
    t.controller.reconcile();
    expect(t.state.mode).toBe('confirmYesNo');
    t.controller.closed({ type: 'item_session_closed', kind: 'interaction', itemId: 'item', sessionId: 'session', reason: '' });
    expect(t.state.mode).toBe('normal');
    t.confirmation.handleInput('ArrowDown', '');
    t.confirmation.handleInput('Enter', '');
    expect(t.send).not.toHaveBeenCalled();
  });
  it('restores stable selection after visiting a nested action or writer', () => {
    const t = setup();
    const first = { ...row, id: 'first', action: { id: 'first', data: {} } };
    const second = { ...row, id: 'second', action: { id: 'second', data: {} } };
    t.show({ ...list, rows: [first, second] });
    t.input('ArrowDown'); t.input('Enter');
    t.show({ ...list, id: 'actions', rows: [row] }, 'interaction-1');
    t.input('Enter'); t.show(editor, 'interaction-2');
    t.input('Escape'); t.show({ ...list, rows: [first, second] }, 'interaction-3');
    t.input('Enter');
    expect(t.send).toHaveBeenLastCalledWith(expect.objectContaining({ action: second.action }));
  });
  it('keeps stable selection across refreshed projections and closes on Escape', () => {
    const t = setup();
    t.show({ ...list, rows: [{ ...row, id: 'first' }, row] });
    t.input('ArrowDown');
    t.show({ ...list, rows: [{ ...row, id: 'new' }, { ...row, id: 'first' }, row] });
    t.input('Enter');
    expect(t.send).toHaveBeenLastCalledWith(expect.objectContaining({ action }));
    t.show(list, 'interaction-1');
    t.input('Escape');
    expect(t.state.mode).toBe('normal');
  });
});


describe('authoritative interaction lifecycle', () => {
  it.each(['commandPalette', 'helpView'] as const)('Escape cannot return from %s to an ended session; stale closures preserve it', (mode) => {
    const t = setup(); t.show(list); t.state.mode = mode;
    const routes = { mode, commandPaletteReturnMode: 'itemInteraction' as const, helpViewerReturnMode: 'itemInteraction' as const };
    const packet = { type: 'item_session_closed' as const, kind: 'interaction' as const, itemId: 'item', sessionId: 'old', reason: '' };
    expect(closeItemSessionUi(routes, 'interaction', t.controller.closed(packet))).toEqual(routes);
    const closed = closeItemSessionUi(routes, 'interaction', t.controller.closed({ ...packet, sessionId: 'session' }));
    expect(handleListControlKey('Escape', '', [row], 0, entry => entry.label).type).toBe('cancel');
    expect(mode === 'commandPalette' ? closed.commandPaletteReturnMode : closed.helpViewerReturnMode).toBe('normal');
    expect(closed.mode).toBe(mode === 'commandPalette' ? 'normal' : 'helpView');
  });
  it('retains a multisquare view until the matching server close, ignoring old sessions', () => {
    const t = setup('widget');
    t.item.endX = t.item.x + 2;
    t.show(list);
    t.state.player.x++; t.controller.reconcile();
    expect(t.state.mode).toBe('itemInteraction');
    t.state.player.x += 20; t.controller.reconcile();
    expect(t.state.mode).toBe('itemInteraction');
    t.controller.closed({ type: 'item_session_closed', kind: 'interaction', itemId: 'item', sessionId: 'old', reason: '' });
    expect(t.state.mode).toBe('itemInteraction');
    t.controller.closed({ type: 'item_session_closed', kind: 'interaction', itemId: 'item', sessionId: 'session', reason: 'Unavailable.' });
    expect(t.state.mode).toBe('normal');
    expect(t.send).not.toHaveBeenCalled();
    expect(t.status).toHaveBeenLastCalledWith('Unavailable.');
  });
  it('keeps a remote property draft when an older interaction is revoked', () => {
    const t = setup(); t.show(list);
    t.state.mode = 'itemPropertyEdit'; t.state.nicknameInput = 'Unsaved title'; t.state.cursorPos = 4;
    t.controller.closed({ type: 'item_session_closed', kind: 'interaction', itemId: 'item', sessionId: 'session', reason: '' });
    expect(t.state.mode).toBe('itemPropertyEdit'); expect(t.state.nicknameInput).toBe('Unsaved title'); expect(t.state.cursorPos).toBe(4);
  });
  it('does not refresh or reopen a background interaction over a property draft', () => {
    const t = setup(); t.show({ ...list, refresh: { id: 'read' } }); t.input('Enter');
    t.state.mode = 'itemPropertyEdit'; t.state.nicknameInput = 'Unsaved title';
    t.show(list, 'interaction-1');
    expect(t.state.mode).toBe('itemPropertyEdit'); expect(t.state.nicknameInput).toBe('Unsaved title');
    t.send.mockClear(); t.item.version++; t.controller.reconcile();
    expect(t.send).not.toHaveBeenCalled();
  });
  it('sends the session identity on action and exit, once only', () => {
    const t = setup(); t.show(list); t.input('Enter');
    expect(t.send).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'session' }));
    t.show(list, 'interaction-1'); t.input('Escape'); t.controller.reset();
    expect(t.send.mock.calls.filter(([packet]) => packet.type === 'item_session_exit')).toEqual([[{ type: 'item_session_exit', itemId: 'item', sessionId: 'session' }]]);
  });
});
