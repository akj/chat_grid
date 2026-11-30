import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState, type StructurePreset, type WallStructure } from '../state/gameState';
import { createWorldBuilderController } from './worldBuilderController';

const brick: StructurePreset = {
  id: 'brick',
  title: 'Brick',
  movementBlocked: true,
  soundTransmission: 0,
  occlusionLowpassHz: 800,
  height: 40,
  contactSound: '/sounds/wall.ogg',
};
const curtain: StructurePreset = {
  ...brick,
  id: 'curtain',
  title: 'Curtain',
  movementBlocked: false,
  soundTransmission: 0.5,
};

function setup() {
  const state = createInitialState();
  state.builderCatalog.root = JSON.parse(readFileSync(new URL('../../../server/app/builder_menu.json', import.meta.url), 'utf8'));
  state.serverCapabilities = ['builder_action_ids'];
  state.builderCatalog.wall = JSON.parse(readFileSync(new URL('../../../server/app/builder_fields/wall.json', import.meta.url), 'utf8'));
  state.builderCatalog.wall.find((field) => field.id === 'type')!.options = [brick, curtain].map((entry) => ({ id: entry.id, label: entry.title }));
  state.player.x = 4;
  state.player.y = 4;
  const wall: WallStructure = {
    ...brick,
    id: 'wall-1',
    preset: brick.id,
    floorZ: 0,
    startX: 4,
    startY: 5,
    orientation: 'horizontal',
    length: 2,
  };
  state.structures.set(wall.id, wall);
  const send = vi.fn();
  const openOptionSelector = vi.fn();
  const updateStatus = vi.fn();
  const announceMenuEntry = vi.fn();
  const controller = createWorldBuilderController({
    state,
    hasPermission: () => true,
    send,
    updateStatus,
    announceMenuEntry,
    blip: vi.fn(),
    confirm: vi.fn(),
    cancel: vi.fn(),
    applyTextInputEdit: vi.fn(),
    setReplaceTextOnNextType: vi.fn(),
    openOptionSelector,
    openConfirmation: vi.fn(),
  });
  controller.setPresets([brick, curtain]);
  controller.open();
  controller.handleRoot('Enter', 'Enter');
  controller.handleWallList('ArrowDown', 'ArrowDown');
  controller.handleWallList('Enter', 'Enter');
  const acknowledged = new Set<string>();
  function acknowledge(result: Parameters<typeof controller.handleActionResult>[0]) {
    const packet = send.mock.calls.map((call) => call[0]).find((entry) => !acknowledged.has(entry.requestId)
      && entry.type === (result.action === 'delete' ? 'structure_delete' : `structure_${result.action}_wall`));
    expect(packet?.requestId).toEqual(expect.any(String));
    acknowledged.add(packet.requestId);
    controller.handleActionResult({ ...result, requestId: packet.requestId });
  }
  return { acknowledge, announceMenuEntry, controller, openOptionSelector, send, state, updateStatus };
}

