import type { BuilderField } from '../state/builderCatalog';
import type { BuilderAuthoring, DoorAction, IncomingMessage } from '../network/protocol';
import type { GameMode, WallDoor, WallStructure } from '../state/gameState';
import type { OptionSelectorRequest } from './optionSelector';
import type { ConfirmationRequest } from './confirmationController';
import type { MobileTextEntry } from './mobileController';
import { createBuilderFieldSession, type ProjectedBuilderField } from './builderFieldSession';
import { handleMenuRowKey } from './listController';
import { applyTextInput, mapTextInputKey } from './textInput';
import { adjustPropertyValue, applyNumericPropertyKey, formatPropertyRow, describePropertyHelp } from './propertyControls';
import { acceptsPinInput } from '../state/pinPolicy';

type Property = 'title' | 'unlockMode' | 'clearPin' | 'pin' | 'keypadSides' | 'pinRequiredFor' | 'unlockTimeoutSeconds';
type Deps = {
  getFields: () => BuilderField[];
  send: (packet: DoorAction) => void;
  sendBuilder: (packet: BuilderAuthoring) => void;
  choose: (request: OptionSelectorRequest) => void;
  confirm: (request: ConfirmationRequest) => void;
  status: (message: string) => void;
  setMode: (mode: GameMode) => void;
  getWall: (id: string) => WallStructure | undefined;
  cue: (success: boolean) => void;
  blip: () => void;
  keypadSound: (name: 'keypad' | 'keypad_good' | 'keypad_bad') => Promise<void>;
  textState: { nicknameInput: string; cursorPos: number };
  applyTextInputEdit: (
    code: string,
    key: string,
    maxLength: number,
    ctrlKey?: boolean,
    allowReplaceOnNextType?: boolean,
  ) => void;
  setReplaceTextOnNextType: (value: boolean) => void;
};

