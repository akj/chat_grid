import { createAuthoringRequests } from './authoringRequests';
import type { Travelator } from '../state/gameState';
import { TRAVELATOR_SPEED } from '../state/travelators';
import type { WorldBuilderDeps } from './worldBuilderController';
import { handleMenuRowKey } from './listController';
import { getEditSessionAction } from './editSession';
import { coordinateMetadata, parseCoordinate } from './coordinateControls';
import type { MobileTextEntry } from './mobileController';
import { adjustPropertyValue, announcePropertyValue, applyNumericPropertyKey, describePropertyHelp, formatPropertyRow, formatPropertyValue, getPropertyOptions, validateNumericPropertyInput, type PropertyControlMetadata } from './propertyControls';

const PROPERTIES = [
  { id: 'name', label: 'Name', tooltip: 'Name this travelator.' },
  { id: 'setStart', label: 'Set start edge', tooltip: 'Move the entrance along the current travel direction. The other coordinate stays fixed.' },
  { id: 'setEnd', label: 'Set end edge', tooltip: 'Move the exit along the current travel direction. The other coordinate stays fixed.' },
  { id: 'slide', label: 'Slide', tooltip: 'Move the complete travelator perpendicular to its run.' },
  { id: 'direction', label: 'Direction', tooltip: 'Choose the travel direction. Reversing swaps the entrance and exit. Turning keeps the entrance and length.' },
  { id: 'floorZ', label: 'Elevation', tooltip: 'Set the height of this flat travelator. Every occupied square needs a platform at this elevation.' },
  { id: 'secondsPerSquare', label: 'Speed (seconds per square)', tooltip: 'Set the time to move one square. Lower values move faster. Default is 0.1 seconds per square.' },
] as const;
type Property = typeof PROPERTIES[number]['id'];
type TravelatorDraft = Omit<Travelator, 'id'>;
const COORDINATE_RANGE = coordinateMetadata('').range!;
const DIRECTIONS = [
  { id: 'north', label: 'North' }, { id: 'east', label: 'East' },
  { id: 'south', label: 'South' }, { id: 'west', label: 'West' },
];

function horizontal(travelator: TravelatorDraft): boolean {
  return travelator.startY === travelator.endY;
}

