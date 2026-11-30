import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState, type Travelator } from '../state/gameState';
import type { OptionSelectorRequest } from './optionSelector';
import { createTravelatorBuilderController } from './travelatorBuilderController';

function setup(belt: Partial<Travelator> = {}) {
  const state = createInitialState();
  state.builderCatalog.travelator = JSON.parse(readFileSync(new URL('../../../server/app/builder_fields/travelator.json', import.meta.url), 'utf8'));
  state.player.x = 0;
  state.player.y = 0;
  state.travelators.set('belt', { id: 'belt', name: 'Belt', startX: 0, startY: 0, endX: 5, endY: 0, floorZ: 0, ...belt });
  const send = vi.fn();
  const updateStatus = vi.fn();
  const cancel = vi.fn();
  const openOptionSelector = vi.fn<(request: OptionSelectorRequest) => void>();
  const controller = createTravelatorBuilderController({
    state, send, updateStatus, hasPermission: () => true, announceMenuEntry: vi.fn(),
    blip: vi.fn(), confirm: vi.fn(), cancel, applyTextInputEdit: vi.fn(),
    setReplaceTextOnNextType: vi.fn(), openOptionSelector, openConfirmation: vi.fn(),
  }, vi.fn());
  controller.openList();
  const down = (count = 1) => {
    for (let i = 0; i < count; i++) controller.handleActions('ArrowDown', 'ArrowDown');
  };
  const openSaved = () => {
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
  };
  const acceptLastUpdate = () => {
    const packet = send.mock.lastCall![0];
    const { requestId } = packet;
    const accepted = { ...state.travelators.get('belt')! };
    for (const property of ['startX', 'startY', 'endX', 'endY', 'floorZ', 'name', 'secondsPerSquare'] as const) {
      if (packet[property] !== undefined) Object.assign(accepted, { [property]: packet[property] });
    }
    state.travelators.set('belt', accepted);
    controller.handleActionResult({ ok: true, requestId, message: '' });
  };
  return { state, send, updateStatus, cancel, openOptionSelector, controller, down, openSaved, acceptLastUpdate };
}

