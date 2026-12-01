import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState, type NamedRegion } from '../state/gameState';
import { projectFixture } from './rectangleProjection.fixture';
import { createWorldBuilderController } from './worldBuilderController';

function setup() {
  const state = createInitialState();
  state.builderCatalog.root = JSON.parse(readFileSync(new URL('../../../server/app/builder_menu.json', import.meta.url), 'utf8'));
  state.serverCapabilities = ['builder_action_ids'];
  state.builderCatalog.region = JSON.parse(readFileSync(new URL('../../../server/app/builder_fields/region.json', import.meta.url), 'utf8'));
  const set = state.regions.set.bind(state.regions);
  state.regions.set = (id, value) => set(id, projectFixture(value, state.builderCatalog, 'region'));
  const send = vi.fn();
  const updateStatus = vi.fn();
  const openConfirmation = vi.fn();
  const announceMenuEntry = vi.fn();
  const controller = createWorldBuilderController({
    state, send, hasPermission: () => true, openConfirmation,
    updateStatus, announceMenuEntry, blip: vi.fn(), confirm: vi.fn(), cancel: vi.fn(),
    applyTextInputEdit: vi.fn(), setReplaceTextOnNextType: vi.fn(), openOptionSelector: vi.fn(),
  });
  controller.open();
  const acknowledged = new Set<string>();
  function acknowledge(result: Parameters<typeof controller.handleRegionActionResult>[0]) {
    const packet = send.mock.calls.map((call) => call[0]).find((entry) => !acknowledged.has(entry.requestId) && entry.type === `region_${result.action}`);
    expect(packet?.requestId).toEqual(expect.any(String));
    acknowledged.add(packet.requestId);
    controller.handleRegionActionResult({ ...result, requestId: packet.requestId });
  }
  return { acknowledge, announceMenuEntry, controller, state, send, openConfirmation, updateStatus };
}

function openRegionList(controller: ReturnType<typeof createWorldBuilderController>) {
  controller.handleRoot('KeyR', 'r');
  controller.handleRoot('Enter', 'Enter');
}

function editFirstRegion(controller: ReturnType<typeof createWorldBuilderController>) {
  openRegionList(controller);
  controller.handleRegionList('ArrowDown', 'ArrowDown');
  controller.handleRegionList('Enter', 'Enter');
}

