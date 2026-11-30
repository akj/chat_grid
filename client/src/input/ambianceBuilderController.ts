import { createAuthoringRequests } from './authoringRequests';
import { handleMenuRowKey, restoreMenuRowIndex } from './listController';
import { getEditSessionAction } from './editSession';
import { builderField, builderRows } from './builderDefinitions';
import type { BuilderField } from '../state/builderCatalog';
import { formatSteppedNumber } from './numeric';
import {
  adjustPropertyValue,
  applyNumericPropertyKey,
  announcePropertyValue,
  describePropertyHelp,
  formatPropertyRow,
  getPropertyOptions,
  validateNumericPropertyInput,
  type PropertyControlMetadata,
} from './propertyControls';
import type { AmbianceRegion, AmbianceType } from '../state/gameState';
import type { WorldBuilderDeps } from './worldBuilderController';

type MenuEntry<T extends string = string> = { id: T; label: string; tooltip?: string };
type AmbianceProperty = 'name' | 'volume' | 'fadeDistance';
type AmbianceUpdateProperty = AmbianceProperty | 'soundId';
type AmbianceEdgeAction = 'startX' | 'startY' | 'endX' | 'endY';
type AmbianceSlideAction = 'slideX' | 'slideY';
type AmbianceAction =
  | 'type'
  | AmbianceProperty
  | AmbianceEdgeAction
  | AmbianceSlideAction
  | 'delete';

const AMBIANCE_PERMISSION = 'world.structure.edit';
const EDGE_FOR_ACTION: Record<AmbianceEdgeAction, 'west' | 'east' | 'south' | 'north'> = {
  startX: 'west',
  endX: 'east',
  startY: 'south',
  endY: 'north',
};

function isAmbianceEdgeAction(action: AmbianceAction | undefined): action is AmbianceEdgeAction {
  return action === 'startX' || action === 'startY' || action === 'endX' || action === 'endY';
}

function isAmbianceSlideAction(action: AmbianceAction | undefined): action is AmbianceSlideAction {
  return action === 'slideX' || action === 'slideY';
}

