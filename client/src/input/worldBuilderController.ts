import { createAuthoringRequests } from './authoringRequests';
import { compareBuilderSortKeys } from './builderSort';
import { createBuilderFieldSession } from './builderFieldSession';
import type { IncomingMessage } from '../network/protocol';
import { builderCategoryPresent, builderField } from './builderDefinitions';
import type { BuilderField } from '../state/builderCatalog';
import { handleMenuRowKey, restoreMenuRowIndex } from './listController';
import type { GameState, StructurePreset, WallStructure } from '../state/gameState';
import type { OutgoingMessage } from '../network/protocol';
import { getEditSessionAction } from './editSession';
import type { OptionSelectorRequest } from './optionSelector';
import type { ConfirmationRequest } from './confirmationController';
import {
  applyNumericPropertyKey,
  announcePropertyValue,
  describePropertyHelp,
  formatPropertyRow,
  getPropertyOptions,
  validateNumericPropertyInput,
  type PropertyControlMetadata,
} from './propertyControls';
import { createCheckpointController } from './checkpointController';
import { createRegionBuilderController } from './regionBuilderController';
import { createTravelatorBuilderController } from './travelatorBuilderController';
import { createPlatformBuilderController } from './platformBuilderController';
import { createAmbianceBuilderController } from './ambianceBuilderController';
import type { AmbianceType } from '../state/gameState';

type MenuEntry<T extends string = string> = { id: T; label: string; tooltip?: string };

export type WorldBuilderDeps = {
  editDoors?: (wall: WallStructure, back: () => void) => void;
  state: GameState;
  hasPermission: (key: string) => boolean;
  send: (message: OutgoingMessage) => void;
  updateStatus: (message: string) => void;
  announceMenuEntry: (menu: string, option: string) => void;
  blip: () => void;
  confirm: () => void;
  cancel: () => void;
  applyTextInputEdit: (code: string, key: string, maxLength: number, ctrlKey?: boolean, allowReplaceOnNextType?: boolean) => void;
  setReplaceTextOnNextType: (value: boolean) => void;
  openOptionSelector: (request: OptionSelectorRequest) => void;
  openConfirmation: (request: ConfirmationRequest) => void;
  closeOptionSelector?: (request: OptionSelectorRequest) => boolean;
  closeConfirmation?: (request: ConfirmationRequest) => boolean;
  closeBuilderDoorSettings?: () => void;
};

const supportedRoots = new Set(['wall', 'ambiance', 'region', 'checkpoints', 'travelator', 'platform']);
type WallAction = 'type' | 'orientation' | 'setStart' | 'setEnd' | 'slide' | 'properties' | 'doors' | 'delete';
type PropertyId = 'soundTransmission' | 'occlusionLowpassHz' | 'contactSound';
const WALL_ACTION_IDS = ['type', 'orientation', 'setStart', 'setEnd', 'slide', 'properties', 'doors', 'delete'];
const PROPERTY_IDS = ['soundTransmission', 'occlusionLowpassHz', 'contactSound'];