function direction(travelator: TravelatorDraft): string {
  if (horizontal(travelator)) return travelator.endX > travelator.startX ? 'east' : 'west';
  return travelator.endY > travelator.startY ? 'north' : 'south';
}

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

  function metadata(property: Property, travelator = current()): PropertyControlMetadata {
    const entry = PROPERTIES.find((row) => row.id === property)!;
    if (property === 'name') return { valueType: 'text', tooltip: entry.tooltip, maxLength: 100 };
    if (property === 'direction') return { valueType: 'list', tooltip: entry.tooltip, options: DIRECTIONS };
    if (property === 'secondsPerSquare') return {
      valueType: 'number', tooltip: entry.tooltip,
      range: { min: TRAVELATOR_SPEED.min, max: TRAVELATOR_SPEED.max, step: TRAVELATOR_SPEED.step, anchor: 0 },
    };
    const result = coordinateMetadata(entry.tooltip);
    if (travelator && (property === 'setStart' || property === 'setEnd')) {
      const start = horizontal(travelator) ? travelator.startX : travelator.startY;
      const end = horizontal(travelator) ? travelator.endX : travelator.endY;
      const increasing = end > start;
      const range = result.range!;
      if (property === 'setStart') {
        if (increasing) range.max = end - 1;
        else range.min = end + 1;
      } else if (increasing) range.min = start + 1;
      else range.max = start - 1;
      result.tooltip += ' Keep at least two squares and the selected direction.';
    }
    return result;
  }

  function propertyLabel(property: Property, travelator = current()): string {
    if (property === 'slide' && travelator) return horizontal(travelator) ? 'Slide vertically' : 'Slide horizontally';
    return PROPERTIES.find((entry) => entry.id === property)!.label;
  }

  function displayValue(travelator: TravelatorDraft, property: Property): string {
    if (property === 'setStart') return `${travelator.startX}, ${travelator.startY}, ${travelator.floorZ}`;
    if (property === 'setEnd') return `${travelator.endX}, ${travelator.endY}, ${travelator.floorZ}`;
    return formatPropertyValue(propertyValue(travelator, property), metadata(property, travelator));
  }

  function announceValue(travelator: TravelatorDraft, property: Property): void {
    if (property === 'setStart' || property === 'setEnd') deps.updateStatus(displayValue(travelator, property));
    else announcePropertyValue(deps.updateStatus, propertyValue(travelator, property), metadata(property, travelator));
  }

  function entries() {
    const travelator = current();
    return [
      ...PROPERTIES.map((entry) => ({ ...entry, label: travelator ? formatPropertyRow(propertyLabel(entry.id, travelator), displayValue(travelator, entry.id)) : entry.label })),
      draft ? { id: 'create', label: 'Create travelator', tooltip: 'Validate these coordinates and add the travelator.' }
        : { id: 'delete', label: 'Delete travelator', tooltip: 'Delete this travelator after confirmation. People keep their current positions.' },
    ];
  }

  function propertyValue(travelator: TravelatorDraft, property: Property): string | number {
    if (property === 'setStart') return horizontal(travelator) ? travelator.startX : travelator.startY;
    if (property === 'setEnd') return horizontal(travelator) ? travelator.endX : travelator.endY;
    if (property === 'slide') return horizontal(travelator) ? travelator.startY : travelator.startX;
    if (property === 'direction') return direction(travelator);
    if (property === 'secondsPerSquare') return travelator.secondsPerSquare ?? TRAVELATOR_SPEED.defaultValue;
    return travelator[property];
  }

  function propertyPatch(travelator: TravelatorDraft, property: Property, value: string | number): Partial<TravelatorDraft> {
    if (property === 'setStart') return horizontal(travelator) ? { startX: Number(value) } : { startY: Number(value) };
    if (property === 'setEnd') return horizontal(travelator) ? { endX: Number(value) } : { endY: Number(value) };
    if (property === 'slide') return horizontal(travelator)
      ? { startY: Number(value), endY: Number(value) } : { startX: Number(value), endX: Number(value) };
    if (property === 'direction') {
      const dx = value === 'east' ? 1 : value === 'west' ? -1 : 0;
      const dy = value === 'north' ? 1 : value === 'south' ? -1 : 0;
      const oldDx = Math.sign(travelator.endX - travelator.startX);
      const oldDy = Math.sign(travelator.endY - travelator.startY);
      if (dx === -oldDx && dy === -oldDy) return {
        startX: travelator.endX, startY: travelator.endY, endX: travelator.startX, endY: travelator.startY,
      };
      const length = Math.abs(travelator.endX - travelator.startX) + Math.abs(travelator.endY - travelator.startY);
      return { endX: travelator.startX + dx * length, endY: travelator.startY + dy * length };
    }
    return { [property]: value };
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
        draft = { name: 'Travelator', startX: x, startY: y, endX: x < COORDINATE_RANGE.max ? x + 1 : x - 1, endY: y, floorZ: player.z, secondsPerSquare: TRAVELATOR_SPEED.defaultValue };
        selectedId = null;
      } else selectedId = rows[index].id;
      index = 0;
      openActions();
    }
  }

  function setProperty(property: Property, value: string | number): boolean {
    const travelator = current();
    if (!travelator) return false;
    const patch = propertyPatch(travelator, property, value);
    const candidate = { ...travelator, ...patch };
    const range = metadata(property, travelator).range;
    if ((typeof value === 'number' && range && (value < range.min || value > range.max))
      || [candidate.startX, candidate.startY, candidate.endX, candidate.endY, candidate.floorZ]
        .some((coordinate) => coordinate < COORDINATE_RANGE.min || coordinate > COORDINATE_RANGE.max)) {
      deps.updateStatus('Keep the travelator within the coordinate range and at least two squares long.');
      deps.cancel();
      return false;
    }
    if (draft) {
      draft = candidate;
      announceValue(draft, property);
      deps.blip();
      return true;
    }
    if (!selectedId || requests.pending) return false;
    const requestId = beginRequest('update', property, value);
    deps.send({ type: 'travelator_update', travelatorId: selectedId, requestId, ...patch });
    return true;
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
      if (setProperty(property, adjustment.value as string | number)) return;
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
      label: (row) => row.label, tooltip: (row) => property && row.id === property ? describePropertyHelp(propertyLabel(property), metadata(property), true) : row.tooltip,
      updateStatus: deps.updateStatus, blip: deps.blip,
    });
    if (control.type === 'move') {
      index = control.index;
    }
    else if (control.type === 'cancel') { openList(); deps.cancel(); }
    else if (control.type === 'select') {
      if (requests.pending) return;
      if (property) {
        if (property === 'direction') {
          const session = requests.session;
          const objectId = selectedId;
          deps.openOptionSelector({
            title: 'Direction',
            options: getPropertyOptions(metadata(property)),
            selectedId: direction(travelator),
            propertyHelp: () => describePropertyHelp('Direction', metadata('direction'), true),
            onSelect: (value) => {
              if (session !== requests.session || objectId !== selectedId || !allowed()) return;
              deps.state.mode = 'worldBuilderTravelatorActions';
              setProperty('direction', value);
            },
            onCancel: () => {
              if (session !== requests.session || objectId !== selectedId) return;
              deps.state.mode = 'worldBuilderTravelatorActions';
              deps.updateStatus(entries()[index].label);
            },
          });
          return;
        }
        editing = property;
        deps.state.nicknameInput = String(propertyValue(travelator, property));
        deps.state.cursorPos = deps.state.nicknameInput.length;
        deps.setReplaceTextOnNextType(true);
        deps.state.mode = 'worldBuilderTravelatorEdit';
        deps.updateStatus(`Edit ${propertyLabel(property)}: ${deps.state.nicknameInput}`);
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
    }, propertyValue(travelator, editing))) return;
    const action = getEditSessionAction(code);
    if (action === 'cancel') {
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = 'worldBuilderTravelatorActions';
      deps.updateStatus(entries()[index].label);
      deps.cancel();
    } else if (action === 'submit') {
      const raw = deps.state.nicknameInput.trim();
      const parsed = editing === 'name' ? (raw.length > 0 && raw.length <= 100 ? { ok: true as const, value: raw } : { ok: false as const, message: 'Name must contain 1 to 100 characters.' })
        : editing === 'secondsPerSquare'
          ? validateNumericPropertyInput(propertyLabel(editing), raw, metadata(editing), false)
          : parseCoordinate(propertyLabel(editing), raw);
      if (!parsed.ok) { deps.updateStatus(parsed.message); deps.cancel(); return; }
      if (!setProperty(editing, parsed.value)) return;
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = 'worldBuilderTravelatorActions';
    } else deps.applyTextInputEdit(code, key, editing === 'name' ? 100 : 8, ctrlKey, true);
  }

  return {
    openList, handleList, handleActions, handleEdit, reset, reconcileWorld,
    getEditingMaxLength: () => editing === 'name' ? 100 : 8,
    getTextEntry: (): MobileTextEntry => ({
      label: propertyLabel(editing),
      value: deps.state.nicknameInput,
      maxLength: editing === 'name' ? 100 : 8,
      inputMode: editing === 'secondsPerSquare' ? 'decimal' : 'text',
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
        if (travelator && PROPERTIES[index]?.id === operation.property) {
          announceValue(travelator, operation.property);
        }
        deps.blip();
        sendQueuedStep();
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
