import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState } from '../state/gameState';
import { createPlatformBuilderController } from './platformBuilderController';
import { projectFixture } from './rectangleProjection.fixture';
import { parseCoordinate } from './coordinateControls';

import { builderFieldSchema } from '../state/builderCatalog';
import access from './builderAccess.fixture.json';

function setup() {
  const state = createInitialState();
  state.builderCatalog.root = access.platformOnly;
  const fixture = new URL('../../../server/app/builder_fields/platform.json', import.meta.url);
  state.builderCatalog.platform = builderFieldSchema.array().parse(JSON.parse(readFileSync(fixture, 'utf8')));
  state.builderCatalog.platform.find((row) => row.id === 'footstepSet')!.options = [
    { id: 'default', label: 'Default' }, { id: 'wood', label: 'Wood' },
  ];
  state.player.x = 0;
  state.player.y = 0;
  const platform = { id: 'ground', name: 'Ground', startX: 0, startY: 0, endX: 40, endY: 40, z: 0 };
  const set = state.platforms.set.bind(state.platforms);
  state.platforms.set = (id, value) => set(id, projectFixture(value, state.builderCatalog, 'platform'));
  state.platforms.set(platform.id, platform);
  const send = vi.fn();
  const updateStatus = vi.fn();
  const back = vi.fn();
  const openConfirmation = vi.fn();
  const openOptionSelector = vi.fn();
  const cancel = vi.fn();
  const controller = createPlatformBuilderController({
    state, send, updateStatus, announceMenuEntry: vi.fn(),
    blip: vi.fn(), confirm: vi.fn(), cancel, applyTextInputEdit: vi.fn(),
    setReplaceTextOnNextType: vi.fn(), openOptionSelector, openConfirmation,
  }, back);
  function replyDraft() {
    expect(send.mock.lastCall![0].type).toBe('platform_new');
    const draft = { name: 'Platform', startX: 0, startY: 0, endX: 0, endY: 0, z: 0, footstepSet: 'default', teleportable: true, travelTimeMs: 200 };
    const fields = state.builderCatalog.platform.filter(row => row.context !== 'list' && row.context !== 'existing');
    controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, message: '', draft, fields });
    send.mockClear();
  }
  return { controller, state, send, updateStatus, back, openConfirmation, openOptionSelector, cancel, replyDraft };
}

