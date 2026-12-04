import { createAuthoringRequests } from './authoringRequests';
import { compareBuilderSortKeys } from './builderSort';
import type { GameMode, GameState, Incline, Travelator } from '../state/gameState';
import { builderCategoryPresent, builderField, builderListEntry } from './builderDefinitions';
import type { BuilderField, BuilderListEntry } from '../state/builderCatalog';
import type { WorldBuilderDeps } from './worldBuilderController';
import { handleMenuRowKey } from './listController';
import { getEditSessionAction } from './editSession';
import type { DraftAuthoringRequest, InclineDraft, OutgoingMessage, TravelatorDraft } from '../network/protocol';
import type { MobileTextEntry } from './mobileController';
import {
  applyNumericPropertyKey, describePropertyHelp, formatPropertyRow, formatPropertyValue, getPropertyOptions, isReadonlyProperty,
  propertyOperation, validateNumericPropertyInput, validateTextPropertyInput, type PropertyControlMetadata,
} from './propertyControls';

type ProjectedField = BuilderField & { value?: string | number | boolean; displayValue?: string };
type DraftEntity = { id: string; name: string; sortKey?: string; listEntry?: BuilderListEntry | null };

/** Server reply to a draft-entity authoring request, keyed by the kind's target id field. */
export type DraftAuthoringResult<Draft, IdKey extends string> = {
  requestId: string; ok: boolean; message: string; draft?: Draft; fields?: ProjectedField[]; revision?: string;
} & Partial<Record<IdKey, string>>;
type DraftActionResult<IdKey extends string> = { ok: boolean; message: string; requestId?: string } & Partial<Record<IdKey, string>>;

/** Everything that distinguishes one server-projected draft entity kind from another. */
export type DraftEntityKind<Draft, Entity extends DraftEntity, IdKey extends string> = {
  /** Builder category and field catalog id. */
  kind: string;
  capability: string;
  idKey: IdKey;
  singular: string;
  plural: string;
  modes: { list: GameMode; actions: GameMode; edit: GameMode };
  entities: (state: GameState) => ReadonlyMap<string, Entity>;
  authoring: (request: DraftAuthoringRequest<Draft>, entityId?: string) => OutgoingMessage;
  remove: (entityId: string, expectedRevision: string, requestId: string) => OutgoingMessage;
};

export const travelatorBuilder: DraftEntityKind<TravelatorDraft, Travelator, 'travelatorId'> = {
  kind: 'travelator', capability: 'travelator_authoring', idKey: 'travelatorId', singular: 'travelator', plural: 'travelators',
  modes: { list: 'worldBuilderTravelatorList', actions: 'worldBuilderTravelatorActions', edit: 'worldBuilderTravelatorEdit' },
  entities: (state) => state.travelators,
  authoring: (request, travelatorId) => ({ type: 'travelator_authoring', ...request, ...(travelatorId ? { travelatorId } : {}) }),
  remove: (travelatorId, expectedRevision, requestId) => ({ type: 'travelator_delete', travelatorId, expectedRevision, requestId }),
};

export const inclineBuilder: DraftEntityKind<InclineDraft, Incline, 'inclineId'> = {
  kind: 'incline', capability: 'incline_authoring', idKey: 'inclineId', singular: 'incline', plural: 'inclines',
  modes: { list: 'worldBuilderInclineList', actions: 'worldBuilderInclineActions', edit: 'worldBuilderInclineEdit' },
  entities: (state) => state.inclines,
  authoring: (request, inclineId) => ({ type: 'incline_authoring', ...request, ...(inclineId ? { inclineId } : {}) }),
  remove: (inclineId, expectedRevision, requestId) => ({ type: 'incline_delete', inclineId, expectedRevision, requestId }),
};

const ADJUSTMENT_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown']);

function capitalize(text: string): string { return text.charAt(0).toUpperCase() + text.slice(1); }

/**
 * Edit one kind of server-projected entity through the shared property, text, menu and confirmation controls.
 * New entities are drafts previewed by the grid until created; existing ones edit live against the shown revision.
 */
