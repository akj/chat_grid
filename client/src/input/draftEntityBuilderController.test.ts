import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState, type GameState } from '../state/gameState';
import { createDraftEntityBuilderController, inclineBuilder, travelatorBuilder } from './draftEntityBuilderController';
import travelatorFixture from './travelatorAuthoring.fixture.json';
import inclineFixture from './inclineAuthoring.fixture.json';
import type { OutgoingMessage } from '../network/protocol';
import type { BuilderField } from '../state/builderCatalog';
import { createOptionSelector } from './optionSelector';
import { createConfirmationController } from './confirmationController';
import access from './builderAccess.fixture.json';

type Kind = 'travelator' | 'incline';
type Field = BuilderField & { value?: string | number | boolean; displayValue?: string };
type Entity = Record<string, unknown> & { id: string };

const kinds = {
  travelator: { spec: travelatorBuilder, fixture: travelatorFixture, id: 'belt', idKey: 'travelatorId',
    entities: (state: GameState) => state.travelators as unknown as Map<string, Entity> },
  incline: { spec: inclineBuilder, fixture: inclineFixture, id: 'stairs', idKey: 'inclineId',
    entities: (state: GameState) => state.inclines as unknown as Map<string, Entity> },
};

/** Build one kind's builder against the grid's catalog and fixture, with the shared selector and confirmation. */
function setup(kind: Kind, extraEntities = 0) {
  const { spec, fixture, id, idKey, entities } = kinds[kind];
  const catalog: Field[] = JSON.parse(readFileSync(new URL(`../../../server/app/builder_fields/${kind}.json`, import.meta.url), 'utf8'));
  const state = createInitialState();
  state.builderCatalog.root = access.structure;
  state.serverCapabilities = [spec.capability];
  state.builderCatalog[kind] = catalog;
  const world = entities(state);
  world.set(id, { id, ...fixture.draft, sortKey: '00' });
  for (let n = 1; n <= extraEntities; n++) world.set(`extra-${n}`, { id: `extra-${n}`, ...fixture.draft, sortKey: `${n + 10}` });
  const send = vi.fn<(packet: OutgoingMessage) => void>();
  const updateStatus = vi.fn();
  const cancel = vi.fn();
  const confirm = vi.fn();
  const announceMenuEntry = vi.fn();
  const shared = { state, announceMenuEntry, updateStatus, blip: vi.fn(), cancel };
  const selector = createOptionSelector(shared);
  const confirmation = createConfirmationController(shared);
  const controller = createDraftEntityBuilderController({ ...shared, send, confirm, applyTextInputEdit: vi.fn(),
    setReplaceTextOnNextType: vi.fn(), openOptionSelector: selector.open, openConfirmation: confirmation.open,
  }, vi.fn(), spec as typeof travelatorBuilder);
  const createRow = catalog.find((row) => row.id === 'create')!;

  /** Answer the last request with the fixture projection, changing only the named fields and draft values. */
  const reply = ({ fields = {}, draft = {}, ...changes }: {
    fields?: Record<string, Partial<Field>>; draft?: Record<string, unknown>; ok?: boolean; message?: string; revision?: string;
  } = {}) => {
    const packet = send.mock.lastCall![0] as Record<string, string>;
    const existing = Boolean(packet[idKey]) || packet.action === 'create';
    const projected = (structuredClone(fixture.fields) as Field[]).map((field) => ({ ...field, ...fields[field.id] }));
    controller.handleAuthoringResult({ type: `${kind}_authoring_result`, action: packet.action, requestId: packet.requestId,
      ok: true, message: '', draft: { ...fixture.draft, ...draft },
      fields: existing ? projected : projected.map((field) => field.id === 'delete' ? createRow : field),
      ...(existing ? { [idKey]: id, revision: 'revision-1' } : {}), ...changes } as never);
  };
  const key = (code: string, name = code) => controller.handleActions(code, name);
  const down = (count: number) => { for (let i = 0; i < count; i++) key('ArrowDown'); };
  const forget = () => { send.mockClear(); cancel.mockClear(); confirm.mockClear(); updateStatus.mockClear(); announceMenuEntry.mockClear(); };
  /** Open the saved entity (or a new draft) at the given row, then forget the setup traffic and cues. */
  const open = (row: number, saved = true) => {
    controller.openList();
    if (saved) controller.handleList('ArrowDown', 'ArrowDown');
    controller.handleList('Enter', 'Enter');
    reply(); down(row); forget();
  };
  const edit = (changes: Record<string, unknown>) => world.set(id, { ...world.get(id)!, ...changes });
  const packets = () => send.mock.calls.map(([packet]) => packet);
  return { state, send, updateStatus, cancel, confirm, announceMenuEntry, selector, confirmation, controller, world,
    reply, key, down, open, edit, packets };
}

