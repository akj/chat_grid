import { URL as NodeURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { builderFieldSchema } from '../state/builderCatalog';
const sharedPinPolicy = JSON.parse(readFileSync(new NodeURL('../../../server/app/door_policy.json', import.meta.url), 'utf8'));
const sharedDoorFields = builderFieldSchema.array().parse(JSON.parse(readFileSync(new NodeURL('../../../server/app/builder_fields/door.json', import.meta.url), 'utf8')));
sharedDoorFields.find(row => row.id === 'pin')!.pinPolicy = sharedPinPolicy;
import { describe, expect, it, vi } from 'vitest';
import { applyTextInput, mapTextInputKey } from './textInput';
import { createDoorSettingsController } from './doorSettingsController';
import type { BuilderAuthoring, IncomingMessage } from '../network/protocol';
import type { ProjectedBuilderField } from './builderFieldSession';
import type { GameMode, WallDoor, WallStructure } from '../state/gameState';

function setup(keypad = true, fields = sharedDoorFields) {
  const door: WallDoor = {
    id: 'd',
    title: 'Studio',
    offset: 0,
    revision: 4,
    hasPin: keypad,
    isLocked: false,
    isOpen: false,
    unlockMode: keypad ? 'keypad' : 'none',
    keypadSides: 'both',
    pinRequiredFor: 'unlock',
    unlockTimeoutSeconds: 0,
  };
  const wall = { id: 'w', orientation: 'horizontal', doors: [door] } as WallStructure;
  let mode: GameMode = 'normal';
  const send = vi.fn<(packet: BuilderAuthoring) => void>();
  const choose = vi.fn();
  const confirm = vi.fn();
  const doorSend = vi.fn();
  const status = vi.fn();
  const keypadSound = vi.fn().mockResolvedValue(undefined);
  const back = vi.fn();
  const textState = { nicknameInput: '', cursorPos: 0 };
  const edit = vi.fn((code: string, value: string, maxLength: number) => {
    const result = applyTextInput(
      mapTextInputKey(code, value),
      textState.nicknameInput,
      textState.cursorPos,
      maxLength,
    );
    textState.nicknameInput = result.newString;
    textState.cursorPos = result.newCursorPos;
  });
  const controller = createDoorSettingsController({ sendBuilder: (packet) => {
    if (packet.action === 'inspect') respond(packet);
    else send(packet);
  }, getFields: () => fields,
    textState,
    setReplaceTextOnNextType: vi.fn(),
    applyTextInputEdit: edit,
    send: doorSend,
    choose,
    confirm,
    status,
    cue: vi.fn(),
    blip: vi.fn(),
    keypadSound,
    getWall: () => wall,
    setMode: (next) => {
      mode = next;
    },
  });
  let revision = 0;
  function respond(packet: BuilderAuthoring, ok = true, pinSetupRequired = false) {
    const projected: ProjectedBuilderField[] = fields.filter((field) => field.context !== 'list' && field.context !== 'draft'
      && (door.hasPin || field.id !== 'clearPin')
      && (door.unlockMode === 'keypad' || !['keypadSides', 'pinRequiredFor', 'unlockTimeoutSeconds'].includes(field.id)))
      .map((field) => ({ ...field, value: (door as unknown as Record<string, string | number | boolean>)[field.id],
        ...(field.id === 'pin' ? { value: undefined, displayValue: door.hasPin ? 'Set' : 'Unset' } : {}),
        ...(field.id === 'keypadSides' ? { options: [{ id: 'both', label: 'Both' }, { id: 'negative', label: 'South' }, { id: 'positive', label: 'North' }] } : {}) }));
    const reply: Extract<IncomingMessage, { type: 'builder_authoring_result' }> = {
      type: 'builder_authoring_result', requestId: packet.requestId, action: packet.action, kind: 'door',
      ok, message: ok ? '' : 'The door changed. Try again.', pinSetupRequired, targetId: 'd', parentId: 'w',
      entity: { ...door }, fields: projected, revision: String(++revision),
    };
    controller.handleAuthoringResult(reply);
  }
  controller.open(wall, door, back);
  const key = (code: string, value = code) => controller.handleInput(mode, code, value);
  const reply = (ok = true, pinSetupRequired = false) => respond(send.mock.lastCall![0], ok, pinSetupRequired);
  return { door, wall, edit, controller, send, choose, confirm, doorSend, status, keypadSound, back, key, reply, mode: () => mode };
}

describe('native door settings', () => {
  it('uses the projected delete row and confirmation from the grid', () => {
    const fields = structuredClone(sharedDoorFields);
    fields.find((field) => field.id === 'delete')!.confirmation = 'Remove the Studio entrance?';
    const test = setup(true, fields);
    for (let index = 0; index < 7; index++) test.key('ArrowDown');
    test.key('Enter');
    expect(test.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: 'Remove the Studio entrance?' }));
    expect(test.doorSend).not.toHaveBeenCalled();
    test.confirm.mock.lastCall![0].onConfirm();
    expect(test.doorSend).toHaveBeenCalledWith({ type: 'door_action', action: 'remove', requestId: expect.any(String), structureId: 'w', doorId: 'd', revision: 4 });
    expect(test.back).not.toHaveBeenCalled();
    test.controller.result({ type: 'door_action_result', action: 'remove', ok: true, message: 'Door removed.', structureId: 'w', doorId: 'd', requestId: test.doorSend.mock.lastCall![0].requestId });
    expect(test.back).toHaveBeenCalledOnce();
  });
  it('takes labels, limits and arrow steps from the server catalog', () => {
    const fields = structuredClone(sharedDoorFields);
    fields.find((field) => field.id === 'title')!.label = 'Door label';
    fields.find((field) => field.id === 'unlockTimeoutSeconds')!.range = { min: 0, max: 20, step: 2 };
    const test = setup(true, fields);
    expect(test.status).toHaveBeenLastCalledWith('Door settings. Door label, Studio');
    for (let i = 0; i < 6; i++) test.key('ArrowDown');
    test.key('ArrowRight');
    expect(test.send).toHaveBeenLastCalledWith(expect.objectContaining({ field: 'unlockTimeoutSeconds', operation: 'next' }));
  });

  it('reads help for the selected keypad property without editing it', () => {
    const test = setup();
    for (let i = 0; i < 4; i++) test.key('ArrowDown');
    test.key('Space', ' ');
    expect(test.status).toHaveBeenLastCalledWith(expect.stringContaining('Options: Both, South, North.'));
    test.key('ArrowDown');
    test.key('ArrowDown');
    test.key('Space', ' ');
    expect(test.status).toHaveBeenLastCalledWith(expect.stringContaining('Range: 0 to 300 step 1.'));
    expect(test.mode()).toBe('doorSettings');
    expect(test.send).not.toHaveBeenCalled();
  });

  it('edits the name on Enter and waits for the authoritative revision before another update', () => {
    const test = setup();
    test.key('Enter');
    test.controller.setText('Music room', 10);
    test.key('Enter');
    expect(test.send).toHaveBeenLastCalledWith(expect.objectContaining({ field: 'title', value: 'Music room', expectedRevision: '1' }));
    test.key('ArrowDown');
    test.key('ArrowRight');
    expect(test.send).toHaveBeenCalledTimes(1);
    Object.assign(test.door, { title: 'Music room', revision: 5 });
    test.reply();
    test.key('ArrowDown');
    test.key('ArrowRight');
    expect(test.send).toHaveBeenLastCalledWith(expect.objectContaining({ field: 'unlockMode', operation: 'next', expectedRevision: '2' }));
  });

  it('opens shared selectors and names keypad sides for the wall orientation', () => {
    const test = setup();
    test.key('ArrowDown');
    test.key('ArrowDown');
    test.key('ArrowDown');
    test.key('ArrowDown');
    test.key('Enter');
    const request = test.choose.mock.lastCall![0];
    expect(request.options).toEqual([
      { id: 'both', label: 'Both' },
      { id: 'negative', label: 'South' },
      { id: 'positive', label: 'North' },
    ]);
    request.onSelect('positive');
    expect(test.send).toHaveBeenLastCalledWith(expect.objectContaining({ field: 'keypadSides', value: 'positive' }));
    test.door.keypadSides = 'positive';
    test.status.mockClear();
    test.reply();
    expect(test.status.mock.calls).toEqual([['North']]);
  });

  it('announces just the confirmed property value when adjusting with arrows', () => {
    const test = setup();
    for (let i = 0; i < 6; i++) test.key('ArrowDown');
    test.status.mockClear();
    test.key('ArrowRight');
    test.key('ArrowRight');
    expect(test.status).not.toHaveBeenCalled();
    test.door.unlockTimeoutSeconds = 1;
    test.reply();
    expect(test.status.mock.calls).toEqual([['1']]);
    test.key('ArrowRight');
    test.reply(false);
    expect(test.status).toHaveBeenLastCalledWith('The door changed. Try again.');
  });

  it('delegates public editing shortcuts to the shared text editor', () => {
    const test = setup();
    test.key('Enter');
    test.controller.handleInput('doorSettingsEdit', 'ArrowLeft', 'ArrowLeft', true);
    expect(test.edit).toHaveBeenCalledWith('ArrowLeft', 'ArrowLeft', 80, true, true);
  });

  it('requests the clamped timeout step and cancels when the server rejects the boundary', () => {
    const test = setup();
    test.door.unlockTimeoutSeconds = 295;
    test.controller.reconcileWorld();
    for (let i = 0; i < 6; i++) test.key('ArrowDown');
    test.key('PageUp');
    expect(test.send).toHaveBeenLastCalledWith(expect.objectContaining({ field: 'unlockTimeoutSeconds', operation: 'pageUp' }));
    test.door.unlockTimeoutSeconds = 300;
    test.door.revision++;
    test.reply();
    test.key('PageUp');
    expect(test.send).toHaveBeenCalledTimes(2);
    expect(test.send).toHaveBeenLastCalledWith(expect.objectContaining({
      field: 'unlockTimeoutSeconds', operation: 'pageUp', expectedRevision: '3',
    }));
    test.reply(false);
    expect(test.status).toHaveBeenLastCalledWith('The door changed. Try again.');
  });

  it('uses the builder field policy for PIN length and private input hints', () => {
    const fields = sharedDoorFields.map(field => field.id === 'pin'
      ? { ...field, pinPolicy: { ...sharedPinPolicy, minLength: 6, maxLength: 6, setupPrompt: 'Enter the grid code.', invalidMessage: 'Six digits required.' } }
      : field);
    const test = setup(false, fields);
    test.key('ArrowDown');
    test.key('ArrowDown');
    test.key('Enter');
    expect(test.controller.getTextEntry()).toMatchObject({ maxLength: 6, label: 'Enter the grid code.' });
    test.controller.setText('1234', 4);
    test.key('Enter');
    expect(test.status).toHaveBeenLastCalledWith('Six digits required.');
    expect(test.send).not.toHaveBeenCalled();
    test.controller.setText('123456', 6);
    test.key('Enter');
    test.controller.setText('123456', 6);
    test.key('Enter');
    expect(test.send).toHaveBeenLastCalledWith(expect.objectContaining({ field: 'pin', pin: '123456' }));
  });

  it('asks the server before collecting a PIN and submits only the confirmed PIN once', async () => {
    const test = setup(false);
    test.key('ArrowDown');
    test.key('ArrowRight');
    expect(test.send).toHaveBeenLastCalledWith(expect.objectContaining({
      field: 'unlockMode', operation: 'next', expectedRevision: '1',
    }));
    test.reply(true, true);
    expect(test.mode()).toBe('doorSettingsEdit');
    test.status.mockClear();
    for (const digit of '0042') test.key('Digit' + digit, digit);
    expect(test.status).not.toHaveBeenCalled();
    expect(test.controller.getTextEntry()).toMatchObject({
      secret: true,
      inputMode: 'numeric',
      maxLength: sharedPinPolicy.maxLength,
    });
    test.key('Enter');
    expect(test.controller.getTextEntry()).toMatchObject({ value: '', label: sharedPinPolicy.confirmationPrompt });
    test.controller.setText('0042', 4);
    test.key('Enter');
    expect(test.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ field: 'pin', pin: '0042' }),
    );
    expect(test.send).toHaveBeenCalledTimes(2);
    expect(test.send.mock.calls[1][0]).not.toHaveProperty('unlockMode');
    expect(test.controller.getTextEntry()).toBeNull();
    test.door.hasPin = true;
    test.door.unlockMode = 'keypad';
    test.reply();
    await vi.waitFor(() => expect(test.keypadSound.mock.calls.flat()).toEqual(Array(8).fill('keypad')));
  });

  it('also asks the server before collecting a PIN from an Enter option choice', () => {
    const test = setup(false);
    test.key('ArrowDown');
    test.key('Enter');
    const request = test.choose.mock.lastCall![0];
    request.onSelect('keypad');
    expect(test.send).toHaveBeenLastCalledWith(expect.objectContaining({
      field: 'unlockMode', value: 'keypad', expectedRevision: '1',
    }));
    expect(test.mode()).toBe('doorSettings');
    test.reply(true, true);
    expect(test.mode()).toBe('doorSettingsEdit');
    expect(test.controller.getTextEntry()).toMatchObject({ label: sharedPinPolicy.setupPrompt, secret: true });
  });

  it('discards mismatched and cancelled PIN edits without sending them', () => {
    const test = setup(false);
    test.key('ArrowDown');
    test.key('ArrowRight');
    test.reply(true, true);
    test.controller.setText('1234', 4);
    test.key('Enter');
    test.controller.setText('1235', 4);
    test.key('Enter');
    expect(test.controller.getTextEntry()).toMatchObject({ value: '', label: sharedPinPolicy.setupPrompt });
    test.key('Escape');
    expect(test.controller.getTextEntry()).toBeNull();
    expect(test.send).toHaveBeenCalledTimes(1);
    expect(test.send.mock.calls[0][0]).toMatchObject({ field: 'unlockMode', operation: 'next' });
    expect(test.send.mock.calls.some(([packet]) => packet.field === 'pin')).toBe(false);
    test.key('Escape');
    expect(test.back).toHaveBeenCalledOnce();
  });

  it('uses stepped timeout adjustment and validates numeric text without altering the door locally', () => {
    const test = setup();
    for (let i = 0; i < 6; i++) test.key('ArrowDown');
    test.key('PageUp');
    expect(test.send).toHaveBeenLastCalledWith(expect.objectContaining({ field: 'unlockTimeoutSeconds', operation: 'pageUp' }));
    expect(test.door.unlockTimeoutSeconds).toBe(0);
    test.reply(false);
    test.key('Enter');
    test.controller.setText('301', 3);
    test.key('Enter');
    expect(test.send).toHaveBeenCalledTimes(1);
    test.key('ArrowDown');
    expect(test.controller.getTextEntry()?.value).toBe('300');
    test.key('Enter');
    expect(test.send).toHaveBeenLastCalledWith(expect.objectContaining({ field: 'unlockTimeoutSeconds', value: 300 }));
  });
});
