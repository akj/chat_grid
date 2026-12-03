import { createAuthoringRequests } from './authoringRequests';
import { builderCategoryPresent, builderField, builderRows } from './builderDefinitions';
import type { Platform } from '../state/platformGeometry';
import type { RelativePropertyOperation } from '../network/protocol';
import type { WorldBuilderDeps } from './worldBuilderController';
import { handleMenuRowKey } from './listController';
import { getEditSessionAction } from './editSession';
import type { BuilderField } from '../state/builderCatalog';
import { parseCoordinate } from './coordinateControls';
import { compareBuilderSortKeys } from './builderSort';
import type { MobileTextEntry } from './mobileController';
import { adjustPropertyValue, announcePropertyValue, applyNumericPropertyKey, describePropertyHelp, formatPropertyRow, formatPropertyValue, getPropertyOptions, propertyOperation, validateNumericPropertyInput } from './propertyControls';

type PlatformDraft = Omit<Platform, 'id' | 'editor' | 'sortKey'>;
type Property = keyof PlatformDraft;

/** Edit flat platforms through the shared property, text, menu and confirmation controls. */
export function createPlatformBuilderController(deps: WorldBuilderDeps, back: () => void) {
  let index = 0;
  let selectedId: string | null = null;
  let draft: PlatformDraft | null = null;
  let draftFields: BuilderField[] = [];
  let editing: Property = 'name';
  let editingRevision: string | undefined;
  const requests = createAuthoringRequests<Property>('platform');
  let platforms: Platform[] = [];
  const metadata = (property: Property) => editRows().find((row) => row.id === property)!;
  const editRows = () => selectedId ? deps.state.platforms.get(selectedId)?.editor?.fields ?? [] : draftFields.length ? draftFields : builderRows(deps.state.builderCatalog, 'platform', 'draft');
  function propertyAtIndex(): Property | undefined {
    const row = editRows()[index];
    return row && !row.context ? row.id as Property : undefined;
  }
  function editingMaxLength(): number {
    const row = metadata(editing);
    if (row.maxLength) return row.maxLength;
    return Math.max(String(row.range?.min).length, String(row.range?.max).length);
  }

  function reset(): void {
    requests.reset();
    draft = null;
    draftFields = [];
    selectedId = null;
    platforms = [];
    index = 0;
    deps.setReplaceTextOnNextType(false);
  }

  function beginRequest(kind: 'add' | 'update' | 'delete', property?: Property): string {
    return requests.begin(kind, selectedId, property);
  }

  function allowed(): boolean {
    if (builderCategoryPresent(deps.state.builderCatalog, 'platform')) return true;
    deps.state.mode = 'normal';
    deps.updateStatus('Platform editing permission required.');
    deps.cancel();
    return false;
  }

  function current(): PlatformDraft | undefined {
    return draft ?? (selectedId ? deps.state.platforms.get(selectedId) : undefined);
  }

  function entries() {
    const platform = current();
    return editRows().map((row) => ({
      ...row,
      label: platform && !row.context
        ? formatPropertyRow(row.label, formatPropertyValue(propertyValue(platform, row.id as Property), row))
        : row.label,
    }));
  }

  function propertyValue(platform: PlatformDraft, property: Property): string | number | boolean {
    return (!draft ? metadata(property).value : undefined) ?? platform[property] ?? metadata(property).default ?? '';
  }

  function openActions(): void {
    const platform = current();
    if (!platform) { openList(); return; }
    deps.state.mode = 'worldBuilderPlatformActions';
    deps.announceMenuEntry(draft ? 'New platform' : platform.name, entries()[index].label);
  }

  function openList(): void {
    if (!allowed()) return;
    reset();
    if (!builderField(deps.state.builderCatalog, 'platform', 'add') || !editRows().length) {
      deps.updateStatus('Platform controls unavailable.');
      deps.cancel();
      return;
    }
    platforms = [...deps.state.platforms.values()].sort((a, b) => compareBuilderSortKeys(a.sortKey ?? a.id, b.sortKey ?? b.id));
    index = 0;
    deps.state.mode = 'worldBuilderPlatformList';
    deps.announceMenuEntry('Platforms', listEntries()[0].label);
  }

  function listEntries() {
    return [
      ...builderRows(deps.state.builderCatalog, 'platform', 'list'),
      ...platforms.map((platform) => ({ id: platform.id, label: `${platform.name}, ${platform.startX}, ${platform.startY} to ${platform.endX}, ${platform.endY}, elevation ${platform.z}`, tooltip: 'Press Enter to edit this platform.' })),
    ];
  }

  function reconcileWorld(): void {
    if (deps.state.mode === 'worldBuilderPlatformList') {
      const selectedRow = listEntries()[index]?.id;
      platforms = [...deps.state.platforms.values()].sort((a, b) => compareBuilderSortKeys(a.sortKey ?? a.id, b.sortKey ?? b.id));
      const nextIndex = listEntries().findIndex((entry) => entry.id === selectedRow);
      index = nextIndex >= 0 ? nextIndex : Math.min(index, platforms.length);
    } else if ((deps.state.mode === 'worldBuilderPlatformActions' || deps.state.mode === 'worldBuilderPlatformEdit')
      && selectedId && !deps.state.platforms.has(selectedId)) {
      openList();
      deps.updateStatus('Platform no longer exists.');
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
      if (requests.pending) return;
      if (rows[index].id === 'add') {
        deps.send({ type: 'platform_new', requestId: beginRequest('add') });
        return;
      } else {
        selectedId = rows[index].id;
        if (!editRows().length) { deps.updateStatus('Platform editor unavailable. Reconnect to update this grid.'); return; }
      }
      index = 0;
      openActions();
    }
  }

  function setProperty(property: Property, value: string | number | boolean, expectedRevision = selectedId ? deps.state.platforms.get(selectedId)?.editor?.revision : undefined): void {
    if (draft) {
      draft = { ...draft, [property]: value };
      announcePropertyValue(deps.updateStatus, value, metadata(property));
      deps.blip();
      return;
    }
    if (!selectedId || requests.pending) return;
    const requestId = beginRequest('update', property);
    deps.send({ type: 'platform_update', platformId: selectedId, requestId, field: property, value, expectedRevision });
  }

  function setOperation(property: Property, operation: RelativePropertyOperation): void {
    if (!selectedId || requests.pending) return;
    const platform = current();
    if (!platform) return;
    const requestId = beginRequest('update', property);
    deps.send({ type: 'platform_update', platformId: selectedId, requestId, field: property, operation,
      expectedRevision: deps.state.platforms.get(selectedId)?.editor?.revision });
  }

  function sendQueuedStep(): void {
    while (requests.hasSteps) {
      const { property, code } = requests.nextStep()!;
      const platform = current();
      if (!platform) return;
      const operation = propertyOperation(code, metadata(property));
      if (!operation) {
        if (propertyAtIndex() === property) deps.cancel();
        continue;
      }
      if (draft) {
        const adjustment = adjustPropertyValue(code, propertyValue(platform, property), metadata(property));
        if (!adjustment || adjustment.hitBoundary) {
          if (propertyAtIndex() === property) deps.cancel();
          continue;
        }
        setProperty(property, adjustment.value);
      } else setOperation(property, operation);
      return;
    }
  }

  function handleActions(code: string, key: string): void {
    if (!allowed()) return;
    const platform = current();
    if (!platform) { openList(); deps.updateStatus('Platform no longer exists.'); return; }
    const rows = entries();
    const property = propertyAtIndex();
    if (property) {
      const operation = propertyOperation(code, metadata(property));
      if (operation) {
        if (requests.pending) {
          if (requests.pending.kind === 'update') requests.queueStep(property, code);
        } else if (draft) {
          const adjustment = adjustPropertyValue(code, propertyValue(platform, property), metadata(property));
          if (adjustment?.hitBoundary) deps.cancel();
          else if (adjustment) setProperty(property, adjustment.value);
        } else setOperation(property, operation);
        return;
      }
    }
    const control = handleMenuRowKey(code, key, rows, index, {
      label: (row) => row.label, tooltip: (row) => property && row.id === property ? describePropertyHelp(editRows()[index].label, metadata(property), true) : row.tooltip,
      updateStatus: deps.updateStatus, blip: deps.blip,
    });
    if (control.type === 'move') {
      index = control.index;
    }
    else if (control.type === 'cancel') { openList(); deps.cancel(); }
    else if (control.type === 'select') {
      if (requests.pending) return;
      if (property) {
        if (metadata(property).valueType === 'boolean') {
          if (draft) setProperty(property, !Boolean(propertyValue(platform, property)));
          else setOperation(property, 'next');
          return;
        }
        if (getPropertyOptions(metadata(property)).length) {
          const selectorSession = requests.session;
          const revision = selectedId ? deps.state.platforms.get(selectedId)?.editor?.revision : undefined;
          deps.openOptionSelector({
            title: metadata(property).label,
            options: getPropertyOptions(metadata(property)),
            selectedId: String(propertyValue(platform, property)),
            propertyHelp: () => describePropertyHelp(metadata(property).label, metadata(property), true),
            onSelect: (value) => {
              if (selectorSession !== requests.session || !allowed()) return;
              deps.state.mode = 'worldBuilderPlatformActions';
              setProperty(property, value, revision);
            },
            onCancel: () => {
              if (selectorSession === requests.session) openActions();
            },
          });
          return;
        }
        editing = property;
        editingRevision = selectedId ? deps.state.platforms.get(selectedId)?.editor?.revision : undefined;
        deps.state.nicknameInput = String(propertyValue(platform, property));
        deps.state.cursorPos = deps.state.nicknameInput.length;
        deps.setReplaceTextOnNextType(true);
        deps.state.mode = 'worldBuilderPlatformEdit';
        deps.updateStatus(`Edit ${editRows()[index].label}: ${deps.state.nicknameInput}`);
      } else if (draft) {
        const requestId = beginRequest('add');
        deps.send({ type: 'platform_add', ...draft, requestId });
      } else if (selectedId) {
        const id = selectedId;
        const revision = deps.state.platforms.get(id)?.editor?.revision;
        const confirmationSession = requests.session;
        deps.openConfirmation({ prompt: `Delete ${platform.name}? People on it move to 0, 0, 0, or the lowest corner of the first remaining platform.`, onConfirm: () => {
          if (confirmationSession !== requests.session || !allowed() || requests.pending) return;
          if (!deps.state.platforms.has(id)) {
            openList();
            deps.updateStatus('Platform no longer exists.');
            deps.cancel();
            return;
          }
          deps.state.mode = 'worldBuilderPlatformActions';
          const requestId = beginRequest('delete');
          deps.send({ type: 'platform_delete', platformId: id, requestId, expectedRevision: revision });
        }, onCancel: () => { if (confirmationSession === requests.session) openActions(); } });
      }
    }
  }

  function handleEdit(code: string, key: string, ctrlKey = false): void {
    if (!allowed()) return;
    const platform = current();
    if (!platform) { openList(); return; }
    if (metadata(editing).valueType === 'number' && applyNumericPropertyKey(code, deps.state, metadata(editing), {
      setReplaceTextOnNextType: deps.setReplaceTextOnNextType, updateStatus: deps.updateStatus,
      cue: (success) => success ? deps.blip() : deps.cancel(),
    }, platform[editing])) return;
    const action = getEditSessionAction(code);
    if (action === 'cancel') {
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = 'worldBuilderPlatformActions';
      deps.updateStatus(entries()[index].label);
      deps.cancel();
    } else if (action === 'submit') {
      const raw = deps.state.nicknameInput.trim();
      const row = metadata(editing);
      const parsed = !raw
        ? { ok: false as const, message: `${row.label} is required.` }
        : row.valueType === 'number'
        ? row.range?.step === 1 ? parseCoordinate(row.label, raw, row) : validateNumericPropertyInput(row.label, raw, row, false)
        : raw.length > 0 && raw.length <= editingMaxLength()
          ? { ok: true as const, value: raw }
          : { ok: false as const, message: `${row.label} must contain 1 to ${editingMaxLength()} characters.` };
      if (!parsed.ok) { deps.updateStatus(parsed.message); deps.cancel(); return; }
      setProperty(editing, parsed.value, editingRevision);
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = 'worldBuilderPlatformActions';
    } else deps.applyTextInputEdit(code, key, editingMaxLength(), ctrlKey, true);
  }

  return {
    openList, handleList, handleActions, handleEdit, reset, reconcileWorld,
    getEditingMaxLength: editingMaxLength,
    getTextEntry: (): MobileTextEntry => ({
      label: metadata(editing).label,
      value: deps.state.nicknameInput,
      maxLength: editingMaxLength(),
      inputMode: 'text',
      submitLabel: 'Save',
    }),
    handleActionResult(message: { ok: boolean; message: string; platformId?: string; requestId?: string; draft?: PlatformDraft | null; fields?: BuilderField[] | null }) {
      const operation = requests.takeResult(message.requestId);
      if (!operation) return;
      const inEditor = deps.state.mode === 'worldBuilderPlatformActions' || deps.state.mode === 'worldBuilderPlatformEdit'
        || (operation.kind === 'add' && deps.state.mode === 'worldBuilderPlatformList');
      if (operation.session !== requests.session || !inEditor) { requests.clearSteps(); return; }
      if (!message.ok) {
        if (operation.kind === 'update') requests.discardProperty(operation.property);
        else requests.clearSteps();
        deps.updateStatus(message.message);
        deps.cancel();
        sendQueuedStep();
        return;
      }
      if (message.draft && message.fields) {
        draft = message.draft;
        draftFields = message.fields;
        selectedId = null;
        index = 0;
        openActions();
        return;
      }
      if (operation?.kind === 'update' && operation.property) {
        if (operation.objectId !== selectedId) { requests.clearSteps(); return; }
        const platform = operation.objectId ? deps.state.platforms.get(operation.objectId) : undefined;
        const value = platform?.[operation.property];
        if (value !== undefined && platform && propertyAtIndex() === operation.property) {
          announcePropertyValue(deps.updateStatus, message.message, metadata(operation.property));
        }
        deps.blip();
        sendQueuedStep();
      } else if (operation?.kind === 'add' && message.platformId) {
        selectedId = message.platformId;
        draft = null;
        index = 0;
        openActions();
        deps.confirm();
      } else if (operation?.kind === 'delete') { openList(); deps.confirm(); }
    },
  };
}