/** The set packet a saved entity of this kind sends, with the shown revision. */
function savedSet(kind: Kind, requestId: string, change: Record<string, unknown>) {
  const { idKey, id } = kinds[kind];
  return { type: `${kind}_authoring`, action: 'set', requestId, ...change, [idKey]: id, expectedRevision: 'revision-1' };
}
const inspect = (requestId: string) => ({ type: 'incline_authoring', action: 'inspect', requestId, inclineId: 'stairs' });

describe('shared draft entity builder', () => {
  it.each([
    ['travelator', 'worldBuilderTravelator', ['Travelators', 'Add travelator'], ['New travelator', 'Name: Belt']],
    ['incline', 'worldBuilderIncline', ['Inclines', 'Add incline'], ['New incline', 'Name: Stairs']],
  ] as const)('opens a new %s draft placed by the grid, ignoring row keys until it arrives', (kind, mode, list, opened) => {
    const t = setup(kind, 12);
    t.controller.openList();
    expect(t.state.mode).toBe(`${mode}List`);
    expect(t.announceMenuEntry).toHaveBeenLastCalledWith(...list);
    t.controller.handleList('Enter', 'Enter');
    t.controller.handleList('ArrowUp', 'ArrowUp');
    t.controller.handleList('Enter', 'Enter');
    expect(t.packets()).toEqual([{ type: `${kind}_authoring`, action: 'new', requestId: `${kind}-1` }]);
    expect(t.state.mode).toBe(`${mode}List`);
    t.reply();
    expect(t.state.mode).toBe(`${mode}Actions`);
    expect(t.announceMenuEntry).toHaveBeenLastCalledWith(...opened);
  });

  it.each([
    ['travelator', 'Update this server to edit travelators.'],
    ['incline', 'Update this server to edit inclines.'],
  ] as const)('refuses a server without %s authoring', (kind, message) => {
    const t = setup(kind);
    t.state.serverCapabilities = [];
    t.controller.openList();
    expect(t.state.mode).toBe('normal');
    expect(t.updateStatus).toHaveBeenLastCalledWith(message);
    expect(t.send).not.toHaveBeenCalled();
  });

  it.each([
    ['travelator', 'Direction'],
    ['incline', 'Uphill direction'],
  ] as const)('chooses a %s direction from the server options after backing out once', (kind, title) => {
    const t = setup(kind);
    t.open(4); t.key('Enter');
    t.selector.handleInput('Escape', 'Escape');
    expect(t.updateStatus).toHaveBeenLastCalledWith(`${title}: East`);
    t.key('Enter');
    expect(t.announceMenuEntry).toHaveBeenLastCalledWith(title, 'East');
    t.selector.handleInput('ArrowUp', 'ArrowUp');
    expect(t.updateStatus).toHaveBeenLastCalledWith('North');
    t.selector.handleInput('Enter', 'Enter');
    expect(t.state.mode).toBe(`worldBuilder${kind === 'incline' ? 'Incline' : 'Travelator'}Actions`);
    expect(t.packets()).toEqual([savedSet(kind, `${kind}-2`, { field: 'direction', value: 'north' })]);
  });

  it.each([
    ['travelator', 6, 'Edit Speed (seconds per square): 0.1', 'decimal', '0.123', 'secondsPerSquare', 0.12],
    ['incline', 5, 'Edit Length (squares): 10', 'text', '12', 'length', 12],
    ['incline', 6, 'Edit Rise per square: 0.5', 'decimal', '2.5', 'rise', 2.5],
    ['incline', 6, 'Edit Rise per square: 0.5', 'decimal', '0.25', 'rise', 0.3],
    ['incline', 7, 'Edit Travel time per square (ms): 200', 'text', '201', 'travelTimeMs', 201],
  ] as const)('submits the typed %s value on row %i and announces the grid’s accepted value once', (kind, row, prompt, inputMode, typed, field, value) => {
    const t = setup(kind);
    t.open(row); t.key('Enter');
    expect(t.updateStatus).toHaveBeenLastCalledWith(prompt);
    expect(t.controller.getTextEntry().inputMode).toBe(inputMode);
    t.state.nicknameInput = typed;
    t.controller.handleEdit('Enter', 'Enter');
    expect(t.packets()).toEqual([savedSet(kind, `${kind}-2`, { field, value: Number(typed) })]);
    expect(t.state.mode).toBe(`worldBuilder${kind === 'incline' ? 'Incline' : 'Travelator'}Actions`);
    t.updateStatus.mockClear();
    t.reply({ fields: { [field]: { value } } });
    expect(t.updateStatus.mock.calls).toEqual([[String(value)]]);
  });
});