/** Create the accessible World Builder controller for server-owned ambiance regions. */
export function createAmbianceBuilderController(deps: WorldBuilderDeps & { onBackToRoot?: () => void }) {
  function definition(id: string): BuilderField { return builderField(deps.state.builderCatalog, 'ambiance', id)!; }
  function actionRows(): (BuilderField & { id: AmbianceAction })[] {
    return builderRows(deps.state.builderCatalog, 'ambiance', 'existing') as (BuilderField & { id: AmbianceAction })[];
  }
  function propertyMetadata(property: AmbianceProperty): PropertyControlMetadata { return definition(property); }
  function typeMetadata(): PropertyControlMetadata { return definition('type'); }
  function nameLimit(): number { return definition('name').maxLength!; }

  let types: AmbianceType[] = [];
  let ambiances: AmbianceRegion[] = [];
  let listIndex = 0;
  let selectedAmbianceId: string | null = null;
  let index = 0;
  let editingProperty: AmbianceProperty | null = null;
  let adding = false;
  let deleting = false;
  const ambianceRequests = createAuthoringRequests<AmbianceAction | 'soundId'>('ambiance', { concurrent: true });
  type AmbianceWrite = Extract<Parameters<WorldBuilderDeps['send']>[0], { type: `ambiance_${string}` }>;

  function sendAmbiance(packet: AmbianceWrite, property?: AmbianceUpdateProperty, value?: string | number): void {
    const kind = packet.type === 'ambiance_add' ? 'add' : packet.type === 'ambiance_delete' ? 'delete' : 'update';
    const edge = packet.type === 'ambiance_resize' ? packet.edge : undefined;
    const field = property ?? (edge ? (Object.keys(EDGE_FOR_ACTION) as AmbianceEdgeAction[]).find((key) => EDGE_FOR_ACTION[key] === edge)
      : packet.type === 'ambiance_slide' ? (packet.axis === 'x' ? 'slideX' : 'slideY') : undefined);
    const requestId = ambianceRequests.begin(kind, 'ambianceId' in packet ? packet.ambianceId : null, field, value);
    deps.send({ ...packet, requestId });
  }

  function selectedAmbiance(): AmbianceRegion | null {
    const canonical = selectedAmbianceId ? deps.state.ambiances.get(selectedAmbianceId) : undefined;
    if (!canonical) return null;
    // Pending input belongs to the editor, never the server-owned world snapshot.
    const preview = { ...canonical };
    for (const update of ambianceRequests.operations) {
      if (update.objectId === canonical.id && update.property && update.value !== undefined) Object.assign(preview, { [update.property]: update.value });
    }
    return preview;
  }

  function ambianceTypeTitle(soundId: string): string {
    return getPropertyOptions(typeMetadata()).find((type) => type.id === soundId)?.label ?? soundId;
  }

  function ambianceLabel(ambiance: AmbianceRegion): string {
    return `${ambiance.name}, ${ambiance.startX}, ${ambiance.startY} to ${ambiance.endX}, ${ambiance.endY}, elevation ${ambiance.floorZ}`;
  }

  function refreshList(focusId = ambiances[listIndex - 1]?.id): void {
    ambiances = [...deps.state.ambiances.values()].sort((left, right) => left.floorZ - right.floorZ
      || left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
    if (focusId !== undefined && ambiances.length > 0) {
      listIndex = restoreMenuRowIndex(ambiances, focusId, Math.max(0, listIndex - 1)) + 1;
    } else listIndex = 0;
  }

  function listEntries() {
    return [
      definition('add'),
      ...ambiances.map((ambiance) => ({
        label: ambianceLabel(ambiance),
        tooltip: `${ambianceLabel(ambiance)}. ${ambianceTypeTitle(ambiance.soundId)}, ${ambiance.volume} percent volume, fade distance ${ambiance.fadeDistance}. Press Enter to edit this ambiance.`,
      })),
    ];
  }

  function actionEntries(ambiance: AmbianceRegion | null): MenuEntry<AmbianceAction>[] {
    return actionRows().map((entry) => {
      if (!ambiance) return { ...entry };
      if (entry.id === 'type') return { ...entry, label: formatPropertyRow(entry.label, ambianceTypeTitle(ambiance.soundId)) };
      if (entry.id === 'name') return { ...entry, label: formatPropertyRow(entry.label, ambiance.name) };
      if (entry.id === 'startX') return { ...entry, label: formatPropertyRow(entry.label, ambiance.startX) };
      if (entry.id === 'startY') return { ...entry, label: formatPropertyRow(entry.label, ambiance.startY) };
      if (entry.id === 'endX') return { ...entry, label: formatPropertyRow(entry.label, ambiance.endX) };
      if (entry.id === 'endY') return { ...entry, label: formatPropertyRow(entry.label, ambiance.endY) };
      if (entry.id === 'slideX') return { ...entry, label: formatPropertyRow(entry.label, `${ambiance.startX} to ${ambiance.endX}`) };
      if (entry.id === 'slideY') return { ...entry, label: formatPropertyRow(entry.label, `${ambiance.startY} to ${ambiance.endY}`) };
      if (entry.id === 'volume') return { ...entry, label: formatPropertyRow(entry.label, `${formatSteppedNumber(ambiance.volume, definition('volume').range!.step!)} percent`) };
      if (entry.id === 'fadeDistance') return { ...entry, label: formatPropertyRow(entry.label, `${formatSteppedNumber(ambiance.fadeDistance, definition('fadeDistance').range!.step!)} squares`) };
      return entry;
    });
  }

  function announceCurrentAction(): void {
    const ambiance = selectedAmbiance();
    if (!ambiance) return;
    const entries = actionEntries(ambiance);
    deps.announceMenuEntry(ambiance.name, entries[index]?.label ?? entries[0].label);
  }

  function returnToRoot(): void {
    ambianceRequests.reset();
    adding = false;
    selectedAmbianceId = null;
    editingProperty = null;
    index = 0;
    if (deps.onBackToRoot) deps.onBackToRoot();
    else deps.state.mode = 'worldBuilder';
  }

  function handleStaleSelection(): void {
    openList(selectedAmbianceId);
    deps.updateStatus('Ambiance no longer exists.');
    deps.cancel();
  }

  function openActions(ambiance: AmbianceRegion): void {
    ambianceRequests.reset();
    selectedAmbianceId = ambiance.id;
    refreshList(ambiance.id);
    editingProperty = null;
    index = 0;
    deps.state.mode = 'worldBuilderAmbianceActions';
    deps.announceMenuEntry(ambiance.name, actionEntries(ambiance)[0].label);
  }

  function hasPermission(): boolean {
    if (deps.hasPermission(AMBIANCE_PERMISSION)) {
      if (!deps.state.serverCapabilities.includes('builder_action_ids')) {
        deps.updateStatus('Update this server to edit ambiances.');
        deps.state.mode = 'normal';
        deps.cancel();
        return false;
      }
      if (builderField(deps.state.builderCatalog, 'ambiance', 'add') && actionRows().length) return true;
      deps.updateStatus('Ambiance builder definitions are unavailable. Reconnect to update them.');
      deps.state.mode = 'normal';
      deps.cancel();
      return false;
    }
    deps.updateStatus('World Builder permission required.');
    deps.state.mode = 'normal';
    deps.cancel();
    return false;
  }

  function openList(focusId: string | null = null): void {
    ambianceRequests.reset();
    if (!hasPermission()) return;
    if (focusId === null) listIndex = 0;
    refreshList(focusId ?? undefined);
    adding = false;
    deleting = false;
    selectedAmbianceId = null;
    editingProperty = null;
    deps.setReplaceTextOnNextType(false);
    deps.state.mode = 'worldBuilderAmbianceList';
    deps.announceMenuEntry('Ambiances', listEntries()[listIndex].label);
  }

  function reconcileWorld(): void {
    if (deps.state.mode === 'worldBuilderAmbianceList') refreshList();
    else if (deps.state.mode === 'worldBuilderAmbianceActions' || deps.state.mode === 'worldBuilderAmbianceEdit') {
      if (selectedAmbianceId && !deps.state.ambiances.has(selectedAmbianceId) && !deleting) handleStaleSelection();
      else refreshList(selectedAmbianceId ?? undefined);
    }
  }

  function handleList<T extends string>(
    code: string,
    key: string,
    entries: readonly MenuEntry<T>[],
    onSelect: (entry: T) => void,
    onCancel: () => void,
    tooltip: (entry: MenuEntry<T>) => string | undefined = (entry) => entry.tooltip,
  ): void {
    if (entries.length === 0) {
      onCancel();
      deps.cancel();
      return;
    }
    const control = handleMenuRowKey(code, key, entries, index, {
      label: (entry) => entry.label, tooltip, updateStatus: deps.updateStatus, blip: deps.blip,
    });
    if (control.type === 'move') {
      index = control.index;
    } else if (control.type === 'select') {
      onSelect(entries[index].id);
    } else if (control.type === 'cancel') {
      onCancel();
      deps.cancel();
    }
  }

  function sendUpdate(
    ambianceId: string,
    property: AmbianceUpdateProperty,
    value: string | number,
  ): boolean {
    const latest = deps.state.ambiances.get(ambianceId);
    if (!latest) {
      handleStaleSelection();
      return false;
    }
    if (property === 'name') {
      sendAmbiance({ type: 'ambiance_update', ambianceId, name: String(value) }, property, value);
    } else if (property === 'soundId') {
      sendAmbiance({ type: 'ambiance_update', ambianceId, soundId: String(value) }, property, value);
    } else if (property === 'volume') {
      sendAmbiance({ type: 'ambiance_update', ambianceId, volume: Number(value) }, property, value);
    } else {
      sendAmbiance({ type: 'ambiance_update', ambianceId, fadeDistance: Number(value) }, property, value);
    }
    return true;
  }

  function handleListInput(code: string, key: string): void {
    if (!hasPermission()) return;
    refreshList();
    const entries = listEntries();
    const control = handleMenuRowKey(code, key, entries, listIndex, {
      label: (entry) => entry.label, tooltip: (entry) => entry.tooltip,
      updateStatus: deps.updateStatus, blip: deps.blip,
    });
    if (control.type === 'move') listIndex = control.index;
    else if (control.type === 'cancel') { returnToRoot(); deps.cancel(); }
    else if (control.type === 'select' && !adding) {
      const ambiance = ambiances[listIndex - 1];
      if (ambiance) openActions(ambiance);
      else {
        adding = true;
        sendAmbiance({ type: 'ambiance_add' });
      }
    }
  }

  function handleActions(code: string, key: string): void {
    const editorSession = ambianceRequests.session;
    if (deleting) {
      if (code === 'Escape') { openList(selectedAmbianceId); deps.cancel(); }
      return;
    }
    const ambiance = selectedAmbiance();
    if (!ambiance) {
      handleStaleSelection();
      return;
    }
    const entries = actionEntries(ambiance);
    const currentAction = entries[index]?.id;

    if (isAmbianceEdgeAction(currentAction) && (code === 'ArrowLeft' || code === 'ArrowRight')) {
      if (!hasPermission()) return;
      sendAmbiance({
        type: 'ambiance_resize',
        ambianceId: ambiance.id,
        edge: EDGE_FOR_ACTION[currentAction],
        delta: code === 'ArrowLeft' ? -1 : 1,
      });
      return;
    }
    if (isAmbianceSlideAction(currentAction) && (code === 'ArrowLeft' || code === 'ArrowRight')) {
      if (!hasPermission()) return;
      sendAmbiance({
        type: 'ambiance_slide',
        ambianceId: ambiance.id,
        axis: currentAction === 'slideX' ? 'x' : 'y',
        delta: code === 'ArrowLeft' ? -1 : 1,
      });
      return;
    }
    if (currentAction === 'type') {
      if (types.length === 0 && ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(code)) {
        deps.updateStatus('No ambiance types are configured.');
        deps.cancel();
        return;
      }
      const adjustment = adjustPropertyValue(code, ambiance.soundId, typeMetadata());
      if (adjustment) {
        if (!hasPermission()) return;
        const nextSoundId = String(adjustment.value);
        if (!sendUpdate(ambiance.id, 'soundId', nextSoundId)) return;
        return;
      }
    }
    if (currentAction === 'volume' || currentAction === 'fadeDistance') {
      const adjustment = adjustPropertyValue(
        code,
        ambiance[currentAction],
        propertyMetadata(currentAction),
      );
      if (adjustment) {
        if (!hasPermission()) return;
        const value = Number(adjustment.value);
        if (value === ambiance[currentAction]) {
          announcePropertyValue(deps.updateStatus, adjustment.value, propertyMetadata(currentAction));
          deps.cancel();
          return;
        }
        if (!sendUpdate(ambiance.id, currentAction, value)) return;
        return;
      }
    }
    handleList(code, key, entries, (action) => {
      const current = selectedAmbiance();
      if (!current) {
        handleStaleSelection();
        return;
      }
      if (action === 'type') {
        if (types.length === 0) {
          deps.updateStatus('No ambiance types are configured.');
          deps.cancel();
          return;
        }
        deps.openOptionSelector({
          title: 'Ambiance type',
          options: getPropertyOptions(typeMetadata()),
          selectedId: current.soundId,
          propertyHelp: () => describePropertyHelp(definition('type').label, typeMetadata(), true),
          onSelect: (soundId) => {
            if (editorSession !== ambianceRequests.session) return;
            if (!hasPermission()) return;
            if (!sendUpdate(current.id, 'soundId', soundId)) return;
            deps.state.mode = 'worldBuilderAmbianceActions';
          },
          onCancel: () => {
            if (editorSession !== ambianceRequests.session) return;
            if (!selectedAmbiance()) {
              handleStaleSelection();
              return;
            }
            deps.state.mode = 'worldBuilderAmbianceActions';
            announceCurrentAction();
          },
        });
        return;
      }
      if (action === 'name' || action === 'volume' || action === 'fadeDistance') {
        editingProperty = action;
        deps.state.nicknameInput = String(current[action]);
        deps.state.cursorPos = deps.state.nicknameInput.length;
        deps.setReplaceTextOnNextType(true);
        deps.state.mode = 'worldBuilderAmbianceEdit';
        deps.updateStatus(`Edit ${definition(action).label}: ${deps.state.nicknameInput}`);
        return;
      }
      if (action === 'delete') {
        deps.openConfirmation({
          prompt: `Delete ${current.name}?`,
          onConfirm: () => {
            if (editorSession !== ambianceRequests.session) return;
            if (!hasPermission()) return;
            if (!selectedAmbiance()) {
              handleStaleSelection();
              return;
            }
            deleting = true;
            deps.state.mode = 'worldBuilderAmbianceActions';
            sendAmbiance({ type: 'ambiance_delete', ambianceId: current.id });
          },
          onCancel: () => {
            if (editorSession !== ambianceRequests.session) return;
            if (!selectedAmbiance()) {
              handleStaleSelection();
              return;
            }
            deps.state.mode = 'worldBuilderAmbianceActions';
            announceCurrentAction();
          },
        });
        return;
      }
      deps.updateStatus(entries[index].tooltip ?? 'No tooltip available.');
    }, () => openList(selectedAmbianceId), (entry) => {
      if (entry.id === 'type') return describePropertyHelp(definition('type').label, typeMetadata(), true);
      if (isAmbianceEdgeAction(entry.id)) return describePropertyHelp(entry.label, definition(entry.id), true);
      if (isAmbianceSlideAction(entry.id)) return describePropertyHelp(entry.label, definition(entry.id), true);
      if (entry.id === 'name' || entry.id === 'volume' || entry.id === 'fadeDistance')
        return describePropertyHelp(editingPropertyLabel(entry.id), propertyMetadata(entry.id), true);
      return entry.tooltip;
    });
  }

  function editingPropertyLabel(property: AmbianceProperty | null): string {
    return definition(property ?? 'name').label;
  }

  function handleEdit(code: string, key: string, ctrlKey = false): void {
    const ambiance = selectedAmbiance();
    if (!ambiance || !editingProperty) {
      handleStaleSelection();
      return;
    }
    if (editingProperty !== 'name') {
      if (applyNumericPropertyKey(code, deps.state, propertyMetadata(editingProperty), {
        setReplaceTextOnNextType: deps.setReplaceTextOnNextType,
        updateStatus: deps.updateStatus,
        cue: (success) => success ? deps.blip() : deps.cancel(),
      }, ambiance[editingProperty])) return;
    }
    const action = getEditSessionAction(code);
    if (action === 'cancel') {
      editingProperty = null;
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = 'worldBuilderAmbianceActions';
      announceCurrentAction();
      deps.cancel();
      return;
    }
    if (action === 'submit') {
      const property = editingProperty;
      const label = editingPropertyLabel(property);
      const raw = deps.state.nicknameInput.trim();
      if (!hasPermission()) {
        editingProperty = null;
        deps.setReplaceTextOnNextType(false);
        return;
      }
      if (property === 'name') {
        if (!raw) {
          deps.updateStatus('Name is required.');
          deps.cancel();
          return;
        }
        if (raw.length > nameLimit()) {
          deps.updateStatus(`Name must be ${nameLimit()} characters or less.`);
          deps.cancel();
          return;
        }
        if (!sendUpdate(ambiance.id, 'name', raw)) return;
      } else {
        const parsed = validateNumericPropertyInput(
          label,
          raw,
          propertyMetadata(property),
          property === 'volume',
        );
        if (!parsed.ok) {
          deps.updateStatus(parsed.message);
          deps.cancel();
          return;
        }
        if (!sendUpdate(ambiance.id, property, parsed.value)) return;
      }
      editingProperty = null;
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = 'worldBuilderAmbianceActions';
      return;
    }
    deps.applyTextInputEdit(
      code,
      key,
      (definition(editingProperty).maxLength ?? 10),
      ctrlKey,
      true,
    );
  }

  function handleActionResult(message: {
    ok: boolean;
    action: 'add' | 'resize' | 'slide' | 'update' | 'delete';
    message: string;
    ambianceId?: string | null;
    requestId?: string;
  }): void {
    const operation = ambianceRequests.takeResult(message.requestId);
    if (!operation) return;
    if (operation.objectId && operation.objectId !== selectedAmbianceId) return;
    const inEditor = deps.state.mode === 'worldBuilderAmbianceActions' || deps.state.mode === 'worldBuilderAmbianceEdit';
    if (operation.kind === 'add' ? deps.state.mode !== 'worldBuilderAmbianceList' : !inEditor) return;
    const newer = ambianceRequests.operations.some((entry) => entry.objectId === operation.objectId
      && entry.property === operation.property && entry.sequence > operation.sequence);
    if (newer) return;
    const openAdded = message.action === 'add' && adding && deps.state.mode === 'worldBuilderAmbianceList';
    if (message.action === 'add') adding = false;
    const returnAfterDelete = message.action === 'delete' && deleting
      && deps.state.mode === 'worldBuilderAmbianceActions' && message.ambianceId === selectedAmbianceId;
    if (message.action === 'delete') deleting = false;
    if (!message.ok) {
      deps.updateStatus(message.message);
      deps.cancel();
      return;
    }
    const selectedProperty = deps.state.mode === 'worldBuilderAmbianceEdit' ? editingProperty
      : actionEntries(selectedAmbiance())[index]?.id === 'type' ? 'soundId' : actionEntries(selectedAmbiance())[index]?.id;
    if (operation.kind === 'update' && operation.property && selectedProperty !== operation.property) {
      deps.confirm();
      return;
    }
    announcePropertyValue(deps.updateStatus, message.message);
    deps.confirm();
    if (openAdded && message.ambianceId) {
      const ambiance = deps.state.ambiances.get(message.ambianceId);
      if (ambiance) openActions(ambiance);
    }
    if (returnAfterDelete) openList(selectedAmbianceId);
  }

  return {
    setTypes(next: AmbianceType[]) {
      types = [...next];
      ambianceRequests.reset();
    },
    openList,
    reconcileWorld,
    handleList: handleListInput,
    handleActions,
    handleEdit,
    getEditingPropertyLabel() {
      return editingPropertyLabel(editingProperty);
    },
    handleActionResult,
  };
}

export type AmbianceBuilderController = ReturnType<typeof createAmbianceBuilderController>;