describe('World Builder wall controls', () => {
  it('offers Add wall first even in an empty world and returns there from the preset list', () => {
    const { controller, state, announceMenuEntry, updateStatus } = setup();
    state.structures.clear();
    controller.open();
    expect(announceMenuEntry).toHaveBeenLastCalledWith('World Builder', 'Walls');
    controller.handleRoot('Enter', 'Enter');
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Walls', 'Add wall');
    controller.handleWallList('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith(expect.stringContaining('current position'));
    controller.handleWallList('Enter', 'Enter');
    expect(state.mode).toBe('worldBuilderPreset');
    controller.handlePreset('Escape', 'Escape');
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Walls', 'Add wall');
  });

  it('keeps a different-floor wall selected after another wall is inserted', () => {
    const { controller, state, updateStatus, send, announceMenuEntry } = setup();
    const upper = { ...state.structures.get('wall-1')!, id: 'upper', floorZ: 40 };
    state.structures.set(upper.id, upper);
    controller.open();
    controller.handleRoot('Enter', 'Enter');
    controller.handleWallList('ArrowUp', 'ArrowUp');
    expect(updateStatus).toHaveBeenLastCalledWith(expect.stringContaining('elevation 40'));
    state.structures.set('lower', { ...upper, id: 'lower', floorZ: -2 });
    controller.reconcileWalls();
    controller.handleWallList('Enter', 'Enter');
    controller.handleWallActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ structureId: 'upper', type: 'structure_update_wall' }));
    controller.handleWallActions('Escape', 'Escape');
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Walls', expect.stringContaining('elevation 40'));
  });
  it('reads shared metadata help for the selected acoustic property', () => {
    const { controller, send, updateStatus } = setup();
    for (let step = 0; step < 5; step++) controller.handleWallActions('ArrowDown', 'ArrowDown');
    controller.handleWallActions('Enter', 'Enter');
    controller.handlePropertyList('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith(
      'Set how much sound passes through the wall, from silent to unchanged. Type: number. Range: 0 to 1 step 0.05. Editable.',
    );
    controller.handlePropertyList('ArrowDown', 'ArrowDown');
    controller.handlePropertyList('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith(
      'Set the highest frequency that passes through the wall. Type: number. Range: 20 to 20000 step 100. Editable.',
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('announces only the confirmed setting value and preserves server errors', () => {
    const { acknowledge, controller, state, updateStatus } = setup();
    updateStatus.mockClear();
    controller.handleWallActions('ArrowRight', 'ArrowRight');
    expect(updateStatus).not.toHaveBeenCalled();
    state.structures.set('wall-1', { ...state.structures.get('wall-1')!, ...curtain, id: 'wall-1', preset: 'curtain' });
    acknowledge({ ok: true, action: 'update', structureId: 'wall-1', message: 'Curtain' });
    expect(updateStatus.mock.calls).toEqual([['Curtain']]);

    controller.handleWallActions('ArrowDown', 'ArrowDown');
    updateStatus.mockClear();
    controller.handleWallActions('ArrowRight', 'ArrowRight');
    state.structures.set('wall-1', { ...state.structures.get('wall-1')!, orientation: 'vertical' });
    acknowledge({ ok: true, action: 'rotate', structureId: 'wall-1', message: 'Vertical' });
    expect(updateStatus.mock.calls).toEqual([['Vertical']]);
    controller.handleWallActions('ArrowRight', 'ArrowRight');
    acknowledge({ ok: false, action: 'rotate', message: 'Wall does not fit.' });
    expect(updateStatus).toHaveBeenLastCalledWith('Wall does not fit.');
  });

  it('announces only the acoustic value after an adjustment is accepted', () => {
    const { acknowledge, controller, state, updateStatus } = setup();
    for (let step = 0; step < 5; step++) controller.handleWallActions('ArrowDown', 'ArrowDown');
    controller.handleWallActions('Enter', 'Enter');
    updateStatus.mockClear();
    controller.handlePropertyList('ArrowRight', 'ArrowRight');
    expect(updateStatus).not.toHaveBeenCalled();
    state.structures.set('wall-1', { ...state.structures.get('wall-1')!, soundTransmission: 0.05 });
    acknowledge({ ok: true, action: 'update', structureId: 'wall-1', message: '0.05' });
    expect(updateStatus.mock.calls).toEqual([['0.05']]);
  });

  it('keeps acoustic adjustments cumulative across canonical replies and discards rejected input', () => {
    const { acknowledge, controller, send, state } = setup();
    for (let step = 0; step < 5; step++) controller.handleWallActions('ArrowDown', 'ArrowDown');
    controller.handleWallActions('Enter', 'Enter');
    controller.handlePropertyList('ArrowRight', 'ArrowRight');
    controller.handlePropertyList('ArrowRight', 'ArrowRight');
    expect(state.structures.get('wall-1')?.soundTransmission).toBe(0);
    state.structures.set('wall-1', { ...state.structures.get('wall-1')!, soundTransmission: 0.05 });
    acknowledge({ ok: true, action: 'update', structureId: 'wall-1', message: '0.05' });
    controller.handlePropertyList('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'structure_update_wall', structureId: 'wall-1', soundTransmission: 0.15 });
    acknowledge({ ok: false, action: 'update', message: 'Rejected.' });
    acknowledge({ ok: false, action: 'update', message: 'Rejected.' });
    controller.handlePropertyList('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'structure_update_wall', structureId: 'wall-1', soundTransmission: 0.1 });
    controller.setPresets([brick, curtain]);
    controller.handlePropertyList('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'structure_update_wall', structureId: 'wall-1', soundTransmission: 0.1 });
  });

  it('cycles wall types directly and opens the shared option selector', () => {
    const { controller, openOptionSelector, send, state, updateStatus } = setup();

    controller.handleWallActions('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith(
      expect.stringContaining('Type: list. Options: Brick, Curtain.'),
    );

    controller.handleWallActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith({
      requestId: expect.any(String),
      type: 'structure_update_wall',
      structureId: 'wall-1',
      preset: 'curtain',
    });
    expect(state.structures.get('wall-1')?.preset).toBe('brick');
    expect(state.structures.get('wall-1')?.id).toBe('wall-1');

    controller.handleWallActions('Enter', 'Enter');
    expect(openOptionSelector).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Wall type',
      selectedId: 'curtain',
    }));
  });

  it('sends slide and anchored-orientation edits from wall actions', () => {
    const { controller, openOptionSelector, send } = setup();
    controller.handleWallActions('ArrowDown', 'ArrowDown');
    controller.handleWallActions('ArrowDown', 'ArrowDown');
    controller.handleWallActions('ArrowDown', 'ArrowDown');
    controller.handleWallActions('ArrowDown', 'ArrowDown');
    controller.handleWallActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith({
      requestId: expect.any(String),
      type: 'structure_slide_wall',
      structureId: 'wall-1',
      delta: 1,
    });

    controller.handleWallActions('ArrowUp', 'ArrowUp');
    controller.handleWallActions('ArrowUp', 'ArrowUp');
    controller.handleWallActions('ArrowUp', 'ArrowUp');
    controller.handleWallActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith({
      requestId: expect.any(String),
      type: 'structure_rotate_wall',
      structureId: 'wall-1',
      orientation: 'vertical',
    });
    controller.handleWallActions('Enter', 'Enter');
    const request = openOptionSelector.mock.calls.at(-1)?.[0];
    request.onSelect('vertical');
    expect(send).toHaveBeenLastCalledWith({
      requestId: expect.any(String),
      type: 'structure_rotate_wall',
      structureId: 'wall-1',
      orientation: 'vertical',
    });
  });

  it('shows the last occupied edge as the inclusive end coordinate', () => {
    const { controller, updateStatus } = setup();

    controller.handleWallActions('ArrowDown', 'ArrowDown');
    controller.handleWallActions('ArrowDown', 'ArrowDown');
    controller.handleWallActions('ArrowDown', 'ArrowDown');

    expect(updateStatus).toHaveBeenLastCalledWith('Set end edge: 5, 5, 0');
  });

  it('keeps detailed acoustic properties after the geometry actions', () => {
    const { controller, send } = setup();
    for (let step = 0; step < 5; step += 1) {
      controller.handleWallActions('ArrowDown', 'ArrowDown');
    }
    controller.handleWallActions('Enter', 'Enter');

    controller.handlePropertyList('ArrowRight', 'ArrowRight');

    expect(send).toHaveBeenLastCalledWith({
      requestId: expect.any(String),
      type: 'structure_update_wall',
      structureId: 'wall-1',
      soundTransmission: 0.05,
    });
  });

  it('opens the shared wall editor after a wall is created', () => {
    const { acknowledge, announceMenuEntry, controller, state } = setup();
    controller.open();
    controller.handleRoot('Enter', 'Enter');
    controller.handleWallList('Enter', '');
    controller.handlePreset('Enter', '');
    controller.handleDirection('Enter', '');

    acknowledge({
      ok: true,
      action: 'add',
      message: 'Added Brick.',
      structureId: 'wall-1',
    });

    expect(state.mode).toBe('worldBuilderWallActions');
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Brick', 'Type: Brick');
  });

});

describe('wall authoring sessions', () => {
  it('keeps the newest canonical value when older replies arrive late', () => {
    const { controller, send, state, updateStatus } = setup();
    for (let i = 0; i < 5; i++) controller.handleWallActions('ArrowDown', '');
    controller.handleWallActions('Enter', '');
    controller.handlePropertyList('ArrowRight', '');
    controller.handlePropertyList('ArrowRight', '');
    const [first, second] = send.mock.calls.map(([packet]) => packet);
    state.structures.set('wall-1', { ...state.structures.get('wall-1')!, soundTransmission: 0.1 });
    controller.handleActionResult({ ok: true, action: 'update', structureId: 'wall-1', requestId: second.requestId, message: '0.1' });
    updateStatus.mockClear();
    controller.handleActionResult({ ok: false, action: 'update', requestId: first.requestId, message: 'Old failure' });
    expect(updateStatus).not.toHaveBeenCalled();
    controller.handlePropertyList('ArrowRight', '');
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ soundTransmission: 0.15 }));
    expect(state.structures.get('wall-1')!.soundTransmission).toBe(0.1);
  });

  it('ignores replies after leaving the editor and reads server field metadata', () => {
    const { controller, send, state, updateStatus } = setup();
    const field = state.builderCatalog.wall.find((entry) => entry.id === 'type')!;
    field.label = 'Material';
    field.tooltip = 'The grid provides this choice.';
    controller.handleWallActions('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith(expect.stringContaining('The grid provides this choice. Type: list.'));
    controller.handleWallActions('ArrowRight', '');
    const packet = send.mock.lastCall![0];
    controller.open();
    updateStatus.mockClear();
    controller.handleActionResult({ ok: true, action: 'update', structureId: 'wall-1', requestId: packet.requestId, message: 'Old value' });
    expect(updateStatus).not.toHaveBeenCalled();
    expect(state.mode).toBe('worldBuilder');
  });
});

describe('builder correlation capability', () => {
  it('requires the semantic capability even when an older server publishes fields', () => {
    const { controller, state, updateStatus, send } = setup();
    state.serverCapabilities = [];
    controller.open();
    controller.handleRoot('Enter', '');
    expect(state.mode).toBe('normal');
    expect(updateStatus).toHaveBeenLastCalledWith('Update this server to edit walls.');
    expect(send).not.toHaveBeenCalled();
  });
});
