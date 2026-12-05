import type { BuilderField } from '../state/builderCatalog';
import type { BuilderAuthoring, DoorAction, IncomingMessage } from '../network/protocol';
import { wallStructureSchema } from '../network/protocol';
import type { WallStructure } from '../state/gameState';
import type { OptionSelectorRequest } from './optionSelector';
import type { ConfirmationRequest } from './confirmationController';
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
  closeChoice?: (request: OptionSelectorRequest) => boolean;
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
  let doorListRequest: { id: string; mode: GameMode; wallId: string; back: () => void } | null = null;
  let doorMenu: { request: OptionSelectorRequest; wallId: string; signature: string; back: () => void } | null = null;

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
    doorListRequest = null;
    doorMenu = null;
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
      ...(keypad ? { keypadSessionId: keypad.keypadSessionId } : { interactionRequestId: pending?.requestId }),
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
  }

  function submitKeypad() {
    if (!keypad || !keypadPolicy || submitted) return;
    if (digits.length < keypadPolicy.minLength || digits.length > keypadPolicy.maxLength) {
      deps.status(keypadPolicy.invalidMessage);
      return;
    }
    submitted = true;
    digitSounds = digitSounds.then(() => new Promise<void>((resolve) => setTimeout(resolve, 300)));
    sendInteraction({ action: 'keypad_submit', ...keypad });
  }

  function handleKeypadInput(code: string, key: string) {
    if (code === 'Escape') cancelKeypad();
    else if (key === 'Enter') submitKeypad();
    else if (/^\d$/.test(key)) setKeypadText(digits + key);
  }

  function inspectPlacement(wallId: string, back: () => void) {
    const id = `door-placement-${++requestSequence}`;
    placementRequest = { id, wallId, mode: deps.getMode(), back };
    deps.sendBuilder({ type: 'builder_authoring', requestId: id, kind: 'wall', targetId: wallId, action: 'inspect' });
  }

  function handleAuthoringResult(reply: Extract<IncomingMessage, { type: 'builder_authoring_result' }>): boolean {
    if (doorListRequest?.id === reply.requestId) {
      const current = doorListRequest;
      doorListRequest = null;
      if (deps.getMode() !== current.mode || !deps.getWall(current.wallId)) return true;
      const wall = wallStructureSchema.safeParse(reply.entity);
      if (reply.ok && wall.success) showDoors(wall.data, current.back);
      else {
        current.back();
        deps.status(reply.message);
        deps.cue(false);
      }
      return true;
    }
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
    const id = `door-list-${++requestSequence}`;
    doorListRequest = { id, wallId: wall.id, mode: deps.getMode(), back };
    deps.sendBuilder({ type: 'builder_authoring', requestId: id, kind: 'wall', targetId: wall.id, action: 'inspect' });
  }

  function showDoors(wall: WallStructure, back: () => void) {
    const doors = wall.doors ?? [];
    const options = wall.doorActions ?? [];
    if (!options.length) {
      back();
      deps.status('No available entries.');
      return;
    }
    const request: OptionSelectorRequest = {
      title: wall.title + ' doors',
      options,
      onCancel: () => { doorMenu = null; back(); },
      onSelect(id) {
        doorMenu = null;
        if (id === 'add') {
          inspectPlacement(wall.id, back);
          return;
        }
        const door = doors.find((d) => d.id === id);
        if (!door) {
          back();
          return;
        }
        settings.open(wall, door, () => edit(deps.getWall(wall.id) ?? wall, back));
      },
    };
    doorMenu = { request, wallId: wall.id, signature: JSON.stringify(options), back };
    deps.choose(request);
  }

  function reconcileWorld() {
    settings.reconcileWorld();
    if (!doorMenu) return;
    const active = doorMenu;
    const wall = deps.getWall(active.wallId);
    if (wall && JSON.stringify(wall.doorActions ?? []) === active.signature) return;
    doorMenu = null;
    if (!deps.closeChoice?.(active.request)) return;
    if (wall) showDoors(wall, active.back);
    else active.back();
  }

  function use(target: DoorActionTarget, manualLock: boolean) {
    if (pending || keypad) cancelKeypad();
    const { structureId, doorId, revision } = target;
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
      if (!keypadMatch) return;
      if (!reply.keypadActive) {
        close();
        deps.status(reply.message);
        deps.cue(reply.ok);
      }
      return;
    }
    if (reply.action === 'keypad_submit') {
      if (!keypadMatch) return;
      if (reply.keypadActive) {
        submitted = false;
        deps.status(reply.message);
        return;
      }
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
      doorListRequest = null;
      doorMenu = null;
      settings.close();
    },
    getKeypadTextEntry: (): MobileTextEntry | null => keypad && keypadPolicy ? {
      label: keypadPolicy.label + ' to ' + keypadAction,
      value: digits,
      maxLength: keypadPolicy.maxLength,
      inputMode: 'numeric',
      secret: true,
      submitLabel: 'Enter',
    } : null,
    handleSettingsInput: settings.handleInput,
    handleAuthoringResult,
    reconcileWorld,
    getSettingsTextEntry: settings.getTextEntry,
    setSettingsText: settings.setText,
    isSecretSettingsEdit: settings.isSecretEdit,
  };
}