/** Create the accessible menu controller for live wall editing. */
export function createWorldBuilderController(deps: WorldBuilderDeps) {
  function definition(id: string): BuilderField { return fields.field(id) ?? builderField(deps.state.builderCatalog, 'wall', id)!; }
  function wallActions(): (BuilderField & { id: WallAction })[] {
    return fields.fields().filter((row) => WALL_ACTION_IDS.includes(row.id)) as (BuilderField & { id: WallAction })[];
  }
  function propertyRows(): (BuilderField & { id: PropertyId })[] {
    return fields.fields().filter((row) => PROPERTY_IDS.includes(row.id)) as (BuilderField & { id: PropertyId })[];
  }
  function directions(): MenuEntry<'north' | 'south' | 'east' | 'west'>[] { return getPropertyOptions(definition('direction')).map((option) => ({ ...option, id: option.id as 'north' | 'south' | 'east' | 'west', tooltip: definition('direction').tooltip })); }
  function typeMetadata(): PropertyControlMetadata { return definition('type'); }
  function orientationMetadata(): PropertyControlMetadata { return definition('orientation'); }
  function propertyMetadata(property: PropertyId): PropertyControlMetadata { return definition(property); }

  let presets: StructurePreset[] = [];
  let index = 0;
  let selectedPreset: { id: string; label: string } | null = null;
  let wallRows: MenuEntry[] = [];
  let selectedWallId: string | null = null;
  let editingProperty: PropertyId | null = null;
  const wallRequests = createAuthoringRequests('wall', { concurrent: true });
  function sendWall(packet: Extract<OutgoingMessage, { type: 'structure_add_wall' | 'structure_delete' }>): void {
    const kind = packet.type === 'structure_add_wall' ? 'add' : 'delete';
    const requestId = wallRequests.begin(kind, 'structureId' in packet ? packet.structureId : null);
    deps.send({ ...packet, requestId });
  }

  const fields = createBuilderFieldSession({ send: deps.send, status: deps.updateStatus, cue: (ok) => ok ? deps.confirm() : deps.cancel() });
  let activeCategory: string | null = null;
  let closeOwnedPrompt: (() => boolean) | undefined;
  function openOptionSelector(request: OptionSelectorRequest): void {
    deps.openOptionSelector(request);
    closeOwnedPrompt = () => deps.closeOptionSelector?.(request) ?? false;
  }
  function openConfirmation(request: ConfirmationRequest): void {
    deps.openConfirmation(request);
    closeOwnedPrompt = () => deps.closeConfirmation?.(request) ?? false;
  }
  const childDeps = { ...deps, openOptionSelector, openConfirmation };
  function sendSetting(_wall: WallStructure, property: PropertyId | 'preset' | 'orientation', value: string | number): void {
    fields.set(property === 'preset' ? 'type' : property, value);
  }
  const checkpointController = createCheckpointController(childDeps, open);
  const regionBuilderController = createRegionBuilderController(childDeps, open);
  const travelatorBuilderController = createTravelatorBuilderController(childDeps, open);
  const platformBuilderController = createPlatformBuilderController(childDeps, open);
  const ambianceBuilderController = createAmbianceBuilderController({
    ...childDeps,
    onBackToRoot: () => open(),
  });

  function selectedWall(): WallStructure | null {
    if (!selectedWallId || !deps.state.structures.has(selectedWallId)) return null;
    return fields.entity() as WallStructure | null;
  }

  function wallLabel(wall: WallStructure): string {
    return `${wall.title}, ${wall.length} squares, ${wall.orientation}, start ${wall.startX}, ${wall.startY}, elevation ${wall.floorZ}`;
  }

  function wallActionEntries(_wall: WallStructure | null): MenuEntry<WallAction>[] {
    return wallActions().map((entry) => {
      const projected = fields.field(entry.id)!;
      return projected.value === undefined ? entry : { ...entry, label: formatPropertyRow(entry.label, fields.display(projected)) };
    });
  }

  function propertyEntries(_wall: WallStructure | null): MenuEntry<PropertyId>[] {
    return propertyRows().map((entry) => ({ ...entry, label: formatPropertyRow(entry.label, fields.display(fields.field(entry.id)!)) }));
  }

  function rootActions() {
    return (deps.state.builderCatalog.root ?? []).filter(entry => supportedRoots.has(entry.id));
  }

  /** Close an editor immediately when a pushed builder projection revokes its category. */
  function reconcileAccess(): void {
    const mode = deps.state.mode;
    if (activeCategory && builderCategoryPresent(deps.state.builderCatalog, activeCategory)) return;
    if (!activeCategory && (mode !== 'worldBuilder' || rootActions().length)) return;
    const closedPrompt = closeOwnedPrompt?.();
    closeOwnedPrompt = undefined;
    switch (activeCategory) {
      case 'wall':
        fields.reset();
        wallRequests.reset();
        deps.closeBuilderDoorSettings?.();
        break;
      case 'ambiance': ambianceBuilderController.reset(); break;
      case 'region': regionBuilderController.reset(); break;
      case 'travelator': travelatorBuilderController.reset(); break;
      case 'platform': platformBuilderController.reset(); break;
      case 'checkpoints': checkpointController.reset(); break;
    }
    activeCategory = null;
    if (!closedPrompt && !mode.startsWith('worldBuilder') && !mode.startsWith('checkpoint')
      && mode !== 'doorSettings' && mode !== 'doorSettingsEdit') return;
    deps.state.mode = 'normal';
    deps.updateStatus('World Builder access changed.');
    deps.cancel();
  }

  function open(): void {
    activeCategory = null;
    closeOwnedPrompt = undefined;
    fields.reset();
    ambianceBuilderController.reset();
    wallRequests.reset();
    if (!rootActions().length) {
      deps.updateStatus('World Builder permission required.');
      deps.cancel();
      return;
    }
    index = 0;
    deps.state.mode = 'worldBuilder';
    deps.announceMenuEntry('World Builder', rootActions()[index].label);
  }

  function openWallActions(wall: WallStructure): void {
    wallRequests.reset();
    selectedWallId = wall.id;
    index = 0;
    fields.open('wall', wall.id, undefined, () => {
      deps.state.mode = 'worldBuilderWallActions';
      deps.announceMenuEntry(wall.title, wallActionEntries(selectedWall())[0].label);
    });
  }

  function refreshWallRows(selectedId?: string, previousIndex = 0): void {
    const walls = [...deps.state.structures.values()].sort((a, b) =>
      compareBuilderSortKeys(a.sortKey ?? a.id, b.sortKey ?? b.id));
    wallRows = [
      definition('add'),
      ...walls.map((wall) => ({
        id: wall.id, label: wallLabel(wall),
        tooltip: `${wallLabel(wall)}. ${Math.round(wall.soundTransmission * 100)} percent sound transmission, ${wall.occlusionLowpassHz} hertz low-pass.`,
      })),
    ];
    index = restoreMenuRowIndex(wallRows, selectedId, previousIndex);
  }

  function openWallList(focusId?: string, keepRequests = false): void {
    fields.reset();
    if (!keepRequests) wallRequests.reset();
    if (!deps.state.serverCapabilities.includes('builder_action_ids')) {
      deps.updateStatus('Update this server to edit walls.');
      deps.state.mode = 'normal';
      deps.cancel();
      return;
    }
    if (!builderField(deps.state.builderCatalog, 'wall', 'add')) {
      deps.updateStatus('Wall builder definitions are unavailable. Reconnect to update them.');
      deps.state.mode = 'normal';
      deps.cancel();
      return;
    }
    refreshWallRows(focusId, wallRows.findIndex((row) => row.id === focusId));
    deps.state.mode = 'worldBuilderWallList';
    deps.announceMenuEntry('Walls', wallRows[index].label);
  }

  function reconcileWalls(): void {
    if (deps.state.mode === 'worldBuilderWallList') refreshWallRows(wallRows[index]?.id, index);
    else if (['worldBuilderWallActions', 'worldBuilderPropertyList', 'worldBuilderPropertyEdit'].includes(deps.state.mode)
      && selectedWallId && !deps.state.structures.has(selectedWallId)) openWallList(selectedWallId);
    else if (selectedWallId) fields.refresh();
  }

  function handleList<T extends string>(
    code: string,
    key: string,
    entries: readonly MenuEntry<T>[],
    onSelect: (entry: T) => void,
    menu: string,
    onCancel: () => void,
    tooltip: (entry: MenuEntry<T>) => string | undefined = (entry) => entry.tooltip,
  ): void {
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

  function handleRoot(code: string, key: string): void {
    index = Math.min(index, Math.max(0, rootActions().length - 1));
    handleList(code, key, rootActions(), (entry) => {
      activeCategory = entry;
      if (entry === 'checkpoints') { checkpointController.open(); return; }
      if (entry === 'travelator') { travelatorBuilderController.openList(); return; }
      if (entry === 'platform') { platformBuilderController.openList(); return; }
      if (entry === 'region') regionBuilderController.openList();
      if (entry === 'ambiance') ambianceBuilderController.openList();
      if (entry === 'wall') openWallList();
    }, 'World Builder', () => { deps.state.mode = 'normal'; });
  }

  function handlePreset(code: string, key: string): void {
    const entries = getPropertyOptions(typeMetadata()).map((option) => {
      const preset = presets.find((entry) => entry.id === option.id);
      return { ...option, tooltip: preset ? `${option.label}: ${preset.movementBlocked ? 'blocks movement' : 'can be passed through'}, ${Math.round(preset.soundTransmission * 100)} percent sound transmission, ${preset.occlusionLowpassHz} hertz low-pass.` : definition('type').tooltip };
    });
    handleList(code, key, entries, (_entry) => {
      selectedPreset = entries[index];
      index = 0;
      deps.state.mode = 'worldBuilderDirection';
      deps.announceMenuEntry('Wall side', directions()[0].label);
    }, 'Wall presets', openWallList);
  }

  function handleDirection(code: string, key: string): void {
    if (code === 'Escape') wallRequests.reset();
    if (code === 'Enter' && wallRequests.pending?.kind === 'add') return;
    handleList(code, key, directions(), (direction) => {
      if (!selectedPreset) return;
      sendWall({ type: 'structure_add_wall', preset: selectedPreset.id, direction });
    }, 'Wall side', () => {
      index = 0;
      deps.state.mode = 'worldBuilderPreset';
      deps.announceMenuEntry('Wall presets', getPropertyOptions(typeMetadata())[0]?.label ?? 'No presets');
    });
  }

  function handleWallList(code: string, key: string): void {
    handleList(code, key, wallRows, (id) => {
      if (id === 'add') {
        if (!presets.length) { deps.updateStatus('No wall presets are configured.'); deps.cancel(); return; }
        index = 0;
        deps.state.mode = 'worldBuilderPreset';
        deps.announceMenuEntry('Wall presets', getPropertyOptions(typeMetadata())[0].label);
        return;
      }
      const wall = deps.state.structures.get(id);
      if (wall) openWallActions(wall);
      else openWallList(id);
    }, 'Walls', () => open());
  }

  function handleWallActions(code: string, key: string): void {
    const editorSession = wallRequests.session;
    const wall = selectedWall();
    const entries = wallActionEntries(wall);
    const currentAction = entries[index]?.id;
    if (wall && currentAction && fields.adjust(currentAction, code)) return;
    handleList(code, key, entries, (action) => {
      const wall = selectedWall();
      if (!wall) {
        deps.updateStatus('Wall no longer exists.');
        deps.state.mode = 'normal';
        deps.cancel();
        return;
      }
      if (action === 'doors') {
        deps.editDoors?.(wall, () => {
          const current = selectedWall();
          if (current) openWallActions(current);
          else openWallList();
        });
        return;
      }
      if (action === 'properties') {
        index = 0;
        deps.state.mode = 'worldBuilderPropertyList';
        deps.announceMenuEntry(`${wall.title} properties`, propertyRows()[0].label);
        return;
      }
      if (action === 'type') {
        if (presets.length === 0) {
          deps.updateStatus('No wall presets are configured.');
          deps.cancel();
          return;
        }
        openOptionSelector({
          title: 'Wall type',
          options: getPropertyOptions(typeMetadata()),
          selectedId: wall.preset,
          propertyHelp: () => describePropertyHelp(definition('type').label, typeMetadata(), true),
          onSelect: (preset) => {
            if (editorSession !== wallRequests.session) return;
            sendSetting(wall, 'preset', preset);
            deps.state.mode = 'worldBuilderWallActions';
          },
          onCancel: () => {
            deps.state.mode = 'worldBuilderWallActions';
            deps.announceMenuEntry('Wall actions', wallActionEntries(selectedWall())[index].label);
          },
        });
        return;
      }
      if (action === 'delete') {
        openConfirmation({
          prompt: `Delete ${wall.title}${wall.doors?.length ? " and its " + wall.doors.length + " attached doors" : ""}?`,
          onConfirm: () => {
            if (editorSession !== wallRequests.session) return;
            sendWall({ type: 'structure_delete', structureId: wall.id });
            openWallList(wall.id, true);
          },
          onCancel: () => {
            index = 0;
            deps.state.mode = 'worldBuilderWallActions';
            deps.announceMenuEntry('Wall actions', wallActions()[0].label);
          },
        });
        return;
      }
      if (action === 'orientation') {
        openOptionSelector({
          title: 'Orientation',
          options: getPropertyOptions(orientationMetadata()),
          selectedId: wall.orientation,
          propertyHelp: () => describePropertyHelp(definition('orientation').label, orientationMetadata(), true),
          onSelect: (orientation) => {
            if (editorSession !== wallRequests.session) return;
            sendSetting(wall, 'orientation', orientation);
            deps.state.mode = 'worldBuilderWallActions';
          },
          onCancel: () => {
            deps.state.mode = 'worldBuilderWallActions';
            deps.announceMenuEntry('Wall actions', wallActionEntries(selectedWall())[index].label);
          },
        });
        return;
      }
      deps.updateStatus(entries[index].tooltip ?? 'No tooltip available.');
    }, 'Wall actions', () => openWallList(selectedWallId ?? undefined), (entry) => {
      const field = fields.field(entry.id);
      return field?.valueType ? describePropertyHelp(field.label, field, true) : entry.tooltip;
    });
  }

  function handlePropertyList(code: string, key: string): void {
    const entries = propertyEntries(selectedWall());
    const property = propertyRows()[index]?.id;
    if (property && fields.adjust(property, code)) return;
    handleList(code, key, entries, (property) => {
      const wall = selectedWall();
      if (!wall) return;
      editingProperty = property;
      deps.state.nicknameInput = String(wall[property]);
      deps.state.cursorPos = deps.state.nicknameInput.length;
      deps.setReplaceTextOnNextType(true);
      deps.state.mode = 'worldBuilderPropertyEdit';
      deps.updateStatus(`Edit ${propertyRows()[index].label}: ${deps.state.nicknameInput}`);
    }, 'Wall properties', () => {
      index = 0;
      deps.state.mode = 'worldBuilderWallActions';
      deps.announceMenuEntry('Wall actions', wallActions()[0].label);
    }, (entry) => describePropertyHelp(entry.label, propertyMetadata(entry.id), true));
  }

  function handlePropertyEdit(code: string, key: string, ctrlKey = false): void {
    if (editingProperty) {
      const wall = selectedWall();
      if (!wall) return;
      if (applyNumericPropertyKey(code, deps.state, propertyMetadata(editingProperty), {
        setReplaceTextOnNextType: deps.setReplaceTextOnNextType,
        updateStatus: deps.updateStatus,
        cue: (success) => success ? deps.blip() : deps.cancel(),
      }, wall[editingProperty])) return;
    }
    const action = getEditSessionAction(code);
    if (action === 'cancel') {
      index = 0;
      deps.state.mode = 'worldBuilderPropertyList';
      deps.announceMenuEntry('Wall properties', propertyRows()[0].label);
      deps.cancel();
      return;
    }
    if (action === 'submit') {
      const wall = selectedWall();
      if (!wall || !editingProperty) return;
      const raw = deps.state.nicknameInput.trim();
      let value: number | string = raw;
      if (editingProperty === 'soundTransmission' || editingProperty === 'occlusionLowpassHz') {
        const label = propertyRows().find((entry) => entry.id === editingProperty)?.label ?? editingProperty;
        const parsed = validateNumericPropertyInput(
          label,
          raw,
          propertyMetadata(editingProperty),
          editingProperty === 'occlusionLowpassHz',
        );
        if (!parsed.ok) {
          deps.updateStatus(parsed.message);
          deps.cancel();
          return;
        }
        value = parsed.value;
      }
      sendSetting(wall, editingProperty, value);
      deps.state.mode = 'worldBuilderPropertyList';
      return;
    }
    deps.applyTextInputEdit(code, key, editingProperty ? (propertyMetadata(editingProperty).maxLength ?? 10) : 0, ctrlKey, true);
  }

  return {
    setPresets(next: StructurePreset[]) {
      activeCategory = null;
      closeOwnedPrompt = undefined;
      platformBuilderController.reset();
      checkpointController.reset();
      presets = [...next];
      fields.reset();
      wallRequests.reset();
    },
    getEditingPropertyLabel() {
      return propertyRows().find((entry) => entry.id === editingProperty)?.label ?? 'Wall property';
    },
    setAmbianceTypes(next: AmbianceType[]) {
      ambianceBuilderController.setTypes(next);
    },
    open,
    openOptionSelector,
    openConfirmation,
    reconcileAccess,
    hasActions: () => rootActions().length > 0,
    handleRoot,
    handleCheckpointInput: checkpointController.handleInput,
    handleCheckpointResult: checkpointController.result,
    resetCheckpoints: checkpointController.reset,
    handlePreset,
    handleDirection,
    handleWallList,
    reconcileWalls,
    handleAuthoringResult(message: Extract<IncomingMessage, { type: 'builder_authoring_result' }>): boolean {
      return fields.result(message) || ambianceBuilderController.handleAuthoringResult(message);
    },
    reconcileAmbiances: ambianceBuilderController.reconcileWorld,
    reconcileRegions: regionBuilderController.reconcileWorld,
    handleWallActions,
    handlePropertyList,
    handlePropertyEdit,
    handleRegionList: regionBuilderController.handleList,
    handleTravelatorList: travelatorBuilderController.handleList,
    handleTravelatorActions: travelatorBuilderController.handleActions,
    handleTravelatorEdit: travelatorBuilderController.handleEdit,
    handleTravelatorActionResult: travelatorBuilderController.handleActionResult,
    handleTravelatorAuthoringResult: (message: Extract<import('../network/protocol').IncomingMessage, { type: 'travelator_authoring_result' }>) => travelatorBuilderController.handleAuthoringResult(message),
    resetTravelatorEditor: travelatorBuilderController.reset,
    reconcileTravelators: travelatorBuilderController.reconcileWorld,
    getEditingTravelatorMaxLength: travelatorBuilderController.getEditingMaxLength,
    getTravelatorTextEntry: travelatorBuilderController.getTextEntry,
    handlePlatformList: platformBuilderController.handleList,
    handlePlatformActions: platformBuilderController.handleActions,
    handlePlatformEdit: platformBuilderController.handleEdit,
    handlePlatformActionResult: platformBuilderController.handleActionResult,
    resetPlatformEditor: platformBuilderController.reset,
    reconcilePlatforms: platformBuilderController.reconcileWorld,
    getEditingPlatformMaxLength: platformBuilderController.getEditingMaxLength,
    getPlatformTextEntry: platformBuilderController.getTextEntry,
    handleRegionActions: regionBuilderController.handleActions,
    handleRegionEdit: regionBuilderController.handleEdit,
    handleRegionActionResult: regionBuilderController.handleActionResult,
    handleAmbianceList: ambianceBuilderController.handleList,
    handleAmbianceActions: ambianceBuilderController.handleActions,
    handleAmbianceEdit: ambianceBuilderController.handleEdit,
    getEditingAmbiancePropertyLabel: ambianceBuilderController.getEditingPropertyLabel,
    handleActionResult(message: {
      ok: boolean;
      action: 'add' | 'resize' | 'slide' | 'rotate' | 'update' | 'delete';
      message: string;
      structureId?: string | null;
      requestId?: string;
    }) {
      const operation = wallRequests.takeResult(message.requestId);
      if (!operation) return;
      if (operation.objectId && operation.objectId !== selectedWallId) return;
      const inEditor = ['worldBuilderWallActions', 'worldBuilderPropertyList', 'worldBuilderPropertyEdit'].includes(deps.state.mode);
      if (operation.kind === 'add' ? deps.state.mode !== 'worldBuilderDirection'
        : operation.kind === 'delete' ? deps.state.mode !== 'worldBuilderWallList' : !inEditor) return;
      const newer = wallRequests.operations.some((entry) => entry.objectId === operation.objectId
        && entry.property === operation.property && entry.sequence > operation.sequence);
      if (newer) return;
      if (!message.ok) {
        deps.updateStatus(message.message);
        deps.cancel();
        return;
      }
      const selectedProperty = deps.state.mode === 'worldBuilderPropertyEdit' ? editingProperty
        : deps.state.mode === 'worldBuilderPropertyList' ? propertyRows()[index]?.id
          : wallActions()[index]?.id === 'type' ? 'preset' : wallActions()[index]?.id;
      if (operation.kind === 'update' && operation.property && selectedProperty !== operation.property) {
        deps.confirm();
        return;
      }
      announcePropertyValue(deps.updateStatus, message.message);
      deps.confirm();
      if (message.action === 'add' && message.structureId) {
        const wall = deps.state.structures.get(message.structureId);
        if (wall) openWallActions(wall);
      }
    },
    handleAmbianceActionResult(message: {
      ok: boolean;
      action: 'add' | 'resize' | 'slide' | 'update' | 'delete';
      message: string;
      ambianceId?: string | null;
      requestId?: string;
    }) {
      ambianceBuilderController.handleActionResult(message);
    },
  };
}
