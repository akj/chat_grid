import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState, type StructurePreset } from '../state/gameState';
import type { BuilderAuthoring, IncomingMessage, OutgoingMessage } from '../network/protocol';
import { createWorldBuilderController } from './worldBuilderController';
import { createOptionSelector } from './optionSelector';
import type { ProjectedBuilderField } from './builderFieldSession';
import access from './builderAccess.fixture.json';
import presentation from './builderPresentation.fixture.json';

const brick: StructurePreset = { id: 'brick', title: 'Brick', movementBlocked: true,
  soundTransmission: 0, occlusionLowpassHz: 800, height: 40, contactSound: '/sounds/wall.ogg' };

function setup() {
  const state = createInitialState();
  state.builderCatalog.root = access.structure;
  state.serverCapabilities = ['builder_action_ids', 'builder_authoring'];
  state.builderCatalog.wall = JSON.parse(readFileSync(new URL('../../../server/app/builder_fields/wall.json', import.meta.url), 'utf8'));
  state.builderCatalog.wall.find((row) => row.id === 'type')!.options = [{ id: 'brick', label: 'Brick' }, { id: 'glass', label: 'Glass' }];
  state.structures.set('wall', { ...brick, id: 'wall', preset: 'brick', floorZ: 40,
    startX: 4, startY: 5, length: 2, orientation: 'horizontal',
    listEntry: presentation.find((entry) => entry.kind === 'wall')!.listEntry });
  const send = vi.fn<(packet: OutgoingMessage) => void>();
  const status = vi.fn();
  const announce = vi.fn();
  const selector = createOptionSelector({ state, announceMenuEntry: announce, updateStatus: status, blip: vi.fn(), cancel: vi.fn() });
  const choose = vi.fn(selector.open);
  const confirm = vi.fn();
  const controller = createWorldBuilderController({ state, send,
    updateStatus: status, announceMenuEntry: announce, blip: vi.fn(), confirm: vi.fn(), cancel: vi.fn(),
    applyTextInputEdit: vi.fn(), setReplaceTextOnNextType: vi.fn(), openOptionSelector: choose, closeOptionSelector: selector.close, openConfirmation: confirm });
  controller.setPresets([brick]);
  let revision = 0;
  function reply(ok = true, message = '', overrides: Partial<IncomingMessage & { type: 'builder_authoring_result' }> = {}) {
    const packet = send.mock.lastCall![0] as BuilderAuthoring;
    const wall = state.structures.get('wall')!;
    const values: Record<string, string | number> = { type: wall.preset, orientation: wall.orientation,
      setStart: wall.startX, setEnd: wall.startX + wall.length - 1, slide: wall.startY,
      soundTransmission: wall.soundTransmission, occlusionLowpassHz: wall.occlusionLowpassHz, contactSound: wall.contactSound };
    const fields: ProjectedBuilderField[] = state.builderCatalog.wall
      .filter((row) => row.context !== 'list' && row.context !== 'draft')
      .map((row) => ({ ...row, value: values[row.id],
        ...(row.id === 'setEnd' ? { displayValue: '5, 5, 40' } : {}),
        ...(row.id === 'slide' ? { label: 'Slide vertically' } : {}),
        ...(row.id === 'setStart' ? { range: { min: 0, max: 5, step: 1 } } : {}) }));
    controller.handleAuthoringResult({ type: 'builder_authoring_result', requestId: packet.requestId,
      kind: 'wall', action: packet.action, ok, message, targetId: 'wall', revision: String(++revision),
      entity: { ...wall }, fields, ...overrides });
  }
  function openWall() {
    controller.open(); controller.handleRoot('Enter', 'Enter');
    controller.handleWallList('ArrowDown', 'ArrowDown'); controller.handleWallList('Enter', 'Enter');
    expect(send.mock.lastCall![0]).toMatchObject({ type: 'builder_authoring', action: 'inspect', targetId: 'wall' });
    reply(); send.mockClear();
  }
  openWall();
  return { controller, state, send, status, announce, choose, selector, confirm, reply, openWall };
}

