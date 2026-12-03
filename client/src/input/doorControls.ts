import type { BuilderField } from '../state/builderCatalog';
import type { BuilderAuthoring, DoorAction, IncomingMessage } from '../network/protocol';
import type { WallStructure } from '../state/gameState';
import type { OptionSelectorRequest } from './optionSelector';
import type { ConfirmationRequest } from './confirmationController';
import type { NearbyDoor } from '../state/structureGeometry';
import { createDoorSettingsController } from './doorSettingsController';
import type { GameMode } from '../state/gameState';
import type { MobileTextEntry } from './mobileController';
import { acceptsPinInput, type PinPolicy } from '../state/pinPolicy';
import type { DoorActionTarget } from '../state/doorActions';

type Result = Extract<IncomingMessage, { type: 'door_action_result' }>;
type Deps = {
  getFields: () => BuilderField[];
  send: (packet: DoorAction) => void;
  sendBuilder: (packet: BuilderAuthoring) => void;
  setMode: (mode: GameMode) => void;
  getMode: () => GameMode;
  getWall: (id: string) => WallStructure | undefined;
  textState: { nicknameInput: string; cursorPos: number };
  applyTextInputEdit: (code: string, key: string, maxLength: number, ctrlKey?: boolean, allowReplaceOnNextType?: boolean) => void;
  setReplaceTextOnNextType: (value: boolean) => void;
  choose: (request: OptionSelectorRequest) => void;
  confirm: (request: ConfirmationRequest) => void;
  status: (text: string) => void;
  normal: () => void;
  focusGrid: () => void;
  cue: (success: boolean) => void;
  blip: () => void;
  keypadSound: (name: 'keypad' | 'keypad_good' | 'keypad_bad') => Promise<void>;
};

