import { expect, it, vi } from 'vitest';
import { createInitialState, type Incline } from '../state/gameState';
import { createOnMessageHandler } from './messageHandlers';
import { incomingMessageSchema } from './protocol';
import fixture from '../input/inclineAuthoring.fixture.json';

it('keeps inclines current, speaks climb refusals and routes authoring replies with the read-only row intact', async () => {
  const stairs = { id: 'stairs', ...fixture.draft } as Incline;
  const state = createInitialState();
  state.inclines.set('stale', { ...stairs, id: 'stale' });
  const element = { classList: { add: vi.fn(), remove: vi.fn() }, focus: vi.fn() };
  const handleInclineAuthoringResult = vi.fn();
  const handleInclineActionResult = vi.fn();
  const updateStatus = vi.fn();
  const setMovementPolicy = vi.fn();
  const provided = { state, updateStatus, setMovementPolicy, handleInclineAuthoringResult, handleInclineActionResult, getWorldGridSize: () => 41,
    peerManager: { setListenerPosition: vi.fn() },
    dom: { connectButton: element, disconnectButton: element, focusGridButton: element, canvas: element, instructions: element } };
  const handle = createOnMessageHandler(new Proxy(provided, {
    get: (target, key, receiver) => Reflect.has(target, key) ? Reflect.get(target, key, receiver) : vi.fn(),
  }) as unknown as Parameters<typeof createOnMessageHandler>[0]);
  const receive = (packet: object) => handle(incomingMessageSchema.parse(packet));

  await receive({ type: 'welcome', id: 'self', users: [], inclines: [stairs],
    worldConfig: { gridSize: 41, floors: [], movementPolicy: { walkMs: 200, climbUpMs: 700, climbDownMs: 300 } },
    player: { id: 'self', nickname: 'Builder', x: 0, y: 0, z: 0, facingDeg: 0, acousticZoneId: 'floor:0' } });
  expect(setMovementPolicy).toHaveBeenLastCalledWith({ walkMs: 200, climbUpMs: 700, climbDownMs: 300 });
  await receive({ type: 'movement_policy', walkMs: 1000, climbUpMs: 100, climbDownMs: 800 });
  expect(setMovementPolicy).toHaveBeenLastCalledWith(expect.objectContaining({ walkMs: 1000, climbUpMs: 100, climbDownMs: 800 }));
  expect([...state.inclines.values()]).toEqual([stairs]);
  await receive({ type: 'incline_upsert', incline: { ...stairs, name: 'East stairs' } });
  expect(state.inclines.get('stairs')!.name).toBe('East stairs');
  await receive({ type: 'incline_remove', inclineId: 'stairs' });
  expect(state.inclines.size).toBe(0);
  state.inclines.set('gone', { ...stairs, id: 'gone' });
  await receive({ type: 'world_restored', items: [], structures: [], ambiances: [], regions: [], inclines: [stairs] });
  expect([...state.inclines.values()]).toEqual([stairs]);
  await receive({ type: 'climb_refused', message: 'No incline goes up from here.' });
  expect(updateStatus).toHaveBeenLastCalledWith('No incline goes up from here.');

  await receive({ type: 'incline_authoring_result', action: 'inspect', requestId: 'incline-1', ok: true, message: '',
    inclineId: 'stairs', revision: 'r1', ...fixture });
  expect(handleInclineAuthoringResult.mock.lastCall![0]).toMatchObject({ inclineId: 'stairs', draft: fixture.draft,
    fields: expect.arrayContaining([expect.objectContaining({ id: 'upperEndpoint', valueType: 'readonly', displayValue: '10, 0, 5' })]) });
  await receive({ type: 'incline_action_result', ok: false, action: 'delete', message: 'Alex is on Stairs.', inclineId: 'stairs', requestId: 'incline-2' });
  expect(handleInclineActionResult.mock.lastCall![0]).toMatchObject({ ok: false, message: 'Alex is on Stairs.', inclineId: 'stairs' });
});