describe('named region builder', () => {
  it('reads the selected property help without changing the region', () => {
    const { controller, state, send, updateStatus } = setup();
    const region: NamedRegion = { id: 'new', name: 'Studio', floorZ: 0, startX: 1, startY: 1, endX: 2, endY: 2 };
    state.regions.set(region.id, region);
    editFirstRegion(controller);
    controller.handleRegionActions('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith(
      'Set the name announced when someone checks their region. Type: text. Max length: 100 characters. Editable.',
    );
    controller.handleRegionActions('ArrowDown', 'ArrowDown');
    expect(updateStatus).toHaveBeenLastCalledWith('Start X: 1');
    controller.handleRegionActions('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith(
      'Move the west edge by one square with Left or Right. Type: number. Range: -1000000 to 2 step 1. Editable.',
    );
    controller.handleRegionActions('KeyD', 'd');
    controller.handleRegionActions('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith('Delete this named region after confirmation.');
    expect(send).not.toHaveBeenCalled();
  });

  it('announces only the canonical name once after saving a rename', () => {
    const { acknowledge, controller, state, updateStatus } = setup();
    const region: NamedRegion = { id: 'new', name: 'Studio', floorZ: 0, startX: 1, startY: 1, endX: 2, endY: 2 };
    state.regions.set(region.id, region);
    editFirstRegion(controller);
    controller.handleRegionActions('Enter', '');
    state.nicknameInput = 'Closet';
    updateStatus.mockClear();
    controller.handleRegionEdit('Enter', '');
    expect(updateStatus).not.toHaveBeenCalled();
    state.regions.set(region.id, { ...region, name: 'Closet' });
    acknowledge({ ok: true, action: 'update', regionId: region.id, message: 'Closet' });
    expect(updateStatus.mock.calls).toEqual([['Closet']]);
  });

  it('creates, renames and adjusts canonical geometry through the existing builder', () => {
    const { acknowledge, announceMenuEntry, controller, state, send, updateStatus } = setup();
    openRegionList(controller);
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Regions', 'Add region');
    controller.handleRegionList('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith('Create a one-square named region at your current position.');
    controller.handleRegionList('Enter', 'Enter');
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'region_add' });
    const region: NamedRegion = { id: 'new', name: 'Region', floorZ: 0, startX: 1, startY: 1, endX: 1, endY: 1 };
    state.regions.set(region.id, region);
    acknowledge({ ok: true, action: 'add', regionId: region.id, message: 'Added Region.' });
    expect(state.mode).toBe('worldBuilderRegionActions');
    controller.handleRegionActions('Enter', 'Enter');
    state.nicknameInput = 'Studio';
    controller.handleRegionEdit('Enter', 'Enter');
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'region_update', regionId: region.id, field: 'name', value: 'Studio', expectedRevision: expect.any(String) });
    acknowledge({ ok: true, action: 'update', regionId: region.id, message: 'Studio' });
    controller.handleRegionActions('ArrowDown', 'ArrowDown');
    controller.handleRegionActions('ArrowLeft', 'ArrowLeft');
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'region_update', regionId: region.id, field: 'startX', operation: 'previous', expectedRevision: expect.any(String) });
    expect(state.regions.get(region.id)).toEqual(region);
  });

  it('uses the projected numeric controls for typed region coordinates', () => {
    const { controller, state, send } = setup();
    state.regions.set('region', { id: 'region', name: 'Den', floorZ: 0, startX: 1, startY: 1, endX: 2, endY: 2 });
    editFirstRegion(controller);
    controller.handleRegionActions('ArrowDown', 'ArrowDown');
    controller.handleRegionActions('Enter', 'Enter');
    state.nicknameInput = '0';
    controller.handleRegionEdit('Enter', 'Enter');
    expect(send.mock.lastCall![0]).toMatchObject({ type: 'region_update', field: 'startX', value: 0, expectedRevision: expect.any(String) });
  });

  it('sends a relative operation at the live region edge bound', () => {
    const { controller, state, send } = setup();
    state.regions.set('region', { id: 'region', name: 'Den', floorZ: 0, startX: 2, startY: 1, endX: 2, endY: 2 });
    editFirstRegion(controller);
    controller.handleRegionActions('ArrowDown', 'ArrowDown');
    controller.handleRegionActions('ArrowRight', 'ArrowRight');
    expect(send.mock.lastCall![0]).toMatchObject({ type: 'region_update', field: 'startX', operation: 'next' });
    expect(send.mock.lastCall![0]).not.toHaveProperty('value');
  });

  it('uses confirmation for removal and detects a stale selected region', () => {
    const { controller, state, send, openConfirmation } = setup();
    const region: NamedRegion = { id: 'new', name: 'Studio', floorZ: 0, startX: 1, startY: 1, endX: 1, endY: 1 };
    state.regions.set(region.id, region);
    editFirstRegion(controller);
    controller.handleRegionActions('KeyD', 'd');
    controller.handleRegionActions('Enter', 'Enter');
    expect(openConfirmation).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'region_delete' }));
    state.regions.delete(region.id);
    openConfirmation.mock.calls[0][0].onConfirm();
    expect(state.mode).toBe('worldBuilderRegionList');
    expect(send).not.toHaveBeenCalled();
  });

  it('lists every elevation and preserves focus across a rename and editor exit', () => {
    const { announceMenuEntry, controller, state, updateStatus } = setup();
    const lower: NamedRegion = { id: 'lower', name: 'Studio', floorZ: -2, startX: 1, startY: 1, endX: 1, endY: 1 };
    const upper: NamedRegion = { ...lower, id: 'upper', name: 'Gallery', floorZ: 7 };
    state.regions.set(upper.id, upper);
    state.regions.set(lower.id, lower);
    openRegionList(controller);
    controller.handleRegionList('ArrowDown', 'ArrowDown');
    expect(updateStatus).toHaveBeenLastCalledWith('Studio, 1, 1 to 1, 1, elevation -2');
    controller.handleRegionList('ArrowDown', 'ArrowDown');
    expect(updateStatus).toHaveBeenLastCalledWith('Gallery, 1, 1 to 1, 1, elevation 7');

    state.regions.set(upper.id, { ...upper, name: 'Atrium', floorZ: lower.floorZ });
    controller.reconcileRegions();
    controller.handleRegionList('Enter', 'Enter');
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Atrium', 'Name: Atrium');
    controller.handleRegionActions('Escape', 'Escape');
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Regions', 'Atrium, 1, 1 to 1, 1, elevation -2');
  });

  it('returns to Add region after deleting the only region', () => {
    const { acknowledge, announceMenuEntry, controller, state, send, openConfirmation } = setup();
    const region: NamedRegion = { id: 'new', name: 'Studio', floorZ: 0, startX: 1, startY: 1, endX: 1, endY: 1 };
    state.regions.set(region.id, region);
    editFirstRegion(controller);
    controller.handleRegionActions('KeyD', 'd');
    controller.handleRegionActions('Enter', 'Enter');
    openConfirmation.mock.calls[0][0].onConfirm();
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'region_delete', regionId: region.id, expectedRevision: expect.any(String) });

    state.regions.delete(region.id);
    controller.reconcileRegions();
    acknowledge({ ok: true, action: 'delete', regionId: region.id, message: 'Deleted Studio.' });
    expect(state.mode).toBe('worldBuilderRegionList');
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Regions', 'Add region');
  });
});

