import { type CommandAccess, type IncomingMessage, type MovementPolicy } from './protocol';
import { gridCommandDenial } from '../input/mainModeCommands';
import { setGridHearingRadius } from '../state/gameState';
import type { BuilderCatalog } from '../state/builderCatalog';
import type { DoorActionTarget } from '../state/doorActions';
import { legacyPlatforms, type Platform } from '../state/platformGeometry';
import { type NamedRegion, type Travelator, type Incline, type AmbianceRegion, type AmbianceType, type StructurePreset, type WallStructure, type WorldItem } from '../state/gameState';
import { type WorldSoundSource } from '../audio/worldAudio';
import { announcePropertyValue } from '../input/propertyControls';
import { resolveWorldItemSourcePosition } from '../audio/worldItemPosition';
import { worldItemAcousticZoneId } from '../audio/acousticZones';

/**
 * Dependency contract for creating a message handler without hard-coupling to `main.ts`.
 */
type MessageHandlerDeps = {
  handleWorldReadout?: (message: Extract<IncomingMessage, { type: 'world_readout_result' }>) => void;
  handleLocationArrival?: (message: Extract<IncomingMessage, { type: 'location_arrival' }>) => void;
  handleLocalPosition?: (message: Extract<IncomingMessage, { type: 'update_position' }>) => void;
  handleMovementLanding?: (movement: 'walk' | 'travelator') => void;
  handleChatSubmitResult?: (message: Extract<IncomingMessage, { type: 'chat_submit_result' }>) => void;
  handleElevatorStatus?: (message: Extract<IncomingMessage, { type: 'item_elevator_status' }>) => void;
  getWorldGridSize: () => number;
  setWorldGridSize: (size: number) => void;
  setStructurePresets: (presets: StructurePreset[]) => void;
  setAmbianceTypes: (types: AmbianceType[]) => void;
  refreshStructureGeometry: () => void;
  setElevatorAcoustics?: (barrier: { soundTransmission: number; occlusionLowpassHz: number }) => void;
  setMovementTickMs: (value: number) => void;
  setMovementPolicy?: (policy: MovementPolicy) => void;
  setConnecting: (value: boolean) => void;
  rendererSetGridSize: (size: number) => void;
  applyServerItemUiDefinitions: (defs: unknown) => boolean;
  state: {
    builderCatalog: BuilderCatalog;
    checkpointUi?: import('./protocol').CheckpointUi;
    facingLabels?: Record<string, string>;
    commandAccess?: CommandAccess;
    userActions?: import('../state/gameState').GameState['userActions'];
    serverCapabilities?: string[];
    textPolicy?: import('../state/gameState').TextPolicy;
    addItemTypeIndex: number;
    player: { id: string | null; nickname: string; x: number; y: number; z: number; facingDeg: number; acousticZoneId: string; ridingTravelatorId?: string | null };
    running: boolean;
    peers: Map<string, { id: string; userId?: string | null; nickname: string; x: number; y: number; z: number; facingDeg: number; acousticZoneId: string; ridingTravelatorId?: string | null }>;
    items: Map<string, WorldItem>;
    structures: Map<string, WallStructure>;
    doorActions: DoorActionTarget[];
    platforms: Map<string, Platform>;
    ambiances: Map<string, AmbianceRegion>;
    regions: Map<string, NamedRegion>;
    travelators: Map<string, Travelator>;
    inclines: Map<string, Incline>;
    mode: string;
    selectedItemId: string | null;
    itemPropertyKeys: string[];
    itemPropertyIndex: number;
    elevatorItemId: string | null;
  };
  dom: {
    connectButton: HTMLElement;
    disconnectButton: HTMLElement;
    focusGridButton: HTMLElement;
    canvas: HTMLCanvasElement;
    instructions: HTMLElement;
  };
  peerManager: {
    ensurePeer: (id: string, user: { id: string; userId?: string | null; nickname: string; x: number; y: number; z: number; facingDeg: number; acousticZoneId: string }) => unknown;
    setPeerPosition: (id: string, x: number, y: number, z: number, acousticZoneId: string) => void;
    setListenerPosition: (x: number, y: number, z: number) => void;
    setPeerNickname: (id: string, nickname: string) => void;
    removePeer: (id: string) => void;
  };
  refreshAudioSubscriptions: (force?: boolean) => Promise<void>;
  refreshAcousticModel: () => void;
  cleanupItemAudio: (itemId: string) => void;
  applyAudioLayerState: () => Promise<void>;
  gameLoop: () => void;
  playWorldSound: (url: string, source: WorldSoundSource) => void;
  playWorldSoundSequence: (urls: string[], source: WorldSoundSource) => void;
  handleItemActionResultStatus: (message: Extract<IncomingMessage, { type: 'item_action_result' }>) => boolean;
  handleItemBehaviorIncomingMessage: (message: IncomingMessage) => boolean;
  handleItemBehaviorPeerLeft: (senderId: string) => void;
  getAudioLayers: () => { world: boolean; item: boolean };
  pushChatMessage: (message: string) => void;
  classifySystemMessageSound: (message: string) => 'logon' | 'logout' | 'notify' | null;
  ACTION_SOUND_URL: string;
  CHAT_SOUND_URL: string;
  PRIVATE_SOUND_URL: string;
  SYSTEM_SOUND_URLS: { logon: string; logout: string; notify: string };
  playSample: (url: string, gain?: number) => void;
  updateStatus: (message: string) => void;
  audioUiBlip: () => void;
  audioUiConfirm: () => void;
  audioUiCancel: () => void;
  recomputeActiveItemPropertyKeys: (itemId: string) => void;
  getItemPropertyValue: (item: WorldItem, key: string) => string;
  getItemById: (itemId: string) => WorldItem | undefined;
  shouldAnnounceItemPropertyEcho: (itemId: string) => boolean;
  playLocateToneAt: (x: number, y: number, z: number) => void;
  resolveIncomingSoundUrl: (url: string) => string;
  handleAuthRequired: (message: Extract<IncomingMessage, { type: 'auth_required' }>) => void;
  handleAuthResult: (message: Extract<IncomingMessage, { type: 'auth_result' }>) => Promise<void>;
  handleSessionReplaced: (message: Extract<IncomingMessage, { type: 'session_replaced' }>) => void;
  handleAuthPermissions: (message: Extract<IncomingMessage, { type: 'auth_permissions' }>) => void;
  handleAdminRolesList: (message: Extract<IncomingMessage, { type: 'admin_roles_list' }>) => void;
  handleAdminUsersList: (message: Extract<IncomingMessage, { type: 'admin_users_list' }>) => void;
  handleAdminActionResult: (message: Extract<IncomingMessage, { type: 'admin_action_result' }>) => void;
  handleGridSettingsResult?: (message: Extract<IncomingMessage, { type: 'grid_settings_result' }>) => void;
  handleItemTransferTargets: (message: Extract<IncomingMessage, { type: 'item_transfer_targets' }>) => void;
  handleItemHandTargets: (message: Extract<IncomingMessage, { type: 'item_hand_targets' }>) => void;
  handleItemActions?: (message: Extract<IncomingMessage, { type: 'item_actions_result' }>) => void;
  handleCommandMenu?: (message: Extract<IncomingMessage, { type: 'command_menu_result' }>) => void;
  handleCommandText?: (message: Extract<IncomingMessage, { type: 'command_text_result' }>) => void;
  handleCheckpointResult?: (message: Extract<IncomingMessage, { type: 'checkpoint_result' }>) => void;
  handleWorldRestored?: () => void;
  handleDoorResult?: (message: Extract<IncomingMessage, {type: 'door_action_result'}>) => void;
  handleBuilderAuthoringResult?: (message: Extract<IncomingMessage, {type: 'builder_authoring_result'}>) => void;
  handleStructureActionResult: (message: Extract<IncomingMessage, { type: 'structure_action_result' }>) => void;
  handleTravelatorAuthoringResult?: (message: Extract<IncomingMessage, { type: 'travelator_authoring_result' }>) => void;
  handleTravelatorActionResult?: (message: Extract<IncomingMessage, { type: 'travelator_action_result' }>) => void;
  handleTravelatorGeometryChanged?: () => void;
  handleInclineAuthoringResult?: (message: Extract<IncomingMessage, { type: 'incline_authoring_result' }>) => void;
  handleInclineActionResult?: (message: Extract<IncomingMessage, { type: 'incline_action_result' }>) => void;
  handleRegionActionResult?: (message: Extract<IncomingMessage, { type: 'region_action_result' }>) => void;
  handlePlatformActionResult?: (message: Extract<IncomingMessage, { type: 'platform_action_result' }>) => void;
  handlePlatformGeometryChanged?: () => void;
  handleAmbianceActionResult: (message: Extract<IncomingMessage, { type: 'ambiance_action_result' }>) => void;
  handleTeleportTransition: (message: Extract<IncomingMessage, { type: 'teleport_transition' }>) => void;
  handlePeerTeleport: (message: Extract<IncomingMessage, { type: 'teleport_complete' }>) => void;
  connectToLiveKit: (url: string, token: string) => void;
};