describe('platform coordinate editing', () => {
  it('edits travel time through the projected range and waits for the accepted value', () => {
    const test = setup();
    test.controller.openList();
    test.controller.handleList('ArrowDown', 'ArrowDown');
    test.controller.handleList('Enter', 'Enter');
    for (let i = 0; i < 8; i++) test.controller.handleActions('ArrowDown', 'ArrowDown');
    test.controller.handleActions('Space', ' ');
    expect(test.updateStatus.mock.lastCall?.[0]).toContain('100 to 1000 milliseconds');
    test.updateStatus.mockClear();
    test.controller.handleActions('ArrowRight', 'ArrowRight');
    expect(test.send.mock.lastCall?.[0]).toMatchObject({ type: 'platform_update', field: 'travelTimeMs', operation: 'next', expectedRevision: expect.any(String) });
    expect(test.updateStatus).not.toHaveBeenCalled();
    test.state.platforms.set('ground', { ...test.state.platforms.get('ground')!, travelTimeMs: 201 });
    test.controller.handleActionResult({ ok: true, requestId: test.send.mock.lastCall![0].requestId, platformId: 'ground', message: '201' });
    expect(test.updateStatus).toHaveBeenLastCalledWith('201');
  });

  it('edits newly projected booleans and text by metadata rather than field names', () => {
    const test = setup();
    test.controller.openList();
    test.controller.handleList('ArrowDown', 'ArrowDown');
    test.controller.handleList('Enter', 'Enter');
    const platform = test.state.platforms.get('ground')!;
    platform.editor!.fields.unshift(
      { id: 'futureToggle', label: 'Future toggle', tooltip: '', valueType: 'boolean', value: true },
      { id: 'caption', label: 'Caption', tooltip: '', valueType: 'text', maxLength: 50, value: 'Old caption' },
    );
    test.controller.handleActions('Enter', 'Enter');
    expect(test.send.mock.lastCall![0]).toMatchObject({ field: 'futureToggle', operation: 'next' });
    test.controller.handleActionResult({ ok: true, requestId: test.send.mock.lastCall![0].requestId, message: '', platformId: 'ground' });
    test.controller.handleActions('ArrowDown', 'ArrowDown');
    test.controller.handleActions('Enter', 'Enter');
    expect(test.state.nicknameInput).toBe('Old caption');
    test.state.nicknameInput = 'A bridge caption';
    test.controller.handleEdit('Enter', 'Enter');
    expect(test.send.mock.lastCall![0]).toMatchObject({ field: 'caption', value: 'A bridge caption' });
  });

  it('uses shared footstep choices and announces only the accepted sound set', () => {
    const { controller, state, send, updateStatus, openOptionSelector } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    for (let i = 0; i < 6; i++) controller.handleActions('ArrowDown', 'ArrowDown');
    expect(updateStatus).toHaveBeenLastCalledWith('Footsteps: Default');
    controller.handleActions('Space', ' ');
    expect(updateStatus.mock.lastCall?.[0]).toContain('Choose the footstep sounds');
    updateStatus.mockClear();
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send.mock.lastCall?.[0]).toMatchObject({ type: 'platform_update', field: 'footstepSet', operation: 'next', expectedRevision: expect.any(String) });
    expect(updateStatus).not.toHaveBeenCalled();
    state.platforms.set('ground', { ...state.platforms.get('ground')!, footstepSet: 'wood' });
    controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, platformId: 'ground', message: 'Wood' });
    expect(updateStatus).toHaveBeenLastCalledWith('Wood');
    controller.handleActions('Enter', 'Enter');
    const selector = openOptionSelector.mock.lastCall![0];
    expect(selector).toMatchObject({ title: 'Footsteps', selectedId: 'wood' });
    expect(selector.options).toEqual([{ id: 'default', label: 'Default' }, { id: 'wood', label: 'Wood' }]);
    selector.onSelect('default');
    expect(send.mock.lastCall?.[0]).toMatchObject({ type: 'platform_update', field: 'footstepSet', value: 'default', expectedRevision: expect.any(String) });
    expect(state.mode).toBe('worldBuilderPlatformActions');
  });

  it('keeps a new island in a draft until explicitly created and accepts signed coordinates', () => {
    const { controller, state, send, updateStatus, replyDraft } = setup();
    controller.openList();
    controller.handleList('Enter', 'Enter');
    replyDraft();
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    expect(controller.getTextEntry()).toMatchObject({ label: 'Start X', inputMode: 'text', maxLength: 8 });
    state.nicknameInput = '-100';
    controller.handleEdit('Enter', 'Enter');
    expect(state.mode).toBe('worldBuilderPlatformActions');
    expect(updateStatus).toHaveBeenLastCalledWith('-100');
    expect(send).not.toHaveBeenCalled();
    for (let i = 0; i < 8; i++) controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'platform_add', name: 'Platform', startX: -100, startY: 0, endX: 0, endY: 0, z: 0, teleportable: true }));
  });

  it('announces shared help, only confirmed values, and server rejections', () => {
    const { controller, state, send, updateStatus } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Space', ' ');
    expect(updateStatus.mock.lastCall?.[0]).toContain('Range: -1000000 to 1000000 step 1.');
    updateStatus.mockClear();
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'platform_update', platformId: 'ground', field: 'startX', operation: 'previous', expectedRevision: expect.any(String) }));
    expect(updateStatus).not.toHaveBeenCalled();
    state.platforms.set('ground', { ...state.platforms.get('ground')!, startX: -1 });
    controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, platformId: 'ground', message: '-1' });
    expect(updateStatus).toHaveBeenLastCalledWith('-1');
    controller.handleActions('ArrowRight', 'ArrowRight');
    controller.handleActionResult({ ok: false, requestId: send.mock.lastCall![0].requestId, message: 'Platform overlaps Bridge.' });
    expect(updateStatus).toHaveBeenLastCalledWith('Platform overlaps Bridge.');
  });

  it('sends a relative arrow intent at the projected platform coordinate bound', () => {
    const { controller, state, send } = setup();
    state.platforms.set('ground', { ...state.platforms.get('ground')!, startX: 1000000, endX: 1000000 });
    controller.openList(); controller.handleList('ArrowDown', 'ArrowDown'); controller.handleList('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send.mock.lastCall![0]).toMatchObject({ type: 'platform_update', field: 'startX', operation: 'next' });
    expect(send.mock.lastCall![0]).not.toHaveProperty('value');
  });

  it('edits teleportable with shared boolean help, Enter, and confirmed value echo', () => {
    const { controller, state, send, updateStatus } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    for (let i = 0; i < 7; i++) controller.handleActions('ArrowDown', 'ArrowDown');
    expect(updateStatus).toHaveBeenLastCalledWith('Teleportable: on');
    controller.handleActions('Space', ' ');
    expect(updateStatus.mock.lastCall?.[0]).toContain('Whether list travel and item teleports may land on this platform.');
    updateStatus.mockClear();
    controller.handleActions('Enter', 'Enter');
    expect(send.mock.lastCall?.[0]).toMatchObject({ type: 'platform_update', platformId: 'ground', field: 'teleportable', operation: 'next', expectedRevision: expect.any(String) });
    expect(updateStatus).not.toHaveBeenCalled();
    state.platforms.set('ground', { ...state.platforms.get('ground')!, teleportable: false });
    controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, platformId: 'ground', message: 'off' });
    expect(updateStatus).toHaveBeenLastCalledWith('off');
  });

  it('defaults new drafts to teleportable and persists an explicit false choice', () => {
    const { controller, send, replyDraft } = setup();
    controller.openList();
    controller.handleList('Enter', 'Enter');
    replyDraft();
    for (let i = 0; i < 7; i++) controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    expect(send.mock.lastCall?.[0]).toMatchObject({ type: 'platform_add', teleportable: false });
  });

  it('rejects incomplete, fractional and excessive coordinates before sending', () => {
    for (const value of ['', '-', '1.5', '1000001', '1e3']) expect(parseCoordinate('Start X', value).ok).toBe(false);
    expect(parseCoordinate('Start X', '-1000000')).toEqual({ ok: true, value: -1000000 });
    const { controller, state, send, replyDraft } = setup();
    controller.openList();
    controller.handleList('Enter', 'Enter');
    replyDraft();
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    state.nicknameInput = '';
    controller.handleEdit('Enter', 'Enter');
    expect(state.mode).toBe('worldBuilderPlatformEdit');
    expect(send).not.toHaveBeenCalled();
  });

  it('uses shared confirmation before deleting an existing platform', () => {
    const { controller, send, openConfirmation } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    for (let i = 0; i < 9; i++) controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    expect(send).not.toHaveBeenCalled();
    expect(openConfirmation).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'Delete Ground? People on it move to 0, 0, 0, or the lowest corner of the first remaining platform.',
    }));
    openConfirmation.mock.calls[0][0].onConfirm();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'platform_delete', platformId: 'ground' }));
  });

  it('ignores an abandoned create response after Escape and a newer editor session', () => {
    const { controller, state, send, updateStatus } = setup();
    controller.openList();
    controller.handleList('Enter', 'Enter');
    for (let i = 0; i < 8; i++) controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    const oldRequestId = send.mock.lastCall![0].requestId;
    controller.handleActions('Escape', 'Escape');
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('Enter', 'Enter');
    state.nicknameInput = 'Studio';
    controller.handleEdit('Enter', 'Enter');
    const newRequestId = send.mock.lastCall![0].requestId;
    expect(newRequestId).not.toBe(oldRequestId);
    updateStatus.mockClear();
    controller.handleActionResult({ ok: true, requestId: oldRequestId, platformId: 'island', message: 'Created.' });
    expect(state.mode).toBe('worldBuilderPlatformActions');
    expect(updateStatus).not.toHaveBeenCalled();
    state.platforms.set('ground', { ...state.platforms.get('ground')!, name: 'Studio' });
    controller.handleActionResult({ ok: true, requestId: newRequestId, platformId: 'ground', message: 'Studio' });
    expect(updateStatus).toHaveBeenLastCalledWith('Studio');
  });

  it('clears rejected and reset mutations so the next session can edit', () => {
    const { controller, state, send, updateStatus } = setup();
    const openExisting = () => {
      controller.openList();
      controller.handleList('ArrowDown', 'ArrowDown');
      controller.handleList('Enter', 'Enter');
      controller.handleActions('ArrowDown', 'ArrowDown');
    };
    openExisting();
    controller.handleActions('ArrowRight', 'ArrowRight');
    const rejected = send.mock.lastCall![0].requestId;
    controller.handleActionResult({ ok: false, requestId: rejected, message: 'Player would lose support.' });
    expect(updateStatus).toHaveBeenLastCalledWith('Player would lose support.');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    const beforeReset = send.mock.lastCall![0].requestId;
    controller.reset();
    state.mode = 'normal';
    openExisting();
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    const afterReset = send.mock.lastCall![0].requestId;
    controller.handleActionResult({ ok: false, requestId: beforeReset, message: 'Old response.' });
    state.platforms.set('ground', { ...state.platforms.get('ground')!, startX: -1 });
    controller.handleActionResult({ ok: true, requestId: afterReset, platformId: 'ground', message: '-1' });
    expect(updateStatus).toHaveBeenLastCalledWith('-1');
  });

  it('reads normalized bounds when an entered corner swaps the two edges', () => {
    const { controller, state, send, updateStatus } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    state.nicknameInput = '100';
    controller.handleEdit('Enter', 'Enter');
    state.platforms.set('ground', { ...state.platforms.get('ground')!, startX: 40, endX: 100 });
    controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, platformId: 'ground', message: '40 to 100' });
    expect(updateStatus).toHaveBeenLastCalledWith('40 to 100');
  });

  it('reconciles a selected platform removed by another builder', () => {
    const { controller, state, updateStatus, replyDraft } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('Enter', 'Enter');
    state.platforms.delete('ground');
    controller.reconcileWorld();
    expect(state.mode).toBe('worldBuilderPlatformList');
    expect(updateStatus).toHaveBeenLastCalledWith('Platform no longer exists.');
    controller.handleList('Enter', 'Enter');
    replyDraft();
    expect(state.mode).toBe('worldBuilderPlatformActions');
  });

  it('preserves three quick adjustment presses using each authoritative result', () => {
    const { controller, state, send, updateStatus } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    for (let i = 0; i < 3; i++) controller.handleActions('ArrowLeft', 'ArrowLeft');
    expect(send).toHaveBeenCalledTimes(1);
    for (let value = -1; value >= -3; value--) {
      expect(send.mock.lastCall![0]).toMatchObject({ field: 'startX', operation: 'previous' });
      state.platforms.set('ground', { ...state.platforms.get('ground')!, startX: value });
      controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, platformId: 'ground', message: String(value) });
    }
    expect(send).toHaveBeenCalledTimes(3);
    expect(updateStatus).toHaveBeenLastCalledWith('-3');
  });

  it('discards queued adjustment presses on rejection', () => {
    const { controller, send } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActionResult({ ok: false, requestId: send.mock.lastCall![0].requestId, message: 'Would strand an item.' });
    expect(send).toHaveBeenCalledTimes(1);
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('preserves adjustment order across rows and only speaks the selected property', () => {
    const { controller, state, send, updateStatus } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    updateStatus.mockClear();

    for (const [property, value] of [['startX', -1], ['startX', -2], ['startY', -1], ['startY', -2]] as const) {
      expect(send.mock.lastCall![0]).toMatchObject({ field: property, operation: 'previous' });
      state.platforms.set('ground', { ...state.platforms.get('ground')!, [property]: value });
      controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, platformId: 'ground', message: String(value) });
    }

    expect(send).toHaveBeenCalledTimes(4);
    expect(updateStatus.mock.calls).toEqual([['-1'], ['-2']]);
  });

  it('drops the rejected property steps and continues edits to other properties', () => {
    const { controller, state, send, updateStatus } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActions('ArrowUp', 'ArrowUp');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActions('ArrowDown', 'ArrowDown');

    controller.handleActionResult({ ok: false, requestId: send.mock.lastCall![0].requestId, message: 'Would strand an item.' });
    expect(updateStatus).toHaveBeenLastCalledWith('Would strand an item.');
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.lastCall![0]).toMatchObject({ field: 'startY', operation: 'previous' });
    state.platforms.set('ground', { ...state.platforms.get('ground')!, startY: -1 });
    controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, platformId: 'ground', message: '-1' });
    expect(send).toHaveBeenCalledTimes(2);
    expect(updateStatus).toHaveBeenLastCalledWith('-1');
  });

  it('sends queued boundary intents for server rejection and continues other rows', () => {
    const { controller, state, send, cancel } = setup();
    state.platforms.set('ground', { ...state.platforms.get('ground')!, startX: -999999 });
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActions('ArrowLeft', 'ArrowLeft');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowLeft', 'ArrowLeft');

    state.platforms.set('ground', { ...state.platforms.get('ground')!, startX: -1000000 });
    controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, platformId: 'ground', message: '-1000000' });
    expect(send.mock.lastCall![0]).toMatchObject({ field: 'startX', operation: 'previous' });
    controller.handleActionResult({ ok: false, requestId: send.mock.lastCall![0].requestId, message: 'End of range.' });
    expect(cancel).toHaveBeenCalled();
    expect(send.mock.lastCall![0]).toMatchObject({ field: 'startY', operation: 'previous' });
  });

  it('calculates a queued property adjustment from the normalized server bounds', () => {
    const { controller, state, send, updateStatus } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('Enter', 'Enter');
    state.nicknameInput = '100';
    controller.handleEdit('Enter', 'Enter');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowDown', 'ArrowDown');
    controller.handleActions('ArrowRight', 'ArrowRight');
    updateStatus.mockClear();

    state.platforms.set('ground', { ...state.platforms.get('ground')!, startX: 40, endX: 100 });
    controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, platformId: 'ground', message: '40 to 100' });
    expect(send.mock.lastCall![0]).toMatchObject({ field: 'endX', operation: 'next' });
    expect(updateStatus).not.toHaveBeenCalled();
    state.platforms.set('ground', { ...state.platforms.get('ground')!, endX: 101 });
    controller.handleActionResult({ ok: true, requestId: send.mock.lastCall![0].requestId, platformId: 'ground', message: '101' });
    expect(updateStatus).toHaveBeenLastCalledWith('101');
  });
  it('keeps the displayed revision while a typed edit is open', () => {
    const { controller, state, send } = setup();
    controller.openList();
    controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    controller.handleActions('Enter', 'Enter');
    const revision = state.platforms.get('ground')!.editor!.revision;
    state.platforms.set('ground', { ...state.platforms.get('ground')!, name: 'Another builder' });
    state.nicknameInput = 'My draft';
    controller.handleEdit('Enter', 'Enter');
    expect(send.mock.lastCall![0]).toMatchObject({ field: 'name', value: 'My draft', expectedRevision: revision });
    expect(state.platforms.get('ground')!.name).toBe('Another builder');
  });

});
