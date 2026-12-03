import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState } from '../state/gameState';
import { createTravelatorBuilderController } from './travelatorBuilderController';
import fixture from './travelatorAuthoring.fixture.json';
import type { IncomingMessage } from '../network/protocol';
import access from './builderAccess.fixture.json';

type Result = Extract<IncomingMessage, { type: 'travelator_authoring_result' }>;
function setup() {
  const state = createInitialState();
  state.builderCatalog.root = access.structure;
  state.serverCapabilities = ['travelator_authoring'];
  state.builderCatalog.travelator = JSON.parse(readFileSync(new URL('../../../server/app/builder_fields/travelator.json', import.meta.url), 'utf8'));
  state.travelators.set('belt', { id: 'belt', ...fixture.draft });
  const send = vi.fn();
  const updateStatus = vi.fn();
  const cancel = vi.fn();
  const announceMenuEntry = vi.fn();
  const controller = createTravelatorBuilderController({ state, send, updateStatus, cancel, announceMenuEntry,
    hasPermission: () => true, blip: vi.fn(), confirm: vi.fn(), applyTextInputEdit: vi.fn(),
    setReplaceTextOnNextType: vi.fn(), openOptionSelector: vi.fn(), openConfirmation: vi.fn(),
  }, vi.fn());
  controller.openList();
  const reply = (changes: Partial<Result> = {}) => {
    const packet = send.mock.lastCall![0];
    controller.handleAuthoringResult({ type: 'travelator_authoring_result', action: packet.action,
      requestId: packet.requestId, ok: true, message: '', ...structuredClone(fixture) as Pick<Result, 'draft' | 'fields'>,
      ...(packet.travelatorId ? { travelatorId: 'belt', revision: 'revision-1' } : {}), ...changes });
  };
  const open = (saved = true) => {
    if (saved) controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    reply();
    send.mockClear();
  };
  const down = (count = 1) => { for (let i = 0; i < count; i++) controller.handleActions('ArrowDown', 'ArrowDown'); };
  return { state, send, updateStatus, cancel, announceMenuEntry, controller, reply, open, down };
}

