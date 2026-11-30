import { createAuthoringRequests } from './authoringRequests';
import type { FootstepSet, Platform } from '../state/platformGeometry';
import type { WorldBuilderDeps } from './worldBuilderController';
import { handleMenuRowKey } from './listController';
import { getEditSessionAction } from './editSession';
import { coordinateMetadata, parseCoordinate } from './coordinateControls';
import type { MobileTextEntry } from './mobileController';
import { adjustPropertyValue, announcePropertyValue, applyNumericPropertyKey, describePropertyHelp, formatPropertyRow, formatPropertyValue, getPropertyOptions } from './propertyControls';

const PROPERTIES = [
  { id: 'name', label: 'Name', tooltip: 'Name this platform.' },
  { id: 'startX', label: 'Start X', tooltip: 'Set the west corner coordinate.' },
  { id: 'startY', label: 'Start Y', tooltip: 'Set the south corner coordinate.' },
  { id: 'endX', label: 'End X', tooltip: 'Set the east corner coordinate.' },
  { id: 'endY', label: 'End Y', tooltip: 'Set the north corner coordinate.' },
  { id: 'z', label: 'Elevation', tooltip: 'Set the height of this flat platform.' },
  { id: 'footstepSet', label: 'Footsteps', tooltip: 'Choose the footstep sounds heard when someone walks on this platform.' },
  { id: 'teleportable', label: 'Teleportable', tooltip: 'Whether list travel and item teleports may land on this platform.' },
] as const;
type Property = typeof PROPERTIES[number]['id'];
type PlatformDraft = Omit<Platform, 'id'>;

