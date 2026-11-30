import { createAuthoringRequests } from './authoringRequests';
import { builderField, builderRows } from './builderDefinitions';
import type { BuilderField } from '../state/builderCatalog';
import { handleMenuRowKey, restoreMenuRowIndex } from './listController';
import { wallEdgeAnchor } from '../state/structureGeometry';
import type { GameState, StructurePreset, WallStructure } from '../state/gameState';
import type { OutgoingMessage } from '../network/protocol';
import { getEditSessionAction } from './editSession';
import { formatSteppedNumber } from './numeric';
import type { OptionSelectorRequest } from './optionSelector';
import type { ConfirmationRequest } from './confirmationController';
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
};

const ROOT_ACTIONS = [
  { id: 'walls', label: 'Walls', tooltip: 'Add a wall or edit walls at any elevation.' },
  { id: 'ambiances', label: 'Ambiances', tooltip: 'Add an ambiance or edit ambiances at any elevation.' },
  { id: 'regions', label: 'Regions', tooltip: 'Add a named region or edit regions at any elevation.' },
  { id: 'checkpoints', label: 'World checkpoints', tooltip: 'Save the authored world, preview checkpoints, or restore one.' },
  { id: 'travelators', label: 'Travelators', tooltip: 'Create or edit a moving sidewalk. Choose its direction, set its edges or slide the whole belt.' },
  { id: 'platforms', label: 'Platforms', tooltip: 'Create or edit flat platforms, including disconnected islands.' },
] as const;
type WallAction = 'type' | 'orientation' | 'setStart' | 'setEnd' | 'slide' | 'properties' | 'doors' | 'delete';
type PropertyId = 'soundTransmission' | 'occlusionLowpassHz' | 'contactSound';
const WALL_ACTION_IDS = ['type', 'orientation', 'setStart', 'setEnd', 'slide', 'properties', 'doors', 'delete'];
const PROPERTY_IDS = ['soundTransmission', 'occlusionLowpassHz', 'contactSound'];