/**
 * Builds the websocket message dispatcher used by the signaling client.
 */
export function createOnMessageHandler(deps: MessageHandlerDeps): (message: IncomingMessage) => Promise<void> {
  function applyCommandAccess(access: CommandAccess | undefined): void {
    deps.state.commandAccess = access;
    if (deps.state.mode === 'addItem') {
      const reason = gridCommandDenial(access, 'addItem');
      if (reason) {
        deps.state.mode = 'normal';
        deps.updateStatus(reason);
        deps.audioUiCancel();
      }
    }
  }

  return async function onMessage(message: IncomingMessage): Promise<void> {
    switch (message.type) {
      case 'door_actions':
        deps.state.doorActions = message.targets;
        break;
      case 'command_menu_result':
        deps.handleCommandMenu?.(message);
        break;
      case 'command_text_result':
        deps.handleCommandText?.(message);
        break;
      case 'command_access':
        applyCommandAccess(message.commandAccess);
        break;
      case 'world_readout_result':
        deps.handleWorldReadout?.(message);
        break;
      case 'location_arrival':
        if (message.x === deps.state.player.x && message.y === deps.state.player.y && message.z === deps.state.player.z
          && message.acousticZoneId === deps.state.player.acousticZoneId) deps.handleLocationArrival?.(message);
        break;
      case 'climb_refused':
        deps.updateStatus(message.message);
        break;
      case 'movement_policy':
        deps.setMovementPolicy?.(message);
        break;
      case 'item_actions_result':
        deps.handleItemActions?.(message);
        break;
      case 'builder_authoring_result':
        deps.handleBuilderAuthoringResult?.(message);
        break;
      case 'session_replaced':
        deps.handleSessionReplaced(message);
        break;
      case 'auth_required':
        deps.handleAuthRequired(message);
        break;

      case 'auth_result':
        await deps.handleAuthResult(message);
        break;
      case 'auth_permissions':
        applyCommandAccess(message.commandAccess);
        if (message.userActions) deps.state.userActions = message.userActions;
        if (message.builderMenu) deps.state.builderCatalog.root = message.builderMenu;
        if (message.checkpointUi) deps.state.checkpointUi = message.checkpointUi;
        deps.handleAuthPermissions(message);
        break;
      case 'admin_roles_list':
        deps.handleAdminRolesList(message);
        break;
      case 'admin_users_list':
        deps.handleAdminUsersList(message);
        break;
      case 'admin_action_result':
        deps.handleAdminActionResult(message);
        break;
      case 'grid_settings_result':
        deps.handleGridSettingsResult?.(message);
        break;
      case 'item_transfer_targets':
        deps.handleItemTransferTargets(message);
        break;
      case 'item_hand_targets':
        deps.handleItemHandTargets(message);
        break;
      case 'checkpoint_result':
        deps.handleCheckpointResult?.(message);
        break;
      case 'world_restored':
        deps.handleWorldRestored?.();
        if (message.platforms) deps.state.platforms = new Map(message.platforms.map((p) => [p.id, p]));
        deps.state.items = new Map(message.items.map((item) => [item.id, item]));
        deps.state.structures = new Map(message.structures.map((wall) => [wall.id, wall]));
        deps.state.ambiances = new Map(message.ambiances.map((ambiance) => [ambiance.id, ambiance]));
        deps.state.regions = new Map(message.regions.map((region) => [region.id, region]));
        deps.state.travelators = new Map((message.travelators ?? []).map((travelator) => [travelator.id, travelator]));
        deps.handleTravelatorGeometryChanged?.();
        deps.state.inclines = new Map((message.inclines ?? []).map((incline) => [incline.id, incline]));
        deps.state.selectedItemId = null;
        deps.state.itemPropertyKeys = [];
        deps.state.itemPropertyIndex = 0;
        deps.state.elevatorItemId = null;
        deps.state.mode = 'normal';
        deps.refreshStructureGeometry();
        deps.refreshAcousticModel();
        await deps.refreshAudioSubscriptions(true);
        break;
      case 'door_action_result':
        deps.handleDoorResult?.(message);
        break;
      case 'structure_action_result':
        deps.handleStructureActionResult(message);
        break;
      case 'structure_upsert':
        deps.state.structures.set(message.structure.id, message.structure);
        deps.refreshStructureGeometry();
        break;
      case 'structure_remove':
        deps.state.structures.delete(message.structureId);
        deps.refreshStructureGeometry();
        break;
      case 'travelator_authoring_result':
        deps.handleTravelatorAuthoringResult?.(message);
        break;
      case 'travelator_action_result':
        deps.handleTravelatorActionResult?.(message);
        break;
      case 'travelator_upsert':
        deps.state.travelators.set(message.travelator.id, message.travelator);
        deps.handleTravelatorGeometryChanged?.();
        break;
      case 'travelator_remove':
        deps.state.travelators.delete(message.travelatorId);
        deps.handleTravelatorGeometryChanged?.();
        break;
      case 'incline_authoring_result':
        deps.handleInclineAuthoringResult?.(message);
        break;
      case 'incline_action_result':
        deps.handleInclineActionResult?.(message);
        break;
      case 'incline_upsert':
        deps.state.inclines.set(message.incline.id, message.incline);
        break;
      case 'incline_remove':
        deps.state.inclines.delete(message.inclineId);
        break;
      case 'region_action_result':
        deps.handleRegionActionResult?.(message);
        break;
      case 'platform_action_result':
        deps.handlePlatformActionResult?.(message);
        break;
      case 'platform_upsert':
        deps.state.platforms.set(message.platform.id, message.platform);
        deps.handlePlatformGeometryChanged?.();
        break;
      case 'platform_remove':
        deps.state.platforms.delete(message.platformId);
        deps.handlePlatformGeometryChanged?.();
        break;
      case 'region_upsert':
        deps.state.regions.set(message.region.id, message.region);
        break;
      case 'region_remove':
        deps.state.regions.delete(message.regionId);
        break;
      case 'ambiance_action_result':
        deps.handleAmbianceActionResult(message);
        break;
      case 'ambiance_upsert':
        deps.state.ambiances.set(message.ambiance.id, message.ambiance);
        break;
      case 'ambiance_remove':
        deps.state.ambiances.delete(message.ambianceId);
        break;
      case 'world_sound':
        if (message.actorId === deps.state.player.id) {
          if (message.localFeedback || deps.getAudioLayers().world) deps.playSample(deps.resolveIncomingSoundUrl(message.sound), message.gain ?? 1);
        } else deps.playWorldSound(deps.resolveIncomingSoundUrl(message.sound), message);
        break;

      case 'welcome':
        if (message.preflight) break;
        deps.state.facingLabels = message.uiDefinitions?.facingLabels;
        deps.state.commandAccess = message.uiDefinitions?.commandAccess;
        deps.state.textPolicy = message.worldConfig?.textPolicy;
        setGridHearingRadius(message.worldConfig?.hearingRadius);
        if (message.worldConfig?.elevatorAcoustics) deps.setElevatorAcoustics?.(message.worldConfig.elevatorAcoustics);
        deps.state.doorActions = message.doorActions ?? [];
        if (message.worldConfig?.gridSize && Number.isInteger(message.worldConfig.gridSize) && message.worldConfig.gridSize > 0) {
          deps.setWorldGridSize(message.worldConfig.gridSize);
        }
        if (message.worldConfig?.movementTickMs && Number.isInteger(message.worldConfig.movementTickMs) && message.worldConfig.movementTickMs > 0) {
          deps.setMovementTickMs(message.worldConfig.movementTickMs);
        }
        if (message.worldConfig?.movementPolicy) deps.setMovementPolicy?.(message.worldConfig.movementPolicy);
        const platforms = message.platforms ?? legacyPlatforms(deps.getWorldGridSize(), message.worldConfig?.floors);
        deps.state.platforms = new Map(platforms.map((p) => [p.id, p]));
        deps.setStructurePresets(message.worldConfig?.structurePresets ?? []);
        deps.setAmbianceTypes(message.worldConfig?.ambianceTypes ?? []);
        deps.rendererSetGridSize(deps.getWorldGridSize());
        const schemaReady = deps.applyServerItemUiDefinitions(message.uiDefinitions);
        deps.state.builderCatalog = message.uiDefinitions?.builderCatalog ?? {};
        deps.state.checkpointUi = message.uiDefinitions?.checkpointUi;
        deps.state.userActions = message.uiDefinitions?.userActions;
        deps.state.serverCapabilities = [...(message.serverInfo?.capabilities ?? [])];
        if (!schemaReady) {
          deps.updateStatus('Item schema missing from server. Item menus unavailable.');
        }
        deps.state.addItemTypeIndex = 0;
        deps.state.player.id = message.id;
        deps.state.running = true;
        deps.setConnecting(false);
        deps.state.player.x = message.player.x;
        deps.state.player.y = message.player.y;
        deps.state.player.z = message.player.z;
        deps.state.player.facingDeg = message.player.facingDeg;
        deps.state.player.acousticZoneId = message.player.acousticZoneId;
        deps.state.player.ridingTravelatorId = message.player.ridingTravelatorId ?? null;
        deps.peerManager.setListenerPosition(message.player.x, message.player.y, message.player.z);
        deps.dom.connectButton.classList.add('hidden');
        deps.dom.disconnectButton.classList.remove('hidden');
        deps.dom.focusGridButton.classList.remove('hidden');
        deps.dom.canvas.classList.remove('hidden');
        deps.dom.instructions.classList.remove('hidden');
        deps.dom.canvas.focus();

        for (const user of message.users) {
          const rosterPeer = { ...user, userId: user.userId ?? null };
          deps.state.peers.set(user.id, rosterPeer);
          deps.peerManager.ensurePeer(user.id, rosterPeer);
        }
        deps.state.items.clear();
        for (const item of message.items || []) {
          deps.state.items.set(item.id, {
            ...item,
            carrierId: item.carrierId ?? null,
          });
        }
        deps.state.travelators.clear();
        for (const travelator of message.travelators ?? []) deps.state.travelators.set(travelator.id, travelator);
        deps.handleTravelatorGeometryChanged?.();
        deps.state.inclines.clear();
        for (const incline of message.inclines ?? []) deps.state.inclines.set(incline.id, incline);
        deps.state.regions.clear();
        for (const region of message.regions ?? []) deps.state.regions.set(region.id, region);
        deps.state.ambiances.clear();
        for (const ambiance of message.ambiances ?? []) {
          deps.state.ambiances.set(ambiance.id, ambiance);
        }
        deps.state.structures.clear();
        for (const structure of message.structures || []) {
          deps.state.structures.set(structure.id, structure);
        }
        deps.refreshStructureGeometry();
        deps.refreshAcousticModel();
        await deps.refreshAudioSubscriptions(true);
        await deps.applyAudioLayerState();
        deps.gameLoop();
        break;

      case 'livekit_token': {
        deps.connectToLiveKit(message.url, message.token);
        break;
      }

      case 'livekit_unavailable':
        deps.updateStatus(message.message);
        deps.audioUiCancel();
        break;

      case 'update_position': {
        if (message.id === deps.state.player.id) {
          deps.handleLocalPosition?.(message);
          const positionChanged = deps.state.player.x !== message.x || deps.state.player.y !== message.y || deps.state.player.z !== message.z;
          const facingChanged = deps.state.player.facingDeg !== message.facingDeg;
          const floorChanged = deps.state.player.z !== message.z;
          deps.state.player.x = message.x;
          deps.state.player.y = message.y;
          deps.state.player.z = message.z;
          deps.state.player.facingDeg = message.facingDeg;
          const zoneChanged = deps.state.player.acousticZoneId !== message.acousticZoneId;
          deps.state.player.acousticZoneId = message.acousticZoneId;
          deps.state.player.ridingTravelatorId = message.ridingTravelatorId ?? null;
          deps.peerManager.setListenerPosition(message.x, message.y, message.z);
          if (floorChanged || zoneChanged) {
            deps.refreshAcousticModel();
            await deps.refreshAudioSubscriptions(true);
          }
          const heading = deps.state.facingLabels?.[message.facingDeg];
          if (facingChanged && heading) {
            deps.updateStatus(heading);
          }
          if (message.movement && positionChanged) {
            deps.handleMovementLanding?.(message.movement);
          }
          break;
        }
        const peer = deps.state.peers.get(message.id);
        if (peer) {
          if (message.userId !== undefined) peer.userId = message.userId;
          peer.x = message.x;
          peer.y = message.y;
          peer.z = message.z;
          peer.facingDeg = message.facingDeg;
          peer.acousticZoneId = message.acousticZoneId;
          peer.ridingTravelatorId = message.ridingTravelatorId ?? null;
        } else {
          deps.state.peers.set(message.id, {
            id: message.id,
            userId: message.userId ?? null,
            nickname: 'user...',
            x: message.x,
            y: message.y,
            z: message.z,
            facingDeg: message.facingDeg,
            acousticZoneId: message.acousticZoneId,
            ridingTravelatorId: message.ridingTravelatorId ?? null,
          });
        }
        deps.peerManager.ensurePeer(message.id, deps.state.peers.get(message.id)!);
        deps.peerManager.setPeerPosition(message.id, message.x, message.y, message.z, message.acousticZoneId);
        deps.refreshAcousticModel();
        break;
      }

      case 'teleport_target_result':
        if (!message.ok) {
          deps.updateStatus(message.message);
          deps.audioUiCancel();
        }
        break;

      case 'teleport_transition':
        deps.handleTeleportTransition(message);
        break;

      case 'teleport_complete': {
        const peer = deps.state.peers.get(message.id);
        if (peer) {
          peer.facingDeg = message.facingDeg;
          deps.handlePeerTeleport(message);
        }
        break;
      }

      case 'update_nickname': {
        const peer = deps.state.peers.get(message.id);
        if (peer) {
          peer.nickname = message.nickname || 'user...';
        }
        deps.peerManager.setPeerNickname(message.id, message.nickname || 'user...');
        break;
      }

      case 'user_left': {
        const peer = deps.state.peers.get(message.id);
        if (peer) {
          deps.updateStatus(`${peer.nickname} has left.`);
        }
        deps.handleItemBehaviorPeerLeft(message.id);
        deps.state.peers.delete(message.id);
        deps.peerManager.removePeer(message.id);
        break;
      }

      case 'chat_submit_result': {
        deps.handleChatSubmitResult?.(message);
        break;
      }
      case 'private_message': {
        deps.pushChatMessage(`Private ${message.direction === 'incoming' ? 'from' : 'to'} ${message.peerNickname}: ${message.message}`);
        deps.playSample(deps.PRIVATE_SOUND_URL, 1);
        break;
      }

      case 'chat_message': {
        if (message.action) {
          deps.pushChatMessage(message.message);
          deps.playSample(deps.ACTION_SOUND_URL, 1);
        } else if (message.system) {
          deps.pushChatMessage(message.message);
          const normalized = message.message.trim().toLowerCase();
          if (normalized === 'server reboot already in progress.') {
            deps.audioUiBlip();
            break;
          }
          const sound = deps.classifySystemMessageSound(message.message);
          if (sound) {
            deps.playSample(deps.SYSTEM_SOUND_URLS[sound], 1);
          }
        } else {
          const sender = message.senderNickname || 'Unknown';
          deps.pushChatMessage(`${sender}: ${message.message}`);
          deps.playSample(deps.CHAT_SOUND_URL, 1);
        }
        break;
      }

      case 'locate_result':
        if (message.target) {
          const { x, y, z, description } = message.target;
          deps.playLocateToneAt(x, y, z);
          deps.updateStatus(description);
        } else {
          deps.updateStatus(message.kind === 'item' ? 'No items to locate.' : 'No users to locate.');
          deps.audioUiCancel();
        }
        break;

      case 'pong': {
        const elapsed = Math.max(0, Date.now() - message.clientSentAt);
        deps.updateStatus(`Ping ${elapsed} ms`);
        deps.audioUiBlip();
        break;
      }

      case 'nickname_result': {
        deps.state.player.nickname = message.effectiveNickname || 'user...';
        if (!message.accepted) {
          deps.pushChatMessage(message.reason || 'Nickname unavailable.');
          deps.audioUiCancel();
        } else {
          deps.updateStatus(message.effectiveNickname);
          deps.audioUiConfirm();
        }
        break;
      }

      case 'item_upsert': {
        const previousItem = deps.state.items.get(message.item.id);
        deps.state.items.set(message.item.id, {
          ...message.item,
          carrierId: message.item.carrierId ?? null,
        });
        deps.refreshAcousticModel();
        deps.recomputeActiveItemPropertyKeys(message.item.id);
        if (deps.state.mode === 'itemProperties' && deps.state.selectedItemId === message.item.id) {
          const key = deps.state.itemPropertyKeys[deps.state.itemPropertyIndex];
          const value = key ? deps.getItemPropertyValue(message.item, key) : '';
          if (
            key && previousItem &&
            value !== deps.getItemPropertyValue(previousItem, key) &&
            deps.shouldAnnounceItemPropertyEcho(message.item.id)
          ) {
            const parkedZ = message.item.type === 'elevator' && key === 'floorZs'
              && previousItem.params.currentZ !== message.item.params.currentZ
              ? message.item.params.currentZ : undefined;
            announcePropertyValue(deps.updateStatus, parkedZ === undefined ? value : `${value}. Car parked at height ${parkedZ}.`);
          }
        }
        await deps.refreshAudioSubscriptions(true);
        break;
      }

      case 'elevator_position': {
        const item = deps.state.items.get(message.itemId);
        if (item?.type === 'elevator') {
          item.elevatorTravelZ = message.z;
          await deps.refreshAudioSubscriptions(true);
        }
        break;
      }
      case 'elevator_passenger':
        deps.pushChatMessage(message.message);
        break;
      case 'item_elevator_status': {
        const previousElevatorItemId = deps.state.elevatorItemId;
        deps.state.elevatorItemId = message.event === 'exited' ? null : message.itemId;
        if (message.message) deps.updateStatus(message.message);
        deps.handleElevatorStatus?.(message);
        if (previousElevatorItemId !== deps.state.elevatorItemId) {
          deps.refreshAcousticModel();
          await deps.refreshAudioSubscriptions(true);
        }
        break;
      }

      case 'item_remove': {
        deps.state.items.delete(message.itemId);
        deps.refreshAcousticModel();
        deps.cleanupItemAudio(message.itemId);
        await deps.refreshAudioSubscriptions(true);
        break;
      }

      case 'item_session_closed':
      case 'item_interaction_result': {
        deps.handleItemBehaviorIncomingMessage(message);
        break;
      }

      case 'item_action_result': {
        const handledByItemBehavior = deps.handleItemActionResultStatus(message);
        if (handledByItemBehavior) {
          break;
        }
        const text = message.message.trim();
        if (message.ok) {
          if (message.action === 'use' || message.action === 'secondary_use') {
            if (text) {
              deps.pushChatMessage(text);
            }
            const item = message.itemId ? deps.getItemById(message.itemId) : null;
            if (message.action === 'use' && !item?.useSound && item && item.type !== 'piano') {
              deps.playLocateToneAt(item.x, item.y, item.z);
            }
          } else if (message.action !== 'update') {
            if (text) {
              deps.pushChatMessage(text);
            }
            deps.audioUiConfirm();
          }
        } else {
          if (text) {
            deps.pushChatMessage(text);
          }
          deps.audioUiCancel();
        }
        break;
      }

      case 'item_use_sound': {
        const soundUrl = deps.resolveIncomingSoundUrl(message.sound);
        if (!soundUrl) break;
        const item = deps.state.items.get(message.itemId);
        const listener = deps.state.player;
        const useItemPosition = item && !item.carrierId && item.type !== 'elevator';
        const position = useItemPosition
          ? resolveWorldItemSourcePosition(item, listener.z, listener.x, listener.y)
          : message;
        const acousticZoneId = useItemPosition
          ? worldItemAcousticZoneId(item, deps.state)
          : message.acousticZoneId;
        deps.playWorldSound(soundUrl, { ...message, ...position, acousticZoneId });
        break;
      }

      case 'item_piano_note': {
        if (!deps.getAudioLayers().item) break;
        deps.handleItemBehaviorIncomingMessage(message);
        break;
      }

      case 'item_clock_announce': {
        deps.playWorldSoundSequence(message.sounds.map(deps.resolveIncomingSoundUrl), message);
        break;
      }

      case 'item_piano_status': {
        deps.handleItemBehaviorIncomingMessage(message);
        break;
      }
    }
  };
}