describe('travelator builder', () => {
  it('sends one relative step at a time against the latest projection', () => {
    const t = setup('travelator');
    t.open(1);
    t.key('ArrowRight'); t.key('ArrowRight');
    expect(t.packets()).toEqual([savedSet('travelator', 'travelator-2', { field: 'setStart', operation: 'next' })]);
    expect(t.updateStatus).not.toHaveBeenCalled();
    t.reply({ fields: { setStart: { value: 1, displayValue: '1, 0, 0' } }, draft: { startX: 1 }, revision: 'revision-2' });
    expect(t.updateStatus).toHaveBeenLastCalledWith('1, 0, 0');
    expect(t.send.mock.lastCall![0]).toEqual({ ...savedSet('travelator', 'travelator-3', { field: 'setStart', operation: 'next' }), expectedRevision: 'revision-2' });
  });

  it('leaves boundaries and help to the grid and cues its rejection', () => {
    const t = setup('travelator');
    t.controller.openList(); t.controller.handleList('ArrowDown', 'ArrowDown'); t.controller.handleList('Enter', 'Enter');
    t.reply({ fields: { setStart: { value: 4, range: { min: 4, max: 4, step: 1 }, tooltip: 'Server geometry help.' } } });
    t.down(1); t.key('Space', ' ');
    expect(t.updateStatus.mock.lastCall![0]).toContain('Server geometry help.');
    t.key('ArrowRight');
    expect(t.send.mock.lastCall![0]).toMatchObject({ field: 'setStart', operation: 'next' });
    t.reply({ ok: false, message: 'End of range.' });
    expect(t.updateStatus).toHaveBeenLastCalledWith('End of range.');
    expect(t.cancel).toHaveBeenCalledOnce();
  });

  it('keeps typed text after a rejection and resubmits against the new revision', () => {
    const t = setup('travelator');
    t.open(1); t.key('Enter');
    t.state.nicknameInput = '2'; t.controller.handleEdit('Enter', 'Enter');
    t.reply({ ok: false, message: 'Changed by another builder.', revision: 'revision-2' });
    expect(t.state.mode).toBe('worldBuilderTravelatorEdit');
    expect(t.state.nicknameInput).toBe('2');
    t.controller.handleEdit('Enter', 'Enter');
    expect(t.send.mock.lastCall![0]).toMatchObject({ field: 'setStart', expectedRevision: 'revision-2', value: 2 });
  });

  it('ignores a late opening result after leaving the list', () => {
    const t = setup('travelator');
    t.controller.openList(); t.controller.handleList('Enter', 'Enter');
    t.controller.handleList('Escape', 'Escape');
    t.state.mode = 'normal'; t.reply();
    expect(t.state.mode).toBe('normal');
  });

  it('refreshes a canonical change silently and keeps the selected row', () => {
    const t = setup('travelator');
    t.open(3);
    t.edit({ name: 'Renamed' });
    t.controller.reconcileWorld();
    expect(t.send.mock.lastCall![0]).toMatchObject({ action: 'inspect', travelatorId: 'belt' });
    t.reply({ draft: { name: 'Renamed' }, revision: 'revision-2' });
    expect(t.updateStatus).not.toHaveBeenCalled();
    t.key('ArrowRight');
    expect(t.send.mock.lastCall![0]).toMatchObject({ field: 'slide', expectedRevision: 'revision-2' });
  });

  it('drops queued steps after a rejection and ignores results once the editor is closed', () => {
    const t = setup('travelator');
    t.open(1);
    t.key('ArrowRight'); t.key('ArrowRight');
    t.reply({ ok: false, message: 'Changed.' });
    t.key('Escape');
    t.reply();
    expect(t.send).toHaveBeenCalledOnce();
  });
});

