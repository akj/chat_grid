import type { IncomingMessage, OutgoingMessage } from '../network/protocol';
import type { GameMode } from '../state/gameState';
import type { MobileTextEntry } from './mobileController';
import { handleMenuRowKey } from './listController';
import { describePropertyHelp, formatPropertyRow, validateTextPropertyInput } from './propertyControls';
import { createPendingAnnouncement } from './pendingAnnouncement';

type Result = Extract<IncomingMessage, { type: 'grid_settings_result' }>;
type Field = Result['fields'][number];
type State = { mode: GameMode; nicknameInput: string; cursorPos: number };

/** Present the grid's live settings projection through the shared property controls. */
export function createGridSettingsController(deps: {
  state: State;
  send: (packet: OutgoingMessage) => void;
  status: (message: string) => void;
  blip: () => void;
  cue: (success: boolean) => void;
  back: () => void;
  focusGrid: () => void;
  applyTextInputEdit: (code: string, key: string, maxLength: number, ctrlKey?: boolean, replace?: boolean) => void;
  setReplaceTextOnNextType: (replace: boolean) => void;
}) {
  let available = false;
  let projection: Result | null = null;
  let index = 0;
  let editing: Field | null = null;
  let sequence = 0;
  let pending: { id: string; action: 'inspect' | 'set'; mode: GameMode; field?: string; revision?: number } | null = null;
  const loading = createPendingAnnouncement(deps.status);

  function clearEditing() {
    if (editing) {
      deps.state.nicknameInput = '';
      deps.state.cursorPos = 0;
    }
    editing = null;
  }

  function reset() {
    loading.cancel();
    projection = null;
    pending = null;
    clearEditing();
  }

  function setAvailable(value: boolean) {
    available = value;
    const active = pending !== null || editing !== null || deps.state.mode === 'adminGridSettings' || deps.state.mode === 'adminGridSettingsEdit';
    if (!value) {
      reset();
    }
    if (!value && active) {
      deps.state.mode = 'normal';
      deps.status('Grid settings are no longer available.');
      deps.focusGrid();
    }
  }

  function open() {
    if (!available) return;
    reset();
    index = 0;
    deps.state.mode = 'adminGridSettings';
    const id = `grid-settings-${++sequence}`;
    pending = { id, action: 'inspect', mode: deps.state.mode };
    loading.start('Loading grid settings...', () => pending?.id === id && deps.state.mode === pending.mode);
    deps.send({ type: 'grid_settings', action: 'inspect', requestId: id });
  }

  function value(field: Field): string { return projection?.values[field.id] ?? ''; }

  function result(message: Result) {
    if (!pending || message.requestId !== pending.id || deps.state.mode !== pending.mode) return;
    loading.cancel();
    const action = pending.action;
    const stale = action === 'set' && pending.revision !== message.revision;
    const fieldId = pending.field;
    pending = null;
    projection = message;
    if (!message.fields.length || message.revision === undefined) {
      reset();
      deps.back();
      deps.status(message.message);
      deps.cue(false);
      return;
    }
    if (!message.ok) {
      if (stale) {
        clearEditing();
        deps.state.mode = 'adminGridSettings';
        const field = message.fields.find(row => row.id === fieldId);
        deps.status(`${message.message} ${field ? formatPropertyRow(field.label, value(field), ', ') : ''}`.trim());
        deps.focusGrid();
        deps.cue(false);
        return;
      }
      editing = message.fields.find(field => field.id === editing?.id) ?? editing;
      deps.status(message.message);
      deps.cue(false);
      return;
    }
    index = Math.min(index, message.fields.length - 1);
    const accepted = fieldId ? message.values[fieldId] : '';
    clearEditing();
    deps.state.mode = 'adminGridSettings';
    deps.status(action === 'set' ? accepted || message.message : `${message.message} ${formatPropertyRow(message.fields[index].label, value(message.fields[index]), ', ')}`.trim());
    deps.focusGrid();
    deps.cue(true);
  }

  function handleInput(code: string, key: string, ctrlKey = false) {
    if (code === 'Escape') {
      if (editing) {
        clearEditing();
        deps.state.mode = 'adminGridSettings';
        if (pending) pending.mode = deps.state.mode;
        const field = projection?.fields[index];
        if (field) deps.status(formatPropertyRow(field.label, value(field), ', '));
      } else { reset(); deps.back(); }
      deps.focusGrid();
      return;
    }
    if (pending || !projection) return;
    if (editing) {
      if (code === 'Enter') {
        const checked = validateTextPropertyInput(editing.label, deps.state.nicknameInput, editing);
        if (!checked.ok) { deps.status(checked.message); deps.cue(false); return; }
        const id = `grid-settings-${++sequence}`;
        pending = { id, action: 'set', mode: deps.state.mode, field: editing.id, revision: projection.revision };
        deps.send({ type: 'grid_settings', action: 'set', requestId: id, field: editing.id, value: checked.value, expectedRevision: projection.revision });
      } else {
        deps.applyTextInputEdit(code, key, editing.maxLength ?? 0, ctrlKey, true);
      }
      return;
    }
    const rows = projection.fields;
    const control = handleMenuRowKey(code, key, rows, index, {
      label: field => formatPropertyRow(field.label, value(field), ', '),
      tooltip: field => describePropertyHelp(field.label, field, field.editable !== false),
      updateStatus: deps.status, blip: deps.blip,
    });
    if (control.type === 'move') index = control.index;
    if (control.type !== 'select') return;
    const field = rows[index];
    if (field.editable === false) return;
    editing = field;
    deps.state.nicknameInput = value(field);
    deps.state.cursorPos = deps.state.nicknameInput.length;
    deps.setReplaceTextOnNextType(true);
    deps.state.mode = 'adminGridSettingsEdit';
    deps.status(`Edit ${field.label}. ${deps.state.nicknameInput}`);
    deps.blip();
  }

  return {
    open, reset, result, handleInput, setAvailable,
    getTextEntry: (): MobileTextEntry | null => editing ? {
      label: editing.label, value: deps.state.nicknameInput, maxLength: editing.maxLength ?? 0,
      inputMode: 'text', submitLabel: 'Save',
    } : null,
  };
}
