import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState, type AmbianceRegion, type AmbianceType } from '../state/gameState';
import { createWorldBuilderController } from './worldBuilderController';

const types: AmbianceType[] = [
  { id: 'rain', title: 'Rain', url: '/sounds/rain.ogg' },
  { id: 'wind', title: 'Wind', url: '/sounds/wind.ogg' },
];
const cyclingTypes: AmbianceType[] = [
  ...types,
  { id: 'water', title: 'Water', url: '/sounds/water.ogg' },
  { id: 'fire', title: 'Fire', url: '/sounds/fire.ogg' },
];

function ambiance(overrides: Partial<AmbianceRegion> = {}): AmbianceRegion {
  return {
    id: 'ambiance-1',
    name: 'Courtyard',
    soundId: 'rain',
    floorZ: 0,
    startX: 4,
    startY: 4,
    endX: 4,
    endY: 4,
    volume: 25,
    fadeDistance: 3,
    ...overrides,
  };
}

function setup(options: { permission?: boolean; regions?: AmbianceRegion[]; types?: AmbianceType[] } = {}) {
  const state = createInitialState();
  state.builderCatalog.root = options.permission === false ? [] : JSON.parse(readFileSync(new URL('../../../server/app/builder_menu.json', import.meta.url), 'utf8'));
  state.serverCapabilities = ['builder_action_ids'];
  state.builderCatalog.ambiance = JSON.parse(readFileSync(new URL('../../../server/app/builder_fields/ambiance.json', import.meta.url), 'utf8'));
  state.builderCatalog.ambiance.find((field) => field.id === 'type')!.options = (options.types ?? types).map((entry) => ({ id: entry.id, label: entry.title }));
  state.player.x = 4;
  state.player.y = 4;
  for (const region of options.regions ?? [ambiance()]) state.ambiances.set(region.id, region);
  const send = vi.fn();
  const updateStatus = vi.fn();
  const announceMenuEntry = vi.fn();
  const openOptionSelector = vi.fn();
  const openConfirmation = vi.fn();
  const blip = vi.fn();
  const confirm = vi.fn();
  const cancel = vi.fn();
  let permitted = options.permission ?? true;
  const controller = createWorldBuilderController({
    state,
    hasPermission: () => permitted,
    send,
    updateStatus,
    announceMenuEntry,
    blip,
    confirm,
    cancel,
    applyTextInputEdit: vi.fn(),
    setReplaceTextOnNextType: vi.fn(),
    openOptionSelector,
    openConfirmation,
  });
  controller.setAmbianceTypes(options.types ?? types);
  const acknowledged = new Set<string>();
  function acknowledge(result: Parameters<typeof controller.handleAmbianceActionResult>[0]) {
    const packet = send.mock.calls.map((call) => call[0]).find((entry) => !acknowledged.has(entry.requestId)
      && entry.type === `ambiance_${result.action === 'update' || result.action === 'delete' || 'ambiance' === 'ambiance' ? result.action : result.action + '_wall'}`);
    expect(packet?.requestId).toEqual(expect.any(String));
    acknowledged.add(packet.requestId);
    controller.handleAmbianceActionResult({ ...result, requestId: packet.requestId });
  }
  return {
    acknowledge,
    announceMenuEntry,
    blip,
    confirm,
    cancel,
    controller,
    openConfirmation,
    openOptionSelector,
    send,
    setPermission: (value: boolean) => { permitted = value; },
    state,
    updateStatus,
  };
}

function openAmbianceList(controller: ReturnType<typeof createWorldBuilderController>) {
  controller.open();
  controller.handleRoot('KeyA', 'a');
  controller.handleRoot('Enter', 'Enter');
}

function openAmbianceActions(controller: ReturnType<typeof createWorldBuilderController>, state: ReturnType<typeof createInitialState>) {
  openAmbianceList(controller);
  controller.handleAmbianceList('ArrowDown', 'ArrowDown');
  controller.handleAmbianceList('Enter', 'Enter');
  expect(state.mode).toBe('worldBuilderAmbianceActions');
}