/** Native World Builder property controls, with private confirmed PIN input. */
export function createDoorSettingsController(deps: Deps) {
  let selection: { wallId: string; doorId: string; back: () => void } | null = null;
  let index = 0;
  let editing: Property | 'confirmPin' | null = null;
  let text = '';
  let cursor = 0;
  let replace = false;
  let newPin = '';
  let enableKeypad = false;
  let digitSounds = Promise.resolve();

  function beep(count = 1) {
    for (let i = 0; i < count; i++)
      digitSounds = digitSounds.then(() => deps.keypadSound('keypad')).catch(() => undefined);
  }

  const fields = createBuilderFieldSession({ send: deps.sendBuilder, status: deps.status, cue: deps.cue });

  function door(): WallDoor | undefined {
    if (!selection || !deps.getWall(selection.wallId)?.doors?.some((entry) => entry.id === selection?.doorId)) return undefined;
    return fields.entity() as WallDoor | undefined;
  }

  function options(property: Property): { id: string; label: string }[] {
    return fields.field(property)?.options ?? [];
  }

  function propertyMetadata(property: Property): ProjectedBuilderField { return fields.field(property) ?? { id: property, label: property, tooltip: '' }; }

  function textLength(property: 'title' | 'unlockTimeoutSeconds') {
    const field = propertyMetadata(property);
    return field.maxLength ?? String(field.range?.max ?? '').length;
  }

  function entries() {
    return fields.fields().filter((field) => field.id !== 'delete').map((field) => ({
      id: field.id as Property, name: field.label, value: fields.display(field),
      label: field.value === undefined ? field.label : formatPropertyRow(field.label, fields.display(field), ', '),
    }));
  }

  function clearInput() {
    text = newPin = '';
    cursor = 0;
    editing = null;
    enableKeypad = false;
  }

  function menu() {
    clearInput();
    const rows = entries();
    if (!rows.length) {
      const back = selection?.back;
      close();
      back?.();
      deps.status('This door is no longer available.');
      return;
    }
    index = Math.min(index, rows.length - 1);
    deps.setMode('doorSettings');
    deps.status(`Door settings. ${rows[index].label}`);
  }

  function close() {
    clearInput();
    selection = null;
    fields.reset();
  }

  function send(update: Partial<DoorAction>) {
    if (!door() || !selection) { menu(); return; }
    for (const [key, value] of Object.entries(update)) {
      if (key === 'pin') fields.set('pin', undefined, String(value), !('unlockMode' in update));
      else fields.set(key, value as string | number | boolean);
    }
    clearInput();
    deps.setMode('doorSettings');
  }

  function beginEdit(property: Property | 'confirmPin', value = '') {
    const policy = propertyMetadata('pin').pinPolicy;
    if ((property === 'pin' || property === 'confirmPin') && !policy) {
      deps.status('This grid did not provide PIN controls.');
      return;
    }
    editing = property;
    text = value;
    cursor = text.length;
    replace = true;
    if (property === 'title' || property === 'unlockTimeoutSeconds') {
      deps.textState.nicknameInput = value;
      deps.textState.cursorPos = value.length;
      deps.setReplaceTextOnNextType(true);
    }
    deps.setMode('doorSettingsEdit');
    deps.status(
      property === 'pin'
        ? policy!.setupPrompt
        : property === 'confirmPin'
          ? policy!.confirmationPrompt
          : `Edit ${property === 'title' ? 'name' : 'unlock timeout in seconds, 0 stays unlocked'}: ${text}`,
    );
  }

  function chooseValue(property: Property, value: string) {
    if (property === 'unlockMode' && value === 'keypad' && !door()?.hasPin) {
      enableKeypad = true;
      beginEdit('pin');
      return;
    }
    send({ [property]: value });
  }

  function handleMenu(code: string, key: string) {
    if (!selection) return;
    if (code === 'Escape') {
      const back = selection.back;
      close();
      back();
      return;
    }
    const rows = entries();
    const current = door();
    if (!current || !rows.length) {
      menu();
      return;
    }
    index = Math.min(index, rows.length - 1);
    const property = rows[index].id;
    if (property === 'unlockMode' && !current.hasPin) {
      const row = fields.field(property)!;
      const adjustment = adjustPropertyValue(code, row.value, row);
      if (adjustment && adjustment.value === 'keypad') { chooseValue(property, 'keypad'); return; }
    }
    if (fields.adjust(property, code)) return;
    const control = handleMenuRowKey(code, key, rows, index, {
      label: (row) => row.label,
      tooltip: (row) => describePropertyHelp(row.name, propertyMetadata(row.id), true),
      updateStatus: deps.status,
      blip: deps.blip,
    });
    if (control.type === 'move') index = control.index;
    if (control.type !== 'select') return;
    if (property === 'clearPin') {
      deps.confirm({ prompt: "Clear this door's PIN?", onConfirm: () => { fields.set('clearPin', undefined); deps.setMode('doorSettings'); }, onCancel: menu });
      return;
    }
    if (property === 'title' || property === 'unlockTimeoutSeconds' || property === 'pin') {
      beginEdit(property, property === 'pin' ? '' : String(current[property]));
      return;
    }
    deps.choose({
      title: rows[index].name,
      options: options(property),
      selectedId: String(current[property]),
      propertyHelp: () => describePropertyHelp(rows[index].name, propertyMetadata(property), true),
      onSelect: (id) => chooseValue(property, id),
      onCancel: menu,
    });
  }

  function handleEdit(code: string, key: string, ctrlKey = false) {
    if (!editing) return;
    if (editing === 'title' || editing === 'unlockTimeoutSeconds') {
      text = deps.textState.nicknameInput;
      cursor = deps.textState.cursorPos;
    }
    if (code === 'Escape') {
      menu();
      return;
    }
    if (code === 'Enter') {
      if (editing === 'pin' || editing === 'confirmPin') {
        const policy = propertyMetadata('pin').pinPolicy;
        if (!policy) return;
        if (!acceptsPinInput(text, policy) || text.length !== policy.length) {
          deps.status(policy.invalidMessage);
          return;
        }
        if (editing === 'pin') {
          newPin = text;
          beginEdit('confirmPin');
          return;
        }
        if (newPin !== text) {
          newPin = '';
          beginEdit('pin');
          deps.status(policy.mismatchMessage);
          return;
        }
        send({ pin: text, ...(enableKeypad ? { unlockMode: 'keypad' } : {}) });
        return;
      }
      if (editing === 'title') {
        if (!text.trim()) {
          deps.status('Enter a door name.');
          return;
        }
        send({ title: text.trim() });
      } else {
        const range = propertyMetadata('unlockTimeoutSeconds').range;
        if (range && /^\d+$/.test(text) && Number(text) >= range.min && Number(text) <= range.max)
          send({ unlockTimeoutSeconds: Number(text) });
        else deps.status(range ? `Enter a whole number from ${range.min} to ${range.max}.` : 'Property limits are unavailable.');
      }
      return;
    }
    if (editing === 'unlockTimeoutSeconds' && applyNumericPropertyKey(
      code, deps.textState, propertyMetadata('unlockTimeoutSeconds'),
      {
        setReplaceTextOnNextType: deps.setReplaceTextOnNextType,
        updateStatus: deps.status,
        cue: (success) => success ? deps.blip() : deps.cue(false),
      },
      door()?.unlockTimeoutSeconds,
    )) {
      text = deps.textState.nicknameInput;
      cursor = deps.textState.cursorPos;
      replace = false;
      return;
    } else if (editing === 'title' || editing === 'unlockTimeoutSeconds') {
      deps.applyTextInputEdit(code, key, textLength(editing === 'title' ? 'title' : 'unlockTimeoutSeconds'), ctrlKey, true);
      return;
    } else {
      const secret = editing === 'pin' || editing === 'confirmPin';
      if (key.length === 1 && secret && !/^\d$/.test(key)) return;
      if (replace && key.length === 1) {
        text = '';
        cursor = 0;
      }
      replace = false;
      const result = applyTextInput(mapTextInputKey(code, key), text, cursor, propertyMetadata('pin').pinPolicy?.length ?? 0);
      if (/^\d$/.test(key) && result.newString.length > text.length)
        beep();
      text = result.newString;
      cursor = result.newCursorPos;
    }
    if (editing !== 'pin' && editing !== 'confirmPin') deps.status(text || 'Empty');
  }

  return {
    open(wall: WallStructure, selected: WallDoor, back: () => void) {
      close();
      if (!deps.getFields().length) {
        deps.status('This grid needs an update to provide shared door settings.');
        return;
      }
      selection = { wallId: wall.id, doorId: selected.id, back };
      index = 0;
      fields.open('door', selected.id, wall.id, menu);
    },
    handleInput(mode: GameMode, code: string, key: string, ctrlKey = false) {
      if (mode === 'doorSettings') handleMenu(code, key);
      else handleEdit(code, key, ctrlKey);
    },
    result(_reply: Extract<IncomingMessage, { type: 'door_action_result' }>) { return false; },
    handleAuthoringResult: fields.result,
    reconcileWorld: fields.refresh,
    getTextEntry(): MobileTextEntry | null {
      if (!editing) return null;
      const secret = editing === 'pin' || editing === 'confirmPin';
      const value = secret ? text : deps.textState.nicknameInput;
      return {
        label: secret
          ? editing === 'pin'
            ? propertyMetadata('pin').pinPolicy?.setupPrompt ?? ''
            : propertyMetadata('pin').pinPolicy?.confirmationPrompt ?? ''
          : editing === 'title'
            ? 'Door name'
            : 'Unlock timeout in seconds (0 stays unlocked)',
        value,
        maxLength: secret ? propertyMetadata('pin').pinPolicy?.length ?? 0 : textLength(editing === 'title' ? 'title' : 'unlockTimeoutSeconds'),
        inputMode: secret ? 'numeric' : editing === 'title' ? 'text' : 'decimal',
        secret,
        submitLabel: 'Save',
      };
    },
    setText(value: string, position: number) {
      if (editing === 'pin' || editing === 'confirmPin') {
        const policy = propertyMetadata('pin').pinPolicy;
        if (!policy || !acceptsPinInput(value, policy)) return;
        const added = Math.max(0, value.length - text.length);
        beep(added);
      }
      text = value;
      cursor = position;
      replace = false;
      if (editing === 'title' || editing === 'unlockTimeoutSeconds') {
        deps.textState.nicknameInput = value;
        deps.textState.cursorPos = position;
        deps.setReplaceTextOnNextType(false);
      }
    },
    isSecretEdit: () => editing === 'pin' || editing === 'confirmPin',
    close,
  };
}