describe('server-projected travelator builder', () => {
  it('requests canonical placement before opening a new draft', () => {
    const { controller, send, state, reply } = setup();
    controller.handleList('Enter', 'Enter');
    expect(send.mock.lastCall![0]).toMatchObject({ type: 'travelator_authoring', action: 'new' });
    expect(state.mode).toBe('worldBuilderTravelatorList');
    reply();
    expect(state.mode).toBe('worldBuilderTravelatorActions');
  });

  it('uses server values and emits semantic edits without endpoint geometry', () => {
    const { open, down, controller, send } = setup();
    open(); down();
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send.mock.lastCall![0]).toMatchObject({ type: 'travelator_authoring', action: 'set', field: 'setStart', operation: 'next', travelatorId: 'belt', expectedRevision: 'revision-1' });
    expect(send.mock.lastCall![0]).not.toHaveProperty('value');
    expect(send.mock.lastCall![0]).not.toHaveProperty('startX');
  });

  it('serializes repeated arrows against fresh returned projections', () => {
    const { open, down, controller, send, reply, updateStatus } = setup();
    open(); down(); updateStatus.mockClear();
    controller.handleActions('ArrowRight', 'ArrowRight');
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send).toHaveBeenCalledTimes(1);
    expect(updateStatus).not.toHaveBeenCalled();
    const fields = structuredClone(fixture.fields) as Result['fields'];
    Object.assign(fields!.find((field) => field.id === 'setStart')!, { value: 1, displayValue: '1, 0, 0' });
    reply({ draft: { ...fixture.draft, startX: 1 }, fields, revision: 'revision-2' });
    expect(updateStatus.mock.lastCall![0]).toBe('1, 0, 0');
    expect(send.mock.lastCall![0]).toMatchObject({ field: 'setStart', operation: 'next', expectedRevision: 'revision-2' });
  });

  it('uses server-provided numeric boundaries and help', () => {
    const { controller, send, down, reply, updateStatus, cancel } = setup();
    controller.handleList('ArrowDown', 'ArrowDown'); controller.handleList('Enter', 'Enter');
    const fields = structuredClone(fixture.fields) as Result['fields'];
    Object.assign(fields![1], { value: 4, range: { min: 4, max: 4, step: 1 }, tooltip: 'Server geometry help.' });
    reply({ fields }); send.mockClear(); down();
    controller.handleActions('Space', ' ');
    expect(updateStatus.mock.lastCall![0]).toContain('Server geometry help.');
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send.mock.lastCall![0]).toMatchObject({ field: 'setStart', operation: 'next' });
    controller.handleAuthoringResult({ type: 'travelator_authoring_result', action: 'set', requestId: send.mock.lastCall![0].requestId,
      ok: false, message: 'End of range.', draft: fixture.draft, fields, revision: 'revision-1' });
    expect(cancel).toHaveBeenCalled();
  });

  it('retains typed text after rejection and refreshes the server revision', () => {
    const { open, down, controller, send, state, reply } = setup();
    open(); down(); controller.handleActions('Enter', 'Enter');
    state.nicknameInput = '2'; controller.handleEdit('Enter', 'Enter');
    reply({ ok: false, message: 'Changed by another builder.', revision: 'revision-2' });
    expect(state.mode).toBe('worldBuilderTravelatorEdit');
    expect(state.nicknameInput).toBe('2');
    controller.handleEdit('Enter', 'Enter');
    expect(send.mock.lastCall![0]).toMatchObject({ expectedRevision: 'revision-2', value: 2 });
  });

  it('ignores late opening results after leaving the list', () => {
    const { controller, send, reply, state } = setup();
    controller.handleList('Enter', 'Enter');
    expect(send).toHaveBeenCalled();
    controller.handleList('Escape', 'Escape');
    state.mode = 'normal'; reply();
    expect(state.mode).toBe('normal');
  });

  it('previews a draft on the server without modifying canonical world state', () => {
    const { open, down, controller, send, reply, state } = setup();
    open(false); down(3); controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send.mock.lastCall![0]).toMatchObject({ action: 'set', field: 'slide', operation: 'next', draft: fixture.draft });
    reply({ draft: { ...fixture.draft, startY: 1, endY: 1 } });
    expect(state.travelators.get('belt')!.startY).toBe(0);
  });

  it('refuses old servers without the authoring capability', () => {
    const { controller, state, send } = setup();
    state.serverCapabilities = []; controller.openList();
    expect(state.mode).toBe('normal'); expect(send).not.toHaveBeenCalled();
  });
  it('refreshes canonical changes without moving the selected row or reading a saved message', () => {
    const { open, down, controller, send, state, reply, updateStatus } = setup();
    open(); down(3); updateStatus.mockClear();
    state.travelators.set('belt', { ...state.travelators.get('belt')!, name: 'Renamed' });
    controller.reconcileWorld();
    expect(send.mock.lastCall![0]).toMatchObject({ action: 'inspect', travelatorId: 'belt' });
    reply({ draft: { ...fixture.draft, name: 'Renamed' }, revision: 'revision-2' });
    expect(updateStatus).not.toHaveBeenCalled();
    controller.handleActions('ArrowRight', 'ArrowRight');
    expect(send.mock.lastCall![0]).toMatchObject({ field: 'slide', expectedRevision: 'revision-2' });
  });

  it('ignores results from a cancelled editor and clears queued arrows after rejection', () => {
    const { open, down, controller, send, reply } = setup();
    open(); down();
    controller.handleActions('ArrowRight', 'ArrowRight');
    controller.handleActions('ArrowRight', 'ArrowRight');
    reply({ ok: false, message: 'Changed.' });
    expect(send).toHaveBeenCalledTimes(1);
    controller.handleActions('Escape', 'Escape');
    reply();
    expect(send).toHaveBeenCalledTimes(1);
  });

});