/** Wall builder menus and the private, exclusive door keypad. */
export function createDoorControls(deps: Deps) {
  const settings = createDoorSettingsController(deps);
  let keypad: { structureId: string; doorId: string; keypadSessionId: string } | null = null;
  let pending: { structureId: string; doorId: string; requestId: string } | null = null;
  let requestSequence = 0;
  let placementRequest: { id: string; mode: GameMode; wallId: string; back: () => void } | null = null;

  function sendInteraction(packet: Omit<DoorAction, 'type' | 'requestId'>) {
    const requestId = `door-${++requestSequence}`;
    deps.send({ type: 'door_action', ...packet, requestId });
    return requestId;
  }
  let keypadPolicy: PinPolicy | null = null;
  let audioSession = 0;
  let digitSounds = Promise.resolve();
  let submitted = false;
  let digits = '';
  let keypadAction = 'unlock';

  function close(keepResultAudio = false) {
    placementRequest = null;
    settings.close();
    if (!keepResultAudio) audioSession++;
    digitSounds = Promise.resolve();
    submitted = false;
    digits = '';
    keypadPolicy = null;
    const hadKeypad = keypad !== null;
    keypad = null;
    pending = null;
    if (hadKeypad) {
      deps.normal();
      deps.focusGrid();
    }
  }

  function cancelKeypad() {
    const target = keypad ?? pending;
    if (target) sendInteraction({
      action: 'keypad_cancel', structureId: target.structureId, doorId: target.doorId,
      ...(keypad ? { keypadSessionId: keypad.keypadSessionId } : {}),
    });
    close();
  }

  function setKeypadText(value: string) {
    if (!keypad || !keypadPolicy || submitted || !value.startsWith(digits) || !acceptsPinInput(value, keypadPolicy)) return;
    const session = audioSession;
    for (const digit of value.slice(digits.length)) {
      digitSounds = digitSounds.then(async () => {
        if (session === audioSession) await deps.keypadSound('keypad').catch(() => undefined);
      });
      sendInteraction({ action: 'keypad_digit', ...keypad, digit });
    }
    digits = value;
    if (digits.length === keypadPolicy.length) {
      submitted = true;
      digitSounds = digitSounds.then(() => new Promise<void>((resolve) => setTimeout(resolve, 300)));
    }
  }

  function handleKeypadInput(code: string, key: string) {
    if (code === 'Escape') cancelKeypad();
    else if (/^\d$/.test(key)) setKeypadText(digits + key);
  }

  function inspectPlacement(wallId: string, back: () => void) {
    const id = `door-placement-${++requestSequence}`;
    placementRequest = { id, wallId, mode: deps.getMode(), back };
    deps.sendBuilder({ type: 'builder_authoring', requestId: id, kind: 'wall', targetId: wallId, action: 'inspect' });
  }

  function handleAuthoringResult(reply: Extract<IncomingMessage, { type: 'builder_authoring_result' }>): boolean {
    const pending = placementRequest;
    if (!pending || pending.id !== reply.requestId) return settings.handleAuthoringResult(reply);
    placementRequest = null;
    if (deps.getMode() !== pending.mode || !deps.getWall(pending.wallId)) return true;
    if (!reply.ok) {
      pending.back();
      deps.status(reply.message);
      deps.cue(false);
      return true;
    }
    if (reply.action === 'create') {
      pending.back();
      deps.cue(true);
      return true;
    }
    const options = reply.placement?.options ?? [];
    if (!options.length || !reply.revision) {
      pending.back();
      deps.status('No available edges on this wall.');
      return true;
    }
    deps.choose({
      title: 'Add door', options,
      propertyHelp: () => reply.placement?.tooltip ?? '',
      onCancel: pending.back,
      onSelect(position) {
        pending.back();
        const id = `door-placement-${++requestSequence}`;
        placementRequest = { ...pending, id, mode: deps.getMode() };
        deps.sendBuilder({
          type: 'builder_authoring', requestId: id, kind: 'door', parentId: pending.wallId,
          action: 'create', value: Number(position), expectedRevision: reply.revision ?? undefined,
        });
      },
    });
    return true;
  }

  function edit(wall: WallStructure, back: () => void) {
    const doors = wall.doors ?? [];
    deps.choose({
      title: wall.title + ' doors',
      options: [
        { id: 'add', label: 'Add door', tooltip: 'Choose an available edge on this wall for the door.' },
        ...doors.map((d) => ({ id: d.id, label: d.title + ', edge ' + (d.offset + 1), tooltip: 'Edit or remove this door.' })),
      ],
      onCancel: back,
      onSelect(id) {
        if (id === 'add') {
          inspectPlacement(wall.id, back);
          return;
        }
        const door = doors.find((d) => d.id === id);
        if (!door) {
          back();
          return;
        }
        deps.choose({
          title: door.title,
          options: [
            { id: 'settings', label: 'Door settings', tooltip: 'Edit the door name and lock settings.' },
            { id: 'remove', label: 'Remove door', tooltip: 'Remove this door and restore the wall edge after confirmation.' },
          ],
          onCancel: back,
          onSelect(action) {
            if (action === 'settings') {
              settings.open(wall, door, () => edit(deps.getWall(wall.id) ?? wall, back));
              return;
            }
            deps.confirm({
              prompt: 'Remove ' + door.title + ' and restore the wall edge?',
              onCancel: back,
              onConfirm() {
                back();
                deps.send({
                  type: 'door_action',
                  action: 'remove',
                  structureId: wall.id,
                  doorId: id,
                  revision: door.revision,
                });
              },
            });
          },
        });
      },
    });
  }

  function use(target: NearbyDoor | DoorActionTarget, manualLock: boolean) {
    const structureId = 'structureId' in target ? target.structureId : target.wall.id;
    const doorId = 'doorId' in target ? target.doorId : target.door.id;
    const revision = 'revision' in target ? target.revision : target.door.revision;
    deps.normal();
    const requestId = sendInteraction({
      action: 'interact', structureId, doorId, revision, manualLock,
    });
    pending = { structureId, doorId, requestId };
  }

  function result(reply: Result) {
    if (settings.result(reply)) return;
    const sameDoor = (value: typeof pending | typeof keypad) => value?.structureId === reply.structureId && value?.doorId === reply.doorId;
    const pendingMatch = sameDoor(pending) && pending?.requestId === reply.requestId;
    const keypadMatch = sameDoor(keypad) && keypad?.keypadSessionId === reply.keypadSessionId;
    if (reply.action === 'keypad_digit') {
      if (!keypadMatch || reply.keypadActive) return;
      if (submitted) {
        const session = audioSession;
        void digitSounds.then(() => {
          if (session === audioSession) return deps.keypadSound(reply.ok ? 'keypad_good' : 'keypad_bad');
        }).catch(() => undefined);
        close(true);
      } else {
        close();
        deps.cue(reply.ok);
      }
      return;
    }
    if (reply.action === 'keypad_cancel' && reply.keypadSessionId) {
      if (!keypadMatch) return;
      close();
      deps.status(reply.message);
      deps.cue(reply.ok);
      return;
    }
    if (reply.keypadActive) {
      if (!pendingMatch || !reply.ok || !reply.keypadSessionId || !reply.keypadPolicy) return;
      if (deps.getMode() !== 'normal') {
        sendInteraction({ action: 'keypad_cancel', structureId: reply.structureId, doorId: reply.doorId ?? '', keypadSessionId: reply.keypadSessionId });
        close();
        return;
      }
      close();
      keypad = { structureId: reply.structureId, doorId: reply.doorId ?? '', keypadSessionId: reply.keypadSessionId };
      keypadPolicy = reply.keypadPolicy;
      keypadAction = reply.keypadAction ?? 'unlock';
      deps.status(reply.message);
      deps.setMode('doorKeypad');
      deps.focusGrid();
      return;
    }
    if (reply.requestId && !pendingMatch) return;
    if (!(reply.action === 'update' && reply.ok)) deps.status(reply.message);
    if (pendingMatch) {
      close();
      deps.cue(reply.ok);
    }
  }
  return {
    edit, use, result, close, handleKeypadInput, setKeypadText,
    closeBuilderSettings: () => {
      placementRequest = null;
      settings.close();
    },
    getKeypadTextEntry: (): MobileTextEntry | null => keypad && keypadPolicy ? {
      label: keypadPolicy.label + ' to ' + keypadAction,
      value: digits,
      maxLength: keypadPolicy.length,
      inputMode: 'numeric',
      secret: true,
      submitLabel: 'Enter',
    } : null,
    handleSettingsInput: settings.handleInput,
    handleAuthoringResult,
    reconcileWorld: settings.reconcileWorld,
    getSettingsTextEntry: settings.getTextEntry,
    setSettingsText: settings.setText,
    isSecretSettingsEdit: settings.isSecretEdit,
  };
}
