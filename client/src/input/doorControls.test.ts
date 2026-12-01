import { URL as NodeURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { builderFieldSchema } from '../state/builderCatalog';
const sharedPinPolicy = JSON.parse(readFileSync(new NodeURL('../../../server/app/door_policy.json', import.meta.url), 'utf8'));
const sharedDoorFields = builderFieldSchema.array().parse(JSON.parse(readFileSync(new NodeURL('../../../server/app/builder_fields/door.json', import.meta.url), 'utf8')));
sharedDoorFields.find(row => row.id === 'pin')!.pinPolicy = sharedPinPolicy;
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDoorControls } from './doorControls';
import {
  adjacentDoors,
  adjacentWallDescriptions,
  landingDoorLabels,
  wallAcousticMixBetween,
} from '../state/structureGeometry';
import type { WallStructure } from '../state/gameState';
import type { OptionSelectorRequest } from './optionSelector';

const wall: WallStructure = {
  id: 'w',
  title: 'Wall',
  floorZ: 0,
  orientation: 'horizontal',
  startX: 0,
  startY: 2,
  length: 3,
  movementBlocked: true,
  soundTransmission: 0,
  occlusionLowpassHz: 500,
  height: 40,
  preset: 'brick',
  contactSound: '',
  doors: [
    {
      id: 'd',
      title: 'Studio',
      offset: 1,
      revision: 4,
      hasPin: true,
      isLocked: true,
      isOpen: false,
      unlockMode: 'keypad',
      keypadSides: 'negative',
      pinRequiredFor: 'unlock',
      unlockTimeoutSeconds: 0,
    },
  ],
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('door controls', () => {
  it('uses grid placement choices and binds creation to the inspected wall revision', () => {
    const choose = vi.fn<(request: OptionSelectorRequest) => void>();
    const sendBuilder = vi.fn();
    const controls = createDoorControls({
      sendBuilder, getFields: () => sharedDoorFields, send: vi.fn(), blip: vi.fn(),
      textState: { nicknameInput: '', cursorPos: 0 }, applyTextInputEdit: vi.fn(),
      setReplaceTextOnNextType: vi.fn(), setMode: vi.fn(), getMode: () => 'normal',
      getWall: () => wall, choose, confirm: vi.fn(), status: vi.fn(), normal: vi.fn(),
      focusGrid: vi.fn(), cue: vi.fn(), keypadSound: vi.fn().mockResolvedValue(undefined),
    });
    controls.edit(wall, vi.fn());
    choose.mock.lastCall![0].onSelect('add');
    expect(sendBuilder.mock.lastCall![0]).toMatchObject({ kind: 'wall', action: 'inspect', targetId: wall.id });
    controls.handleAuthoringResult({
      type: 'builder_authoring_result', requestId: sendBuilder.mock.lastCall![0].requestId,
      kind: 'wall', action: 'inspect', ok: true, message: '', revision: 'wall-v7',
      placement: { id: 'position', label: 'Position', tooltip: 'Grid placement help',
        value: 21, displayValue: '21, 2, 0', options: [{ id: '21', label: 'Grid selected edge' }] },
    });
    const placement = choose.mock.lastCall![0];
    expect(placement.options).toEqual([{ id: '21', label: 'Grid selected edge' }]);
    expect(placement.propertyHelp!()).toBe('Grid placement help');
    placement.onSelect('21');
    expect(sendBuilder.mock.lastCall![0]).toMatchObject({
      kind: 'door', action: 'create', parentId: wall.id, value: 21, expectedRevision: 'wall-v7',
    });
  });

  it('uses the session PIN length and waits for the server expiry notification', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const status = vi.fn();
    const controls = createDoorControls({
      sendBuilder: vi.fn(), getFields: () => sharedDoorFields, send, blip: vi.fn(),
      textState: { nicknameInput: '', cursorPos: 0 }, applyTextInputEdit: vi.fn(),
      setReplaceTextOnNextType: vi.fn(), setMode: vi.fn(), getMode: () => 'normal',
      getWall: () => wall, choose: vi.fn(), confirm: vi.fn(), status, normal: vi.fn(),
      focusGrid: vi.fn(), cue: vi.fn(), keypadSound: vi.fn().mockResolvedValue(undefined),
    });
    controls.use(adjacentDoors([wall], 1, 1, 0)[0], true);
    const result = {
      type: 'door_action_result', action: 'unlock', ok: true, message: 'Enter grid PIN.',
      structureId: wall.id, doorId: 'd', requestId: send.mock.lastCall![0].requestId,
      keypadSessionId: 'long-pin', keypadActive: true,
      keypadPolicy: { ...sharedPinPolicy, length: 6, label: 'Grid PIN' },
    } as const;
    controls.result(result);
    expect(controls.getKeypadTextEntry()).toMatchObject({ label: 'Grid PIN to unlock', maxLength: 6 });
    controls.setKeypadText('12345');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(controls.getKeypadTextEntry()?.value).toBe('12345');
    expect(send.mock.calls.some(([packet]) => packet.action === 'keypad_cancel')).toBe(false);
    controls.result({ ...result, action: 'keypad_cancel', ok: false, keypadActive: false, message: 'Keypad timed out.' });
    expect(controls.getKeypadTextEntry()).toBeNull();
    expect(status).toHaveBeenLastCalledWith('Keypad timed out.');
  });

  it('suppresses unsolicited saved announcements while preserving errors', () => {
    const status = vi.fn();
    const choose = vi.fn<(request: OptionSelectorRequest) => void>();
    const edited = { ...wall, doors: wall.doors!.map((door) => ({ ...door })) };
    const controls = createDoorControls({ sendBuilder: vi.fn(), getFields: () => sharedDoorFields,
      send: vi.fn(), blip: vi.fn(), textState: { nicknameInput: '', cursorPos: 0 },
      applyTextInputEdit: vi.fn(), setReplaceTextOnNextType: vi.fn(), setMode: vi.fn(),
      getMode: () => 'normal', getWall: () => edited, choose, confirm: vi.fn(), status, normal: vi.fn(),
      focusGrid: vi.fn(),  cue: vi.fn(),
      keypadSound: vi.fn().mockResolvedValue(undefined),
    });
    const reply = {
      type: 'door_action_result', action: 'update', ok: true,
      message: 'Door saved.', structureId: 'w', doorId: 'd', keypadActive: false,
    } as const;
    controls.result(reply);
    expect(status).not.toHaveBeenCalled();
    status.mockClear();
    controls.close();
    controls.result(reply);
    expect(status).not.toHaveBeenCalled();
    controls.result({ ...reply, ok: false, message: 'The door changed. Try again.' });
    expect(status).toHaveBeenLastCalledWith('The door changed. Try again.');
  });

  it('names doors on each reachable edge from the landing square', () => {
    const crossing: WallStructure = { ...wall, orientation: 'vertical', startX: 2, startY: 0,
      doors: [{ ...wall.doors![0], title: 'Door', isOpen: true }] };
    expect(landingDoorLabels([wall, crossing], 1, 1, 0)).toEqual(['Door north (Studio)', 'Door east']);
    expect(landingDoorLabels([wall, crossing], 2, 1, 0)).toEqual(['Door west']);
    expect(landingDoorLabels([wall, crossing], 1, 2, 0)).toEqual(['Door south (Studio)']);
    expect(landingDoorLabels([wall, crossing], 1, 1, 40)).toEqual([]);
  });

  it('uses the approach side and acoustics of the selected edge', () => {
    const [protectedSide] = adjacentDoors([wall], 1, 1, 0);
    expect(protectedSide).toMatchObject({ direction: 'north' });
    expect(adjacentDoors([wall], 1, 2, 0)[0]).toMatchObject({ direction: 'south' });
    expect(adjacentDoors([wall], 1, 2, 40)).toEqual([]);
    expect(adjacentWallDescriptions([wall], 1, 1, 0)).toEqual(['Studio, north, closed, locked']);
    const listener = { x: 1, y: 1, z: 0 };
    const source = { x: 1, y: 2, z: 0 };
    expect(wallAcousticMixBetween([wall], listener, source).gain).toBe(wall.soundTransmission);
    const opened = { ...wall, doors: [{ ...protectedSide.door, isOpen: true }] };
    expect(wallAcousticMixBetween([opened], listener, source).gain).toBe(1);
  });

  it.each([true, false])('plays the server result after four beeps and a pause (accepted: %s)', async (ok) => {
    vi.useFakeTimers();
    const keypadSound = vi.fn().mockResolvedValue(undefined);
    const status = vi.fn();
    const setMode = vi.fn();
    const send = vi.fn();
    const controls = createDoorControls({ sendBuilder: vi.fn(), getFields: () => sharedDoorFields,
      send,
      blip: vi.fn(),
      textState: { nicknameInput: '', cursorPos: 0 },
      applyTextInputEdit: vi.fn(),
      setReplaceTextOnNextType: vi.fn(),
      setMode,
      getMode: () => 'normal', getWall: () => wall,
      choose: vi.fn(),
      confirm: vi.fn(),
      status,
      normal: vi.fn(),
      focusGrid: vi.fn(),

      cue: vi.fn(),
      keypadSound,
    });
    const [target] = adjacentDoors([wall], 1, 1, 0);
    controls.use(target, false);
    expect(send.mock.lastCall?.[0]).toMatchObject({ action: 'interact', manualLock: false });
    const result = {
      type: 'door_action_result',
      action: 'unlock',
      ok: true,
      message: 'Enter PIN.',
      structureId: 'w',
      doorId: 'd',
      keypadAction: 'unlock', requestId: send.mock.lastCall?.[0].requestId, keypadSessionId: 'session-one',
    } as const;
    controls.result({ ...result, keypadActive: true, keypadPolicy: sharedPinPolicy });
    expect(document.querySelector('dialog')).toBeNull();
    expect(setMode).toHaveBeenLastCalledWith('doorKeypad');
    expect(controls.getKeypadTextEntry()).toMatchObject({ secret: true, inputMode: 'numeric' });
    status.mockClear();
    controls.handleKeypadInput('Digit0', '0');
    controls.handleKeypadInput('Digit0', '0');
    controls.result({ ...result, action: 'keypad_digit', message: '2 of 4 digits.', keypadActive: true, keypadPolicy: sharedPinPolicy });
    controls.setKeypadText('0042');
    expect(send.mock.calls.slice(1).map(([packet]) => packet.digit)).toEqual(['0', '0', '4', '2']);
    controls.result({ ...result, ok, action: 'keypad_digit', message: ok ? 'Unlocked.' : 'Incorrect PIN.', keypadActive: false });
    expect(controls.getKeypadTextEntry()).toBeNull();
    expect(status).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(299);
    expect(keypadSound.mock.calls.flat()).toEqual(Array(4).fill('keypad'));
    await vi.advanceTimersByTimeAsync(1);
    expect(keypadSound.mock.lastCall).toEqual([ok ? 'keypad_good' : 'keypad_bad']);
    if (!ok) return;
    controls.use({ ...target, door: { ...target.door, isLocked: false } }, false);
    expect(send.mock.lastCall?.[0]).toMatchObject({ action: 'interact', manualLock: false });
  });
});


