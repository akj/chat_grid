import { createAuthoringRequests } from './authoringRequests';
import { handleMenuRowKey, restoreMenuRowIndex } from './listController';
import { getEditSessionAction } from './editSession';
import { builderField, builderRows } from './builderDefinitions';
import type { BuilderField } from '../state/builderCatalog';
import { describePropertyHelp, formatPropertyRow } from './propertyControls';
import type { NamedRegion } from '../state/gameState';
import type { WorldBuilderDeps } from './worldBuilderController';

type Action = 'name' | 'startX' | 'startY' | 'endX' | 'endY' | 'slideX' | 'slideY' | 'delete';
const EDGES = { startX: 'west', endX: 'east', startY: 'south', endY: 'north' } as const;

/** Build the existing accessible menu and text flows for named rectangles. */
export function createRegionBuilderController(deps: WorldBuilderDeps, onBack: () => void) {
  let index = 0;
  let selectedId: string | null = null;
  let listIndex = 0;
  let regions: NamedRegion[] = [];
  let adding = false;
  let deleting = false;
  const regionRequests = createAuthoringRequests<Exclude<Action, 'delete'>>('region', { concurrent: true });
  type RegionWrite = Extract<Parameters<WorldBuilderDeps['send']>[0], { type: `region_${string}` }>;

  function sendRegion(packet: RegionWrite, value?: string): void {
    const kind = packet.type === 'region_add' ? 'add' : packet.type === 'region_delete' ? 'delete' : 'update';
    const edge = packet.type === 'region_resize' ? packet.edge : undefined;
    const field = value !== undefined ? 'name' : edge ? (Object.keys(EDGES) as (keyof typeof EDGES)[]).find((key) => EDGES[key] === edge)
      : packet.type === 'region_slide' ? (packet.axis === 'x' ? 'slideX' : 'slideY') : undefined;
    const requestId = regionRequests.begin(kind, 'regionId' in packet ? packet.regionId : null, field, value);
    deps.send({ ...packet, requestId });
  }

  function definition(id: string): BuilderField {
    return builderField(deps.state.builderCatalog, 'region', id)!;
  }

  function actionRows() {
    return builderRows(deps.state.builderCatalog, 'region', 'existing') as (BuilderField & { id: Action })[];
  }

  function maxLength(): number { return definition('name').maxLength!; }

  function allowed(): boolean {
    if (deps.hasPermission('world.structure.edit')) {
      if (!deps.state.serverCapabilities.includes('builder_action_ids')) {
        deps.updateStatus('Update this server to edit regions.');
        deps.state.mode = 'normal';
        deps.cancel();
        return false;
      }
      if (builderField(deps.state.builderCatalog, 'region', 'add') && actionRows().length) return true;
      deps.state.mode = 'normal';
      deps.updateStatus('Region builder definitions are unavailable. Reconnect to update them.');
      deps.cancel();
      return false;
    }
    deps.state.mode = 'normal';
    deps.updateStatus('World Builder permission required.');
    deps.cancel();
    return false;
  }

  function current(): NamedRegion | null {
    const region = selectedId ? deps.state.regions.get(selectedId) : undefined;
    if (region) {
      const preview = { ...region };
      for (const operation of regionRequests.operations) {
        if (operation.objectId === region.id && operation.property === 'name' && typeof operation.value === 'string') preview.name = operation.value;
      }
      return preview;
    }
    openList(selectedId);
    deps.updateStatus('Region no longer exists.');
    deps.cancel();
    return null;
  }

  function actionEntries(region: NamedRegion) {
    return actionRows().map((entry) => ({
      ...entry,
      label: entry.id === 'name' ? formatPropertyRow(definition('name').label, region.name)
        : entry.id in EDGES ? formatPropertyRow(entry.label, region[entry.id as keyof typeof EDGES])
          : entry.id === 'slideX' ? formatPropertyRow(entry.label, `${region.startX} to ${region.endX}`)
            : entry.id === 'slideY' ? formatPropertyRow(entry.label, `${region.startY} to ${region.endY}`) : entry.label,
    }));
  }

  function openActions(region: NamedRegion): void {
    regionRequests.reset();
    selectedId = region.id;
    refreshList(region.id);
    index = 0;
    deps.state.mode = 'worldBuilderRegionActions';
    deps.announceMenuEntry(region.name, actionEntries(region)[0].label);
  }

  function label(region: NamedRegion): string {
    return `${region.name}, ${region.startX}, ${region.startY} to ${region.endX}, ${region.endY}, elevation ${region.floorZ}`;
  }

  function refreshList(focusId = regions[listIndex - 1]?.id): void {
    regions = [...deps.state.regions.values()].sort((left, right) => left.floorZ - right.floorZ
      || left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
    if (focusId !== undefined && regions.length > 0) {
      listIndex = restoreMenuRowIndex(regions, focusId, Math.max(0, listIndex - 1)) + 1;
    } else listIndex = 0;
  }

  function listEntries() {
    return [
      definition('add'),
      ...regions.map((region) => ({ label: label(region), tooltip: 'Press Enter to edit this region.' })),
    ];
  }

  function openList(focusId: string | null = null): void {
    regionRequests.reset();
    if (!allowed()) return;
    if (focusId === null) listIndex = 0;
    refreshList(focusId ?? undefined);
    adding = false;
    deleting = false;
    selectedId = null;
    deps.setReplaceTextOnNextType(false);
    deps.state.mode = 'worldBuilderRegionList';
    deps.announceMenuEntry('Regions', listEntries()[listIndex].label);
  }

  function reconcileWorld(): void {
    if (deps.state.mode === 'worldBuilderRegionList') refreshList();
    else if (deps.state.mode === 'worldBuilderRegionActions' || deps.state.mode === 'worldBuilderRegionEdit') {
      if (!deleting && !current()) return;
      refreshList(selectedId ?? undefined);
    }
  }

  function handleMenu<T extends { label: string }>(
    code: string, key: string, entries: readonly T[], select: (entry: T) => void, back: () => void,
    tooltip: (entry: T) => string | undefined,
  ): void {
    const control = handleMenuRowKey(code, key, entries, index, {
      label: (entry) => entry.label, tooltip, updateStatus: deps.updateStatus, blip: deps.blip,
    });
    if (control.type === 'move') {
      index = control.index;
    } else if (control.type === 'select') select(entries[index]);
    else if (control.type === 'cancel') { back(); deps.cancel(); }
  }

  function handleList(code: string, key: string): void {
    if (!allowed()) return;
    refreshList();
    const entries = listEntries();
    const control = handleMenuRowKey(code, key, entries, listIndex, {
      label: (entry) => entry.label, tooltip: (entry) => entry.tooltip,
      updateStatus: deps.updateStatus, blip: deps.blip,
    });
    if (control.type === 'move') listIndex = control.index;
    else if (control.type === 'cancel') {
      regionRequests.reset();
      adding = false;
      onBack();
      deps.cancel();
    } else if (control.type === 'select' && !adding) {
      const region = regions[listIndex - 1];
      if (region) openActions(region);
      else {
        adding = true;
        sendRegion({ type: 'region_add' });
      }
    }
  }

  function handleActions(code: string, key: string): void {
    const editorSession = regionRequests.session;
    if (!allowed()) return;
    if (deleting) {
      if (code === 'Escape') { openList(selectedId); deps.cancel(); }
      return;
    }
    const region = current();
    if (!region) return;
    const entries = actionEntries(region);
    const action: Action = entries[index].id;
    if (code === 'ArrowLeft' || code === 'ArrowRight') {
      const delta = code === 'ArrowRight' ? 1 : -1;
      if (action in EDGES) sendRegion({ type: 'region_resize', regionId: region.id, edge: EDGES[action as keyof typeof EDGES], delta });
      else if (action === 'slideX' || action === 'slideY') sendRegion({ type: 'region_slide', regionId: region.id, axis: action === 'slideX' ? 'x' : 'y', delta });
      return;
    }
    handleMenu(code, key, entries, (entry) => {
      if (entry.id === 'name') {
        deps.state.nicknameInput = region.name;
        deps.state.cursorPos = region.name.length;
        deps.setReplaceTextOnNextType(true);
        deps.state.mode = 'worldBuilderRegionEdit';
        deps.updateStatus(`Edit ${definition('name').label.toLowerCase()}: ${region.name}`);
      } else if (entry.id === 'delete') {
        deps.openConfirmation({
          prompt: `Delete ${region.name}?`,
          onConfirm: () => {
            if (editorSession !== regionRequests.session) return;
            if (!allowed() || !current()) return;
            deleting = true;
            deps.state.mode = 'worldBuilderRegionActions';
            sendRegion({ type: 'region_delete', regionId: region.id });
          },
          onCancel: () => {
            if (editorSession !== regionRequests.session) return;
            const latest = current();
            if (latest) openActions(latest);
          },
        });
      } else deps.updateStatus('Use Left or Right to adjust by one square.');
    }, () => openList(selectedId), (entry) => {
      if (entry.id === 'delete') return entry.tooltip;
      return describePropertyHelp(definition(entry.id).label, definition(entry.id), true);
    });
  }

  function handleEdit(code: string, key: string, ctrlKey = false): void {
    if (!allowed()) return;
    const region = current();
    if (!region) return;
    const action = getEditSessionAction(code);
    if (action === 'cancel') {
      deps.setReplaceTextOnNextType(false);
      openActions(region);
      deps.cancel();
    } else if (action === 'submit') {
      const name = deps.state.nicknameInput.trim();
      if (!name || name.length > maxLength()) {
        deps.updateStatus(`${definition('name').label} must contain 1 to ${maxLength()} characters.`);
        deps.cancel();
        return;
      }
      sendRegion({ type: 'region_update', regionId: region.id, name }, name);
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = 'worldBuilderRegionActions';
    } else deps.applyTextInputEdit(code, key, maxLength(), ctrlKey, true);
  }

  return {
    openList, reconcileWorld, handleList, handleActions, handleEdit,
    handleActionResult(message: { ok: boolean; action: string; message: string; regionId?: string; requestId?: string }) {
      const operation = regionRequests.takeResult(message.requestId);
      if (!operation) return;
      if (operation.objectId && operation.objectId !== selectedId) return;
      const inEditor = deps.state.mode === 'worldBuilderRegionActions' || deps.state.mode === 'worldBuilderRegionEdit';
      if (operation.kind === 'add' ? deps.state.mode !== 'worldBuilderRegionList' : !inEditor) return;
      const newer = regionRequests.operations.some((entry) => entry.objectId === operation.objectId
        && entry.property === operation.property && entry.sequence > operation.sequence);
      if (newer) return;
      const openAdded = message.action === 'add' && adding && deps.state.mode === 'worldBuilderRegionList';
      if (message.action === 'add') adding = false;
      const returnAfterDelete = message.action === 'delete' && deleting
        && deps.state.mode === 'worldBuilderRegionActions' && message.regionId === selectedId;
      if (message.action === 'delete') deleting = false;
      const selectedProperty = deps.state.mode === 'worldBuilderRegionEdit' ? 'name' : actionRows()[index]?.id;
      if (message.ok && operation.kind === 'update' && operation.property && selectedProperty !== operation.property) {
        deps.confirm();
        return;
      }
      deps.updateStatus(message.message);
      if (!message.ok) { deps.cancel(); return; }
      deps.confirm();
      if (openAdded && message.regionId) {
        const region = deps.state.regions.get(message.regionId);
        if (region) openActions(region);
      }
      if (returnAfterDelete) openList(selectedId);
    },
  };
}
