import { describe, expect, it, vi } from 'vitest';
import { createInitialState } from '../state/gameState';
import { createTravelatorBuilderController } from './travelatorBuilderController';

function setup() {
  const state = createInitialState();
  state.player.x = 0;
  state.player.y = 0;
  state.travelators.set('belt', { id: 'belt', name: 'Belt', startX: 0, startY: 0, endX: 5, endY: 0, floorZ: 0 });
  const send = vi.fn();
  const updateStatus = vi.fn();
  const controller = createTravelatorBuilderController({
    state, send, updateStatus, hasPermission: () => true, announceMenuEntry: vi.fn(),
    blip: vi.fn(), confirm: vi.fn(), cancel: vi.fn(), applyTextInputEdit: vi.fn(),
    setReplaceTextOnNextType: vi.fn(), openOptionSelector: vi.fn(), openConfirmation: vi.fn(),
  }, vi.fn());
  controller.openList();
  return { state, send, updateStatus, controller };
}

describe('travelator builder', () => {
  it('keeps creation local until Create and preserves ordered endpoints', () => {
    const { controller, send, updateStatus } = setup();
    controller.handleList('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Space', ' ');
    expect(updateStatus.mock.lastCall?.[0]).toContain('entrance X');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    expect(updateStatus).toHaveBeenLastCalledWith('-1');
    expect(send).not.toHaveBeenCalled();
    for (let i = 0; i < 6; i++) controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'travelator_add', startX: 1, endX: -1, startY: 0, endY: 0, floorZ: 0 }));
  });

  it('queues arrow adjustments and announces only accepted values', () => {
    const { controller, state, send, updateStatus } = setup();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    updateStatus.mockClear();
    controller.handleActions('ArrowRight', 'ArrowRight');
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenCalledTimes(1);
    expect(updateStatus).not.toHaveBeenCalled();
    state.travelators.set('belt', { ...state.travelators.get('belt')!, startX: 1 });
    controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, message: '' });
    expect(updateStatus).toHaveBeenLastCalledWith('1');
    expect(send.mock.lastCall?.[0]).toMatchObject({ type: 'travelator_update', startX: 2 });
  });

  it('ignores stale replies after leaving the editor and uses the shared text entry', () => {
    const { controller, send, updateStatus } = setup();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('Enter', 'Enter');
    expect(controller.getTextEntry()).toMatchObject({ label: 'Name', maxLength: 100 });
    controller.handleEdit('Escape', 'Escape');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowRight', 'ArrowRight');
    const requestId = send.mock.lastCall![0].requestId;
    controller.reset();
    updateStatus.mockClear();
    controller.handleActionResult({ ok: false, requestId, message: 'Old rejection' });
    expect(updateStatus).not.toHaveBeenCalled();
  });
  it('rotates a saved belt atomically and retains endpoint order when reversed', () => {
    const { controller, send, state } = setup();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    for (let i = 0; i < 6; i++) controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    expect(send.mock.lastCall?.[0]).toMatchObject({ type: 'travelator_update', endX: 0, endY: 5 });
    state.travelators.set('belt', { ...state.travelators.get('belt')!, endX: 0, endY: 5 });
    controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, message: '' });
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    expect(send.mock.lastCall?.[0]).toMatchObject({ type: 'travelator_update', startX: 0, startY: 5, endX: 0, endY: 0 });
  });

});
