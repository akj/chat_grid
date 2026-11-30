import { createAuthoringRequests } from './authoringRequests';
import type { Travelator } from '../state/gameState';
import type { WorldBuilderDeps } from './worldBuilderController';
import { handleMenuRowKey } from './listController';
import { getEditSessionAction } from './editSession';
import { coordinateMetadata, parseCoordinate } from './coordinateControls';
import type { MobileTextEntry } from './mobileController';
import { adjustPropertyValue, announcePropertyValue, applyNumericPropertyKey, describePropertyHelp, formatPropertyRow, formatPropertyValue } from './propertyControls';

const PROPERTIES = [
  { id: 'name', label: 'Name', tooltip: 'Name this travelator.' },
  { id: 'startX', label: 'Start X', tooltip: 'Set the entrance X coordinate.' },
  { id: 'startY', label: 'Start Y', tooltip: 'Set the entrance Y coordinate.' },
  { id: 'endX', label: 'End X', tooltip: 'Set the exit X coordinate.' },
  { id: 'endY', label: 'End Y', tooltip: 'Set the exit Y coordinate.' },
  { id: 'floorZ', label: 'Elevation', tooltip: 'Set the height of this flat travelator.' },
] as const;
type Property = typeof PROPERTIES[number]['id'];
type TravelatorDraft = Omit<Travelator, 'id'>;

