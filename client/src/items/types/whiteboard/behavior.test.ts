import { applyServerItemUiDefinitions } from '../../itemRegistry';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState, type WorldItem } from '../../../state/gameState';
import { ItemBehaviorRegistry } from '../behaviorRegistry';
import type { ItemBehaviorDeps } from '../runtimeShared';

function setup() {
  applyServerItemUiDefinitions({ itemTypes: [{ type: 'whiteboard', editableProperties: ['title'], interactionMetadata: { maxEntries: 20, maxMessageLength: 255 } }] });
  const state = createInitialState();
  state.player.id = 'self';
  const board: WorldItem = {
    id: 'board', type: 'whiteboard', title: 'Notes',
    x: state.player.x, y: state.player.y, z: state.player.z,
    params: { entries: [{ id: 'first', text: 'Hello' }, { id: 'second', text: 'Welcome' }] },
    capabilities: ['usable'], occupiedOffsets: [{ x: 0, y: 0 }],
    createdBy: 'owner', updatedBy: 'owner', createdAt: 0, updatedAt: 0, version: 1,
  };
  state.items.set(board.id, board);
  const updateStatus = vi.fn();
  const signalingSend = vi.fn();
  const registry = new ItemBehaviorRegistry({
    state, updateStatus, signalingSend,
    audio: { sfxUiBlip: vi.fn(), sfxUiCancel: vi.fn(), registerSpatialUpdater: vi.fn() },
    confirm: vi.fn(), closeConfirmation: vi.fn(),
    applyTextInputEdit: vi.fn(), setReplaceTextOnNextType: vi.fn(),
  } as unknown as ItemBehaviorDeps);
  const input = (code: string) => registry.handleModeInput(state.mode, { code, key: '', ctrlKey: false, shiftKey: false });
  return { state, board, registry, updateStatus, signalingSend, input };
}

describe('registered whiteboard behavior', () => {
  it('routes use, writing, acknowledgements and world cleanup through item hooks', () => {
    const { state, registry, signalingSend, updateStatus, input } = setup();
    expect(registry.onActionResultStatus({ type: 'item_action_result', ok: true, action: 'secondary_use', itemId: 'board', message: '' })).toBe(true);
    expect(registry.getTextEntry()?.maxLength).toBe(255);
    state.nicknameInput = 'New note';
    input('Enter');
    expect(signalingSend).toHaveBeenCalledWith(expect.objectContaining({ type: 'whiteboard_action', action: 'add', text: 'New note' }));
    expect(registry.onIncomingMessage({
      type: 'whiteboard_result', itemId: 'board', requestId: 'whiteboard-1', ok: true, message: 'Message added.',
    })).toBe(true);
    expect(state.mode).toBe('whiteboardRead');
    expect(registry.getTextEntry()).toBeNull();
    state.items.delete('board');
    registry.onWorldUpdate();
    expect(state.mode).toBe('normal');
    expect(updateStatus).toHaveBeenLastCalledWith('The whiteboard is no longer available here.');
  });

  it('preserves a captured command target when selection changes', () => {
    const { registry, board, state, input } = setup();
    registry.onActionResultStatus({ type: 'item_action_result', ok: true, action: 'use', itemId: 'board', message: '' });
    expect(registry.canOpenModeCommandPalette(state.mode)).toBe(true);
    const replaceFirst = registry.getModeCommands(state.mode).find((command) => command.id === 'whiteboardReplace');
    input('ArrowDown');
    replaceFirst?.run?.();
    expect(registry.getTextEntry()?.value).toBe('Hello');
    registry.cleanup();
    board.params.entries = [{ id: 'fresh', text: 'Other' }];
    expect(registry.onIncomingMessage({
      type: 'whiteboard_result', itemId: 'board', requestId: 'whiteboard-1', ok: true, message: 'Ignored',
    })).toBe(true);
  });
});