describe('incline builder', () => {
  it('previews a draft rise on the grid without touching the saved incline', () => {
    const t = setup('incline');
    t.open(5, false); t.down(1);
    expect(t.updateStatus).toHaveBeenLastCalledWith('Rise per square: 0.5');
    t.key('ArrowRight');
    expect(t.packets()).toEqual([{ type: 'incline_authoring', action: 'set', requestId: 'incline-2', field: 'rise', operation: 'next', draft: inclineFixture.draft }]);
    t.reply({ fields: { rise: { value: 0.6 }, upperEndpoint: { displayValue: '10, 0, 6' } }, draft: { riseTenths: 6 } });
    expect(t.updateStatus).toHaveBeenLastCalledWith('0.6');
    expect(t.world.get('stairs')!.riseTenths).toBe(5);
    t.down(2);
    expect(t.updateStatus).toHaveBeenLastCalledWith('Upper endpoint: 10, 0, 6');
  });

  it('reads the calculated upper endpoint without ever sending a change', () => {
    const t = setup('incline');
    t.open(6); t.down(2);
    expect(t.updateStatus).toHaveBeenLastCalledWith('Upper endpoint: 10, 0, 5');
    const tooltip = t.state.builderCatalog.incline.find((row) => row.id === 'upperEndpoint')!.tooltip;
    t.key('Space', ' ');
    expect(t.updateStatus).toHaveBeenLastCalledWith(`${tooltip} Read only.`);
    for (const code of ['Enter', 'ArrowRight', 'ArrowLeft', 'PageUp', 'PageDown']) {
      t.cancel.mockClear();
      t.key(code);
      expect(t.updateStatus).toHaveBeenLastCalledWith('Upper endpoint is not editable.');
      expect(t.cancel).toHaveBeenCalledOnce();
    }
    expect(t.send).not.toHaveBeenCalled();
  });

  it('creates the previewed draft and continues editing the saved incline', () => {
    const t = setup('incline');
    t.open(9, false);
    t.key('Enter');
    expect(t.packets()).toEqual([{ type: 'incline_authoring', action: 'create', requestId: 'incline-2', draft: inclineFixture.draft }]);
    t.reply();
    expect(t.confirm).toHaveBeenCalledOnce();
    expect(t.announceMenuEntry).toHaveBeenLastCalledWith('Stairs', 'Name: Stairs');
    t.key('ArrowRight');
    t.down(2); t.key('ArrowRight');
    expect(t.packets()).toHaveLength(2);
    expect(t.send.mock.lastCall![0]).toEqual(savedSet('incline', 'incline-3', { field: 'lowerY', operation: 'next' }));
  });

  it('confirms its own deletion when the removal broadcast arrives before the result', () => {
    const t = setup('incline');
    t.open(9); t.key('Enter');
    expect(t.announceMenuEntry).toHaveBeenLastCalledWith('Delete Stairs?', 'No');
    expect(t.send).not.toHaveBeenCalled();
    t.confirmation.handleInput('ArrowDown', 'ArrowDown');
    t.confirmation.handleInput('Enter', 'Enter');
    expect(t.packets()).toEqual([{ type: 'incline_delete', inclineId: 'stairs', expectedRevision: 'revision-1', requestId: 'incline-2' }]);
    t.world.delete('stairs');
    t.controller.reconcileWorld();
    expect(t.state.mode).toBe('worldBuilderInclineActions');
    t.controller.handleActionResult({ ok: true, message: 'Deleted Stairs.', requestId: 'incline-2' });
    expect(t.state.mode).toBe('worldBuilderInclineList');
    expect(t.announceMenuEntry).toHaveBeenLastCalledWith('Inclines', 'Add incline');
    expect(t.updateStatus).not.toHaveBeenCalledWith('Incline no longer exists.');
    expect(t.confirm).toHaveBeenCalledOnce();
    expect(t.cancel).not.toHaveBeenCalled();
  });

  type Setup = ReturnType<typeof setup>;
  it.each<[string, number, (t: Setup) => void]>([
    ['the editor', 0, (t) => t.controller.reconcileWorld()],
    ['Escape from the direction choices', 4, (t) => t.selector.handleInput('Escape', 'Escape')],
    ['a direction chosen afterwards', 4, (t) => t.selector.handleInput('Enter', 'Enter')],
    ['Escape from the delete confirmation', 9, (t) => t.confirmation.handleInput('Escape', 'Escape')],
  ])('reports another builder deleting the incline once, found by %s', (_case, row, discover) => {
    const t = setup('incline');
    t.open(row);
    if (row) t.key('Enter');
    t.world.delete('stairs');
    if (row) t.controller.reconcileWorld();
    t.updateStatus.mockClear();
    discover(t);
    expect(t.state.mode).toBe('worldBuilderInclineList');
    expect(t.updateStatus.mock.calls).toEqual([['Incline no longer exists.']]);
    expect(t.cancel).toHaveBeenCalledOnce();
    expect(t.send).not.toHaveBeenCalled();
  });

  it('sends arrows queued during a refresh before later arrows', () => {
    const t = setup('incline');
    t.open(0);
    t.edit({ name: 'Renamed' });
    t.controller.reconcileWorld();
    t.down(1); t.key('ArrowRight');
    t.reply({ fields: { name: { value: 'Renamed' } }, draft: { name: 'Renamed' } });
    t.down(1); t.key('ArrowRight');
    t.reply(); t.reply();
    expect(t.packets()).toEqual([
      inspect('incline-2'),
      savedSet('incline', 'incline-3', { field: 'lowerX', operation: 'next' }),
      savedSet('incline', 'incline-4', { field: 'lowerY', operation: 'next' }),
    ]);
  });

  it.each<[string, number, Record<string, string | number>, (t: Setup) => void, 'announceMenuEntry' | 'updateStatus', unknown[][], unknown[][]]>([
    ['a cancelled delete confirmation', 9, { name: 'Renamed' }, (t) => t.confirmation.handleInput('Escape', 'Escape'),
      'announceMenuEntry', [], [['Renamed', 'Delete incline']]],
    ['a cancelled text edit', 5, { length: 12 }, (t) => t.controller.handleEdit('Escape', 'Escape'),
      'updateStatus', [], [['Length (squares): 12']]],
    ['a cancelled text edit after focus moved', 5, { length: 12 }, (t) => { t.controller.handleEdit('Escape', 'Escape'); t.key('ArrowUp'); },
      'updateStatus', [['Uphill direction: East']], []],
  ])('reads the row after %s only once the hidden edit is refreshed', (_case, row, change, close, spy, beforeReply, afterReply) => {
    const t = setup('incline');
    t.open(row); t.key('Enter');
    t.edit(change);
    t.controller.reconcileWorld();
    expect(t.send).not.toHaveBeenCalled();
    t[spy].mockClear();
    close(t);
    expect(t.cancel).toHaveBeenCalledOnce();
    expect(t.packets()).toEqual([inspect('incline-2')]);
    expect(t[spy].mock.calls).toEqual(beforeReply);
    t[spy].mockClear();
    t.reply({ fields: Object.fromEntries(Object.entries(change).map(([field, value]) => [field, { value }])), draft: change });
    expect(t[spy].mock.calls).toEqual(afterReply);
  });

  it('refreshes a stale cached incline once instead of inspecting forever', () => {
    const t = setup('incline');
    t.edit({ name: 'Old' });
    t.controller.openList(); t.controller.handleList('ArrowDown', 'ArrowDown'); t.controller.handleList('Enter', 'Enter');
    const projectedNew = { fields: { name: { value: 'New' } }, draft: { name: 'New' } };
    t.reply(projectedNew);
    t.controller.reconcileWorld();
    expect(t.send.mock.lastCall![0]).toEqual(inspect('incline-2'));
    t.reply(projectedNew);
    t.send.mockClear();
    t.controller.reconcileWorld();
    t.key('ArrowDown');
    t.controller.reconcileWorld();
    expect(t.send).not.toHaveBeenCalled();
    t.edit({ length: 12 });
    t.controller.reconcileWorld();
    expect(t.packets()).toEqual([inspect('incline-3')]);
    t.reply({ fields: { name: { value: 'New' }, length: { value: 12 } }, draft: { name: 'New', length: 12 } });
    t.controller.reconcileWorld();
    expect(t.send).toHaveBeenCalledOnce();
  });
});