/** Edit moving sidewalks through the shared property, text, menu and confirmation controls. */
export function createTravelatorBuilderController(deps: WorldBuilderDeps, back: () => void) {
  let index = 0;
  let selectedId: string | null = null;
  let draft: TravelatorDraft | null = null;
  let editing: Property = 'name';
  const requests = createAuthoringRequests<Property>('travelator');
  let travelators: Travelator[] = [];

  function reset(): void {
    requests.reset();
    draft = null;
    selectedId = null;
    travelators = [];
    index = 0;
    deps.setReplaceTextOnNextType(false);
  }

  function beginRequest(kind: 'add' | 'update' | 'delete', property?: Property, value?: string | number): string {
    return requests.begin(kind, selectedId, property, value);
  }

  function allowed(): boolean {
    if (deps.hasPermission('world.structure.edit')) return true;
    deps.state.mode = 'normal';
    deps.updateStatus('Travelator editing permission required.');
    deps.cancel();
    return false;
  }

  function current(): TravelatorDraft | undefined {
    return draft ?? (selectedId ? deps.state.travelators.get(selectedId) : undefined);
  }

  function metadata(property: Property) {
    const entry = PROPERTIES.find((row) => row.id === property)!;
    return property === 'name' ? { valueType: 'text', tooltip: entry.tooltip, maxLength: 100 }
      : coordinateMetadata(`${entry.tooltip} Enter a signed integer. Endpoints set the travel direction and must form a straight run of at least two squares.`);
  }

  function directionLabel(travelator: TravelatorDraft): string {
    if (travelator.endX !== travelator.startX) return travelator.endX > travelator.startX ? 'East' : 'West';
    return travelator.endY > travelator.startY ? 'North' : 'South';
  }

  function entries() {
    const travelator = current();
    return [
      ...PROPERTIES.map((entry) => ({ ...entry, label: travelator ? formatPropertyRow(entry.label, formatPropertyValue(propertyValue(travelator, entry.id), metadata(entry.id))) : entry.label })),
      { id: 'rotate', label: `Rotate direction${travelator ? `: ${travelator.startY === travelator.endY ? 'Horizontal' : 'Vertical'}` : ''}`, tooltip: 'Turn the run between horizontal and vertical, keeping the entrance and length fixed.' },
      { id: 'reverse', label: `Reverse direction${travelator ? `: ${directionLabel(travelator)}` : ''}`, tooltip: 'Swap the entrance and exit coordinates.' },
      draft ? { id: 'create', label: 'Create travelator', tooltip: 'Validate these coordinates and add the travelator.' }
        : { id: 'delete', label: 'Delete travelator', tooltip: 'Delete this travelator after confirmation. People keep their current positions.' },
    ];
  }

  function propertyValue(travelator: TravelatorDraft, property: Property): string | number {
    return travelator[property];
  }

  function openActions(): void {
    const travelator = current();
    if (!travelator) { openList(); return; }
    deps.state.mode = 'worldBuilderTravelatorActions';
    deps.announceMenuEntry(draft ? 'New travelator' : travelator.name, entries()[index].label);
  }

  function openList(): void {
    if (!allowed()) return;
    reset();
    travelators = [...deps.state.travelators.values()].sort((a, b) => a.floorZ - b.floorZ || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    index = 0;
    deps.state.mode = 'worldBuilderTravelatorList';
    deps.announceMenuEntry('Travelators', listEntries()[0].label);
  }

  function listEntries() {
    return [
      { id: 'add', label: 'Add travelator', tooltip: 'Enter the name, ordered entrance and exit coordinates, and elevation for a new travelator.' },
      ...travelators.map((travelator) => ({ id: travelator.id, label: `${travelator.name}, ${travelator.startX}, ${travelator.startY} to ${travelator.endX}, ${travelator.endY}, elevation ${travelator.floorZ}`, tooltip: 'Press Enter to edit this travelator.' })),
    ];
  }

  function reconcileWorld(): void {
    if (deps.state.mode === 'worldBuilderTravelatorList') {
      const selectedRow = listEntries()[index]?.id;
      travelators = [...deps.state.travelators.values()].sort((a, b) => a.floorZ - b.floorZ || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      const nextIndex = listEntries().findIndex((entry) => entry.id === selectedRow);
      index = nextIndex >= 0 ? nextIndex : Math.min(index, travelators.length);
    } else if ((deps.state.mode === 'worldBuilderTravelatorActions' || deps.state.mode === 'worldBuilderTravelatorEdit')
      && selectedId && !deps.state.travelators.has(selectedId)) {
      openList();
      deps.updateStatus('Travelator no longer exists.');
      deps.cancel();
    }
  }

  function handleList(code: string, key: string): void {
    if (!allowed()) return;
    reconcileWorld();
    const rows = listEntries();
    const control = handleMenuRowKey(code, key, rows, index, { label: (row) => row.label, tooltip: (row) => row.tooltip, updateStatus: deps.updateStatus, blip: deps.blip });
    if (control.type === 'move') index = control.index;
    else if (control.type === 'cancel') { reset(); back(); deps.cancel(); }
    else if (control.type === 'select') {
      if (rows[index].id === 'add') {
        const player = deps.state.player;
        const x = Math.round(player.x);
        const y = Math.round(player.y);
        draft = { name: 'Travelator', startX: x, startY: y, endX: x + 1, endY: y, floorZ: player.z };
        selectedId = null;
      } else selectedId = rows[index].id;
      index = 0;
      openActions();
    }
  }

  function setProperty(property: Property, value: string | number): void {
    if (draft) {
      draft = { ...draft, [property]: value };
      announcePropertyValue(deps.updateStatus, value, metadata(property));
      deps.blip();
      return;
    }
    if (!selectedId || requests.pending) return;
    const requestId = beginRequest('update', property, value);
    deps.send({ type: 'travelator_update', travelatorId: selectedId, requestId, [property]: value });
  }

  function sendQueuedStep(): void {
    while (requests.hasSteps) {
      const { property, code } = requests.nextStep()!;
      const travelator = current();
      if (!travelator) return;
      const adjustment = adjustPropertyValue(code, propertyValue(travelator, property), metadata(property));
      if (!adjustment || adjustment.hitBoundary) {
        if (PROPERTIES[index]?.id === property) deps.cancel();
        continue;
      }
      setProperty(property, adjustment.value as string | number);
      return;
    }
  }

  function handleActions(code: string, key: string): void {
    if (!allowed()) return;
    const travelator = current();
    if (!travelator) { openList(); deps.updateStatus('Travelator no longer exists.'); return; }
    const rows = entries();
    const property = PROPERTIES[index]?.id;
    if (property) {
      const adjustment = adjustPropertyValue(code, propertyValue(travelator, property), metadata(property));
      if (adjustment) {
        if (requests.pending) {
          if (requests.pending.kind === 'update') requests.queueStep(property, code);
        } else if (adjustment.hitBoundary) deps.cancel();
        else setProperty(property, adjustment.value as string | number);
        return;
      }
    }
    const control = handleMenuRowKey(code, key, rows, index, {
      label: (row) => row.label, tooltip: (row) => property && row.id === property ? describePropertyHelp(PROPERTIES[index].label, metadata(property), true) : row.tooltip,
      updateStatus: deps.updateStatus, blip: deps.blip,
    });
    if (control.type === 'move') {
      index = control.index;
    }
    else if (control.type === 'cancel') { openList(); deps.cancel(); }
    else if (control.type === 'select') {
      if (requests.pending) return;
      if (property) {
        editing = property;
        deps.state.nicknameInput = String(travelator[property]);
        deps.state.cursorPos = deps.state.nicknameInput.length;
        deps.setReplaceTextOnNextType(true);
        deps.state.mode = 'worldBuilderTravelatorEdit';
        deps.updateStatus(`Edit ${PROPERTIES[index].label}: ${deps.state.nicknameInput}`);
      } else if (rows[index].id === 'reverse' || rows[index].id === 'rotate') {
        const reversed = rows[index].id === 'reverse'
          ? { startX: travelator.endX, startY: travelator.endY, endX: travelator.startX, endY: travelator.startY }
          : { endX: travelator.startX + travelator.endY - travelator.startY, endY: travelator.startY + travelator.endX - travelator.startX };
        if (draft) { draft = { ...draft, ...reversed }; deps.updateStatus(directionLabel(draft)); deps.blip(); }
        else if (selectedId) deps.send({ type: 'travelator_update', travelatorId: selectedId, requestId: beginRequest('update'), ...reversed });
      } else if (draft) {
        const requestId = beginRequest('add');
        deps.send({ type: 'travelator_add', ...draft, requestId });
      } else if (selectedId) {
        const id = selectedId;
        const confirmationSession = requests.session;
        deps.openConfirmation({ prompt: `Delete ${travelator.name}?`, onConfirm: () => {
          if (confirmationSession !== requests.session || !allowed() || requests.pending) return;
          if (!deps.state.travelators.has(id)) {
            openList();
            deps.updateStatus('Travelator no longer exists.');
            deps.cancel();
            return;
          }
          deps.state.mode = 'worldBuilderTravelatorActions';
          const requestId = beginRequest('delete');
          deps.send({ type: 'travelator_delete', travelatorId: id, requestId });
        }, onCancel: () => { if (confirmationSession === requests.session) openActions(); } });
      }
    }
  }

  function handleEdit(code: string, key: string, ctrlKey = false): void {
    if (!allowed()) return;
    const travelator = current();
    if (!travelator) { openList(); return; }
    if (editing !== 'name' && applyNumericPropertyKey(code, deps.state, metadata(editing), {
      setReplaceTextOnNextType: deps.setReplaceTextOnNextType, updateStatus: deps.updateStatus,
      cue: (success) => success ? deps.blip() : deps.cancel(),
    }, travelator[editing])) return;
    const action = getEditSessionAction(code);
    if (action === 'cancel') {
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = 'worldBuilderTravelatorActions';
      deps.updateStatus(entries()[index].label);
      deps.cancel();
    } else if (action === 'submit') {
      const raw = deps.state.nicknameInput.trim();
      const parsed = editing === 'name' ? (raw.length > 0 && raw.length <= 100 ? { ok: true as const, value: raw } : { ok: false as const, message: 'Name must contain 1 to 100 characters.' })
        : parseCoordinate(PROPERTIES[index].label, raw);
      if (!parsed.ok) { deps.updateStatus(parsed.message); deps.cancel(); return; }
      setProperty(editing, parsed.value);
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = 'worldBuilderTravelatorActions';
    } else deps.applyTextInputEdit(code, key, editing === 'name' ? 100 : 8, ctrlKey, true);
  }

  return {
    openList, handleList, handleActions, handleEdit, reset, reconcileWorld,
    getEditingMaxLength: () => editing === 'name' ? 100 : 8,
    getTextEntry: (): MobileTextEntry => ({
      label: PROPERTIES.find((entry) => entry.id === editing)!.label,
      value: deps.state.nicknameInput,
      maxLength: editing === 'name' ? 100 : 8,
      inputMode: 'text',
      submitLabel: 'Save',
    }),
    handleActionResult(message: { ok: boolean; message: string; travelatorId?: string; requestId?: string }) {
      const operation = requests.takeResult(message.requestId);
      if (!operation) return;
      const inEditor = deps.state.mode === 'worldBuilderTravelatorActions' || deps.state.mode === 'worldBuilderTravelatorEdit';
      if (operation.session !== requests.session || !inEditor) { requests.clearSteps(); return; }
      if (!message.ok) {
        if (operation.kind === 'update') requests.discardProperty(operation.property);
        else requests.clearSteps();
        deps.updateStatus(message.message);
        deps.cancel();
        sendQueuedStep();
        return;
      }
      if (operation?.kind === 'update' && operation.property) {
        if (operation.objectId !== selectedId) { requests.clearSteps(); return; }
        const travelator = operation.objectId ? deps.state.travelators.get(operation.objectId) : undefined;
        const value = travelator?.[operation.property];
        if (value !== undefined && travelator && PROPERTIES[index]?.id === operation.property) {
          announcePropertyValue(deps.updateStatus, value, metadata(operation.property));
        }
        deps.blip();
        sendQueuedStep();
      } else if (operation.kind === 'update') {
        const travelator = current();
        if (travelator) deps.updateStatus(directionLabel(travelator));
        deps.blip();
      } else if (operation?.kind === 'add' && message.travelatorId) {
        selectedId = message.travelatorId;
        draft = null;
        index = 0;
        openActions();
        deps.confirm();
      } else if (operation?.kind === 'delete') { openList(); deps.confirm(); }
    },
  };
}