function interactionSetup() {
  const send = vi.fn();
  const status = vi.fn();
  let mode: import('../state/gameState').GameMode = 'normal';
  const setMode = vi.fn((value: typeof mode) => { mode = value; });
  const controls = createDoorControls({ sendBuilder: vi.fn(), getFields: () => sharedDoorFields,
    send, status, setMode, getMode: () => mode,
    blip: vi.fn(), textState: { nicknameInput: '', cursorPos: 0 },
    applyTextInputEdit: vi.fn(), setReplaceTextOnNextType: vi.fn(),
    getWall: () => wall, choose: vi.fn(), confirm: vi.fn(), normal: () => { mode = 'normal'; },
    focusGrid: vi.fn(),  cue: vi.fn(), keypadSound: vi.fn().mockResolvedValue(undefined),
  });
  const [target] = adjacentDoors([wall], 1, 1, 0);
  const begin = (requestId: string, keypadSessionId: string) => controls.result({
    type: 'door_action_result', action: 'open', ok: true, message: 'Enter PIN.',
    structureId: 'w', doorId: 'd', requestId, keypadSessionId, keypadActive: true, keypadPolicy: sharedPinPolicy, keypadAction: 'unlock',
  });
  return { controls, target, send, status, setMode, begin };
}

describe('authoritative door intent', () => {
  it.each([true, false])('sends manualLock=%s without resolving door state locally', (manualLock) => {
    const { controls, target, send } = interactionSetup();
    for (const isOpen of [true, false]) for (const isLocked of [true, false]) {
      controls.use({ ...target, door: { ...target.door, isOpen, isLocked } }, manualLock);
      expect(send.mock.lastCall?.[0]).toMatchObject({ action: 'interact', manualLock, revision: 4 });
    }
    controls.close();
  });

  it('ignores old interaction replies and old keypad expiry after another session starts', () => {
    const { controls, target, send, status, begin } = interactionSetup();
    controls.use(target, false);
    const old = send.mock.lastCall![0].requestId;
    controls.use(target, false);
    const current = send.mock.lastCall![0].requestId;
    begin(old, 'old-session');
    expect(controls.getKeypadTextEntry()).toBeNull();
    begin(current, 'current-session');
    status.mockClear();
    controls.result({ type: 'door_action_result', action: 'keypad_cancel', ok: false, message: 'Expired.', structureId: 'w', doorId: 'd', keypadSessionId: 'old-session', keypadActive: false });
    controls.result({ type: 'door_action_result', action: 'keypad_digit', ok: false, message: 'Incorrect PIN.', structureId: 'w', doorId: 'd', keypadSessionId: 'old-session', keypadActive: false });
    expect(controls.getKeypadTextEntry()).not.toBeNull();
    expect(status).not.toHaveBeenCalled();
    controls.handleKeypadInput('Digit0', '0');
    expect(send.mock.lastCall?.[0]).toMatchObject({ action: 'keypad_digit', keypadSessionId: 'current-session', digit: '0' });
    controls.close();
  });

  it('releases a keypad reply when the user has already opened another mode', () => {
    const { controls, target, send, setMode, begin } = interactionSetup();
    controls.use(target, false);
    const requestId = send.mock.lastCall![0].requestId;
    setMode('itemProperties');
    begin(requestId, 'session');
    expect(controls.getKeypadTextEntry()).toBeNull();
    expect(setMode).toHaveBeenLastCalledWith('itemProperties');
    expect(send.mock.lastCall?.[0]).toMatchObject({ action: 'keypad_cancel', keypadSessionId: 'session' });
  });
});