describe('travelator builder', () => {
  it('edits a local draft with edge and slide controls before creating it', () => {
    const { controller, down, send, updateStatus } = setup();
    controller.handleList('Enter', 'Enter');
    down();
    controller.handleActions('Space', ' ');
    expect(updateStatus.mock.lastCall?.[0]).toMatch(/start|entrance/i);
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    expect(send).not.toHaveBeenCalled();
    down(2);
    controller.handleActions('ArrowRight', 'ArrowRight');
    down(4);
    controller.handleActions('Enter', 'Enter');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: 'travelator_add', startX: -1, endX: 1, startY: 1, endY: 1, floorZ: 0, secondsPerSquare: 0.1,
    }));
  });

  it.each([
    [{}, { startX: 1 }, 'startY'],
    [{ endX: 0, endY: 5 }, { startY: 1 }, 'startX'],
  ])('locks the perpendicular coordinate when adjusting a start edge', (belt, expected, locked) => {
    const { controller, down, send, openSaved } = setup(belt);
    openSaved();
    down();
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send.mock.lastCall?.[0]).toMatchObject({ type: 'travelator_update', ...expected });
    expect(send.mock.lastCall?.[0]).not.toHaveProperty(locked);
  });

  it('moves both endpoints when sliding and edits the slide coordinate through shared text entry', () => {
    const { controller, down, send, state, openSaved, acceptLastUpdate } = setup();
    openSaved();
    down(3);
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send.mock.lastCall?.[0]).toMatchObject({ startY: 1, endY: 1 });
    acceptLastUpdate();
    controller.handleActions('Enter', 'Enter');
    expect(controller.getTextEntry().label).toMatch(/slide/i);
    state.nicknameInput = '-4';
    controller.handleEdit('Enter', 'Enter');
    expect(send.mock.lastCall?.[0]).toMatchObject({ startY: -4, endY: -4 });
  });

  it('queues edge adjustments from accepted geometry and speaks only the accepted value', () => {
    const { controller, down, send, updateStatus, openSaved, acceptLastUpdate } = setup();
    openSaved();
    down();
    updateStatus.mockClear();
    controller.handleActions('ArrowRight', 'ArrowRight');
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenCalledTimes(1);
    expect(updateStatus).not.toHaveBeenCalled();
    acceptLastUpdate();
    expect(String(updateStatus.mock.lastCall?.[0])).not.toMatch(/saved|Belt|start edge/i);
    expect(send.mock.lastCall?.[0]).toMatchObject({ type: 'travelator_update', startX: 2 });
  });

  it('keeps a two-square belt from shrinking or reversing through its edge control', () => {
    const { controller, down, send, cancel, state, openSaved } = setup({ endX: 1 });
    openSaved();
    down();
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
    controller.handleActions('Enter', 'Enter');
    state.nicknameInput = '2';
    controller.handleEdit('Enter', 'Enter');
    expect(send).not.toHaveBeenCalled();
  });

  it('uses shared direction options to reverse the same footprint or rotate about the entrance', () => {
    const { controller, down, send, state, openOptionSelector, openSaved, acceptLastUpdate } = setup();
    openSaved();
    down(4);
    controller.handleActions('Enter', 'Enter');
    const direction = openOptionSelector.mock.lastCall![0];
    expect(direction.options.map((option) => option.label)).toEqual(['North', 'East', 'South', 'West']);
    expect(direction.selectedId).toBe('east');
    direction.onSelect('west');
    expect(send.mock.lastCall?.[0]).toMatchObject({ startX: 5, startY: 0, endX: 0, endY: 0 });
    acceptLastUpdate();
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send.mock.lastCall?.[0]).toMatchObject({ endX: 5, endY: 5 });
    acceptLastUpdate();
    expect(state.travelators.get('belt')).toMatchObject({ startX: 5, startY: 0, endX: 5, endY: 5 });
  });

  it('ignores stale replies after leaving the editor and uses the shared text entry', () => {
    const { controller, send, updateStatus, openSaved, down } = setup();
    openSaved();
    controller.handleActions('Enter', 'Enter');
    expect(controller.getTextEntry()).toMatchObject({ label: 'Name', maxLength: 100 });
    controller.handleEdit('Escape', 'Escape');
    down();
    controller.handleActions('ArrowRight', 'ArrowRight');
    const requestId = send.mock.lastCall![0].requestId;
    controller.reset();
    updateStatus.mockClear();
    controller.handleActionResult({ ok: false, requestId, message: 'Old rejection' });
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it('adjusts speed in hundredths from accepted replies and announces only its value', () => {
    const { controller, down, send, updateStatus, openSaved, acceptLastUpdate } = setup();
    openSaved();
    down(6);
    controller.handleActions('Space', ' ');
    expect(updateStatus.mock.lastCall?.[0]).toMatch(/0.05.*1.*0.01/);
    updateStatus.mockClear();
    controller.handleActions('ArrowRight', 'ArrowRight');
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.lastCall?.[0]).toMatchObject({ secondsPerSquare: 0.11 });
    expect(updateStatus).not.toHaveBeenCalled();
    acceptLastUpdate();
    expect(updateStatus).toHaveBeenLastCalledWith('0.11');
    expect(send.mock.lastCall?.[0]).toMatchObject({ secondsPerSquare: 0.12 });
  });

  it('accepts decimal speed entry and rejects values outside its range', () => {
    const { controller, down, state, send, openSaved } = setup();
    openSaved();
    down(6);
    controller.handleActions('Enter', 'Enter');
    expect(controller.getTextEntry()).toMatchObject({ inputMode: 'decimal', value: '0.1' });
    for (const raw of ['0.04', '1.01', '']) {
      state.nicknameInput = raw;
      controller.handleEdit('Enter', 'Enter');
      expect(state.mode).toBe('worldBuilderTravelatorEdit');
      expect(send).not.toHaveBeenCalled();
    }
    state.nicknameInput = '0.05';
    controller.handleEdit('Enter', 'Enter');
    expect(send.mock.lastCall?.[0]).toMatchObject({ secondsPerSquare: 0.05 });
  });

  it.each([0.05, 1])('keeps speed adjustments within the boundary at %s', (secondsPerSquare) => {
    const { controller, down, send, openSaved } = setup({ secondsPerSquare });
    openSaved();
    down(6);
    controller.handleActions(secondsPerSquare === 1 ? 'ArrowRight' : 'ArrowLeft', '');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('server travelator descriptors', () => {
  it('uses the server speed step and formats only the adjusted value', () => {
    const { state, controller, down, openSaved, send, acceptLastUpdate, updateStatus } = setup();
    const speed = state.builderCatalog.travelator.find((field) => field.id === 'secondsPerSquare')!;
    speed.range = { min: 0.05, max: 0.2, step: 0.05, anchor: 0 };
    openSaved();
    down(6);
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'travelator_update', secondsPerSquare: 0.15 }));
    acceptLastUpdate();
    expect(updateStatus).toHaveBeenLastCalledWith('0.15');
  });

  it('keeps geometry limits local without mutating shared server metadata', () => {
    const { state, controller, down, openSaved } = setup();
    const start = state.builderCatalog.travelator.find((field) => field.id === 'setStart')!;
    const original = { ...start.range! };
    openSaved();
    down();
    controller.handleActions('Space', ' ');
    expect(start.range).toEqual(original);
  });

  it('uses server direction option labels and draft defaults', () => {
    const { state, controller, down, openOptionSelector } = setup();
    const name = state.builderCatalog.travelator.find((field) => field.id === 'name')!;
    Object.assign(name, { default: 'Walkway', label: 'Belt title', maxLength: 12 });
    const direction = state.builderCatalog.travelator.find((field) => field.id === 'direction')!;
    direction.options![0].label = 'Northward';
    controller.handleList('Enter', '');
    controller.handleActions('Enter', '');
    expect(controller.getTextEntry()).toEqual(expect.objectContaining({ label: 'Belt title', value: 'Walkway', maxLength: 12 }));
    controller.handleEdit('Escape', '');
    down(4);
    controller.handleActions('Enter', '');
    expect(openOptionSelector).toHaveBeenLastCalledWith(expect.objectContaining({ options: expect.arrayContaining([{ id: 'north', label: 'Northward' }]) }));
  });

  it('reports missing definitions without creating a second default set', () => {
    const { state, controller, updateStatus, send } = setup();
    state.builderCatalog = {};
    controller.openList();
    expect(state.mode).toBe('normal');
    expect(updateStatus).toHaveBeenLastCalledWith('Travelator builder definitions are unavailable. Reconnect to update them.');
    expect(send).not.toHaveBeenCalled();
  });
});