describe('wall field projections', () => {
  it('keeps a type choice bound to the revision shown before a refresh', () => {
    const test = setup();
    test.controller.handleWallActions('Enter', 'Enter');
    const choice = test.choose.mock.lastCall![0];
    test.controller.reconcileWalls();
    test.reply();
    choice.onSelect('glass');
    expect(test.send.mock.lastCall![0]).toMatchObject({ field: 'type', value: 'glass', expectedRevision: '1' });
  });

  it('keeps typed property entry bound to the revision shown before a refresh', () => {
    const test = setup();
    for (let index = 0; index < 5; index++) test.controller.handleWallActions('ArrowDown', 'ArrowDown');
    test.controller.handleWallActions('Enter', 'Enter');
    test.controller.handlePropertyList('Enter', 'Enter');
    test.state.nicknameInput = '0.35';
    test.controller.reconcileWalls();
    test.reply();
    test.controller.handlePropertyEdit('Enter', 'Enter');
    expect(test.send.mock.lastCall![0]).toMatchObject({ field: 'soundTransmission', value: 0.35, expectedRevision: '1' });
  });

  it('withdraws the open wall choice when the grid removes the category', () => {
    const test = setup();
    test.controller.handleWallActions('Enter', 'Enter');
    expect(test.state.mode).toBe('optionSelect');
    test.state.builderCatalog.root = access.platformOnly;
    test.controller.reconcileAccess();
    expect(test.state.mode).toBe('normal');
    test.selector.handleInput('Enter', 'Enter');
    expect(test.send).not.toHaveBeenCalled();
  });

  it('leaves a newer unrelated choice open when wall access changes', () => {
    const test = setup();
    test.controller.handleWallActions('Enter', 'Enter');
    const selected = vi.fn();
    test.selector.open({ title: 'Audio device', options: [{id: 'headphones', label: 'Headphones'}], onSelect: selected, onCancel: vi.fn() });
    test.state.builderCatalog.root = access.revoked;
    test.controller.reconcileAccess();
    expect(test.state.mode).toBe('optionSelect');
    test.selector.handleInput('Enter', 'Enter');
    expect(selected).toHaveBeenCalledWith('headphones');
    expect(test.send).not.toHaveBeenCalled();
  });

  it('drops a late wall inspect after projected access is revoked', () => {
    const test = setup();
    test.controller.handleWallActions('Escape', 'Escape');
    test.controller.handleWallList('Enter', 'Enter');
    const pending = test.send.mock.lastCall![0] as BuilderAuthoring;
    test.state.builderCatalog.root = [];
    test.controller.reconcileAccess();
    expect(test.state.mode).toBe('normal');
    expect(test.controller.handleAuthoringResult({ type: 'builder_authoring_result', requestId: pending.requestId,
      kind: 'wall', action: 'inspect', ok: true, message: '', targetId: 'wall', revision: 'late' })).toBe(false);
    expect(test.state.mode).toBe('normal');
  });

  it('offers Inclines only when the grid projects the incline category', () => {
    const test = setup();
    test.state.serverCapabilities.push('incline_authoring');
    test.state.builderCatalog.incline = [
      { id: 'add', label: 'Add incline', tooltip: 'Create stairs or a ramp.', context: 'list' },
      { id: 'name', label: 'Name', tooltip: 'Name this incline.', valueType: 'text', maxLength: 100 },
    ];
    test.controller.open();
    test.controller.handleRoot('KeyI', 'i');
    expect(test.status).toHaveBeenLastCalledWith('Inclines');
    test.controller.handleRoot('Enter', 'Enter');
    expect(test.state.mode).toBe('worldBuilderInclineList');
    expect(test.announce).toHaveBeenLastCalledWith('Inclines', 'Add incline');
    test.controller.inclines.handleList('Escape', 'Escape');
    expect(test.state.mode).toBe('worldBuilder');

    test.state.builderCatalog.root = access.structure.filter((entry) => entry.id !== 'incline');
    test.controller.open();
    test.status.mockClear();
    test.controller.handleRoot('KeyI', 'i');
    expect(test.status).not.toHaveBeenCalled();
  });

  it('keeps Add wall first, lists every elevation, and preserves list focus', () => {
    const test = setup();
    test.controller.handleWallActions('Escape', 'Escape');
    expect(test.announce).toHaveBeenLastCalledWith('Walls', expect.stringContaining('elevation 40'));
    test.controller.handleWallList('ArrowUp', 'ArrowUp');
    expect(test.status).toHaveBeenLastCalledWith('Add wall');
    test.controller.handleWallList('Enter', 'Enter');
    test.controller.handlePreset('Escape', 'Escape');
    expect(test.announce).toHaveBeenLastCalledWith('Walls', 'Add wall');
  });

  it('reads server geometry displays and current limits through global help', () => {
    const test = setup();
    test.controller.handleWallActions('ArrowDown', 'ArrowDown');
    test.controller.handleWallActions('ArrowDown', 'ArrowDown');
    test.controller.handleWallActions('Space', ' ');
    expect(test.status).toHaveBeenLastCalledWith(expect.stringContaining('first occupied edge'));
    test.controller.handleWallActions('ArrowDown', 'ArrowDown');
    expect(test.status).toHaveBeenLastCalledWith('Set end edge: 5, 5, 40');
    expect(test.send).not.toHaveBeenCalled();
  });

  it('uses semantic edits and server-confirmed values without altering the world locally', () => {
    const test = setup();
    test.status.mockClear();
    test.controller.handleWallActions('ArrowRight', 'ArrowRight');
    expect(test.send.mock.lastCall![0]).toMatchObject({ type: 'builder_authoring', action: 'set',
      kind: 'wall', targetId: 'wall', expectedRevision: '1', field: 'type', operation: 'next' });
    expect(test.state.structures.get('wall')!.preset).toBe('brick');
    expect(test.status).not.toHaveBeenCalled();
    test.state.structures.get('wall')!.preset = 'glass';
    test.reply();
    expect(test.status.mock.calls).toEqual([['Glass']]);
    test.controller.handleWallActions('Enter', 'Enter');
    expect(test.choose.mock.lastCall![0]).toMatchObject({ selectedId: 'glass' });
  });

  it('queues acoustic arrows against the last accepted value and preserves canonical values on rejection', () => {
    const test = setup();
    for (let i = 0; i < 5; i++) test.controller.handleWallActions('ArrowDown', 'ArrowDown');
    test.controller.handleWallActions('Enter', 'Enter');
    test.controller.handlePropertyList('Space', ' ');
    expect(test.status).toHaveBeenLastCalledWith(expect.stringContaining('Range: 0 to 1 step 0.05.'));
    test.status.mockClear();
    test.controller.handlePropertyList('ArrowRight', 'ArrowRight');
    test.controller.handlePropertyList('ArrowRight', 'ArrowRight');
    expect(test.send).toHaveBeenCalledTimes(1);
    test.state.structures.get('wall')!.soundTransmission = 0.05;
    test.reply();
    expect(test.send.mock.lastCall![0]).toMatchObject({ field: 'soundTransmission', operation: 'next', expectedRevision: '2' });
    test.reply(false, 'Wall changed.');
    expect(test.status).toHaveBeenLastCalledWith('Wall changed.');
    expect(test.state.structures.get('wall')!.soundTransmission).toBe(0.05);
  });

  it('ignores a field reply after leaving its editor and keeps deletion confirmation', () => {
    const test = setup();
    test.controller.handleWallActions('ArrowRight', 'ArrowRight');
    const pending = test.send.mock.lastCall![0] as BuilderAuthoring;
    test.controller.handleWallActions('Escape', 'Escape');
    test.status.mockClear();
    expect(test.controller.handleAuthoringResult({ type: 'builder_authoring_result', requestId: pending.requestId,
      kind: 'wall', action: 'set', ok: false, message: 'Late failure' })).toBe(false);
    expect(test.status).not.toHaveBeenCalled();
    test.openWall();
    for (let i = 0; i < 7; i++) test.controller.handleWallActions('ArrowDown', 'ArrowDown');
    test.controller.handleWallActions('Enter', 'Enter');
    expect(test.confirm.mock.lastCall![0].prompt).toContain('Delete');
  });
});