export function createDraftEntityBuilderController<Draft extends { name: string }, Entity extends DraftEntity, IdKey extends string>(
  deps: WorldBuilderDeps,
  back: () => void,
  spec: DraftEntityKind<Draft, Entity, IdKey>,
) {
  const { modes } = spec;
  const Singular = capitalize(spec.singular);
  const missingMessage = `${Singular} no longer exists.`;
  let index = 0;
  let selectedId: string | null = null;
  let draft: Draft | null = null;
  let editing = 'name';
  let fields: ProjectedField[] = [];
  let revision: string | undefined;
  let opening = false;
  let projected: Draft | null = null;
  let submittedText = false;
  let deferredAnnouncement: { rowId: string | undefined; announce: () => void } | null = null;
  /** Canonical values last compared with the projection, so a stale cache cannot request the same refresh forever. */
  let comparedCanonical: string | undefined;
  const requests = createAuthoringRequests<string>(spec.kind);
  let entities: Entity[] = [];

  function reset(): void {
    requests.reset();
    draft = null;
    fields = [];
    revision = undefined;
    opening = false;
    projected = null;
    submittedText = false;
    deferredAnnouncement = null;
    comparedCanonical = undefined;
    selectedId = null;
    entities = [];
    index = 0;
    deps.setReplaceTextOnNextType(false);
  }

  function beginRequest(kind: 'add' | 'update' | 'delete', property?: string): string {
    return requests.begin(kind, selectedId, property);
  }

  function definition(id: string): BuilderField {
    return builderField(deps.state.builderCatalog, spec.kind, id)!;
  }

  function sendAuthoring(request: Omit<DraftAuthoringRequest<Draft>, 'requestId'>, kind: 'add' | 'update', property?: string): void {
    const requestId = beginRequest(kind, property);
    deps.send(spec.authoring({ ...request, requestId }, selectedId ?? undefined));
  }

  function requestProjection(action: 'new' | 'inspect'): void {
    opening = true;
    sendAuthoring({ action }, 'update');
  }

  function propertyAtIndex(): string | undefined {
    const entry = entries()[index];
    return entry && !entry.context ? entry.id : undefined;
  }

  function textLimit(): number { return metadata(editing).maxLength!; }

  function deny(message: string): false {
    deps.state.mode = 'normal';
    deps.updateStatus(message);
    deps.cancel();
    return false;
  }

  function allowed(): boolean {
    if (!builderCategoryPresent(deps.state.builderCatalog, spec.kind)) return deny(`${Singular} editing permission required.`);
    if (!deps.state.serverCapabilities.includes(spec.capability)) return deny(`Update this server to edit ${spec.plural}.`);
    if (builderField(deps.state.builderCatalog, spec.kind, 'add') && builderField(deps.state.builderCatalog, spec.kind, 'name')) return true;
    return deny(`${Singular} builder definitions are unavailable. Reconnect to update them.`);
  }

  function current(): Draft | undefined {
    return draft ?? projected ?? undefined;
  }

  function metadata(property: string): PropertyControlMetadata & { label: string } {
    return fields.find((field) => field.id === property) ?? definition(property);
  }

  function propertyLabel(property: string): string { return metadata(property).label; }

  function propertyValue(property: string): string | number {
    return fields.find((field) => field.id === property)?.value as string | number;
  }

  function displayValue(property: string): string {
    return fields.find((field) => field.id === property)?.displayValue ?? formatPropertyValue(propertyValue(property), metadata(property));
  }

  function entries() {
    const entity = current();
    return fields.map((entry) => ({ ...entry, label: entity && !entry.context
      ? formatPropertyRow(entry.label, displayValue(entry.id)) : entry.label }));
  }

  /**
   * Leave a selector, confirmation or text editor, catching up on world changes it hid. `cue` is false when the
   * closing shared control plays its own cancel cue. When the entity changed, `announce` waits for the refreshed
   * projection and speaks only if the same row still has focus.
   */
  function returnToActions(cue: boolean, announce: () => void): boolean {
    deps.state.mode = modes.actions;
    const outcome = reconcile(cue);
    if (outcome === 'gone') return false;
    if (outcome === 'refreshing') deferredAnnouncement = { rowId: entries()[index]?.id, announce };
    else announce();
    return true;
  }

  function reportMissing(cue: boolean): void {
    openList();
    deps.updateStatus(missingMessage);
    if (cue) deps.cancel();
  }

  function openActions(): void {
    const entity = current();
    if (!entity) { openList(); return; }
    deps.state.mode = modes.actions;
    deps.announceMenuEntry(draft ? `New ${spec.singular}` : entity.name, entries()[index].label);
  }

  function sortedEntities(): Entity[] {
    return [...spec.entities(deps.state).values()].sort((a, b) => compareBuilderSortKeys(a.sortKey ?? a.id, b.sortKey ?? b.id));
  }

  function openList(): void {
    if (!allowed()) return;
    reset();
    entities = sortedEntities();
    index = 0;
    deps.state.mode = modes.list;
    const title = deps.state.builderCatalog.root?.find((entry) => entry.id === spec.kind)?.label ?? capitalize(spec.plural);
    deps.announceMenuEntry(title, listEntries()[0].label);
  }

  function listEntries() {
    return [definition('add'), ...entities.map(builderListEntry)];
  }

  function reconcileWorld(): void { reconcile(true); }

  /** Follow canonical world changes into whichever builder screen is open. */
  function reconcile(cue: boolean): 'gone' | 'refreshing' | 'current' {
    const existing = spec.entities(deps.state);
    if (deps.state.mode === modes.list) {
      const selectedRow = listEntries()[index]?.id;
      entities = sortedEntities();
      const nextIndex = listEntries().findIndex((entry) => entry.id === selectedRow);
      index = nextIndex >= 0 ? nextIndex : Math.min(index, entities.length);
    } else if ((deps.state.mode === modes.actions || deps.state.mode === modes.edit) && selectedId && !existing.has(selectedId)
      && !(requests.pending?.kind === 'delete' && requests.pending.objectId === selectedId)) {
      // The grid broadcasts our own deletion before its result; only another builder's removal is a surprise.
      reportMissing(cue);
      return 'gone';
    } else if (selectedId && projected && !requests.pending && deps.state.mode === modes.actions) {
      const canonical = existing.get(selectedId) as Record<string, unknown> | undefined;
      const keys = Object.keys(projected);
      const snapshot = canonical && JSON.stringify(keys.map((key) => canonical[key]));
      if (canonical && snapshot !== comparedCanonical) {
        comparedCanonical = snapshot;
        const shown = projected as Record<string, unknown>;
        if (keys.some((key) => canonical[key] !== shown[key])) {
          sendAuthoring({ action: 'inspect' }, 'update');
          return 'refreshing';
        }
      }
    }
    return 'current';
  }

  function handleList(code: string, key: string): void {
    if (!allowed()) return;
    // Rows belong to the editor that is opening; only Escape still leaves.
    if (opening && code !== 'Escape') return;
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

  /** Bind a write to the shown revision for saved entities, or to the previewed draft for new ones. */
  function target(entity: Draft) {
    return selectedId ? { expectedRevision: revision } : { draft: entity };
  }

  function setProperty(property: string, value: string | number): boolean {
    const entity = current();
    if (!entity || requests.pending) return false;
    sendAuthoring({ action: 'set', field: property, value, ...target(entity) }, 'update', property);
    return true;
  }

  function setOperation(property: string, code: string): boolean {
    const entity = current();
    if (!entity || requests.pending) return false;
    const operation = propertyOperation(code, metadata(property));
    if (!operation) return false;
    sendAuthoring({ action: 'set', field: property, operation, ...target(entity) }, 'update', property);
    return true;
  }

  function sendQueuedStep(): void {
    while (requests.hasSteps) {
      const { property, code } = requests.nextStep()!;
      if (!current()) return;
      if (!propertyOperation(code, metadata(property))) {
        if (propertyAtIndex() === property) deps.cancel();
        continue;
      }
      if (setOperation(property, code)) return;
    }
  }

  function openOptions(property: string): void {
    const session = requests.session;
    const objectId = selectedId;
    const help = () => describePropertyHelp(propertyLabel(property), metadata(property), true);
    deps.openOptionSelector({
      title: propertyLabel(property),
      options: getPropertyOptions(metadata(property)),
      selectedId: String(propertyValue(property)),
      propertyHelp: help,
      onSelect: (value) => {
        if (session !== requests.session || objectId !== selectedId || !allowed()) return;
        if (selectedId && !spec.entities(deps.state).has(selectedId)) { reportMissing(true); return; }
        deps.state.mode = modes.actions;
        setProperty(property, value);
      },
      onCancel: () => {
        if (session !== requests.session || objectId !== selectedId) return;
        returnToActions(false, () => deps.updateStatus(entries()[index].label));
      },
    });
  }

  function openTextEditor(property: string): void {
    editing = property;
    deps.state.nicknameInput = String(propertyValue(property));
    deps.state.cursorPos = deps.state.nicknameInput.length;
    deps.setReplaceTextOnNextType(true);
    deps.state.mode = modes.edit;
    deps.updateStatus(`Edit ${propertyLabel(property)}: ${deps.state.nicknameInput}`);
  }

  function confirmDelete(): void {
    const id = selectedId;
    const expectedRevision = revision;
    if (!id || !expectedRevision) return;
    const confirmationSession = requests.session;
    deps.openConfirmation({ prompt: entries()[index].confirmation ?? entries()[index].label, onConfirm: () => {
      if (confirmationSession !== requests.session || !allowed() || requests.pending) return;
      if (!spec.entities(deps.state).has(id)) { reportMissing(true); return; }
      deps.state.mode = modes.actions;
      deps.send(spec.remove(id, expectedRevision, beginRequest('delete')));
    }, onCancel: () => { if (confirmationSession === requests.session) returnToActions(false, openActions); } });
  }

  function handleActions(code: string, key: string): void {
    if (!allowed()) return;
    const entity = current();
    if (!entity) { openList(); deps.updateStatus(missingMessage); return; }
    const rows = entries();
    const property = propertyAtIndex();
    if (property && isReadonlyProperty(metadata(property)) && (code === 'Enter' || ADJUSTMENT_KEYS.has(code))) {
      deps.updateStatus(`${propertyLabel(property)} is not editable.`);
      deps.cancel();
      return;
    }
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
    if (control.type === 'move') index = control.index;
    else if (control.type === 'cancel') { openList(); deps.cancel(); }
    else if (control.type === 'select') {
      if (requests.pending) return;
      if (property) {
        if (metadata(property).valueType === 'list') openOptions(property);
        else openTextEditor(property);
      } else if (draft) {
        sendAuthoring({ action: 'create', draft }, 'add');
      } else confirmDelete();
    }
  }

  function handleEdit(code: string, key: string, ctrlKey = false): void {
    if (!allowed()) return;
    if (!current()) { openList(); return; }
    const row = metadata(editing);
    if (row.valueType === 'number' && applyNumericPropertyKey(code, deps.state, row, {
      setReplaceTextOnNextType: deps.setReplaceTextOnNextType, updateStatus: deps.updateStatus,
      cue: (success) => success ? deps.blip() : deps.cancel(),
    }, propertyValue(editing))) return;
    const action = getEditSessionAction(code);
    if (action === 'cancel') {
      deps.setReplaceTextOnNextType(false);
      if (returnToActions(true, () => deps.updateStatus(entries()[index].label))) deps.cancel();
    } else if (action === 'submit') {
      const raw = deps.state.nicknameInput.trim();
      const parsed = row.valueType === 'text'
        ? validateTextPropertyInput(propertyLabel(editing), raw, row)
        : validateNumericPropertyInput(propertyLabel(editing), raw, row, (row.range?.step ?? 1) >= 1);
      if (!parsed.ok) { deps.updateStatus(parsed.message); deps.cancel(); return; }
      if (!setProperty(editing, parsed.value)) return;
      submittedText = true;
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = modes.actions;
    } else deps.applyTextInputEdit(code, key, textLimit(), ctrlKey, true);
  }

  function handleActionResult(message: DraftActionResult<IdKey>): void {
    const operation = requests.takeResult(message.requestId);
    if (!operation) return;
    const deferred = operation.kind === 'update' && !operation.property ? deferredAnnouncement : null;
    if (deferred) deferredAnnouncement = null;
    const inEditor = deps.state.mode === modes.actions || deps.state.mode === modes.edit;
    if (operation.session !== requests.session || !inEditor) { requests.clearSteps(); return; }
    if (!message.ok) {
      requests.clearSteps();
      deps.updateStatus(message.message);
      deps.cancel();
      return;
    }
    const ids: Partial<Record<IdKey, string>> = message;
    const createdId = ids[spec.idKey];
    if (operation.kind === 'update') {
      if ((operation.objectId ?? null) !== selectedId) { requests.clearSteps(); return; }
      if (operation.property) {
        if (current() && propertyAtIndex() === operation.property) deps.updateStatus(displayValue(operation.property));
        deps.blip();
      } else if (deferred && deps.state.mode === modes.actions && entries()[index]?.id === deferred.rowId) deferred.announce();
      sendQueuedStep();
    } else if (operation.kind === 'add' && createdId) {
      selectedId = createdId;
      draft = null;
      index = 0;
      openActions();
      deps.confirm();
    } else if (operation.kind === 'delete') { openList(); deps.confirm(); }
  }

  function handleAuthoringResult(message: DraftAuthoringResult<Draft, IdKey>): void {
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
      index = 0;
      if (!message.ok || !message.draft || !message.fields) {
        deps.updateStatus(message.message); deps.cancel(); return;
      }
      openActions();
      return;
    }
    if (!message.ok && submittedText) deps.state.mode = modes.edit;
    submittedText = false;
    handleActionResult(message);
  }

  return {
    openList, handleList, handleActions, handleEdit, reset, reconcileWorld, handleActionResult, handleAuthoringResult,
    /** Whether this builder owns the given input mode's text buffer. */
    ownsTextEntry: (mode: GameMode) => mode === modes.edit,
    getEditingMaxLength: () => textLimit(),
    getTextEntry: (): MobileTextEntry => ({
      label: propertyLabel(editing),
      value: deps.state.nicknameInput,
      maxLength: textLimit(),
      inputMode: (metadata(editing).range?.step ?? 1) < 1 ? 'decimal' : 'text',
      submitLabel: 'Save',
    }),
  };
}