/** Edit flat platforms through the shared property, text, menu and confirmation controls. */
export function createPlatformBuilderController(deps: WorldBuilderDeps, back: () => void) {
  let index = 0;
  let selectedId: string | null = null;
  let draft: PlatformDraft | null = null;
  let editing: Property = 'name';
  const requests = createAuthoringRequests<Property>('platform');
  let platforms: Platform[] = [];
  let footstepSets: FootstepSet[] = [{ id: 'default', title: 'Default', urls: [] }];

  function reset(): void {
    requests.reset();
    draft = null;
    selectedId = null;
    platforms = [];
    index = 0;
    deps.setReplaceTextOnNextType(false);
  }

  function beginRequest(kind: 'add' | 'update' | 'delete', property?: Property, value?: string | number | boolean): string {
    return requests.begin(kind, selectedId, property, value);
  }

  function allowed(): boolean {
    if (deps.hasPermission('world.platform.edit')) return true;
    deps.state.mode = 'normal';
    deps.updateStatus('Platform editing permission required.');
    deps.cancel();
    return false;
  }

  function current(): PlatformDraft | undefined {
    return draft ?? (selectedId ? deps.state.platforms.get(selectedId) : undefined);
  }

  function metadata(property: Property) {
    const entry = PROPERTIES.find((row) => row.id === property)!;
    if (property === 'footstepSet') return {
      valueType: 'list', tooltip: entry.tooltip,
      options: footstepSets.map((set) => ({ id: set.id, label: set.title })),
    };
    if (property === 'teleportable') return { valueType: 'boolean', tooltip: entry.tooltip };
    return property === 'name' ? { valueType: 'text', tooltip: entry.tooltip, maxLength: 100 }
      : coordinateMetadata(`${entry.tooltip} Enter a signed integer. Opposite corners are normalized when saved.`);
  }

  function entries() {
    const platform = current();
    return [
      ...PROPERTIES.map((entry) => ({ ...entry, label: platform ? formatPropertyRow(entry.label, formatPropertyValue(propertyValue(platform, entry.id), metadata(entry.id))) : entry.label })),
      draft ? { id: 'create', label: 'Create platform', tooltip: 'Validate these coordinates and add the platform.' }
        : { id: 'delete', label: 'Delete platform', tooltip: 'Delete this platform after confirmation. People move to 0, 0, 0, or the lowest corner of the first remaining platform. Required item support and a remaining platform are needed.' },
    ];
  }

  function propertyValue(platform: PlatformDraft, property: Property): string | number | boolean {
    return platform[property] ?? (property === 'teleportable' ? true : 'default');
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
    platforms = [...deps.state.platforms.values()].sort((a, b) => a.z - b.z || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    index = 0;
    deps.state.mode = 'worldBuilderPlatformList';
    deps.announceMenuEntry('Platforms', listEntries()[0].label);
  }

  function listEntries() {
    return [
      { id: 'add', label: 'Add platform', tooltip: 'Enter the name, two corners and elevation for a new platform.' },
      ...platforms.map((platform) => ({ id: platform.id, label: `${platform.name}, ${platform.startX}, ${platform.startY} to ${platform.endX}, ${platform.endY}, elevation ${platform.z}`, tooltip: 'Press Enter to edit this platform.' })),
    ];
  }

  function reconcileWorld(): void {
    if (deps.state.mode === 'worldBuilderPlatformList') {
      const selectedRow = listEntries()[index]?.id;
      platforms = [...deps.state.platforms.values()].sort((a, b) => a.z - b.z || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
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
      if (rows[index].id === 'add') {
        const player = deps.state.player;
        const x = Math.round(player.x);
        const y = Math.round(player.y);
        draft = { name: 'Platform', startX: x, startY: y, endX: x, endY: y, z: player.z, footstepSet: 'default', teleportable: true };
        selectedId = null;
      } else selectedId = rows[index].id;
      index = 0;
      openActions();
    }
  }

  function setProperty(property: Property, value: string | number | boolean): void {
    if (draft) {
      draft = { ...draft, [property]: value };
      announcePropertyValue(deps.updateStatus, value, metadata(property));
      deps.blip();
      return;
    }
    if (!selectedId || requests.pending) return;
    const requestId = beginRequest('update', property, value);
    deps.send({ type: 'platform_update', platformId: selectedId, requestId, [property]: value });
  }

  function sendQueuedStep(): void {
    while (requests.hasSteps) {
      const { property, code } = requests.nextStep()!;
      const platform = current();
      if (!platform) return;
      const adjustment = adjustPropertyValue(code, propertyValue(platform, property), metadata(property));
      if (!adjustment || adjustment.hitBoundary) {
        if (PROPERTIES[index]?.id === property) deps.cancel();
        continue;
      }
      setProperty(property, adjustment.value as string | number | boolean);
      return;
    }
  }

  function handleActions(code: string, key: string): void {
    if (!allowed()) return;
    const platform = current();
    if (!platform) { openList(); deps.updateStatus('Platform no longer exists.'); return; }
    const rows = entries();
    const property = PROPERTIES[index]?.id;
    if (property) {
      const adjustment = adjustPropertyValue(code, propertyValue(platform, property), metadata(property));
      if (adjustment) {
        if (requests.pending) {
          if (requests.pending.kind === 'update') requests.queueStep(property, code);
        } else if (adjustment.hitBoundary) deps.cancel();
        else setProperty(property, adjustment.value as string | number | boolean);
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
        if (property === 'teleportable') {
          setProperty(property, !Boolean(propertyValue(platform, property)));
          return;
        }
        if (property === 'footstepSet') {
          const selectorSession = requests.session;
          deps.openOptionSelector({
            title: 'Footsteps',
            options: getPropertyOptions(metadata(property)),
            selectedId: String(propertyValue(platform, property)),
            propertyHelp: () => describePropertyHelp('Footsteps', metadata(property), true),
            onSelect: (value) => {
              if (selectorSession !== requests.session || !allowed()) return;
              deps.state.mode = 'worldBuilderPlatformActions';
              setProperty(property, value);
            },
            onCancel: () => {
              if (selectorSession === requests.session) openActions();
            },
          });
          return;
        }
        editing = property;
        deps.state.nicknameInput = String(platform[property]);
        deps.state.cursorPos = deps.state.nicknameInput.length;
        deps.setReplaceTextOnNextType(true);
        deps.state.mode = 'worldBuilderPlatformEdit';
        deps.updateStatus(`Edit ${PROPERTIES[index].label}: ${deps.state.nicknameInput}`);
      } else if (draft) {
        const requestId = beginRequest('add');
        deps.send({ type: 'platform_add', ...draft, requestId });
      } else if (selectedId) {
        const id = selectedId;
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
          deps.send({ type: 'platform_delete', platformId: id, requestId });
        }, onCancel: () => { if (confirmationSession === requests.session) openActions(); } });
      }
    }
  }

  function handleEdit(code: string, key: string, ctrlKey = false): void {
    if (!allowed()) return;
    const platform = current();
    if (!platform) { openList(); return; }
    if (editing !== 'name' && editing !== 'teleportable' && applyNumericPropertyKey(code, deps.state, metadata(editing), {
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
      const parsed = editing === 'name' ? (raw.length > 0 && raw.length <= 100 ? { ok: true as const, value: raw } : { ok: false as const, message: 'Name must contain 1 to 100 characters.' })
        : parseCoordinate(PROPERTIES[index].label, raw);
      if (!parsed.ok) { deps.updateStatus(parsed.message); deps.cancel(); return; }
      setProperty(editing, parsed.value);
      deps.setReplaceTextOnNextType(false);
      deps.state.mode = 'worldBuilderPlatformActions';
    } else deps.applyTextInputEdit(code, key, editing === 'name' ? 100 : 8, ctrlKey, true);
  }

  return {
    openList, handleList, handleActions, handleEdit, reset, reconcileWorld,
    setFootstepSets(next: FootstepSet[]) {
      footstepSets = next.length ? next : [{ id: 'default', title: 'Default', urls: [] }];
    },
    getEditingMaxLength: () => editing === 'name' ? 100 : 8,
    getTextEntry: (): MobileTextEntry => ({
      label: PROPERTIES.find((entry) => entry.id === editing)!.label,
      value: deps.state.nicknameInput,
      maxLength: editing === 'name' ? 100 : 8,
      inputMode: 'text',
      submitLabel: 'Save',
    }),
    handleActionResult(message: { ok: boolean; message: string; platformId?: string; requestId?: string }) {
      const operation = requests.takeResult(message.requestId);
      if (!operation) return;
      const inEditor = deps.state.mode === 'worldBuilderPlatformActions' || deps.state.mode === 'worldBuilderPlatformEdit';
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
        const platform = operation.objectId ? deps.state.platforms.get(operation.objectId) : undefined;
        const value = platform?.[operation.property];
        if (value !== undefined && platform && PROPERTIES[index]?.id === operation.property) {
          const boundsChanged = value !== operation.value && ['startX', 'startY', 'endX', 'endY'].includes(operation.property);
          const axis = operation.property.endsWith('X') ? 'X' : 'Y';
          announcePropertyValue(deps.updateStatus, boundsChanged ? `${platform[`start${axis}`]} to ${platform[`end${axis}`]}` : value, metadata(operation.property));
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