describe('World Builder ambiance controls', () => {
  it('reads property metadata help for ambiance geometry and volume without editing', () => {
    const { controller, state, send, updateStatus } = setup();
    openAmbianceActions(controller, state);
    for (let step = 0; step < 2; step++) controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith(
      'Move the west edge by one square with Left or Right. Type: number. Range: -1000000 to 1000000 step 1. Editable.',
    );
    for (let step = 0; step < 6; step++) controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith(
      'Set the ambiance volume from silent to full volume. Type: number. Range: 0 to 100 step 5. Editable.',
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('announces one server-confirmed value and plays one sound for an arrow adjustment', () => {
    const { acknowledge, controller, state, updateStatus, blip, confirm, cancel } = setup();
    openAmbianceActions(controller, state);
    for (let index = 0; index < 8; index += 1) controller.handleAmbianceActions('ArrowDown', '');
    updateStatus.mockClear();
    blip.mockClear();
    confirm.mockClear();
    cancel.mockClear();
    controller.handleAmbianceActions('ArrowRight', '');
    expect(updateStatus).not.toHaveBeenCalled();
    expect(blip).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    state.ambiances.set('ambiance-1', { ...state.ambiances.get('ambiance-1')!, volume: 30 });
    acknowledge({
      ok: true, action: 'update', ambianceId: 'ambiance-1', message: '30 percent',
    });
    expect(updateStatus).toHaveBeenCalledTimes(1);
    expect(updateStatus).toHaveBeenCalledWith('30 percent');
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('plays only the boundary sound and sends no update when already at a numeric limit', () => {
    const { controller, state, blip, confirm, cancel, send } = setup({ regions: [ambiance({ volume: 100 })] });
    openAmbianceActions(controller, state);
    for (let index = 0; index < 8; index += 1) controller.handleAmbianceActions('ArrowDown', '');
    blip.mockClear();
    controller.handleAmbianceActions('ArrowRight', '');
    expect(send).not.toHaveBeenCalled();
    expect(blip).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('plays only the server confirmation when cycling ambiance type', () => {
    const { acknowledge, controller, state, blip, confirm, cancel } = setup();
    openAmbianceActions(controller, state);
    blip.mockClear();
    controller.handleAmbianceActions('ArrowRight', '');
    expect(blip).not.toHaveBeenCalled();
    acknowledge({ ok: true, action: 'update', message: 'Wind', ambianceId: 'ambiance-1' });
    expect(confirm).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('keeps volume adjustments cumulative across an interleaved upsert and result', () => {
    const { acknowledge, controller, send, state } = setup();
    openAmbianceActions(controller, state);
    const initial = ambiance();

    for (let step = 0; step < 8; step += 1) controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      { requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', volume: 30 },
      { requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', volume: 35 },
    ]);
    expect(state.ambiances.get('ambiance-1')).toEqual(initial);

    state.ambiances.set('ambiance-1', { ...initial, volume: 30 });
    acknowledge({ ok: true, action: 'update', message: '30 percent', ambianceId: 'ambiance-1' });
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');

    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', volume: 40 });
    expect(state.ambiances.get('ambiance-1')?.volume).toBe(30);
  });

  it('preserves a pending fade adjustment while acknowledging a volume update', () => {
    const { acknowledge, controller, send, state } = setup();
    openAmbianceActions(controller, state);
    for (let step = 0; step < 8; step += 1) controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');
    controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');

    state.ambiances.set('ambiance-1', { ...state.ambiances.get('ambiance-1')!, volume: 30 });
    acknowledge({ ok: true, action: 'update', message: '30 percent', ambianceId: 'ambiance-1' });
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');

    expect(send.mock.calls.map(([message]) => message)).toEqual([
      { requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', volume: 30 },
      { requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', fadeDistance: 4 },
      { requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', fadeDistance: 5 },
    ]);
    expect(state.ambiances.get('ambiance-1')).toMatchObject({ volume: 30, fadeDistance: 3 });
  });

  it('keeps type cycling cumulative across an interleaved upsert and result', () => {
    const { acknowledge, controller, send, state } = setup({ types: cyclingTypes });
    openAmbianceActions(controller, state);
    const initial = ambiance();

    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');
    expect(state.ambiances.get('ambiance-1')).toEqual(initial);

    state.ambiances.set('ambiance-1', { ...initial, soundId: 'wind' });
    acknowledge({ ok: true, action: 'update', message: 'Wind', ambianceId: 'ambiance-1' });
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');

    expect(send.mock.calls.map(([message]) => message)).toEqual([
      { requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', soundId: 'wind' },
      { requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', soundId: 'water' },
      { requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', soundId: 'fire' },
    ]);
    expect(state.ambiances.get('ambiance-1')?.soundId).toBe('wind');
  });

  it('clears a pending adjustment when an update is rejected without an ambiance id', () => {
    const { acknowledge, controller, send, state } = setup();
    openAmbianceActions(controller, state);
    for (let step = 0; step < 8; step += 1) controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');
    acknowledge({ ok: false, action: 'update', message: 'Rejected.' });
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');

    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', volume: 30 });
  });

  it('clears pending adjustments when ambiance types are hydrated again', () => {
    const { controller, send, state } = setup();
    openAmbianceActions(controller, state);
    for (let step = 0; step < 8; step += 1) controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');
    controller.setAmbianceTypes(types);
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');

    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', volume: 30 });
  });

  it('adds from the first row in the ambiance list', () => {
    const { announceMenuEntry, controller, send, state, updateStatus } = setup({ regions: [] });

    openAmbianceList(controller);
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Ambiances', 'Add ambiance');
    controller.handleAmbianceList('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith('Create a one-square ambiance at your current position.');
    controller.handleAmbianceList('Enter', 'Enter');

    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'ambiance_add' });
    expect(state.mode).toBe('worldBuilderAmbianceList');
  });

  it('lists all elevations and retains the selected ambiance after it moves in the list', () => {
    const lower = ambiance({ id: 'lower', name: 'Courtyard', floorZ: -1 });
    const upper = ambiance({ id: 'upper', name: 'Garden', floorZ: 1 });
    const { announceMenuEntry, controller, state, updateStatus } = setup({ regions: [upper, lower] });

    openAmbianceList(controller);
    controller.handleAmbianceList('ArrowDown', 'ArrowDown');
    expect(updateStatus).toHaveBeenLastCalledWith('Courtyard, 4, 4 to 4, 4, elevation -1');
    state.ambiances.set(lower.id, { ...lower, floorZ: 2 });
    controller.reconcileAmbiances();
    controller.handleAmbianceList('Enter', 'Enter');
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Courtyard', 'Type: Rain');
    controller.handleAmbianceActions('Escape', 'Escape');
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Ambiances', 'Courtyard, 4, 4 to 4, 4, elevation 2');
  });

  it('uses sound options, sends relative edge edits, and previews numeric changes safely', () => {
    const { controller, openOptionSelector, send, state, updateStatus } = setup();
    openAmbianceActions(controller, state);

    controller.handleAmbianceActions('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith(expect.stringContaining('Type: list. Options: Rain, Wind.'));
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', soundId: 'wind' });

    controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith({
      requestId: expect.any(String),
      type: 'ambiance_resize',
      ambianceId: 'ambiance-1',
      edge: 'west',
      delta: 1,
    });
    expect(state.ambiances.get('ambiance-1')?.startX).toBe(4);

    for (let step = 0; step < 6; step += 1) controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', volume: 30 });
    expect(state.ambiances.get('ambiance-1')?.volume).toBe(25);

    controller.handleAmbianceActions('ArrowUp', 'ArrowUp');
    controller.handleAmbianceActions('Enter', 'Enter');
    expect(openOptionSelector).not.toHaveBeenCalled();
  });

  it('edits the name through the shared text session and opens a new region after add', () => {
    const { acknowledge, announceMenuEntry, controller, send, state } = setup();
    openAmbianceActions(controller, state);

    controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('Enter', 'Enter');
    expect(state.mode).toBe('worldBuilderAmbianceEdit');
    state.nicknameInput = 'Garden';
    state.cursorPos = state.nicknameInput.length;
    controller.handleAmbianceEdit('Enter', 'Enter');
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'ambiance_update', ambianceId: 'ambiance-1', name: 'Garden' });

    controller.handleAmbianceActions('Escape', 'Escape');
    controller.handleAmbianceList('ArrowUp', 'ArrowUp');
    controller.handleAmbianceList('Enter', 'Enter');
    state.ambiances.set('ambiance-new', ambiance({ id: 'ambiance-new', name: 'New area' }));
    acknowledge({
      ok: true,
      action: 'add',
      message: 'Added ambiance.',
      ambianceId: 'ambiance-new',
    });
    expect(state.mode).toBe('worldBuilderAmbianceActions');
    expect(announceMenuEntry).toHaveBeenLastCalledWith('New area', 'Type: Rain');
  });

  it('handles missing permission and deleted selections safely', () => {
    const denied = setup({ permission: false });
    denied.controller.open();
    expect(denied.state.mode).toBe('normal');
    expect(denied.send).not.toHaveBeenCalled();

    const stale = setup();
    openAmbianceActions(stale.controller, stale.state);
    stale.state.ambiances.clear();
    stale.controller.handleAmbianceActions('Enter', 'Enter');
    expect(stale.state.mode).toBe('worldBuilderAmbianceList');
    expect(stale.updateStatus).toHaveBeenLastCalledWith('Ambiance no longer exists.');
  });

  it('returns from the ambiance list to the World Builder root and from actions to the list', () => {
    const list = setup();
    openAmbianceList(list.controller);
    list.controller.handleAmbianceList('Escape', 'Escape');
    expect(list.state.mode).toBe('worldBuilder');
    expect(list.announceMenuEntry).toHaveBeenLastCalledWith('World Builder', 'Walls');

    const actions = setup();
    openAmbianceActions(actions.controller, actions.state);
    actions.controller.handleAmbianceActions('Escape', 'Escape');
    expect(actions.state.mode).toBe('worldBuilderAmbianceList');
  });

  it('returns to the next ambiance after the confirmed removal', () => {
    const { acknowledge, announceMenuEntry, controller, openConfirmation, send, state } = setup({
      regions: [ambiance(), ambiance({ id: 'garden', name: 'Garden' })],
    });
    openAmbianceActions(controller, state);
    controller.handleAmbianceActions('KeyD', 'd');
    controller.handleAmbianceActions('Enter', 'Enter');
    openConfirmation.mock.calls[0][0].onConfirm();
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'ambiance_delete', ambianceId: 'ambiance-1' });

    state.ambiances.delete('ambiance-1');
    controller.reconcileAmbiances();
    acknowledge({ ok: true, action: 'delete', ambianceId: 'ambiance-1', message: 'Deleted Courtyard.' });
    expect(state.mode).toBe('worldBuilderAmbianceList');
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Ambiances', 'Garden, 4, 4 to 4, 4, elevation 0');
  });

  it('rechecks permission before submitting a text edit', () => {
    const { controller, send, setPermission, state, updateStatus } = setup();
    openAmbianceActions(controller, state);
    controller.handleAmbianceActions('ArrowDown', 'ArrowDown');
    controller.handleAmbianceActions('Enter', 'Enter');
    state.nicknameInput = 'Garden';
    setPermission(false);
    controller.handleAmbianceEdit('Enter', 'Enter');

    expect(send).not.toHaveBeenCalled();
    expect(state.mode).toBe('normal');
    expect(updateStatus).toHaveBeenLastCalledWith('World Builder permission required.');
  });

  it('does not preview or send type and numeric arrow edits after permission is revoked', () => {
    const { controller, send, setPermission, state } = setup();
    openAmbianceActions(controller, state);
    setPermission(false);
    controller.handleAmbianceActions('ArrowRight', 'ArrowRight');
    expect(send).not.toHaveBeenCalled();
    expect(state.ambiances.get('ambiance-1')?.soundId).toBe('rain');
    expect(state.mode).toBe('normal');
  });
});

describe('ambiance authoring sessions', () => {
  it('preserves a newer arrow draft when an earlier write is rejected', () => {
    const { controller, send, state, updateStatus } = setup();
    openAmbianceActions(controller, state);
    for (let i = 0; i < 8; i++) controller.handleAmbianceActions('ArrowDown', '');
    controller.handleAmbianceActions('ArrowRight', '');
    controller.handleAmbianceActions('ArrowRight', '');
    const [first, second] = send.mock.calls.map(([packet]) => packet);
    controller.handleAmbianceActionResult({ ok: false, action: 'update', requestId: first.requestId, message: 'Old failure' });
    controller.handleAmbianceActions('ArrowDown', '');
    controller.handleAmbianceActions('ArrowUp', '');
    expect(updateStatus).toHaveBeenLastCalledWith('Volume: 35 percent');
    expect(state.ambiances.get('ambiance-1')!.volume).toBe(25);
    state.ambiances.set('ambiance-1', { ...state.ambiances.get('ambiance-1')!, volume: 35 });
    controller.handleAmbianceActionResult({ ok: true, action: 'update', requestId: second.requestId, ambianceId: 'ambiance-1', message: '35 percent' });
    controller.handleAmbianceActions('ArrowRight', '');
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ volume: 40 }));
  });

  it('does not reopen a builder after a cancelled add receives its reply', () => {
    const { controller, send, state, announceMenuEntry } = setup();
    openAmbianceList(controller);
    controller.handleAmbianceList('Enter', '');
    const packet = send.mock.lastCall![0];
    controller.handleAmbianceList('Escape', '');
    announceMenuEntry.mockClear();
    state.ambiances.set('new', ambiance({ id: 'new' }));
    controller.handleAmbianceActionResult({ ok: true, action: 'add', requestId: packet.requestId, ambianceId: 'new', message: 'Added' });
    expect(state.mode).toBe('worldBuilder');
    expect(announceMenuEntry).not.toHaveBeenCalled();
  });
});

describe('shared ambiance field controls', () => {
  it('uses the server numeric step and keeps confirmations on the selected field', () => {
    const { acknowledge, controller, send, state, updateStatus, confirm } = setup({ regions: [ambiance({ volume: 20 })] });
    const volume = state.builderCatalog.ambiance.find((field) => field.id === 'volume')!;
    Object.assign(volume, { label: 'Ambient level', range: { min: 0, max: 50, step: 10, anchor: 0 } });
    openAmbianceActions(controller, state);
    for (let i = 0; i < 8; i++) controller.handleAmbianceActions('ArrowDown', '');
    expect(updateStatus).toHaveBeenLastCalledWith('Ambient level: 20 percent');
    controller.handleAmbianceActions('ArrowRight', '');
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ volume: 30 }));
    controller.handleAmbianceActions('ArrowDown', '');
    updateStatus.mockClear();
    state.ambiances.set('ambiance-1', { ...state.ambiances.get('ambiance-1')!, volume: 30 });
    acknowledge({ ok: true, action: 'update', ambianceId: 'ambiance-1', message: '30 percent' });
    expect(updateStatus).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledOnce();
  });
});