describe('server region descriptors', () => {
  it('uses server labels, help, and text limits through the global editor', () => {
    const { controller, state, announceMenuEntry, updateStatus, send } = setup();
    const name = state.builderCatalog.region.find((field) => field.id === 'name')!;
    Object.assign(name, { label: 'Area title', tooltip: 'Provided by the grid.', maxLength: 3 });
    state.regions.set('region', { id: 'region', name: 'Den', floorZ: 0, startX: 1, startY: 1, endX: 2, endY: 2 });
    editFirstRegion(controller);
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Den', 'Area title: Den');
    controller.handleRegionActions('Space', ' ');
    expect(updateStatus).toHaveBeenLastCalledWith('Provided by the grid. Type: text. Max length: 3 characters. Editable.');
    controller.handleRegionActions('Enter', '');
    state.nicknameInput = 'Long';
    controller.handleRegionEdit('Enter', '');
    expect(updateStatus).toHaveBeenLastCalledWith('Area title must contain 1 to 3 characters.');
    expect(send).not.toHaveBeenCalled();
  });

  it('navigates the server field order while preserving edge commands', () => {
    const { controller, state, announceMenuEntry, send } = setup();
    const fields = state.builderCatalog.region;
    const edge = fields.splice(fields.findIndex((field) => field.id === 'endY'), 1)[0];
    fields.unshift(edge);
    state.regions.set('region', { id: 'region', name: 'Den', floorZ: 0, startX: 1, startY: 1, endX: 2, endY: 2 });
    editFirstRegion(controller);
    expect(announceMenuEntry).toHaveBeenLastCalledWith('Den', 'End Y: 2');
    controller.handleRegionActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenLastCalledWith({ requestId: expect.any(String), type: 'region_update', regionId: 'region', field: 'endY', operation: 'next', expectedRevision: expect.any(String) });
  });

  it('reports unavailable definitions without opening an empty editor', () => {
    const { controller, state, updateStatus, send } = setup();
    delete state.builderCatalog.region;
    openRegionList(controller);
    expect(state.mode).toBe('normal');
    expect(updateStatus).toHaveBeenLastCalledWith('Region builder definitions are unavailable. Reconnect to update them.');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('region authoring sessions', () => {
  it('ignores a late add after leaving and a late reply from an older rename', () => {
    const { controller, state, send, updateStatus } = setup();
    openRegionList(controller);
    controller.handleRegionList('Enter', '');
    const add = send.mock.lastCall![0];
    controller.handleRegionList('Escape', '');
    updateStatus.mockClear();
    controller.handleRegionActionResult({ ok: true, action: 'add', requestId: add.requestId, regionId: 'region', message: 'Added' });
    expect(state.mode).toBe('worldBuilder');
    expect(updateStatus).not.toHaveBeenCalled();
    state.regions.set('region', { id: 'region', name: 'Den', floorZ: 0, startX: 1, startY: 1, endX: 2, endY: 2 });
    editFirstRegion(controller);
    controller.handleRegionActions('Enter', '');
    state.nicknameInput = 'Studio';
    controller.handleRegionEdit('Enter', '');
    const first = send.mock.lastCall![0];
    controller.handleRegionActions('Enter', '');
    state.nicknameInput = 'Lounge';
    controller.handleRegionEdit('Enter', '');
    const second = send.mock.lastCall![0];
    state.regions.set('region', { ...state.regions.get('region')!, name: 'Lounge' });
    controller.handleRegionActionResult({ ok: true, action: 'update', requestId: second.requestId, regionId: 'region', message: 'Lounge' });
    updateStatus.mockClear();
    controller.handleRegionActionResult({ ok: false, action: 'update', requestId: first.requestId, message: 'Old failure' });
    expect(updateStatus).not.toHaveBeenCalled();
    expect(state.regions.get('region')!.name).toBe('Lounge');
  });
});
