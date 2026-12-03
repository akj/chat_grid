import { createAuthoringRequests } from './authoringRequests';
import { compareBuilderSortKeys } from './builderSort';
import type { Travelator } from '../state/gameState';
import { builderCategoryPresent, builderField } from './builderDefinitions';
import type { BuilderField } from '../state/builderCatalog';
import type { WorldBuilderDeps } from './worldBuilderController';
import { handleMenuRowKey } from './listController';
import { getEditSessionAction } from './editSession';
import type { IncomingMessage } from '../network/protocol';
import type { MobileTextEntry } from './mobileController';
import { applyNumericPropertyKey, describePropertyHelp, formatPropertyRow, formatPropertyValue, getPropertyOptions, propertyOperation, validateNumericPropertyInput, type PropertyControlMetadata } from './propertyControls';

type Property = 'name' | 'setStart' | 'setEnd' | 'slide' | 'direction' | 'floorZ' | 'secondsPerSquare';
type TravelatorDraft = NonNullable<Extract<IncomingMessage, { type: 'travelator_authoring_result' }>['draft']>;

/** Edit moving sidewalks through the shared property, text, menu and confirmation controls. */
export function createTravelatorBuilderController(deps: WorldBuilderDeps, back: () => void) {
  let index = 0;
  let selectedId: string | null = null;
  let draft: TravelatorDraft | null = null;
  let editing: Property = 'name';
  let fields: Array<BuilderField & { value?: string | number | boolean; displayValue?: string }> = [];
  let revision: string | undefined;
  let opening = false;
  let projected: TravelatorDraft | null = null;
  let submittedText = false;
  const requests = createAuthoringRequests<Property>('travelator');
  let travelators: Travelator[] = [];

  function reset(): void {
    requests.reset();
    draft = null;
    fields = [];
    revision = undefined;
    opening = false;
    projected = null;
    submittedText = false;
    selectedId = null;
    travelators = [];
    index = 0;
    deps.setReplaceTextOnNextType(false);
  }

  function beginRequest(kind: 'add' | 'update' | 'delete', property?: Property): string {
    return requests.begin(kind, selectedId, property);
  }

  function definition(id: string): BuilderField {
    return builderField(deps.state.builderCatalog, 'travelator', id)!;
  }

  function requestProjection(action: 'new' | 'inspect'): void {
    opening = true;
    const requestId = beginRequest('update');
    deps.send({ type: 'travelator_authoring', action, requestId, ...(selectedId ? { travelatorId: selectedId } : {}) });
  }

  function propertyAtIndex(): Property | undefined {
    const entry = entries()[index];
    return entry && !entry.context ? entry.id as Property : undefined;
  }

  function textLimit(): number { return metadata(editing).maxLength!; }

  function allowed(): boolean {
    if (builderCategoryPresent(deps.state.builderCatalog, 'travelator')) {
      if (!deps.state.serverCapabilities.includes('travelator_authoring')) {
        deps.state.mode = 'normal';
        deps.updateStatus('Update this server to edit travelators.');
        deps.cancel();
        return false;
      }
      if (builderField(deps.state.builderCatalog, 'travelator', 'add')
        && builderField(deps.state.builderCatalog, 'travelator', 'name')) return true;
      deps.state.mode = 'normal';
      deps.updateStatus('Travelator builder definitions are unavailable. Reconnect to update them.');
      deps.cancel();
      return false;
    }
    deps.state.mode = 'normal';
    deps.updateStatus('Travelator editing permission required.');
    deps.cancel();
    return false;
  }

  function current(): TravelatorDraft | undefined {
    return draft ?? projected ?? undefined;
  }

  function metadata(property: Property): PropertyControlMetadata & { label: string } {
    return fields.find((field) => field.id === property) ?? definition(property);
  }

  function propertyLabel(property: Property): string { return metadata(property).label!; }

  function propertyValue(_travelator: TravelatorDraft, property: Property): string | number {
    return fields.find((field) => field.id === property)?.value as string | number;
  }

  function displayValue(travelator: TravelatorDraft, property: Property): string {
    return fields.find((field) => field.id === property)?.displayValue ?? formatPropertyValue(propertyValue(travelator, property), metadata(property));
  }

  function announceValue(travelator: TravelatorDraft, property: Property): void {
    deps.updateStatus(displayValue(travelator, property));
  }

  function entries() {
    const travelator = current();
    return fields.map((entry) => ({ ...entry, label: travelator && !entry.context
      ? formatPropertyRow(entry.label, displayValue(travelator, entry.id as Property)) : entry.label }));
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
    travelators = [...deps.state.travelators.values()].sort((a, b) => compareBuilderSortKeys(a.sortKey ?? a.id, b.sortKey ?? b.id));
    index = 0;
    deps.state.mode = 'worldBuilderTravelatorList';
    deps.announceMenuEntry('Travelators', listEntries()[0].label);
  }

  function listEntries() {
    return [
      definition('add'),
      ...travelators.map((travelator) => ({ id: travelator.id, label: `${travelator.name}, ${travelator.startX}, ${travelator.startY} to ${travelator.endX}, ${travelator.endY}, elevation ${travelator.floorZ}`, tooltip: 'Press Enter to edit this travelator.' })),
    ];
  }

  function reconcileWorld(): void {
    if (deps.state.mode === 'worldBuilderTravelatorList') {
      const selectedRow = listEntries()[index]?.id;
      travelators = [...deps.state.travelators.values()].sort((a, b) => compareBuilderSortKeys(a.sortKey ?? a.id, b.sortKey ?? b.id));
      const nextIndex = listEntries().findIndex((entry) => entry.id === selectedRow);
      index = nextIndex >= 0 ? nextIndex : Math.min(index, travelators.length);
    } else if ((deps.state.mode === 'worldBuilderTravelatorActions' || deps.state.mode === 'worldBuilderTravelatorEdit')
      && selectedId && !deps.state.travelators.has(selectedId)) {
      openList();
      deps.updateStatus('Travelator no longer exists.');
      deps.cancel();
    } else if (selectedId && projected && !requests.pending && deps.state.mode === 'worldBuilderTravelatorActions') {
      const canonical = deps.state.travelators.get(selectedId);
      if (canonical && Object.entries(projected).some(([key, value]) => canonical[key as keyof Travelator] !== value)) {
        const requestId = beginRequest('update');
        deps.send({ type: 'travelator_authoring', action: 'inspect', travelatorId: selectedId, requestId });
      }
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
      if (requests.pending) return;
      selectedId = rows[index].id === 'add' ? null : rows[index].id;
      index = 0;
      requestProjection(selectedId ? 'inspect' : 'new');
    }
  }

  function setProperty(property: Property, value: string | number): boolean {
    const travelator = current();
    if (!travelator) return false;
    if (requests.pending) return false;
    const requestId = beginRequest('update', property);
    deps.send({ type: 'travelator_authoring', action: 'set', requestId, field: property, value,
      ...(selectedId ? { travelatorId: selectedId, expectedRevision: revision } : { draft: travelator }) });
    return true;
  }

  function sendQueuedStep(): void {
    while (requests.hasSteps) {
      const { property, code } = requests.nextStep()!;
      const travelator = current();
      if (!travelator) return;
      if (!propertyOperation(code, metadata(property))) {
        if (propertyAtIndex() === property) deps.cancel();
        continue;
      }
      if (setOperation(property, code)) return;
    }
  }

  function setOperation(property: Property, code: string): boolean {
    const travelator = current();
    if (!travelator || requests.pending) return false;
    const operation = propertyOperation(code, metadata(property));
    if (!operation) return false;
    const requestId = beginRequest('update', property);
    deps.send({ type: 'travelator_authoring', action: 'set', requestId, field: property, operation,
      ...(selectedId ? { travelatorId: selectedId, expectedRevision: revision } : { draft: travelator }) });
    return true;
  }

  function handleActions(code: string, key: string): void {
    if (!allowed()) return;
    const travelator = current();
    if (!travelator) { openList(); deps.updateStatus('Travelator no longer exists.'); return; }
    const rows = entries();
    const property = propertyAtIndex();
    if (property) {
      const operation = propertyOperation(code, metadata(property));
      if (operation) {
        if (requests.pending) {
          if (requests.pending.kind === 'update') requests.queueStep(property, code);
        } else setOperation(property, code);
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
            title: propertyLabel(property),
            options: getPropertyOptions(metadata(property)),
            selectedId: String(propertyValue(travelator, 'direction')),
            propertyHelp: () => describePropertyHelp(propertyLabel('direction'), metadata('direction'), true),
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
        deps.send({ type: 'travelator_authoring', action: 'create', draft, requestId });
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
      const parsed = editing === 'name' ? (raw.length > 0 && raw.length <= definition('name').maxLength! ? { ok: true as const, value: raw } : { ok: false as const, message: `${definition('name').label} must contain 1 to ${definition('name').maxLength} characters.` })
        : validateNumericPropertyInput(propertyLabel(editing), raw, metadata(editing), editing !== 'secondsPerSquare');
      if (!parsed.ok) { deps.updateStatus(parsed.message); deps.cancel(); return; }
      if (!setProperty(editing, parsed.value)) return;
      submittedText = true;
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = 'worldBuilderTravelatorActions';
    } else deps.applyTextInputEdit(code, key, textLimit(), ctrlKey, true);
  }

  return {
    openList, handleList, handleActions, handleEdit, reset, reconcileWorld,
    getEditingMaxLength: () => textLimit(),
    getTextEntry: (): MobileTextEntry => ({
      label: propertyLabel(editing),
      value: deps.state.nicknameInput,
      maxLength: textLimit(),
      inputMode: editing === 'secondsPerSquare' ? 'decimal' : 'text',
      submitLabel: 'Save',
    }),
    handleAuthoringResult(message: Extract<IncomingMessage, { type: 'travelator_authoring_result' }>) {
      if (message.requestId !== requests.pending?.requestId) return;
      const wasOpening = opening;
      opening = false;
      if (message.draft && message.fields) {
        projected = message.draft;
        fields = message.fields;
        revision = message.revision;
        if (!selectedId) draft = message.draft;
      }
      if (wasOpening) {
        requests.takeResult(message.requestId);
        if (!message.ok || !message.draft || !message.fields) {
          deps.updateStatus(message.message); deps.cancel(); return;
        }
        openActions();
        return;
      }
      if (!message.ok && submittedText) deps.state.mode = 'worldBuilderTravelatorEdit';
      submittedText = false;
      this.handleActionResult(message);
    },
    handleActionResult(message: { ok: boolean; message: string; travelatorId?: string; requestId?: string }) {
      const operation = requests.takeResult(message.requestId);
      if (!operation) return;
      const inEditor = deps.state.mode === 'worldBuilderTravelatorActions' || deps.state.mode === 'worldBuilderTravelatorEdit';
      if (operation.session !== requests.session || !inEditor) { requests.clearSteps(); return; }
      if (!message.ok) {
        requests.clearSteps();
        deps.updateStatus(message.message);
        deps.cancel();
        sendQueuedStep();
        return;
      }
      if (operation?.kind === 'update' && operation.property) {
        if ((operation.objectId ?? null) !== selectedId) { requests.clearSteps(); return; }
        const travelator = current();
        if (travelator && propertyAtIndex() === operation.property) {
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