/** Create the accessible menu controller for live wall editing. */
export function createWorldBuilderController(deps: WorldBuilderDeps) {
  function definition(id: string): BuilderField { return builderField(deps.state.builderCatalog, 'wall', id)!; }
  function wallActions(): (BuilderField & { id: WallAction })[] {
    return builderRows(deps.state.builderCatalog, 'wall', 'existing').filter((row) => WALL_ACTION_IDS.includes(row.id)) as (BuilderField & { id: WallAction })[];
  }
  function propertyRows(): (BuilderField & { id: PropertyId })[] {
    return builderRows(deps.state.builderCatalog, 'wall', 'existing').filter((row) => PROPERTY_IDS.includes(row.id)) as (BuilderField & { id: PropertyId })[];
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
  type WallProperty = PropertyId | 'preset' | 'orientation' | 'setStart' | 'setEnd' | 'slide';
  const wallRequests = createAuthoringRequests<WallProperty>('wall', { concurrent: true });
  type WallWrite = Extract<OutgoingMessage, { type: `structure_${string}` }>;

  function sendWall(packet: WallWrite, property?: WallProperty, value?: string | number): void {
    const kind = packet.type === 'structure_add_wall' ? 'add' : packet.type === 'structure_delete' ? 'delete' : 'update';
    const field = property ?? (packet.type === 'structure_resize_wall' ? (packet.endpoint === 'start' ? 'setStart' : 'setEnd') : packet.type === 'structure_slide_wall' ? 'slide' : undefined);
    const requestId = wallRequests.begin(kind, 'structureId' in packet ? packet.structureId : null, field, value);
    deps.send({ ...packet, requestId });
  }

  function sendSetting(
    wall: WallStructure,
    property: PropertyId | 'preset' | 'orientation',
    value: string | number,
  ): void {
    if (property === 'orientation') {
      sendWall({ type: 'structure_rotate_wall', structureId: wall.id, orientation: value as WallStructure['orientation'] }, property, value);
    } else {
      sendWall({ type: 'structure_update_wall', structureId: wall.id, [property]: value }, property, value);
    }
  }
  const checkpointController = createCheckpointController(deps, open);
  const regionBuilderController = createRegionBuilderController(deps, open);
  const travelatorBuilderController = createTravelatorBuilderController(deps, open);
  const platformBuilderController = createPlatformBuilderController(deps, open);
  const ambianceBuilderController = createAmbianceBuilderController({
    ...deps,
    onBackToRoot: () => open(),
  });

  function selectedWall(): WallStructure | null {
    const canonical = selectedWallId ? deps.state.structures.get(selectedWallId) : undefined;
    if (!canonical) return null;
    const preview = { ...canonical };
    for (const setting of wallRequests.operations) {
      if (setting.objectId !== canonical.id || !setting.property || setting.value === undefined) continue;
      if (setting.property === 'preset') {
        const preset = presets.find((entry) => entry.id === setting.value);
        if (preset) Object.assign(preview, preset, { id: canonical.id, preset: preset.id });
      } else Object.assign(preview, { [setting.property]: setting.value });
    }
    return preview;
  }

  function wallLabel(wall: WallStructure): string {
    return `${wall.title}, ${wall.length} squares, ${wall.orientation}, start ${wall.startX}, ${wall.startY}, elevation ${wall.floorZ}`;
  }

  function wallActionEntries(wall: WallStructure | null): MenuEntry<WallAction>[] {
    return wallActions().map((entry) => {
      if (!wall) return entry;
      if (entry.id === 'type') {
        const typeTitle = getPropertyOptions(typeMetadata()).find((preset) => preset.id === wall.preset)?.label ?? wall.title;
        return { ...entry, label: formatPropertyRow(entry.label, typeTitle) };
      }
      if (entry.id === 'setStart' || entry.id === 'setEnd') {
        const endpoint = entry.id === 'setStart' ? 'start' : 'end';
        return { ...entry, label: formatPropertyRow(entry.label, wallEdgeAnchor(wall, endpoint).join(', ')) };
      }
      if (entry.id === 'slide') {
        const horizontal = wall.orientation === 'horizontal';
        return {
          ...entry,
          label: formatPropertyRow(`${entry.label} ${horizontal ? 'vertically' : 'horizontally'}`, horizontal ? wall.startY : wall.startX),
        };
      }
      if (entry.id === 'orientation') {
        const orientation = getPropertyOptions(orientationMetadata()).find((option) => option.id === wall.orientation)?.label ?? wall.orientation;
        return { ...entry, label: formatPropertyRow(entry.label, orientation) };
      }
      return entry;
    });
  }

  function propertyEntries(wall: WallStructure | null): MenuEntry<PropertyId>[] {
    return propertyRows().map((entry) => {
      if (!wall) return entry;
      if (entry.id === 'soundTransmission') {
        return { ...entry, label: formatPropertyRow(entry.label, formatSteppedNumber(wall.soundTransmission, definition('soundTransmission').range!.step!)) };
      }
      if (entry.id === 'occlusionLowpassHz') {
        return { ...entry, label: formatPropertyRow(entry.label, `${wall.occlusionLowpassHz} hertz`) };
      }
      return { ...entry, label: formatPropertyRow(entry.label, wall.contactSound || 'none') };
    });
  }

  function rootActions() {
    return ROOT_ACTIONS.filter((entry) => entry.id === 'checkpoints'
      ? deps.hasPermission('world.checkpoint.capture') || deps.hasPermission('world.checkpoint.view')
      : entry.id === 'platforms' ? deps.hasPermission('world.platform.edit')
      : deps.hasPermission('world.structure.edit'));
  }

  function open(): void {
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
    deps.state.mode = 'worldBuilderWallActions';
    deps.announceMenuEntry(wall.title, wallActionEntries(wall)[0].label);
  }

  function refreshWallRows(selectedId?: string, previousIndex = 0): void {
    const walls = [...deps.state.structures.values()].sort((a, b) =>
      a.floorZ - b.floorZ || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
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
      if (entry === 'checkpoints') { checkpointController.open(); return; }
      if (entry === 'travelators') { travelatorBuilderController.openList(); return; }
      if (entry === 'platforms') { platformBuilderController.openList(); return; }
      if (entry === 'regions') regionBuilderController.openList();
      if (entry === 'ambiances') ambianceBuilderController.openList();
      if (entry === 'walls') openWallList();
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
    if (
      wall
      && (currentAction === 'setStart' || currentAction === 'setEnd')
      && (code === 'ArrowLeft' || code === 'ArrowRight')
    ) {
      sendWall({
        type: 'structure_resize_wall',
        structureId: wall.id,
        endpoint: currentAction === 'setStart' ? 'start' : 'end',
        delta: code === 'ArrowLeft' ? -1 : 1,
      });
      return;
    }
    if (wall && currentAction === 'slide' && (code === 'ArrowLeft' || code === 'ArrowRight')) {
      sendWall({
        type: 'structure_slide_wall',
        structureId: wall.id,
        delta: code === 'ArrowLeft' ? -1 : 1,
      });
      return;
    }
    if (wall && currentAction === 'type') {
      const adjustment = adjustPropertyValue(code, wall.preset, typeMetadata());
      if (adjustment) {
        const nextPreset = presets.find((preset) => preset.id === adjustment.value);
        if (!nextPreset) return;
        sendSetting(wall, 'preset', nextPreset.id);
        return;
      }
    }
    if (wall && currentAction === 'orientation') {
      const adjustment = adjustPropertyValue(code, wall.orientation, orientationMetadata());
      if (adjustment) {
        sendSetting(wall, 'orientation', String(adjustment.value));
        return;
      }
    }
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
        deps.openOptionSelector({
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
        deps.openConfirmation({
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
        deps.openOptionSelector({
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
      if (entry.id === 'type') return describePropertyHelp(definition('type').label, typeMetadata(), true);
      if (entry.id === 'orientation') return describePropertyHelp(definition('orientation').label, orientationMetadata(), true);
      return entry.tooltip;
    });
  }

  function handlePropertyList(code: string, key: string): void {
    const entries = propertyEntries(selectedWall());
    const property = propertyRows()[index]?.id;
    if (property && ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(code)) {
      const wall = selectedWall();
      if (!wall) return;
      const currentValue = wall[property];
      const adjustment = adjustPropertyValue(code, currentValue, propertyMetadata(property));
      if (adjustment) {
        if (property === 'soundTransmission' || property === 'occlusionLowpassHz') {
          const nextValue = Number(adjustment.value);
          if (nextValue !== wall[property]) {
            sendSetting(wall, property, nextValue);
            return;
          }
        }
        announcePropertyValue(deps.updateStatus, adjustment.value, propertyMetadata(property));
        deps.cancel();
        return;
      }
    }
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
      platformBuilderController.reset();
      checkpointController.reset();
      presets = [...next];
      wallRequests.reset();
    },
    getEditingPropertyLabel() {
      return propertyRows().find((entry) => entry.id === editingProperty)?.label ?? 'Wall property';
    },
    setAmbianceTypes(next: AmbianceType[]) {
      ambianceBuilderController.setTypes(next);
    },
    open,
    handleRoot,
    handleCheckpointInput: checkpointController.handleInput,
    handleCheckpointResult: checkpointController.result,
    resetCheckpoints: checkpointController.reset,
    handlePreset,
    handleDirection,
    handleWallList,
    reconcileWalls,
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
