import './styles.css';
import { closeItemSessionUi } from './input/itemSessionLifecycle';
import { CLIMBING_KEYS, MOVEMENT_KEYS, movementInterval, resolveMovementIntent, WALKING_LETTERS } from './input/movement';
import { TravelatorPresentation } from './input/travelatorMovement';
import motionAudio from '../../server/app/motion_audio.json';
import { PeerTravelatorAudio } from './audio/peerTravelatorAudio';
import { AudioEngine, type SpatialAudioPosition } from './audio/audioEngine';
import { resolveWorldItemSourcePosition } from './audio/worldItemPosition';
import {
  EFFECT_SEQUENCE,
} from './audio/effects';
import {
  RadioStationRuntime,
} from './audio/radioStationRuntime';
import { getProxyUrlForMedia, shouldProxyExternalMediaUrl } from './audio/mediaUrl';
import { withAppBase as withBase } from './appPath';
import { ItemEmitRuntime } from './audio/itemEmitRuntime';
import { AmbianceRuntime } from './audio/ambianceRuntime';
import { TeleportTransitionController } from './audio/teleportTransition';
import { ElevatorAudioRuntime } from './items/types/elevator/runtime';
import { AcousticZoneRuntime, elevatorAcousticZoneId, worldItemAcousticZoneId } from './audio/acousticZones';
import { WorldAudioRouter, WORLD_FOOTSTEP_GAIN } from './audio/worldAudio';
import { normalizeDegrees } from './audio/spatial';
import {
  applyPastedText,
  applyTextInput,
  describeBackspaceDeletedCharacter,
  describeDeleteDeletedCharacter,
  describeCursorCharacter,
  describeCursorWordOrCharacter,
  mapTextInputKey,
  moveCursorWordLeft,
  moveCursorWordRight,
  shouldReplaceCurrentText,
} from './input/textInput';
import { formatCommandMenuLabel, type CommandDescriptor, type ModeInput } from './input/commandTypes';
import { createMainCommandMenu, runGridCommand, type MainPaletteCommand } from './input/mainModeCommands';
import { createCommandText, type CommandPrompt } from './input/commandText';
import { resolveMainModeCommand, type MainModeCommand } from './input/mainCommandRouter';
import { dispatchModeInput } from './input/modeDispatcher';
import { handleListControlKey, handleMenuRowKey, restoreMenuRowIndex } from './input/listController';
import { createAdminController } from './input/adminController';
import { createGridSettingsController } from './input/gridSettingsController';
import { createDoorControls } from './input/doorControls';
import { createWorldBuilderController } from './input/worldBuilderController';
import { setupKeyboardInputHandlers } from './input/keyboardController';
import {
  setupMobileControls,
  type MobileCommand,
  type MobileController,
  type MobileTextEntry,
} from './input/mobileController';
import { getEditSessionAction } from './input/editSession';
import { createOptionSelector } from './input/optionSelector';
import { createElevatorControls } from './items/types/elevator/controls';
import { createConfirmationController } from './input/confirmationController';
import { formatSteppedNumber, snapNumberToStep } from './input/numeric';
import { adjustPropertyValue, applyNumericPropertyKey, announcePropertyValue } from './input/propertyControls';
import { type IncomingMessage, type MovementPolicy, type OutgoingMessage, type TextCommand } from './network/protocol';
import { acceptWelcome } from './session/welcomeHandshake';
import { createOnMessageHandler } from './network/messageHandlers';
import { SignalingClient } from './network/signalingClient';
import { nextHeartbeatState } from './network/reconnectPolicy';
import { CanvasRenderer } from './render/canvasRenderer';
import {
  GRID_SIZE,
  MOVE_COOLDOWN_MS,
  createInitialState,
  type StructurePreset,
  type GameMode,
  type PeerState,
  type WorldItem,
} from './state/gameState';
import {
  buildWallEdgeIndex,
  wallAcousticMixBetween,
} from './state/structureGeometry';
import {
  applyServerItemUiDefinitions,
  getItemTypeGlobalProperties,
  getItemTypeSequence,
  getEditableItemPropertyKeys,
  getInspectItemPropertyKeys,
  getItemPropertyOptionValues,
  getItemPropertyMetadata,
  itemPropertyLabel,
  getItemTypeTooltip,
  itemTypeLabel,
} from './items/itemRegistry';
import { createItemInteractionController } from './items/itemInteractionController';
import { createItemPropertyEditor } from './items/itemPropertyEditor';
import { createItemPropertyPresentation } from './items/itemPropertyPresentation';
import { ItemBehaviorRegistry } from './items/types/behaviorRegistry';
import { SettingsStore } from './settings/settingsStore';
import { VoiceMutePreferences } from './settings/voiceMutePreferences';
import { getItemActions } from './input/itemActions';
import { createItemActionRequests } from './items/itemActionRequests';
import { createWorldReadouts } from './input/worldReadouts';
import { getUserActions } from './input/userActions';
import { ChatSubmissionController } from './input/chatSubmission';
import { loadGridBranding } from './session/gridBranding';
import { versionRefreshTarget } from './session/releaseVersion';
import { createAuthController } from './session/authController';
import { createMicrophoneCapture } from './session/microphoneCapture';
import { runConnectFlow, runDisconnectFlow, type ConnectFlowDeps } from './session/connectionFlow';
import { RECONNECT_MAX_ATTEMPTS, runReconnectAttempts } from './session/reconnect';
import { MediaSession } from './session/mediaSession';
import { type AudioLayerState } from './types/audio';
import { setupUiHandlers as setupDomUiHandlers } from './ui/domBindings';
import { PeerManager } from './webrtc/peerManager';

const MIC_CALIBRATION_DURATION_MS = 5000;
const MIC_CALIBRATION_SAMPLE_INTERVAL_MS = 50;
const MIC_CALIBRATION_MIN_GAIN = 0.5;
const MIC_CALIBRATION_MAX_GAIN = 4;
const MIC_CALIBRATION_TARGET_RMS = 0.12;
const MIC_CALIBRATION_ACTIVE_RMS_THRESHOLD = 0.003;
const MIC_INPUT_GAIN_SCALE_MULTIPLIER = 2;
const MIC_INPUT_GAIN_STEP = 0.05;
const MIC_GAIN_METADATA = {
  valueType: 'number',
  range: { min: MIC_CALIBRATION_MIN_GAIN, max: MIC_CALIBRATION_MAX_GAIN, step: MIC_INPUT_GAIN_STEP },
};
const HEARTBEAT_INTERVAL_MS = 10_000;
const AUDIO_SUBSCRIPTION_REFRESH_MS = 500;
const AUTH_POLICY_STORAGE_KEY = 'chgridAuthPolicy';

declare global {
  interface Window {
    CHGRID_VERSION?: string;
  }
}

type Dom = {
  gridTitle: HTMLElement;
  connectionStatus: HTMLElement;
  appVersion: HTMLElement;
  loginView: HTMLElement;
  registerView: HTMLElement;
  authUsername: HTMLInputElement;
  authPassword: HTMLInputElement;
  registerUsername: HTMLInputElement;
  registerPassword: HTMLInputElement;
  registerPasswordConfirm: HTMLInputElement;
  registerEmail: HTMLInputElement;
  authPolicyHintRegister: HTMLParagraphElement;
  authSessionView: HTMLElement;
  authSessionText: HTMLParagraphElement;
  authModeSeparator: HTMLElement;
  showRegisterButton: HTMLButtonElement;
  helpSection: HTMLElement;
  helpToggle: HTMLButtonElement;
  updatesSection: HTMLElement;
  updatesToggle: HTMLButtonElement;
  updatesPanel: HTMLDivElement;
  connectButton: HTMLButtonElement;
  logoutButton: HTMLButtonElement;
  disconnectButton: HTMLButtonElement;
  focusGridButton: HTMLButtonElement;
  settingsButton: HTMLButtonElement;
  closeSettingsButton: HTMLButtonElement;
  settingsModal: HTMLDivElement;
  audioInputSelect: HTMLSelectElement;
  audioOutputSelect: HTMLSelectElement;
  audioInputCurrent: HTMLParagraphElement;
  audioOutputCurrent: HTMLParagraphElement;
  canvas: HTMLCanvasElement;
  status: HTMLDivElement;
  instructions: HTMLDivElement;
  mobileControls: HTMLElement;
  mobileControlsBody: HTMLElement;
  mobileControlsToggle: HTMLButtonElement;
  mobileControlsEnabled: HTMLInputElement;
  mobileUp: HTMLButtonElement;
  mobileDown: HTMLButtonElement;
  mobileLeft: HTMLButtonElement;
  mobileRight: HTMLButtonElement;
  mobileUse: HTMLButtonElement;
  mobileBack: HTMLButtonElement;
  mobileChat: HTMLButtonElement;
  mobileCommands: HTMLButtonElement;
  mobileMute: HTMLButtonElement;
  mobileCommandDialog: HTMLDialogElement;
  mobileSelectedUserRow: HTMLButtonElement;
  mobileCommandTitle: HTMLElement;
  mobileCommandList: HTMLElement;
  mobileCommandClose: HTMLButtonElement;
  mobileTextEntry: HTMLFormElement;
  mobileTextEntryLabel: HTMLLabelElement;
  mobileTextInput: HTMLInputElement;
  mobileTextSubmit: HTMLButtonElement;
  mobileTextCancel: HTMLButtonElement;
};

const dom: Dom = {
  gridTitle: requiredById('gridTitle'),
  connectionStatus: requiredById('connectionStatus'),
  appVersion: requiredById('appVersion'),
  loginView: requiredById('loginView'),
  registerView: requiredById('registerView'),
  authUsername: requiredById('authUsername'),
  authPassword: requiredById('authPassword'),
  registerUsername: requiredById('registerUsername'),
  registerPassword: requiredById('registerPassword'),
  registerPasswordConfirm: requiredById('registerPasswordConfirm'),
  registerEmail: requiredById('registerEmail'),
  authPolicyHintRegister: requiredById('authPolicyHintRegister'),
  authSessionView: requiredById('authSessionView'),
  authSessionText: requiredById('authSessionText'),
  authModeSeparator: requiredById('authModeSeparator'),
  showRegisterButton: requiredById('showRegisterButton'),
  helpSection: requiredById('helpSection'),
  helpToggle: requiredById('helpToggle'),
  updatesSection: requiredById('updatesSection'),
  updatesToggle: requiredById('updatesToggle'),
  updatesPanel: requiredById('updatesPanel'),
  connectButton: requiredById('connectButton'),
  logoutButton: requiredById('logoutButton'),
  disconnectButton: requiredById('disconnectButton'),
  focusGridButton: requiredById('focusGridButton'),
  settingsButton: requiredById('settingsButton'),
  closeSettingsButton: requiredById('closeSettingsButton'),
  settingsModal: requiredById('settingsModal'),
  audioInputSelect: requiredById('audioInputSelect'),
  audioOutputSelect: requiredById('audioOutputSelect'),
  audioInputCurrent: requiredById('audioInputCurrent'),
  audioOutputCurrent: requiredById('audioOutputCurrent'),
  canvas: requiredById('gameCanvas'),
  status: requiredById('status'),
  instructions: requiredById('instructions'),
  mobileControls: requiredById('mobileControls'),
  mobileControlsBody: requiredById('mobileControlsBody'),
  mobileControlsToggle: requiredById('mobileControlsToggle'),
  mobileControlsEnabled: requiredById('mobileControlsEnabled'),
  mobileUp: requiredById('mobileUp'),
  mobileDown: requiredById('mobileDown'),
  mobileLeft: requiredById('mobileLeft'),
  mobileRight: requiredById('mobileRight'),
  mobileUse: requiredById('mobileUse'),
  mobileBack: requiredById('mobileBack'),
  mobileChat: requiredById('mobileChat'),
  mobileCommands: requiredById('mobileCommands'),
  mobileMute: requiredById('mobileMute'),
  mobileCommandDialog: requiredById('mobileCommandDialog'),
  mobileSelectedUserRow: requiredById('mobileSelectedUserRow'),
  mobileCommandTitle: requiredById('mobileCommandTitle'),
  mobileCommandList: requiredById('mobileCommandList'),
  mobileCommandClose: requiredById('mobileCommandClose'),
  mobileTextEntry: requiredById('mobileTextEntry'),
  mobileTextEntryLabel: requiredById('mobileTextEntryLabel'),
  mobileTextInput: requiredById('mobileTextInput'),
  mobileTextSubmit: requiredById('mobileTextSubmit'),
  mobileTextCancel: requiredById('mobileTextCancel'),
};

type ChangelogSection = {
  date: string;
  items: Array<string | { text: string; thanks: string }>;
};

type ChangelogData = {
  sections: ChangelogSection[];
};

type HelpItem = {
  keys: string;
  description: string;
};

type HelpSection = {
  title: string;
  items: HelpItem[];
};

type HelpData = {
  sections: HelpSection[];
};

/** Builds linearized help-view lines from sectioned help content. */
function buildHelpLines(help: HelpData): string[] {
  const lines: string[] = [];
  for (const section of help.sections) {
    lines.push(section.title);
    for (const item of section.items) {
      lines.push(`${item.keys}: ${item.description}`);
    }
  }
  return lines;
}

/** Announces standardized menu entry as `Title. First option.` */
function announceMenuEntry(title: string, firstOption: string): void {
  const trimmedTitle = title.trim();
  const trimmedOption = firstOption.trim();
  const titleSuffix = /[.!?]$/.test(trimmedTitle) ? '' : '.';
  const optionSuffix = /[.!?]$/.test(trimmedOption) ? '' : '.';
  updateStatus(`${trimmedTitle}${titleSuffix} ${trimmedOption}${optionSuffix}`);
  audio.sfxUiBlip();
}

const APP_VERSION = String(window.CHGRID_VERSION ?? '').trim();
dom.appVersion.textContent = APP_VERSION
  ? `Another AI experiment with Jage. Version ${APP_VERSION}`
  : 'Another AI experiment with Jage. Version unknown';
const DEFAULT_GRID_NAME = 'Chat Grid';
const SYSTEM_SOUND_URLS = {
  logon: withBase('sounds/logon.ogg'),
  logout: withBase('sounds/logout.ogg'),
  notify: withBase('sounds/notify.ogg'),
} as const;
const AUTH_SESSION_COOKIE_SET_URL = withBase('auth/session/set');
const AUTH_SESSION_COOKIE_CLEAR_URL = withBase('auth/session/clear');
const AUTH_SESSION_COOKIE_CLIENT_HEADER = 'X-Chgrid-Auth-Client';
const ACTION_SOUND_URL = withBase('sounds/action.ogg');
const CHAT_SOUND_URL = withBase('sounds/chat.ogg');
const TRAVELATOR_SOUNDS = {
  slide: resolveIncomingSoundUrl(motionAudio.travelatorLoop),
};
const PRIVATE_SOUND_URL = withBase('sounds/private.ogg');
const TELEPORT_START_SOUND_URL = resolveIncomingSoundUrl(motionAudio.teleportStart);
const TELEPORT_START_GAIN = motionAudio.teleportStartGain;

const state = createInitialState();
const renderer = new CanvasRenderer(dom.canvas);
const audio = new AudioEngine();
const settings = new SettingsStore();
const voiceMutes = new VoiceMutePreferences(settings);
let worldGridSize = GRID_SIZE;
let movementTickMs = MOVE_COOLDOWN_MS;
let movementPolicy: MovementPolicy | null = null;
let wallEdgeIndex = buildWallEdgeIndex(state.structures.values());
let statusTimeout: number | null = null;
let lastFocusedElement: Element | null = null;
let lastAnnouncementText = '';
let lastAnnouncementAt = 0;
let chatHistoryGeneration = 0;
let outputMode = settings.loadOutputMode();
let activeGridName = DEFAULT_GRID_NAME;
let receivedGridBranding = false;
const messageBuffer: string[] = [];
let messageCursor = -1;
let privateChatTarget: string | null = null;
let privateNicknameCompose = false;
const acousticZoneRuntime = new AcousticZoneRuntime();
let audioLayers: AudioLayerState = {
  voice: true,
  item: true,
  media: true,
  world: true,
};
const travelatorPresentation = new TravelatorPresentation({
  position: () => state.player,
  startLoop: () => audio.startLoopingSample(TRAVELATOR_SOUNDS.slide, WORLD_FOOTSTEP_GAIN),
});

function wallAcousticMixTo(sourceX: number, sourceY: number, sourceZ: number) {
  return wallAcousticMixBetween(
    state.structures.values(),
    { x: state.player.x, y: state.player.y, z: state.player.z },
    { x: sourceX, y: sourceY, z: sourceZ },
    wallEdgeIndex,
  );
}

function resolveWorldAcousticMix(source: SpatialAudioPosition, listener: SpatialAudioPosition) {
  const wall = wallAcousticMixBetween(state.structures.values(), listener, source, wallEdgeIndex);
  return {
    gain: acousticZoneRuntime.transmission(listener.acousticZoneId, source.acousticZoneId, state.items) * wall.gain,
    lowpassHz: wall.lowpassHz,
  };
}

function itemAcousticMix(item: WorldItem) {
  return resolveWorldAcousticMix({
    ...resolveWorldItemSourcePosition(item, state.player.z, state.player.x, state.player.y),
    acousticZoneId: worldItemAcousticZoneId(item, state),
  }, state.player);
}

const ambianceRuntime = new AmbianceRuntime(audio, resolveWorldAcousticMix);
const radioRuntime = new RadioStationRuntime(
  audio,
  getItemSpatialConfig,
  itemAcousticMix,
  (item) => acousticZoneRuntime.couldConnect(
    state.player.acousticZoneId,
    worldItemAcousticZoneId(item, state),
    state.items,
  ),
);
const itemEmitRuntime = new ItemEmitRuntime(
  audio,
  resolveIncomingSoundUrl,
  getItemSpatialConfig,
  itemAcousticMix,
  (item) => acousticZoneRuntime.couldConnect(
    state.player.acousticZoneId,
    worldItemAcousticZoneId(item, state),
    state.items,
  ),
);
const elevatorAudioRuntime = new ElevatorAudioRuntime(
  audio,
  resolveIncomingSoundUrl,
  getItemSpatialConfig,
  () => state.elevatorItemId,
  (item) => resolveWorldAcousticMix({
    x: item.x, y: item.y, z: Number(item.params.currentZ), acousticZoneId: elevatorAcousticZoneId(item.id),
  }, state.player),
);
const worldAudio = new WorldAudioRouter(
  audio,
  () => ({
    x: state.player.x,
    y: state.player.y,
    z: state.player.z,
    acousticZoneId: state.player.acousticZoneId,
  }),
  () => audioLayers.world,
  resolveWorldAcousticMix,
  (source, listener) => acousticZoneRuntime.canTransmit(
    listener.acousticZoneId,
    source.acousticZoneId,
    state.items,
  ),
);
const peerTravelatorAudio = new PeerTravelatorAudio({
  startLoop: (source, listener) => audio.startLoopingSpatialSample(TRAVELATOR_SOUNDS.slide, source, listener, WORLD_FOOTSTEP_GAIN),
  canHear: (source, listener) => resolveWorldAcousticMix(source, listener).gain > 0,
});
let replaceTextOnNextType = false;
let pendingEscapeDisconnect = false;
let micGainLoopbackRestoreState: boolean | null = null;
let settingsOwnsMicCapture = false;
let mainHelpViewerLines: string[] = [];
let helpViewerLines: string[] = [];
let helpViewerIndex = 0;
let helpViewerReturnMode: GameMode = 'normal';
const commandPaletteCommands: Array<CommandDescriptor & { run: () => void | Promise<void> }> = [];
let commandPaletteIndex = 0;
let commandPaletteReturnMode: GameMode = 'normal';
let commandPalettePeerId: string | undefined;
let mainCommandRows: Array<CommandDescriptor<MainPaletteCommand>> = [];
const mainCommandMenu = createMainCommandMenu(packet => signaling.send(packet));
let activeCommandPrompt: CommandPrompt | null = null;
const commandText = createCommandText(packet => signaling.send(packet), (id, prompt, targetId) => {
  if (state.mode !== (targetId ? 'listUsers' : 'normal')) return;
  if (id === 'editNickname') {
    state.mode = 'nickname';
    replaceTextOnNextType = true;
    updateStatus(`${prompt.label}: ${prompt.initial}`);
    audio.sfxUiBlip();
  } else {
    startChat(prompt.title === prompt.label ? prompt.title : `${prompt.title}. ${prompt.label}`);
    privateChatTarget = targetId ?? null;
    privateNicknameCompose = id === 'openPrivateChat' && !targetId;
  }
  activeCommandPrompt = prompt;
  state.nicknameInput = prompt.initial;
  state.cursorPos = prompt.initial.length;
}, reason => { updateStatus(reason); audio.sfxUiCancel(); });

function requestNormalCommands(ready: () => void): boolean {
  const owner = state.player.id;
  const mode = state.mode;
  if (!owner) return false;
  return mainCommandMenu.open({
    mainHelpAvailable: mainHelpViewerLines.length > 0,
    chatMessageCount: messageBuffer.length > 0,
  }, rows => {
    if (!state.running || state.player.id !== owner || state.mode !== mode) return;
    mainCommandRows = rows;
    ready();
  });
}

function presentNormalCommands(): void {
  const commands = getAvailableCommandPaletteEntriesForMode('normal');
  commandPaletteCommands.splice(0, commandPaletteCommands.length, ...commands);
  commandPaletteIndex = 0;
  if (!commands.length) {
    state.mode = 'normal';
    updateStatus('No commands available.');
    audio.sfxUiCancel();
    return;
  }
  announceMenuEntry('Commands', formatCommandMenuLabel(commands[0]));
}
let heartbeatTimerId: number | null = null;
let heartbeatNextPingId = -1;
let heartbeatAwaitingPong = false;
let heartbeatMissedPongs = 0;
let reconnectInFlight = false;
let reconnectAbort: AbortController | null = null;
let connectionAbort: AbortController | null = null;
let activeServerInstanceId: string | null = null;
let reloadScheduledForVersionMismatch = false;
let peerListenGainByNickname = settings.loadPeerListenGains();
let lastSubscriptionRefreshAt = 0;
let lastSubscriptionRefreshTileX = Math.round(state.player.x);
let lastSubscriptionRefreshTileY = Math.round(state.player.y);
let lastSubscriptionRefreshTileZ = state.player.z;
let subscriptionRefreshInFlight = false;
let subscriptionRefreshPending = false;
let activeTeleportLoopStop: (() => void) | null = null;
let activeTeleportLoopToken = 0;
let mobileControls: MobileController | null = null;
let activeTeleport:
  | {
      startX: number;
      startY: number;
      startZ: number;
      targetX: number;
      targetY: number;
      targetZ: number;
      startedAtMs: number;
      durationMs: number;
    }
  | null = null;

const signalingProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
const signalingUrl = `${signalingProtocol}://${window.location.host}${withBase('ws')}`;
const signaling = new SignalingClient(signalingUrl, handleSignalingStatus);
const chatSubmission = new ChatSubmissionController({
  getDraft: () => state.mode === 'chat' ? state.nicknameInput : null,
  send: (packet) => signaling.send(packet),
  complete: () => {
    state.mode = privateChatTarget ? 'listUsers' : 'normal';
    privateChatTarget = null;
    privateNicknameCompose = false;
    state.nicknameInput = '';
    state.cursorPos = 0;
  },
  error: (message) => {
    updateStatus(message);
    audio.sfxUiCancel();
  },
  confirm: () => audio.sfxUiConfirm(),
});

const peerManager = new PeerManager(audio, updateStatus, {
  isSessionRunning: () => state.running,
  requestToken: () => {
    if (state.serverCapabilities.includes('livekit_voice')) signaling.send({ type: 'livekit_token_request' });
  },
});

peerManager.setVoiceMuteResolver((peer) => voiceMutes.isMuted(state.peers.get(peer.id) ?? peer));

const teleportTransition = new TeleportTransitionController({
  setWorldTransitionGain: (gain, durationMs) => audio.setWorldTransitionGain(gain, durationMs),
  onStart: (destination) => {
    travelatorPresentation.cleanup();
    activeTeleport = destination.style === 'travel' ? {
      startX: destination.origin?.x ?? state.player.x,
      startY: destination.origin?.y ?? state.player.y,
      startZ: destination.origin?.z ?? state.player.z,
      targetX: destination.x, targetY: destination.y, targetZ: destination.z,
      durationMs: destination.durationMs, startedAtMs: performance.now(),
    } : null;
    stopTeleportLoopAudio();
    const token = ++activeTeleportLoopToken;
    for (const key of MOVEMENT_KEYS) state.keysPressed[key] = false;
    void audio.startLoopingSample(TELEPORT_START_SOUND_URL, TELEPORT_START_GAIN).then((stop) => {
      if (teleportTransition.isActive() && token === activeTeleportLoopToken) activeTeleportLoopStop = stop;
      else stop?.();
    });
    if (activeTeleport) void refreshAudioSubscriptions(true);
  },
  onArrive: () => { void refreshAudioSubscriptions(true); },
  onComplete: (event) => {
    activeTeleport = null;
    stopTeleportLoopAudio();
    activeTeleportLoopToken += 1;
    void refreshAudioSubscriptions(true);
    if (event.message) updateStatus(event.message);
  },
  onCancel: (event) => {
    activeTeleport = null;
    stopTeleportLoopAudio();
    activeTeleportLoopToken += 1;
    void refreshAudioSubscriptions(true);
    updateStatus(event.message ?? 'Teleport cancelled.');
  },
});

/** Synchronizes voice subscriptions with the server-authoritative acoustic zones. */
function refreshAcousticModel(): void {
  acousticZoneRuntime.sync(state.items.values());
  peerManager.setSubscriptionResolver((peer) => acousticZoneRuntime.couldConnect(
    state.player.acousticZoneId,
    peer.acousticZoneId,
    state.items,
  ));
}
const mediaSession = new MediaSession({
  isVoiceSendAllowed: () => authController.getVoiceSendAllowed(),
  state,
  audio,
  peerManager,
  settings,
  dom,
  updateStatus,
  micCalibrationDurationMs: MIC_CALIBRATION_DURATION_MS,
  micCalibrationSampleIntervalMs: MIC_CALIBRATION_SAMPLE_INTERVAL_MS,
  micCalibrationMinGain: MIC_CALIBRATION_MIN_GAIN,
  micCalibrationMaxGain: MIC_CALIBRATION_MAX_GAIN,
  micCalibrationTargetRms: MIC_CALIBRATION_TARGET_RMS,
  micCalibrationActiveRmsThreshold: MIC_CALIBRATION_ACTIVE_RMS_THRESHOLD,
  micInputGainScaleMultiplier: MIC_INPUT_GAIN_SCALE_MULTIPLIER,
  micInputGainStep: MIC_INPUT_GAIN_STEP,
});
const microphoneCapture = createMicrophoneCapture({
  isRunning: () => state.running,
  isVoiceConfigured: () => state.serverCapabilities.includes('livekit_voice'),
  isVoiceSendAllowed: () => authController.getVoiceSendAllowed(),
  hasCapture: () => mediaSession.getOutboundStream() !== null,
  preferredInputDeviceId: () => mediaSession.getPreferredInputDeviceId(),
  checkPermission: checkMicPermission,
  startCapture: async (deviceId) => {
    await mediaSession.setupLocalMedia(deviceId);
    authController.applyVoiceSendPermission();
  },
  stopCapture: () => mediaSession.stopLocalMedia(),
  onPermissionRequired: () => setConnectionStatus('Microphone access is required.'),
  onFailure: (error) => {
    console.error(error);
    setConnectionStatus(describeMediaError(error));
  },
});

const itemBehaviorRegistry = new ItemBehaviorRegistry({
  state,
  audio,
  signalingSend: (message) => signaling.send(message),
  requestPropertyChange: (change) => itemPropertyEditor.requestPropertyChange(change),
  updateStatus,
  openHelpViewer: (lines, returnMode) => openHelpViewer(lines, returnMode),
  withBase,
  getWallAcousticMix: (sourceX, sourceY, sourceZ) => wallAcousticMixTo(sourceX, sourceY, sourceZ),
  confirm: (request) => confirmationController.open(request),
  closeConfirmation: (request) => confirmationController.close(request),
  applyTextInputEdit,
  setReplaceTextOnNextType: (value) => { replaceTextOnNextType = value; },
});

audio.setOutputMode(outputMode);
audio.setSpatialMode(settings.loadSpatialMode());

loadEffectLevels();
loadAudioLayerState();
loadMicInputGain();
loadMasterVolume();
void loadHelp();
void itemBehaviorRegistry.initialize();
void loadChangelog();

function applyGridName(gridName: string | null | undefined): void {
  receivedGridBranding = true;
  const nextGridName = String(gridName ?? '').trim() || DEFAULT_GRID_NAME;
  activeGridName = nextGridName;
  document.title = nextGridName;
  dom.gridTitle.textContent = nextGridName;
  dom.focusGridButton.textContent = nextGridName;
  dom.canvas.setAttribute('aria-label', `${nextGridName}, press question mark for help.`);
}

/** Fetches a required DOM element and casts it to the requested element type. */
function requiredById<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`Missing element: ${id}`);
  }
  return found as T;
}

const itemPropertyPresentation = createItemPropertyPresentation();
const getItemPropertyValue = itemPropertyPresentation.getItemPropertyValue;
const isItemPropertyEditable = itemPropertyPresentation.isItemPropertyEditable;
const describeItemPropertyHelp = itemPropertyPresentation.describeItemPropertyHelp;
const validateNumericItemPropertyInput = itemPropertyPresentation.validateNumericItemPropertyInput;
const authController = createAuthController({
  dom,
  authPolicyStorageKey: AUTH_POLICY_STORAGE_KEY,
  authSessionCookieSetUrl: AUTH_SESSION_COOKIE_SET_URL,
  authSessionCookieClearUrl: AUTH_SESSION_COOKIE_CLEAR_URL,
  authSessionCookieClientHeader: AUTH_SESSION_COOKIE_CLIENT_HEADER,
  initialAuthUsername: settings.loadAuthUsername(),
  isRunning: () => state.running,
  isVoiceConfigured: () => state.serverCapabilities.includes('livekit_voice'),
  isMuted: () => state.isMuted,
  isConnecting: () => mediaSession.isConnecting(),
  setConnecting: (value) => mediaSession.setConnecting(value),
  applyMuteToTrack: (muted) => {
    mediaSession.applyMuteToTrack(muted);
  },
  signalingSend: (message) => signaling.send(message),
  disconnect,
  saveAuthUsername: (username) => {
    settings.saveAuthUsername(username);
  },
  setConnectionStatus,
  updateStatus,
  pushChatMessage,
  clearChatHistory: () => {
    chatSubmission.reset();
    messageBuffer.length = 0;
    messageCursor = -1;
    chatHistoryGeneration += 1;
    lastAnnouncementText = '';
    lastAnnouncementAt = 0;
    privateChatTarget = null;
    privateNicknameCompose = false;
    state.nicknameInput = '';
    state.cursorPos = 0;
    dom.status.textContent = '';
  },
  onServerAdminMenuActions: (actions) => {
    adminController.setServerAdminMenuActions(actions);
    gridSettingsController.setAvailable(actions?.some(action => action.id === 'grid_settings') ?? false);
  },
});
const adminController = createAdminController({
  openGridSettings: () => gridSettingsController.open(),
  state,
  signalingSend: (message) => signaling.send(message),
  announceMenuEntry,
  updateStatus,
  sfxUiBlip: () => audio.sfxUiBlip(),
  sfxUiCancel: () => audio.sfxUiCancel(),
  applyTextInputEdit,
  setReplaceTextOnNextType: (value) => {
    replaceTextOnNextType = value;
  },
});
const gridSettingsController = createGridSettingsController({
  state, send: message => signaling.send(message), status: updateStatus,
  blip: () => audio.sfxUiBlip(),
  cue: success => { if (success) audio.sfxUiBlip(); else audio.sfxUiCancel(); },
  back: () => adminController.openAdminMenu(), applyTextInputEdit,
  focusGrid: () => dom.canvas.focus({ preventScroll: true }),
  setReplaceTextOnNextType: value => { replaceTextOnNextType = value; },
});
const optionSelector = createOptionSelector({
  state,
  announceMenuEntry,
  updateStatus,
  blip: () => audio.sfxUiBlip(),
  cancel: () => audio.sfxUiCancel(),
});
const elevatorControls = createElevatorControls({
  state,
  choose: (request) => optionSelector.open(request),
  closeChoice: (request) => optionSelector.close(request),
  refreshChoice: (active, next) => optionSelector.refresh(active, next),
  send: (packet) => signaling.send(packet),
  updateStatus,
});
const confirmationController = createConfirmationController({
  state,
  announceMenuEntry,
  updateStatus,
  blip: () => audio.sfxUiBlip(),
  cancel: () => audio.sfxUiCancel(),
});
const doorControls = createDoorControls({
  sendBuilder: (packet) => signaling.send(packet),
  getFields: () => state.builderCatalog.door ?? [],
  blip: () => audio.sfxUiBlip(),
  textState: state,
  applyTextInputEdit,
  setReplaceTextOnNextType: (value) => { replaceTextOnNextType = value; },
  getMode: () => state.mode,
  setMode: (mode) => { state.mode = mode; },
  getWall: (id) => state.structures.get(id),
  send: (message) => signaling.send(message),
  choose: (request): void => worldBuilderController.openOptionSelector(request),
  closeChoice: (request) => optionSelector.close(request),
  confirm: (request): void => worldBuilderController.openConfirmation(request),
  status: updateStatus, normal: () => { state.mode = 'normal'; },
  focusGrid: () => dom.canvas.focus(),
  cue: (success) => success ? audio.sfxUiConfirm() : audio.sfxUiCancel(),
  keypadSound: (name) => audio.playSample(resolveIncomingSoundUrl(`/sounds/${name}.ogg`), 1, 0, true),
});
const worldBuilderController = createWorldBuilderController({
  editDoors: doorControls.edit,
  state,
  send: (message) => signaling.send(message),
  updateStatus,
  announceMenuEntry,
  blip: () => audio.sfxUiBlip(),
  confirm: () => audio.sfxUiConfirm(),
  cancel: () => audio.sfxUiCancel(),
  applyTextInputEdit,
  setReplaceTextOnNextType: (value) => {
    replaceTextOnNextType = value;
  },
  openOptionSelector: (request) => optionSelector.open(request),
  openConfirmation: (request) => confirmationController.open(request),
  closeOptionSelector: (request) => optionSelector.close(request),
  closeConfirmation: (request) => confirmationController.close(request),
  closeBuilderDoorSettings: () => doorControls.closeBuilderSettings(),
});
const itemActionRequests = createItemActionRequests({
  send: (packet) => signaling.send(packet),
  context: () => `${state.mode}:${state.player.id}`,
});
const worldReadouts = createWorldReadouts({
  send: (packet) => signaling.send(packet),
  context: () => `${state.mode}:${state.player.id}:${state.running}`,
});
const itemInteractionController = createItemInteractionController({
  onBeginProperties: () => itemPropertyEditor.reset(),
  state,
  signalingSend: (message) => signaling.send(message),
  announceMenuEntry,
  updateStatus,
  sfxUiBlip: () => audio.sfxUiBlip(),
  sfxUiCancel: () => audio.sfxUiCancel(),
  getActions: itemActionRequests.get,
  requestActions: (itemId, apply) => itemActionRequests.request(itemId, false, apply),
  itemLabel,
  getEditableItemPropertyKeys,
  getInspectItemPropertyKeys,
  getItemPropertyValue,
  itemPropertyLabel,
  useItem: (item) => useItem(item),
  pickupDropItem,
  secondaryUseItem: (item) => secondaryUseItem(item),
  openConfirmation: (request) => confirmationController.open(request),
});

/** Toggles updates panel visibility and syncs associated ARIA state. */
function setUpdatesExpanded(expanded: boolean): void {
  dom.updatesToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  dom.updatesToggle.textContent = expanded ? 'Hide updates' : 'Show updates';
  dom.updatesPanel.hidden = !expanded;
  dom.updatesPanel.classList.toggle('hidden', !expanded);
}

/** Toggles help panel visibility and syncs associated ARIA state. */
function setHelpExpanded(expanded: boolean): void {
  dom.helpToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  dom.helpToggle.textContent = expanded ? 'Hide help' : 'Show help';
  dom.instructions.hidden = !expanded;
  dom.instructions.classList.toggle('hidden', !expanded);
}

/** Renders help sections into the footer help container and builds linearized viewer lines. */
function renderHelp(help: HelpData): void {
  const lines = buildHelpLines(help);
  dom.instructions.innerHTML = '';
  for (const section of help.sections) {
    const sectionHeading = document.createElement('h3');
    sectionHeading.textContent = section.title;
    dom.instructions.appendChild(sectionHeading);
    for (const item of section.items) {
      const line = document.createElement('p');
      const keys = document.createElement('b');
      keys.textContent = `${item.keys}:`;
      line.appendChild(keys);
      line.append(` ${item.description}`);
      dom.instructions.appendChild(line);
    }
  }
  mainHelpViewerLines = lines;
  helpViewerLines = lines;
  helpViewerIndex = 0;
  dom.helpSection.classList.remove('hidden');
  setHelpExpanded(false);
}

/** Loads runtime help content from `help.json` and applies it when available. */
async function loadHelp(): Promise<void> {
  try {
    const response = await fetch(withBase('help.json'), { cache: 'no-store' });
    if (!response.ok) {
      dom.helpSection.classList.add('hidden');
      return;
    }
    const help = (await response.json()) as HelpData;
    if (!Array.isArray(help.sections) || help.sections.length === 0) {
      dom.helpSection.classList.add('hidden');
      return;
    }
    renderHelp(help);
    dom.helpToggle.addEventListener('click', () => {
      const expanded = dom.helpToggle.getAttribute('aria-expanded') === 'true';
      setHelpExpanded(!expanded);
    });
  } catch {
    dom.helpSection.classList.add('hidden');
  }
}

/** Renders changelog sections into the collapsible updates panel. */
function renderChangelog(changelog: ChangelogData): void {
  dom.updatesPanel.innerHTML = '';
  for (const section of changelog.sections) {
    const heading = document.createElement('h3');
    heading.textContent = section.date;
    dom.updatesPanel.appendChild(heading);

    const list = document.createElement('ul');
    for (const item of section.items) {
      const li = document.createElement('li');
      if (typeof item === 'string') {
        li.textContent = item;
      } else {
        const profile = document.createElement('a');
        profile.href = `https://github.com/${encodeURIComponent(item.thanks)}`;
        profile.textContent = `@${item.thanks}`;
        li.append(item.text, ' Thanks ', profile, '.');
      }
      list.appendChild(li);
    }
    dom.updatesPanel.appendChild(list);
  }
}

/** Loads changelog entries from `changelog.json` and wires the panel toggle button. */
async function loadChangelog(): Promise<void> {
  try {
    const response = await fetch(withBase('changelog.json'), { cache: 'no-store' });
    if (!response.ok) {
      dom.updatesSection.classList.add('hidden');
      return;
    }
    const changelog = (await response.json()) as ChangelogData;
    if (!Array.isArray(changelog.sections) || changelog.sections.length === 0) {
      dom.updatesSection.classList.add('hidden');
      return;
    }
    renderChangelog(changelog);
    setUpdatesExpanded(false);
    dom.updatesToggle.addEventListener('click', () => {
      const expanded = dom.updatesToggle.getAttribute('aria-expanded') === 'true';
      setUpdatesExpanded(!expanded);
    });
  } catch {
    dom.updatesSection.classList.add('hidden');
  }
}

/** Announces status text via ARIA with brief de-duplication and auto-clear timing. */
function updateStatus(message: string): void {
  if (!state.running) {
    return;
  }
  const normalized = String(message)
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const now = performance.now();
  if (normalized && normalized === lastAnnouncementText && now - lastAnnouncementAt < 300) {
    return;
  }
  lastAnnouncementText = normalized;
  lastAnnouncementAt = now;

  if (statusTimeout !== null) {
    window.clearTimeout(statusTimeout);
  }
  dom.status.textContent = '';
  const generation = chatHistoryGeneration;
  requestAnimationFrame(() => {
    if (generation === chatHistoryGeneration) dom.status.textContent = normalized;
  });
  statusTimeout = window.setTimeout(() => {
    if (dom.status.textContent === normalized) {
      dom.status.textContent = '';
    }
  }, 4000);
}

/** Updates persistent connection/update status shown under the page heading. */
function setConnectionStatus(message: string): void {
  dom.connectionStatus.textContent = String(message).trim();
}

/** Enables/disables the connect button based on state and nickname validity. */
function updateConnectAvailability(): void {
  authController.updateConnectAvailability();
}

/** Restores persisted outbound effect levels from local storage. */
function loadEffectLevels(): void {
  const parsed = settings.loadEffectLevels();
  if (!parsed) return;
  audio.setEffectLevels(parsed);
}

/** Persists current outbound effect levels to local storage. */
function persistEffectLevels(): void {
  settings.saveEffectLevels(audio.getEffectLevels());
}

/** Restores local audio-layer toggles and applies initial voice-layer state. */
function loadAudioLayerState(): void {
  audioLayers = settings.loadAudioLayers();
  ambianceRuntime.update(state.ambiances.values(), state.player, audioLayers.world && state.running);
  audio.setVoiceLayerEnabled(audioLayers.voice);
}

/** Persists current audio-layer toggles to local storage. */
function persistAudioLayerState(): void {
  settings.saveAudioLayers(audioLayers);
}

/** Clamps microphone input gain to the supported calibration bounds. */
function clampMicInputGain(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(MIC_CALIBRATION_MIN_GAIN, Math.min(MIC_CALIBRATION_MAX_GAIN, value));
}

/** Loads persisted microphone input gain and applies default when missing. */
function loadMicInputGain(): void {
  const parsed = settings.loadMicInputGain();
  if (parsed === null) {
    audio.setOutboundInputGain(2);
    return;
  }
  audio.setOutboundInputGain(clampMicInputGain(parsed));
}

/** Persists microphone input gain to local storage. */
function persistMicInputGain(value: number): void {
  settings.saveMicInputGain(value);
}

/** Loads persisted master output volume and applies default when missing. */
function loadMasterVolume(): void {
  const parsed = settings.loadMasterVolume();
  if (parsed === null) {
    audio.setMasterVolume(50);
    return;
  }
  audio.setMasterVolume(parsed);
}

/** Persists master output volume to local storage. */
function persistMasterVolume(value: number): void {
  settings.saveMasterVolume(value);
}

/** Normalizes nickname for local per-user listen-gain preference keys. */
function peerListenGainKey(nickname: string): string {
  return nickname.trim().toLowerCase();
}

/** Returns configured listen gain for a nickname (default 1.0). */
function getPeerListenGainForNickname(nickname: string): number {
  const key = peerListenGainKey(nickname);
  const raw = peerListenGainByNickname[key];
  if (!Number.isFinite(raw)) return 1;
  return clampMicInputGain(raw);
}

/** Persists local listen gain preference for a nickname. */
function setPeerListenGainForNickname(nickname: string, gain: number): void {
  const key = peerListenGainKey(nickname);
  peerListenGainByNickname = { ...peerListenGainByNickname, [key]: clampMicInputGain(gain) };
  settings.savePeerListenGains(peerListenGainByNickname);
}

/** Applies stored listen-gain preferences to currently known peer runtimes. */
function applyConfiguredPeerListenGains(): void {
  for (const [peerId, peerState] of state.peers.entries()) {
    peerManager.setPeerListenGain(peerId, getPeerListenGainForNickname(peerState.nickname));
  }
}

/** Applies current layer toggles to peer voice, media streams, and item emitters. */
async function applyAudioLayerState(): Promise<void> {
  ambianceRuntime.update(state.ambiances.values(), state.player, audioLayers.world && state.running);
  audio.setVoiceLayerEnabled(audioLayers.voice);
  if (audioLayers.voice) {
    await peerManager.resumeRemoteAudio();
  } else {
    peerManager.suspendRemoteAudio();
  }
  const listenerPosition = { x: state.player.x, y: state.player.y, z: state.player.z };
  await radioRuntime.setLayerEnabled(audioLayers.media, state.items.values(), listenerPosition);
  await itemEmitRuntime.setLayerEnabled(audioLayers.item, state.items.values(), listenerPosition);
  await elevatorAudioRuntime.setLayerEnabled(audioLayers.item, state.items.values(), listenerPosition);
}

/** Refreshes distance-gated radio/item stream subscriptions for a listener position. */
async function refreshAudioSubscriptionsAt(listenerPosition: { x: number; y: number; z: number }, force = false): Promise<void> {
  await refreshAudioSubscriptionsForListeners([listenerPosition], force);
}

/** Refreshes distance-gated radio/item stream subscriptions for one or more listener positions. */
async function refreshAudioSubscriptionsForListeners(
  listenerPositions: Array<{ x: number; y: number; z: number }>,
  force = false,
): Promise<void> {
  if (!state.running) return;
  if (listenerPositions.length === 0) return;
  const now = Date.now();
  const anchorListener = listenerPositions[listenerPositions.length - 1];
  const tileX = Math.round(anchorListener.x);
  const tileY = Math.round(anchorListener.y);
  const tileZ = Math.round(anchorListener.z);
  const moved = tileX !== lastSubscriptionRefreshTileX || tileY !== lastSubscriptionRefreshTileY || tileZ !== lastSubscriptionRefreshTileZ;
  if (!force && !moved && now - lastSubscriptionRefreshAt < AUDIO_SUBSCRIPTION_REFRESH_MS) {
    return;
  }
  if (subscriptionRefreshInFlight) {
    subscriptionRefreshPending = true;
    return;
  }
  subscriptionRefreshInFlight = true;
  lastSubscriptionRefreshAt = now;
  lastSubscriptionRefreshTileX = tileX;
  lastSubscriptionRefreshTileY = tileY;
  lastSubscriptionRefreshTileZ = tileZ;
  try {
    await radioRuntime.sync(state.items.values(), listenerPositions);
    await itemEmitRuntime.sync(state.items.values(), listenerPositions);
    await elevatorAudioRuntime.sync(state.items.values(), anchorListener);
  } finally {
    subscriptionRefreshInFlight = false;
    if (subscriptionRefreshPending) {
      subscriptionRefreshPending = false;
      void refreshAudioSubscriptions(true);
    }
  }
}

/** Refreshes distance-gated radio/item stream subscriptions on movement or timer cadence. */
async function refreshAudioSubscriptions(force = false): Promise<void> {
  if (activeTeleport) {
    await refreshAudioSubscriptionsForListeners(
      [
        { x: activeTeleport.startX, y: activeTeleport.startY, z: activeTeleport.startZ },
        { x: activeTeleport.targetX, y: activeTeleport.targetY, z: activeTeleport.targetZ },
      ],
      force,
    );
    return;
  }
  await refreshAudioSubscriptionsAt({ x: state.player.x, y: state.player.y, z: state.player.z }, force);
}

/** Toggles a single audio layer and applies the change immediately. */
function toggleAudioLayer(layer: keyof AudioLayerState): void {
  audioLayers = { ...audioLayers, [layer]: !audioLayers[layer] };
  persistAudioLayerState();
  void applyAudioLayerState();
  updateStatus(`${layer} layer ${audioLayers[layer] ? 'on' : 'off'}.`);
  audio.sfxUiBlip();
}

/** Routes signaling transport status messages through chat buffer + status output. */
function handleSignalingStatus(message: string): void {
  if (message === 'Connected.') {
    return;
  }
  if (message === 'Disconnected.' && state.running && !reconnectInFlight) {
    reportConnectionStatus('Disconnected from server. Reconnecting...');
    void reconnectAfterSocketClose();
    return;
  }
  if (message === 'Disconnected.') {
    reportConnectionStatus('Disconnected from server.');
    return;
  }
  pushChatMessage(message);
}

/** Performs cache-busted navigation so the browser loads the newest client bundle. */
function reloadClientForVersion(versionToken: string): void {
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set('v', versionToken);
  nextUrl.searchParams.set('t', String(Date.now()));
  window.location.replace(nextUrl.toString());
}

/** Schedule a cache-busted reload when the grid reports a different release. */
function refreshClientIfVersionDiffers(reportedVersion?: string): boolean {
  if (reloadScheduledForVersionMismatch) return true;
  const version = versionRefreshTarget(APP_VERSION, reportedVersion, window.location.search);
  if (!version) return false;
  reloadScheduledForVersionMismatch = true;
  pushChatMessage(`Server is running version ${version}. Reloading client...`);
  window.setTimeout(() => reloadClientForVersion(version), 50);
  return true;
}

/** Returns true when this page load came from the version-mismatch reload flow. */
function isVersionReloadedSession(): boolean {
  const params = new URLSearchParams(window.location.search);
  return Boolean(APP_VERSION) && params.get('v') === APP_VERSION && params.has('t');
}

/** Appends a chat/system line to the bounded status history buffer. */
function recordChatMessage(message: string): void {
  messageBuffer.push(message);
  if (messageBuffer.length > 300) {
    messageBuffer.shift();
  }
  messageCursor = messageBuffer.length - 1;
}

function pushChatMessage(message: string): void {
  recordChatMessage(message);
  updateStatus(message);
}

/** The persistent connection status is already a live region. */
function reportConnectionStatus(message: string, motd?: string): void {
  recordChatMessage(message);
  if (motd) recordChatMessage(motd);
  setConnectionStatus(motd ? `${message}\n${motd}` : message);
}

/** Classifies a system chat line into a corresponding notification sound, when applicable. */
function classifySystemMessageSound(message: string): keyof typeof SYSTEM_SOUND_URLS | null {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized.startsWith('welcome. logged in as ') || normalized.endsWith(' has logged in.')) {
    return 'logon';
  }
  if (normalized.endsWith(' has logged out.')) {
    return 'logout';
  }
  if (normalized.includes(' is now known as ') || normalized.startsWith('you are now known as ')) {
    return 'notify';
  }
  if (normalized.startsWith('server rebooting in ')) {
    return 'notify';
  }
  return null;
}

/** Resolves incoming sound references to playable URLs, including proxy routing when needed. */
function resolveIncomingSoundUrl(url: string): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  const lowered = raw.toLowerCase();
  if (lowered === 'none' || lowered === 'off') return '';
  if (/^https?:/i.test(raw)) {
    return shouldProxyExternalMediaUrl(raw) ? getProxyUrlForMedia(raw) : raw;
  }
  if (/^(data:|blob:)/i.test(raw)) return raw;
  if (raw.startsWith('/sounds/')) {
    return withBase(raw.slice(1));
  }
  if (raw.startsWith('sounds/')) {
    return withBase(raw);
  }
  return raw;
}

/** Navigates buffered chat lines and speaks the selected entry. */
function navigateChatBuffer(target: 'prev' | 'next' | 'first' | 'last'): void {
  if (messageBuffer.length === 0) {
    updateStatus('No chat messages.');
    audio.sfxUiCancel();
    return;
  }

  if (target === 'first') {
    messageCursor = 0;
  } else if (target === 'last') {
    messageCursor = messageBuffer.length - 1;
  } else if (target === 'prev') {
    messageCursor = Math.max(0, messageCursor - 1);
  } else if (target === 'next') {
    messageCursor = Math.min(messageBuffer.length - 1, messageCursor + 1);
  }

  updateStatus(messageBuffer[messageCursor]);
  if (target === 'prev' || target === 'next') {
    const atStart = messageCursor === 0;
    const atEnd = messageCursor === messageBuffer.length - 1;
    if (atStart || atEnd) {
      audio.sfxUiBlip();
    }
  }
}

/** Updates compact input/output device summary labels in the pre-connect UI. */
function updateDeviceSummary(): void {
  mediaSession.updateDeviceSummary();
}

/** Returns a user-facing item label including type information. */
function itemLabel(item: WorldItem): string {
  return `${item.title} (${itemTypeLabel(item.type)})`;
}

/** Resolves effective spatial audio configuration for an item, with global fallbacks. */
function getItemSpatialConfig(item: WorldItem): { range: number; directional: boolean; facingDeg: number } {
  const global = getItemTypeGlobalProperties(item.type);
  const rawParamRange = Number(item.params.emitRange);
  const rawGlobalRange = Number(global.emitRange);
  const rawRange = Number.isFinite(rawParamRange) && rawParamRange > 0 ? rawParamRange : rawGlobalRange;
  const range = Number.isFinite(rawRange) && rawRange > 0 ? rawRange : 15;
  const directional = typeof item.params.directional === 'boolean' ? item.params.directional : global.directional === true;
  const rawFacing = Number(item.params.facing ?? 0);
  const facingDeg = Number.isFinite(rawFacing) ? normalizeDegrees(rawFacing) : 0;
  return { range, directional, facingDeg };
}

/** Enters help-view mode and announces the first help line. */
function openHelpViewer(lines: string[], returnMode: GameMode = 'normal'): void {
  if (lines.length === 0) {
    updateStatus('Help unavailable.');
    audio.sfxUiCancel();
    return;
  }
  helpViewerLines = lines;
  helpViewerReturnMode = returnMode;
  state.mode = 'helpView';
  helpViewerIndex = 0;
  updateStatus(helpViewerLines[helpViewerIndex]);
  audio.sfxUiBlip();
}

/** Returns held items and items occupying the current square for action selection. */
function getCurrentInteractionItems(): WorldItem[] {
  return itemActionRequests.order().map(id => state.items.get(id)).filter((item): item is WorldItem => Boolean(item));
}

/** Opens the shared item-selection flow for the provided context and items. */
function beginItemSelection(
  context: 'pickupDrop' | 'delete' | 'edit' | 'use' | 'secondaryUse' | 'inspect' | 'manage',
  items: WorldItem[],
): void {
  itemInteractionController.beginItemSelection(context, items);
}

/** Opens item-management options for one selected item. */
function beginItemManagement(item: WorldItem): void {
  itemInteractionController.beginItemManagement(item);
}

/** Opens item property browsing/editing mode for one item. */
function beginItemProperties(item: WorldItem, showAll = false): void {
  itemInteractionController.beginItemProperties(item, showAll);
}

/** Recomputes visible property rows for the active item-property view after item updates. */
function recomputeActiveItemPropertyKeys(itemId: string): void {
  itemInteractionController.recomputeActiveItemPropertyKeys(itemId);
}

/** Sends an item-use request for the selected item. */
function useItem(item: WorldItem): void {
  signaling.send({ type: 'item_use', itemId: item.id });
}

/** Sends an item secondary-use request for the selected item. */
function secondaryUseItem(item: WorldItem): void {
  signaling.send({ type: 'item_secondary_use', itemId: item.id });
}

/** Returns the active text-input max length for the current UI mode, if applicable. */
function textInputMaxLengthForMode(mode: typeof state.mode): number | null {
  const itemTextEntry = itemBehaviorRegistry.getTextEntry();
  if (itemTextEntry && mode === state.mode) return itemTextEntry.maxLength;
  if (mode === 'doorSettingsEdit' && !doorControls.isSecretSettingsEdit()) return doorControls.getSettingsTextEntry()?.maxLength ?? null;
  if ((mode === 'nickname' || mode === 'chat') && activeCommandPrompt) return activeCommandPrompt.maxLength;
  if (mode === 'nickname') return state.textPolicy?.nicknameInputMaxLength ?? 0;
  if (mode === 'chat') return (privateChatTarget ? state.textPolicy?.messageMaxLength : state.textPolicy?.composeMaxLength) ?? 0;
  if (mode === 'itemPropertyEdit') {
    const item = state.selectedItemId ? state.items.get(state.selectedItemId) : undefined;
    const key = state.editingPropertyKey;
    return item && key ? getItemPropertyMetadata(item.type, key)?.maxLength ?? 500 : 500;
  }
  if (mode === 'micGainEdit') return 8;
  if (mode === 'adminRoleNameEdit') return adminController.roleNameField()?.maxLength ?? null;
  if (mode === 'adminGridSettingsEdit') return gridSettingsController.getTextEntry()?.maxLength ?? null;
  if (mode === 'checkpointLabel') return state.checkpointUi?.labelField.maxLength ?? 0;
  const draftEditor = worldBuilderController.draftTextEditor(mode);
  if (draftEditor) return draftEditor.getEditingMaxLength();
  if (mode === 'worldBuilderPlatformEdit') return worldBuilderController.getEditingPlatformMaxLength();
  if (mode === 'worldBuilderPropertyEdit') return 200;
  if (mode === 'worldBuilderAmbianceEdit' || mode === 'worldBuilderRegionEdit') return 100;
  return null;
}

/** Applies pasted text into whichever mode currently owns the shared text edit buffer. */
function pasteIntoActiveTextInput(raw: string): boolean {
  const maxLength = textInputMaxLengthForMode(state.mode);
  if (maxLength === null) {
    return false;
  }
  const result = applyPastedText(raw, state.nicknameInput, state.cursorPos, maxLength, replaceTextOnNextType);
  if (!result.handled) return false;
  if (state.mode === 'chat' && result.newString !== state.nicknameInput) chatSubmission.reset();
  state.nicknameInput = result.newString;
  state.cursorPos = result.newCursorPos;
  replaceTextOnNextType = result.replaceTextOnNextType;
  return true;
}

/** Whether the current mode uses the shared single-line text editing pipeline. */
function isTextEditingMode(mode: typeof state.mode): boolean {
  return (
    (mode === 'doorSettingsEdit' && !doorControls.isSecretSettingsEdit()) ||
    mode === 'nickname' ||
    mode === 'chat' ||
    (mode === state.mode && itemBehaviorRegistry.getTextEntry() !== null) ||
    mode === 'itemPropertyEdit' ||
    mode === 'micGainEdit' ||
    mode === 'adminRoleNameEdit' ||
    mode === 'adminGridSettingsEdit' ||
    mode === 'checkpointLabel' ||
    mode === 'worldBuilderPropertyEdit' ||
    mode === 'worldBuilderAmbianceEdit' ||
    worldBuilderController.draftTextEditor(mode) !== undefined ||
    mode === 'worldBuilderPlatformEdit' ||
    mode === 'worldBuilderRegionEdit'
  );
}

/** Applies keyboard edits to the shared text buffer and emits cursor/deletion speech hints. */
function applyTextInputEdit(code: string, key: string, maxLength: number, ctrlKey = false, allowReplaceOnNextType = false): void {
  if (ctrlKey && code === 'KeyA') {
    replaceTextOnNextType = true;
    state.cursorPos = state.nicknameInput.length;
    updateStatus(`${state.nicknameInput} selected`);
    return;
  }
  if (ctrlKey && code === 'ArrowLeft') {
    state.cursorPos = moveCursorWordLeft(state.nicknameInput, state.cursorPos);
    const spoken = describeCursorWordOrCharacter(state.nicknameInput, state.cursorPos);
    if (spoken) updateStatus(spoken);
    return;
  }
  if (ctrlKey && code === 'ArrowRight') {
    state.cursorPos = moveCursorWordRight(state.nicknameInput, state.cursorPos);
    const spoken = describeCursorWordOrCharacter(state.nicknameInput, state.cursorPos);
    if (spoken) updateStatus(spoken);
    return;
  }

  const beforeText = state.nicknameInput;
  const beforeCursor = state.cursorPos;
  const mappedKey = mapTextInputKey(code, key);

  const replaceDecision = shouldReplaceCurrentText(code, key, replaceTextOnNextType);
  replaceTextOnNextType = replaceDecision.replaceTextOnNextType;
  if (allowReplaceOnNextType && replaceDecision.shouldReplace) {
    state.nicknameInput = key;
    state.cursorPos = key.length;
    return;
  }

  const result = applyTextInput(mappedKey, state.nicknameInput, state.cursorPos, maxLength);
  if (state.mode === 'chat' && result.newString !== state.nicknameInput) chatSubmission.reset();
  state.nicknameInput = result.newString;
  state.cursorPos = result.newCursorPos;
  if (code === 'Backspace') {
    const spoken = describeBackspaceDeletedCharacter(beforeText, beforeCursor);
    if (spoken) updateStatus(spoken);
  }
  if (code === 'Delete') {
    const spoken = describeDeleteDeletedCharacter(beforeText, beforeCursor);
    if (spoken) updateStatus(spoken);
  }
  if (code === 'ArrowLeft' || code === 'ArrowRight' || code === 'Home' || code === 'End') {
    const spoken = describeCursorCharacter(state.nicknameInput, state.cursorPos);
    if (spoken) updateStatus(spoken);
  }
}

/** Stops active teleport loop audio, if one is running. */
function stopTeleportLoopAudio(): void {
  if (!activeTeleportLoopStop) return;
  activeTeleportLoopStop();
  activeTeleportLoopStop = null;
}

/** Animate server-timed list travel without publishing predicted coordinates. */
function updateTeleport(): void {
  if (!activeTeleport) return;
  const progress = Math.max(0, Math.min(1, (performance.now() - activeTeleport.startedAtMs) / activeTeleport.durationMs));
  state.player.x = activeTeleport.startX + (activeTeleport.targetX - activeTeleport.startX) * progress;
  state.player.y = activeTeleport.startY + (activeTeleport.targetY - activeTeleport.startY) * progress;
}


/** Main animation/update loop for movement, spatial audio, and rendering. */
function gameLoop(): void {
  mobileControls?.sync();
  if (!state.running) {
    travelatorPresentation.cleanup();
    peerTravelatorAudio.cleanup();
    return;
  }
  updateTeleport();
  const canRideTravelator = !activeTeleport && !teleportTransition.isActive() && !state.elevatorItemId;
  if (!canRideTravelator) travelatorPresentation.cleanup();
  if (canRideTravelator) travelatorPresentation.observe(audioLayers.world);
  handleMovement();
  if (!activeTeleport) {
    void refreshAudioSubscriptions();
  }
  const listenerPosition = {
    x: state.player.x,
    y: state.player.y,
    z: state.player.z,
    acousticZoneId: state.player.acousticZoneId,
  };
  peerManager.setListenerPosition(listenerPosition.x, listenerPosition.y, listenerPosition.z);
  acousticZoneRuntime.sync(state.items.values());
  peerTravelatorAudio.update(state.peers.values(), listenerPosition, audioLayers.world);
  for (const peer of peerManager.getPeers()) {
    const acoustic = resolveWorldAcousticMix(peer, listenerPosition);
    peerManager.setPeerAcousticMix(peer.id, acoustic.gain, acoustic.lowpassHz);
  }
  audio.setListenerFacing(state.player.facingDeg);
  ambianceRuntime.update(state.ambiances.values(), listenerPosition, audioLayers.world);
  audio.updateSpatialAudio(peerManager.getPeers(), listenerPosition);
  audio.updateSpatialSamples(listenerPosition);
  radioRuntime.updateSpatialAudio(state.items, listenerPosition);
  itemEmitRuntime.updateSpatialAudio(state.items, listenerPosition);
  elevatorAudioRuntime.updateSpatialAudio(state.items, listenerPosition);
  state.cursorVisible = Math.floor(Date.now() / 500) % 2 === 0;
  renderer.draw(state);
  requestAnimationFrame(gameLoop);
}

/** Send held keys as walking or climbing intents; the grid resolves heading, inclines and placement. */
function handleMovement(): void {
  if (state.mode !== 'normal' || activeTeleport || teleportTransition.isActive() || state.elevatorItemId) return;
  const now = Date.now();
  const intent = resolveMovementIntent(state.keysPressed, audio.getSpatialMode() === 'hrtf');
  if (!intent) return;
  if (now - state.player.lastMoveTime < movementInterval(intent, movementPolicy, movementTickMs)) return;
  if (intent.type === 'climb' && state.commandAccess?.[intent.direction === 'up' ? 'climbUp' : 'climbDown'] !== true) return;
  state.player.lastMoveTime = now;
  signaling.send(intent);
}

/** Checks microphone permission state when Permissions API support is available. */
async function checkMicPermission(): Promise<boolean> {
  return mediaSession.checkMicPermission();
}

/** Starts local microphone capture and rebuilds the outbound track pipeline. */
async function setupLocalMedia(audioDeviceId = ''): Promise<void> {
  await microphoneCapture.selectInputDevice(audioDeviceId);
}

/** Runs a short RMS sample to estimate and apply a usable microphone input gain. */
async function calibrateMicInputGain(): Promise<void> {
  await mediaSession.calibrateMicInputGain(clampMicInputGain, persistMicInputGain);
  if (!state.serverCapabilities.includes('livekit_voice') && !audio.isLoopbackEnabled()) stopLocalMedia();
}

/** Stops local capture tracks and clears outbound stream references. */
function stopLocalMedia(): void {
  microphoneCapture.stop();
}

/** Maps browser media/capture errors to user-facing remediation text. */
function describeMediaError(error: unknown): string {
  return mediaSession.describeMediaError(error);
}

/** Restores loopback state captured when entering microphone gain edit mode. */
function restoreLoopbackAfterMicGainEdit(): void {
  if (micGainLoopbackRestoreState === null) {
    return;
  }
  audio.setLoopbackEnabled(micGainLoopbackRestoreState);
  micGainLoopbackRestoreState = null;
  if (!audio.isLoopbackEnabled() && !state.serverCapabilities.includes('livekit_voice')) stopLocalMedia();
}

/** Stops heartbeat timer and clears in-memory heartbeat state. */
function stopHeartbeat(): void {
  if (heartbeatTimerId !== null) {
    window.clearInterval(heartbeatTimerId);
    heartbeatTimerId = null;
  }
  heartbeatAwaitingPong = false;
  heartbeatMissedPongs = 0;
}

/** Sends one heartbeat ping packet using reserved negative ids. */
function sendHeartbeatPing(): void {
  signaling.send({ type: 'ping', clientSentAt: heartbeatNextPingId });
  heartbeatNextPingId -= 1;
  heartbeatAwaitingPong = true;
}

/** Starts heartbeat timer for stale-connection detection. */
function startHeartbeat(): void {
  stopHeartbeat();
  heartbeatAwaitingPong = false;
  sendHeartbeatPing();
  heartbeatTimerId = window.setInterval(() => {
    if (!state.running) return;
    const heartbeat = nextHeartbeatState(heartbeatMissedPongs, !heartbeatAwaitingPong);
    heartbeatMissedPongs = heartbeat.missedPongs;
    if (heartbeat.stale) {
      void reconnectAfterHeartbeatTimeout();
      return;
    }
    sendHeartbeatPing();
  }, HEARTBEAT_INTERVAL_MS);
}

/** Performs one reconnect attempt when heartbeat timeout indicates stale signaling. */
async function reconnectAfterHeartbeatTimeout(): Promise<void> {
  await reconnectWithRetry('heartbeat');
}

/** Performs immediate reconnect when websocket closes unexpectedly. */
async function reconnectAfterSocketClose(): Promise<void> {
  await reconnectWithRetry('socketClose');
}

/** Reconnects after disconnect with delay and bounded retry attempts. */
async function reconnectWithRetry(reason: 'heartbeat' | 'socketClose'): Promise<void> {
  if (reconnectInFlight || !state.running) return;
  doorControls.close();
  // Tear down the interrupted session before starting a cancellable retry sequence.
  disconnect();
  const controller = new AbortController();
  reconnectAbort = controller;
  reconnectInFlight = true;
  dom.disconnectButton.classList.remove('hidden');
  if (reason === 'heartbeat') {
    pushChatMessage('Connection stale. Reconnecting...');
  }
  try {
    const connected = await runReconnectAttempts({
      signal: controller.signal,
      connect: () => connectAttempt(controller),
      onRetry: (attempt, delayMs) => {
        const seconds = Math.round(delayMs / 1000);
        pushChatMessage(`Reconnect attempt ${attempt} failed. Retrying in ${seconds} seconds...`);
      },
    });
    if (!connected && !controller.signal.aborted) {
      pushChatMessage(`Reconnect failed after ${RECONNECT_MAX_ATTEMPTS} attempts. Press Connect to retry.`);
      audio.sfxUiCancel();
    }
  } finally {
    if (reconnectAbort === controller) {
      reconnectAbort = null;
      reconnectInFlight = false;
      if (!state.running) dom.disconnectButton.classList.add('hidden');
    }
  }
}

/** Sends current auth request over signaling websocket after socket open. */
function sendAuthRequest(): void {
  authController.sendAuthRequest();
}

/** Handles server auth-required prompts prior to world welcome. */
function handleAuthRequired(message: Extract<IncomingMessage, { type: 'auth_required' }>): void {
  applyGridName(message.gridName);
  if (refreshClientIfVersionDiffers(message.serverVersion)) return;
  authController.handleAuthRequired(message);
}

/** Applies auth result state and terminates failed auth attempts quickly. */
async function handleAuthResult(message: Extract<IncomingMessage, { type: 'auth_result' }>): Promise<void> {
  if (message.nickname) {
    const resolved = message.nickname;
    if (resolved) {
      state.player.nickname = resolved;
    }
  }
  await authController.handleAuthResult(message);
}

/** Handles server-pushed role/permission refresh events for the current session. */
function handleAuthPermissions(message: Extract<IncomingMessage, { type: 'auth_permissions' }>): void {
  const hadVoiceSend = authController.getVoiceSendAllowed();
  authController.handleAuthPermissions(message);
  worldBuilderController.reconcileAccess();
  if (itemPropertyEditor.ownsCurrentScreen()) itemInteractionController.reconcileAccess();
  microphoneCapture.onVoicePermissionChange(hadVoiceSend, authController.getVoiceSendAllowed());
  if (hadVoiceSend && !authController.getVoiceSendAllowed()) {
    audio.setLoopbackEnabled(false);
    micGainLoopbackRestoreState = null;
    if (state.mode === 'micGainEdit') state.mode = 'normal';
  }
  if (state.mode === 'commandPalette' && commandPaletteReturnMode === 'listUsers') refreshCommandPalette();
}

/** Handles server role-list response for admin menu flows. */
function handleAdminRolesList(message: Extract<IncomingMessage, { type: 'admin_roles_list' }>): void {
  adminController.handleAdminRolesList(message);
}

/** Handles server user-list response for admin menu flows. */
function handleAdminUsersList(message: Extract<IncomingMessage, { type: 'admin_users_list' }>): void {
  adminController.handleAdminUsersList(message);
}

/** Handles server transfer-target list response for item-management transfer flow. */
function handleItemTransferTargets(message: Extract<IncomingMessage, { type: 'item_transfer_targets' }>): void {
  itemInteractionController.handleItemTransferTargets(message);
}

/** Handles server hand-target list response for item-management handoff flow. */
function handleItemHandTargets(message: Extract<IncomingMessage, { type: 'item_hand_targets' }>): void {
  itemInteractionController.handleItemHandTargets(message);
}

/** Handles structured admin action result packets. */
function handleAdminActionResult(message: Extract<IncomingMessage, { type: 'admin_action_result' }>): void {
  adminController.handleAdminActionResult(message);
  audio.sfxUiConfirm();
}

/** Builds dependencies shared by connect/disconnect flow helpers. */
function getConnectionFlowDeps(explicitCredentials = false): ConnectFlowDeps {
  return {
    state,
    dom,
    updateStatus: (message) => {
      if (!state.running) {
        setConnectionStatus(message);
        return;
      }
      if (reconnectInFlight && message === 'Disconnected.') {
        return;
      }
      if (message === 'Disconnected.' || message.startsWith('Connect failed.')) {
        reportConnectionStatus(message);
      } else {
        pushChatMessage(message);
      }
    },
    updateConnectAvailability,
    mediaIsConnecting: () => mediaSession.isConnecting(),
    mediaSetConnecting: (value) => mediaSession.setConnecting(value),
    mediaStopLocalMedia: () => stopLocalMedia(),
    signalingConnect: (handler, onDisconnected) => signaling.connect(handler as (message: IncomingMessage) => Promise<void>, onDisconnected, explicitCredentials),
    signalingSendAuth: () => sendAuthRequest(),
    signalingDisconnect: () => signaling.disconnect(),
    onMessage: (message, onWelcome) => onSignalingMessage(message as IncomingMessage, onWelcome),
    peerManagerCleanupAll: () => {
      peerManager.cleanupAll();
      voiceMutes.clearSession();
    },
    radioCleanupAll: () => radioRuntime.cleanupAll(),
    emitCleanupAll: () => {
      travelatorPresentation.cleanup();
      peerTravelatorAudio.cleanup();
      teleportTransition.reset();
      stopTeleportLoopAudio();
      activeTeleportLoopToken += 1;
      activeTeleport = null;
      ambianceRuntime.cleanup();
      state.ambiances.clear();
      itemEmitRuntime.cleanupAll();
      elevatorAudioRuntime.cleanupAll();
    },
    playLogoutSound: () => {
      void audio.playSample(SYSTEM_SOUND_URLS.logout, 1);
    },
  };
}

/** Performs end-to-end connect flow: validation, media setup, then signaling connection. */
async function connect(): Promise<void> {
  if (state.running) return;
  doorControls.close();
  cancelReconnect();
  connectionAbort?.abort();
  await connectAttempt(new AbortController(), true);
}

/** Waits for one complete signaling/authentication attempt. */
async function connectAttempt(controller: AbortController, deliberate = false): Promise<boolean> {
  connectionAbort = controller;
  const explicitCredentials = authController.beginConnection(deliberate);
  setConnectionStatus('Connecting...');
  return runConnectFlow(getConnectionFlowDeps(explicitCredentials), controller.signal);
}

/** Cancels automatic retries, including any pending connection attempt. */
function cancelReconnect(): void {
  reconnectAbort?.abort();
  reconnectAbort = null;
  reconnectInFlight = false;
}

/** Tears down active session state, media, peers, and UI back to pre-connect mode. */
function disconnect(terminalReason?: string): void {
  state.commandAccess = undefined;
  state.serverCapabilities = [];
  mainCommandMenu.cancel();
  commandText.cancel();
  activeCommandPrompt = null;
  mainCommandRows = [];
  chatSubmission.reset();
  itemActionRequests.reset();
  worldReadouts.reset();
  privateChatTarget = null;
  privateNicknameCompose = false;
  itemPropertyEditor.reset();
  elevatorControls.reset();
  worldBuilderController.resetDraftEditors();
  worldBuilderController.resetPlatformEditor();
  cancelReconnect();
  connectionAbort?.abort();
  connectionAbort = null;
  stopHeartbeat();
  runDisconnectFlow(getConnectionFlowDeps(), terminalReason);
  pendingEscapeDisconnect = false;
  restoreLoopbackAfterMicGainEdit();
  subscriptionRefreshPending = false;
  subscriptionRefreshInFlight = false;
  lastSubscriptionRefreshAt = 0;
  lastSubscriptionRefreshTileX = Math.round(state.player.x);
  lastSubscriptionRefreshTileY = Math.round(state.player.y);
  stopTeleportLoopAudio();
  activeTeleport = null;
  itemInteractionController.reset();
  worldBuilderController.resetCheckpoints();
  itemBehaviorRegistry.cleanup();
}

/** Connects the authenticated browser to its LiveKit voice room. */
async function connectLiveKit(url: string, token: string): Promise<void> {
  try {
    if (!await peerManager.connectToRoom(url, token)) return;
    for (const peer of state.peers.values()) peerManager.ensurePeer(peer.id, peer);
  } catch (error) {
    console.error('LiveKit connection failed:', error);
  }
}

const onAppMessage = createOnMessageHandler({
  handleLocate,
  handleMovementLanding: () => {
    travelatorPresentation.observe(audioLayers.world);
    void refreshAudioSubscriptions(true);
  },
  handleWorldReadout: worldReadouts.handle,
  handleLocationArrival: message => {
    audio.sfxTileDiscoveryPing({ hasItem: message.hasItem, hasDoor: message.hasDoor });
    if (message.hasUser) audio.sfxTileUserPing();
    if (message.labels.length) updateStatus(message.labels.join(', '));
  },
  handleLocalPosition: (position) => {
    if (!activeTeleport || (position.x === activeTeleport.startX && position.y === activeTeleport.startY && position.z === activeTeleport.startZ)) return;
    activeTeleport = null;
    stopTeleportLoopAudio();
    activeTeleportLoopToken += 1;
  },
  handleChatSubmitResult: (message) => chatSubmission.handleResult(message),
  getWorldGridSize: () => worldGridSize,
  setWorldGridSize: (size) => {
    worldGridSize = size;
  },
  setStructurePresets: (presets: StructurePreset[]) => worldBuilderController.setPresets(presets),
  setAmbianceTypes: (types) => {
    ambianceRuntime.setTypes(types.map((type) => ({ ...type, url: resolveIncomingSoundUrl(type.url) })));
    worldBuilderController.setAmbianceTypes(types);
  },
  refreshStructureGeometry: () => {
    wallEdgeIndex = buildWallEdgeIndex(state.structures.values());
  },
  setMovementTickMs: (value) => {
    movementTickMs = Math.max(1, value);
  },
  setMovementPolicy: value => { movementPolicy = value; },
  setConnecting: (value) => {
    mediaSession.setConnecting(value);
    updateConnectAvailability();
  },
  rendererSetGridSize: (size) => renderer.setGridSize(size),
  applyServerItemUiDefinitions: (defs) => applyServerItemUiDefinitions(defs as Parameters<typeof applyServerItemUiDefinitions>[0]),
  state,
  dom,
  peerManager,
  refreshAudioSubscriptions,
  refreshAcousticModel,
  cleanupItemAudio: (itemId) => {
    radioRuntime.cleanup(itemId);
    itemEmitRuntime.cleanup(itemId);
    elevatorAudioRuntime.cleanup(itemId);
  },
  applyAudioLayerState,
  gameLoop,
  playWorldSound: (url, source) => worldAudio.playSample(url, source),
  playWorldSoundSequence: (urls, source) => {
    void worldAudio.playSequence(urls, source);
  },
  handleItemActionResultStatus: (message) => itemPropertyEditor.handleActionResult(message) || itemBehaviorRegistry.onActionResultStatus(message),
  handleItemBehaviorIncomingMessage: (message) => {
    const handled = itemBehaviorRegistry.onIncomingMessage(message);
    if (message.type === 'item_session_closed') {
      const routes = closeItemSessionUi({ mode: state.mode, commandPaletteReturnMode, helpViewerReturnMode }, message.kind, handled);
      state.mode = routes.mode;
      commandPaletteReturnMode = routes.commandPaletteReturnMode;
      helpViewerReturnMode = routes.helpViewerReturnMode;
    } else if (handled && state.mode === 'commandPalette' && itemBehaviorRegistry.canOpenModeCommandPalette(commandPaletteReturnMode)) {
      refreshCommandPalette();
    }
    return handled;
  },
  handleItemBehaviorPeerLeft: (senderId) => itemBehaviorRegistry.onPeerLeft(senderId),
  getAudioLayers: () => audioLayers,
  pushChatMessage,
  classifySystemMessageSound,
  ACTION_SOUND_URL,
  CHAT_SOUND_URL,
  PRIVATE_SOUND_URL,
  SYSTEM_SOUND_URLS,
  playSample: (url, gain = 1) => {
    void audio.playSample(url, gain);
  },
  updateStatus,
  audioUiBlip: () => audio.sfxUiBlip(),
  audioUiConfirm: () => audio.sfxUiConfirm(),
  audioUiCancel: () => audio.sfxUiCancel(),
  recomputeActiveItemPropertyKeys,
  getItemPropertyValue,
  getItemById: (itemId) => state.items.get(itemId),
  shouldAnnounceItemPropertyEcho: (itemId) => itemPropertyEditor.shouldAnnounceEcho(itemId),
  playLocateToneAt: (x, y) => audio.sfxLocate({ x: x - state.player.x, y: y - state.player.y }),
  resolveIncomingSoundUrl,
  handleAuthRequired,
  handleAuthResult,
  handleSessionReplaced: (message) => authController.handleSessionReplaced(message),
  handleAuthPermissions,
  handleAdminRolesList,
  handleAdminUsersList,
  handleAdminActionResult,
  handleGridSettingsResult: message => gridSettingsController.result(message),
  handleItemTransferTargets,
  handleItemHandTargets,
  handleItemActions: itemActionRequests.handle,
  handleCommandMenu: mainCommandMenu.result,
  handleCommandText: commandText.result,
  handleDoorResult: doorControls.result,
  handleCheckpointResult: (message) => worldBuilderController.handleCheckpointResult(message),
  handleElevatorStatus: (message) => elevatorControls.handleStatus(message),
  handlePeerTeleport: () => {},
  handleWorldRestored: () => {
    commandText.cancel();
    activeCommandPrompt = null;
    travelatorPresentation.cleanup();
    peerTravelatorAudio.cleanup();
    itemPropertyEditor.reset();
    elevatorControls.reset();
    worldBuilderController.resetDraftEditors();
    worldBuilderController.resetPlatformEditor();
    worldBuilderController.resetCheckpoints(true);
    doorControls.close();
    teleportTransition.reset();
    stopTeleportLoopAudio();
    activeTeleportLoopToken += 1;
    activeTeleport = null;
    radioRuntime.cleanupAll();
    ambianceRuntime.cleanup();
    itemEmitRuntime.cleanupAll();
    elevatorAudioRuntime.cleanupAll();
    itemInteractionController.reset();
    itemBehaviorRegistry.cleanup();
    state.mode = 'normal';
    state.editingPropertyKey = null;
    state.keysPressed = {};
    state.elevatorItemId = null;
  },
  handleBuilderAuthoringResult: (message) => {
    if (!doorControls.handleAuthoringResult(message)) worldBuilderController.handleAuthoringResult(message);
  },
  handleStructureActionResult: (message) => worldBuilderController.handleActionResult(message),
  handleTravelatorAuthoringResult: (message) => worldBuilderController.travelators.handleAuthoringResult(message),
  handleTravelatorActionResult: (message) => worldBuilderController.travelators.handleActionResult(message),
  handleInclineAuthoringResult: (message) => worldBuilderController.inclines.handleAuthoringResult(message),
  handleInclineActionResult: (message) => worldBuilderController.inclines.handleActionResult(message),
  handleRegionActionResult: (message) => worldBuilderController.handleRegionActionResult(message),
  handlePlatformActionResult: (message) => worldBuilderController.handlePlatformActionResult(message),
  handleAmbianceActionResult: (message) => worldBuilderController.handleAmbianceActionResult(message),
  handleTeleportTransition: (message) => teleportTransition.handle(message),
  connectToLiveKit: (url, token) => {
    void connectLiveKit(url, token);
  },
});

/** Handles signaling packets with heartbeat/restart metadata before app-level dispatch. */
async function onSignalingMessage(message: IncomingMessage, onWelcome?: () => void): Promise<void> {
  if (message.type === 'grid_branding') {
    applyGridName(message.gridName);
    return;
  }
  if (message.type === 'pong') {
    heartbeatMissedPongs = 0;
    heartbeatAwaitingPong = false;
    if (message.clientSentAt < 0) return;
  }
  let restartAnnouncement: string | null = null;
  let connectedAnnouncement: string | null = null;
  let playSelfLoginSound = false;
  if (message.type === 'welcome') {
    if (!acceptWelcome(message, refreshClientIfVersionDiffers, () => signaling.send({ type: 'welcome_ready' }))) return;
    adminController.resetPendingLists();
    gridSettingsController.reset();
    itemPropertyEditor.reset();
    chatSubmission.setPolicy(message.worldConfig?.chatDeliveryPolicy ?? null);
    applyGridName(message.serverInfo?.gridName);
    const uiAdminActions =
      (message.uiDefinitions as { adminMenu?: { actions?: Array<{ id: string; label: string }> } } | undefined)?.adminMenu?.actions ??
      message.auth?.adminMenuActions;
    authController.applyWelcomeAuth(message.auth, uiAdminActions);
    voiceMutes.setScope(signalingUrl, authController.getAuthUserId());
    const incomingInstanceId = String(message.serverInfo?.instanceId ?? '').trim() || null;
    const incomingServerVersion = String(message.serverInfo?.serverVersion ?? '').trim() || 'unknown';
    connectedAnnouncement = reconnectInFlight
      ? `Reconnected to server. Version ${incomingServerVersion}.`
      : `Connected to server. Version ${incomingServerVersion}.`;
    playSelfLoginSound = !reconnectInFlight;
    if (activeServerInstanceId && incomingInstanceId && activeServerInstanceId !== incomingInstanceId) {
      restartAnnouncement = 'Server restarted.';
    }
    activeServerInstanceId = incomingInstanceId;
    startHeartbeat();
  }
  if (message.type === 'world_restored') adminController.resetPendingLists();
  await onAppMessage(message);
  if (message.type === 'welcome') {
    onWelcome?.();
    await microphoneCapture.onWelcome();
    if (playSelfLoginSound) {
      void audio.playSample(SYSTEM_SOUND_URLS.logon, 1);
    }
  }
  itemBehaviorRegistry.onUseResultMessage(message);
  itemBehaviorRegistry.onWorldUpdate();
  elevatorControls.reconcile();
  worldBuilderController.reconcileDraftEditors();
  worldBuilderController.reconcilePlatforms();
  if (message.type === 'structure_upsert' || message.type === 'structure_remove') {
    worldBuilderController.reconcileWalls();
    doorControls.reconcileWorld();
  }
  if (message.type === 'ambiance_upsert' || message.type === 'ambiance_remove') worldBuilderController.reconcileAmbiances();
  if (message.type === 'region_upsert' || message.type === 'region_remove') worldBuilderController.reconcileRegions();
  applyConfiguredPeerListenGains();
  if (restartAnnouncement) {
    audio.sfxUiConfirm();
  }
  if (connectedAnnouncement) {
    const motd = playSelfLoginSound && message.type === 'welcome' ? message.serverInfo?.motd : '';
    reportConnectionStatus([restartAnnouncement, connectedAnnouncement].filter(Boolean).join(' '), motd);
  }
}

/** Toggles local microphone track mute state. */
function toggleMute(): void {
  state.isMuted = !state.isMuted;
  mediaSession.applyMuteToTrack(state.isMuted);
  updateStatus(state.isMuted ? 'Muted.' : 'Unmuted.');
}

function getUsableInteractionItems(secondary = false): WorldItem[] {
  const defaultUseId = itemActionRequests.defaultUse();
  if (defaultUseId) {
    const item = state.items.get(defaultUseId);
    return item ? [item] : [];
  }
  return getCurrentInteractionItems().filter(item => itemActionRequests.get(item.id).some(action =>
    action.id === (secondary ? 'secondary_use' : 'use')));
}

function toggleOutputModeCommand(): void {
  outputMode = audio.toggleOutputMode();
  mediaSession.saveOutputMode(outputMode);
  updateStatus(outputMode === 'mono' ? 'Mono output.' : 'Stereo output.');
  audio.sfxUiBlip();
}

function turnCommand(direction: 'left' | 'right'): void {
  signaling.send({ type: 'turn', direction });
}

function toggleHrtfCommand(): void {
  const mode = audio.getSpatialMode() === 'hrtf' ? 'standard' : 'hrtf';
  audio.setSpatialMode(mode);
  settings.saveSpatialMode(mode);
  updateStatus(mode === 'hrtf' ? (outputMode === 'mono' ? 'HRTF on. Mono output is active.' : 'HRTF on.') : 'HRTF off.');
  audio.sfxUiBlip();
}

function toggleLoopbackCommand(): void {
  if (!audio.isLoopbackEnabled() && !mediaSession.getOutboundStream()) {
    const mode = state.mode;
    void microphoneCapture.ensureForLocalUse().then((ready) => {
      if (!ready || state.mode !== mode || !state.running) {
        if (!state.serverCapabilities.includes('livekit_voice')) stopLocalMedia();
        return;
      }
      const enabled = audio.toggleLoopback();
      updateStatus(enabled ? 'Loopback on.' : 'Loopback off.');
      audio.sfxUiBlip();
    });
    return;
  }
  const enabled = audio.toggleLoopback();
  updateStatus(enabled ? 'Loopback on.' : 'Loopback off.');
  audio.sfxUiBlip();
  if (!enabled && !state.serverCapabilities.includes('livekit_voice')) stopLocalMedia();
}

function adjustMasterVolumeCommand(step: number): void {
  const next = audio.adjustMasterVolume(step);
  persistMasterVolume(next);
  updateStatus(`Master volume ${next}`);
  audio.sfxEffectLevel(next === 50);
}

function openEffectSelectCommand(): void {
  const currentEffect = audio.getCurrentEffect();
  const currentIndex = EFFECT_SEQUENCE.findIndex((effect) => effect.id === currentEffect.id);
  state.effectSelectIndex = currentIndex >= 0 ? currentIndex : 0;
  state.mode = 'effectSelect';
  announceMenuEntry('Effects', EFFECT_SEQUENCE[state.effectSelectIndex].label);
}

function adjustEffectValueCommand(step: number): void {
  const adjusted = audio.adjustCurrentEffectLevel(step);
  if (!adjusted) return;
  persistEffectLevels();
  audio.sfxEffectLevel(adjusted.value === adjusted.defaultValue);
  updateStatus(`${adjusted.label} ${adjusted.value}`);
}

function speakFacingCommand(): void {
  const label = state.facingLabels?.[state.player.facingDeg];
  if (!label) return;
  updateStatus(`Facing ${label}.`);
  audio.sfxUiBlip();
}

function speakCoordinatesCommand(): void {
  worldReadouts.request('location', result => {
    updateStatus(result.text);
    audio.sfxUiBlip(result.hasStructures ? 880 : undefined);
  });
}

function openMicGainEditCommand(): void {
  const mode = state.mode;
  void microphoneCapture.ensureForLocalUse().then((ready) => {
    if (!ready || !state.running || state.mode !== mode) {
      if (!state.serverCapabilities.includes('livekit_voice')) stopLocalMedia();
      return;
    }
    state.mode = 'micGainEdit';
    state.nicknameInput = formatSteppedNumber(audio.getOutboundInputGain(), MIC_INPUT_GAIN_STEP);
    state.cursorPos = state.nicknameInput.length;
    replaceTextOnNextType = true;
    micGainLoopbackRestoreState = audio.isLoopbackEnabled();
    audio.setLoopbackEnabled(true);
    announceMenuEntry('Microphone gain', state.nicknameInput);
  });
}

function calibrateMicrophoneCommand(): void {
  const mode = state.mode;
  void microphoneCapture.ensureForLocalUse().then(async (ready) => {
    if (!ready || !state.running || state.mode !== mode) {
      if (!state.serverCapabilities.includes('livekit_voice')) stopLocalMedia();
      return;
    }
    await calibrateMicInputGain();
  });
}

function openAdminMenuCommand(): void {
  adminController.openAdminMenu();
}

function openWorldBuilderCommand(): void {
  worldBuilderController.open();
}

function chooseDoorOrItem(secondary: boolean): boolean {
  const doors = state.doorActions.filter(door => !secondary || door.secondaryLabel);
  if (!doors.length) return false;
  const items = getUsableInteractionItems(secondary);
  if (doors.length === 1 && items.length === 0) {
    doorControls.use(doors[0], secondary);
    return true;
  }
  const options = [
    ...doors.map(door => ({ id: 'door/' + door.doorId, label: secondary ? door.secondaryLabel! : door.label })),
    ...items.map(item => ({id:'item/' + item.id, label:itemLabel(item)})),
  ];
  optionSelector.open({title:secondary ? 'Secondary action' : 'Use', options,
    onCancel:() => { state.mode = 'normal'; },
    onSelect(id) {
      state.mode = 'normal';
      const target = doors.find(d => 'door/' + d.doorId === id);
      if (target) { doorControls.use(target, secondary); return; }
      const item = items.find(candidate => 'item/' + candidate.id === id);
      if (item) {
        if (secondary) secondaryUseItem(item);
        else useItem(item);
      }
    }});
  return true;
}

function useItemCommand(): void {
  itemActionRequests.request(undefined, true, () => {
    if (chooseDoorOrItem(false)) return;
    const usable = getUsableInteractionItems();
    if (usable.length === 0) {
      updateStatus('No usable items here.');
      audio.sfxUiCancel();
      return;
    }
    if (usable.length === 1) {
      useItem(usable[0]);
      return;
    }
    beginItemSelection('use', usable);
  });
}

function secondaryUseItemCommand(): void {
  itemActionRequests.request(undefined, true, () => {
    if (chooseDoorOrItem(true)) return;
    const usable = getUsableInteractionItems(true);
    if (usable.length === 0) {
      updateStatus('No usable items here.');
      audio.sfxUiCancel();
      return;
    }
    if (usable.length === 1) {
      secondaryUseItem(usable[0]);
      return;
    }
    beginItemSelection('secondaryUse', usable);
  });
}

function speakUsersCommand(): void {
  worldReadouts.request('people', result => { updateStatus(result.text); audio.sfxUiBlip(); });
}

function addItemCommand(): void {
  const itemTypeSequence = getItemTypeSequence();
  if (itemTypeSequence.length === 0) {
    updateStatus('No item types available.');
    audio.sfxUiCancel();
    return;
  }
  state.addItemTypeIndex = Math.max(0, Math.min(state.addItemTypeIndex, itemTypeSequence.length - 1));
  state.mode = 'addItem';
  announceMenuEntry('Add item', itemTypeLabel(itemTypeSequence[state.addItemTypeIndex]));
}

function listItemsCommand(): void {
  worldReadouts.request('items', result => {
    state.sortedItemIds = result.entries.map(entry => entry.id);
    if (!result.entries.length) { updateStatus('No items to list.'); audio.sfxUiCancel(); return; }
    state.itemListIndex = 0;
    state.mode = 'listItems';
    announceMenuEntry(`${result.entries.length} ${result.entries.length === 1 ? 'item' : 'items'}`, result.entries[0].description);
  });
}

function handleLocate(result: Extract<IncomingMessage, { type: 'locate_result' }>): void {
  const { kind, target } = result;
  const item = kind === 'item' && target ? state.items.get(target.id) : undefined;
  const peer = kind === 'user' && target ? state.peers.get(target.id) : undefined;
  if (!target || (!item && !peer)) {
    updateStatus(kind === 'item' ? 'No items to locate.' : 'No users to locate.');
    audio.sfxUiCancel();
    return;
  }
  audio.sfxLocate({ x: target.x - state.player.x, y: target.y - state.player.y });
  updateStatus(target.description);
}

/** Sends pickup or drop intent for the selected item using its current server state. */
function pickupDropItem(item: WorldItem): void {
  const action = itemActionRequests.get(item.id).find(row => row.id === 'pickup' || row.id === 'drop')?.id;
  if (action === 'drop') {
    signaling.send({ type: 'item_drop', itemId: item.id });
  } else if (action === 'pickup') {
    signaling.send({ type: 'item_pickup', itemId: item.id });
  }
}

/** Ask the grid for candidates before showing a keyboard item selector. */
function selectActionItems(context: 'pickupDrop' | 'manage' | 'edit', ids: string[], empty: string, perform: (item: WorldItem) => void): void {
  itemActionRequests.request(undefined, true, (projection) => {
    const items = itemActionRequests.order()
      .filter(id => projection[id]?.some(action => ids.includes(action.id)))
      .map(id => state.items.get(id)).filter((item): item is WorldItem => Boolean(item));
    if (!items.length) { updateStatus(empty); audio.sfxUiCancel(); return; }
    if (items.length === 1) perform(items[0]);
    else beginItemSelection(context, items);
  });
}

function pickupDropItemCommand(): void {
  selectActionItems('pickupDrop', ['pickup', 'drop'], 'No items to pick up or drop.', pickupDropItem);
}

function openItemManagementCommand(): void {
  selectActionItems('manage', ['delete', 'transfer', 'hand', 'duplicate'], 'No items.', beginItemManagement);
}

function editItemCommand(): void {
  selectActionItems('edit', ['edit'], 'No editable item here.', beginItemProperties);
}

function inspectItemCommand(): void {
  itemActionRequests.request(undefined, true, () => {
    const items = getCurrentInteractionItems();
    if (items.length === 0) {
      updateStatus('No item to inspect.');
      audio.sfxUiCancel();
      return;
    }
    if (items.length === 1) {
      beginItemProperties(items[0], true);
      return;
    }
    beginItemSelection('inspect', items);
  });
}

function pingServerCommand(): void {
  signaling.send({ type: 'ping', clientSentAt: Date.now() });
}

function selectedUser(): PeerState | undefined {
  return state.peers.get(state.sortedPeerIds[state.listIndex]);
}

function userListLabel(peer: PeerState): string {
  return voiceMutes.isMuted(peer) ? `${peer.nickname}, voice muted for you` : peer.nickname;
}

function describeUserListRow(peer: PeerState): string {
  const volume = formatSteppedNumber(getPeerListenGainForNickname(peer.nickname), MIC_INPUT_GAIN_STEP);
  const entry = worldReadouts.get('users', peer.id);
  const presence = entry?.presence ? `, ${entry.presence}` : '';
  return `${userListLabel(peer)}${presence}, volume ${volume}, ${entry?.direction ?? ''}, ${entry?.location ?? ''}${entry?.carrying ?? ''}`;
}

function listUsersCommand(): void {
  worldReadouts.request('users', result => {
    state.sortedPeerIds = result.entries.map(entry => entry.id);
    if (!result.entries.length) { updateStatus('No users to list.'); audio.sfxUiCancel(); return; }
    state.listIndex = 0;
    state.mode = 'listUsers';
    const first = state.peers.get(state.sortedPeerIds[0]);
    if (first) announceMenuEntry(`${result.entries.length} ${result.entries.length === 1 ? 'user' : 'users'}`, describeUserListRow(first));
  });
}

function openHelpCommand(): void {
  openHelpViewer(mainHelpViewerLines);
}

function startChat(label: string): void {
  activeCommandPrompt = null;
  chatSubmission.reset();
  privateChatTarget = null;
  privateNicknameCompose = false;
  state.mode = 'chat';
  state.nicknameInput = '';
  state.cursorPos = 0;
  replaceTextOnNextType = false;
  updateStatus(label);
  audio.sfxUiBlip();
}

function openPrivateChat(peer: PeerState): void {
  requestTextCommand('openPrivateChat', peer.id);
}

function requestTextCommand(id: TextCommand, targetId?: string): void {
  if (!state.serverCapabilities.includes('command_text_request')) {
    updateStatus('This grid needs an update to support text commands.');
    audio.sfxUiCancel();
    return;
  }
  commandText.open(id, targetId);
}

function escapeCommand(): void {
  if (pendingEscapeDisconnect) {
    pendingEscapeDisconnect = false;
    disconnect();
    return;
  }
  pendingEscapeDisconnect = true;
  updateStatus('Press Escape again to disconnect.');
  audio.sfxUiCancel();
}

const mainModeCommandHandlers: Record<MainModeCommand, () => void> = {
  climbUp: () => signaling.send({ type: 'climb', direction: 'up' }),
  climbDown: () => signaling.send({ type: 'climb', direction: 'down' }),
  editNickname: () => requestTextCommand('editNickname'),
  toggleMute,
  toggleOutputMode: toggleOutputModeCommand,
  toggleHrtf: toggleHrtfCommand,
  turnLeft: () => turnCommand('left'),
  turnRight: () => turnCommand('right'),
  toggleLoopback: toggleLoopbackCommand,
  toggleVoiceLayer: () => toggleAudioLayer('voice'),
  toggleItemLayer: () => toggleAudioLayer('item'),
  toggleMediaLayer: () => toggleAudioLayer('media'),
  toggleWorldLayer: () => toggleAudioLayer('world'),
  masterVolumeUp: () => adjustMasterVolumeCommand(5),
  masterVolumeDown: () => adjustMasterVolumeCommand(-5),
  openEffectSelect: openEffectSelectCommand,
  effectValueUp: () => adjustEffectValueCommand(5),
  effectValueDown: () => adjustEffectValueCommand(-5),
  speakCoordinates: speakCoordinatesCommand,
  speakFacing: speakFacingCommand,
  openMicGainEdit: openMicGainEditCommand,
  calibrateMicrophone: calibrateMicrophoneCommand,
  useItem: useItemCommand,
  secondaryUseItem: secondaryUseItemCommand,
  speakUsers: speakUsersCommand,
  addItem: addItemCommand,
  locateNearestItem: () => signaling.send({ type: 'locate', kind: 'item' }),
  listItems: listItemsCommand,
  pickupDropItem: pickupDropItemCommand,
  speakHeldItems: () => worldReadouts.request('held', result => updateStatus(result.text)),
  openItemManagement: openItemManagementCommand,
  editItem: editItemCommand,
  inspectItem: inspectItemCommand,
  pingServer: pingServerCommand,
  locateNearestUser: () => signaling.send({ type: 'locate', kind: 'user' }),
  listUsers: listUsersCommand,
  openHelp: openHelpCommand,
  openChat: () => requestTextCommand('openChat'),
  openPrivateChat: () => requestTextCommand('openPrivateChat'),
  openAdminMenu: openAdminMenuCommand,
  openWorldBuilder: openWorldBuilderCommand,
  chatPrev: () => navigateChatBuffer('prev'),
  chatNext: () => navigateChatBuffer('next'),
  chatFirst: () => navigateChatBuffer('first'),
  chatLast: () => navigateChatBuffer('last'),
  escape: escapeCommand,
};

function itemContextActions(itemId: string) {
  return getItemActions(itemActionRequests.get(itemId), (action) => {
    itemActionRequests.request(itemId, false, () => {
      if (!itemActionRequests.get(itemId).some((entry) => entry.id === action)) {
        updateStatus('This item action is no longer available.'); audio.sfxUiCancel(); return;
      }
      const item = state.items.get(itemId);
      if (!item) return;
      if (action === 'inspect') beginItemProperties(item, true);
      else if (action === 'edit') beginItemProperties(item);
      else if (action === 'pickup' || action === 'drop') pickupDropItem(item);
      else if (action === 'use') useItem(item);
      else if (action === 'secondary_use') secondaryUseItem(item);
      else if (['delete', 'transfer', 'hand', 'duplicate'].includes(action)) {
        itemInteractionController.runManagementAction(itemId, action as 'delete' | 'transfer' | 'hand' | 'duplicate');
      }
    });
  });
}

function openItemContext(itemId: string): void {
  commandText.cancel();
  mainCommandMenu.cancel();
  itemActionRequests.request(itemId, false, () => {
    const commands = itemContextActions(itemId);
    if (!commands.length) { updateStatus('No item actions available.'); audio.sfxUiCancel(); return; }
    commandPaletteCommands.splice(0, commandPaletteCommands.length, ...commands);
    commandPaletteIndex = 0;
    commandPaletteReturnMode = state.mode === 'optionSelect' ? 'normal' : state.mode;
    state.mode = 'commandPalette';
    announceMenuEntry('Item actions', formatCommandMenuLabel(commands[0]));
  });
}

function getAvailableCommandPaletteEntriesForMode(mode: GameMode, peerId = state.sortedPeerIds[state.listIndex]): Array<CommandDescriptor & { run: () => void | Promise<void> }> {
  if (mode === 'listItems') return itemContextActions(state.sortedItemIds[state.itemListIndex]);
  if (mode === 'listUsers') {
    return getUserActions(peerId, {
      get actions() { return state.userActions ?? []; },
      teleport: (peer) => travelToListTarget('user', peer.id),
      getPeer: (id) => state.peers.get(id),
      isMuted: (peer) => voiceMutes.isMuted(peer),
      toggleMute: (peer) => {
        voiceMutes.toggleMute(peer);
        peerManager.refreshVoiceMutes();
      },
      announce: updateStatus,
      sendPrivateMessage: openPrivateChat,
    });
  }
  if (mode === 'normal') {
    return mainCommandRows.map((descriptor) => ({
      ...descriptor,
      run: () => executeGridCommand(descriptor.id),
    }));
  }
  if (itemBehaviorRegistry.canOpenModeCommandPalette(mode)) {
    return itemBehaviorRegistry.getModeCommands(mode).map((descriptor) => ({
      ...descriptor,
      run: descriptor.run ?? (() => {
        itemBehaviorRegistry.runModeCommand(mode, descriptor.id);
      }),
    }));
  }
  return [];
}

function canOpenCommandPaletteInMode(mode: GameMode): boolean {
  return mode === 'normal' || mode === 'listUsers' || mode === 'listItems' || mode === 'commandPalette' || itemBehaviorRegistry.canOpenModeCommandPalette(mode);
}

function refreshCommandPalette(): void {
  const selected = commandPaletteCommands[commandPaletteIndex]?.id;
  const next = getAvailableCommandPaletteEntriesForMode(commandPaletteReturnMode, commandPalettePeerId);
  commandPaletteCommands.splice(0, commandPaletteCommands.length, ...next);
  commandPaletteIndex = restoreMenuRowIndex(next, selected, commandPaletteIndex);
  if (next.length && next[commandPaletteIndex].id !== selected) updateStatus(formatCommandMenuLabel(next[commandPaletteIndex]));
}

function openCommandPalette(): void {
  commandText.cancel();
  if (state.mode === 'listItems') { openItemContext(state.sortedItemIds[state.itemListIndex]); return; }
  const sourceMode = state.mode;
  if (sourceMode === 'commandPalette') {
    return;
  }
  mainCommandMenu.cancel();
  if (sourceMode === 'normal') {
    commandPaletteCommands.length = 0;
    commandPaletteReturnMode = 'normal';
    state.mode = 'commandPalette';
    if (!requestNormalCommands(presentNormalCommands)) {
      state.mode = 'normal';
      updateStatus('Connect to a grid first.');
    }
    return;
  }
  itemBehaviorRegistry.onModeCommandsOpen(sourceMode);
  commandPalettePeerId = sourceMode === 'listUsers' ? state.sortedPeerIds[state.listIndex] : undefined;
  const commands = getAvailableCommandPaletteEntriesForMode(sourceMode, commandPalettePeerId);
  if (commands.length === 0) {
    updateStatus('No commands available in this mode.');
    audio.sfxUiCancel();
    return;
  }
  commandPaletteCommands.splice(0, commandPaletteCommands.length, ...commands);
  commandPaletteIndex = 0;
  commandPaletteReturnMode = sourceMode;
  state.mode = 'commandPalette';
  announceMenuEntry(sourceMode === 'listUsers' ? 'User actions' : 'Commands', formatCommandMenuLabel(commandPaletteCommands[0]));
}

function executeCommandPaletteSelection(): void {
  const selected = commandPaletteCommands[commandPaletteIndex];
  if (!selected) return;
  state.mode = commandPaletteReturnMode;
  void selected.run();
}

/** Handles command-mode keybindings while in main gameplay mode. */
function executeGridCommand(command: MainPaletteCommand): void {
  commandText.cancel();
  runGridCommand(state.commandAccess, command,
    command === 'chooseElevatorFloor' ? elevatorControls.open : mainModeCommandHandlers[command],
    reason => { updateStatus(reason); audio.sfxUiCancel(); },
  );
}

function handleNormalModeInput(code: string, shiftKey: boolean): void {
  if (code !== 'Escape' && pendingEscapeDisconnect) {
    pendingEscapeDisconnect = false;
  }
  const command = resolveMainModeCommand(code, shiftKey);
  if (!command) return;
  executeGridCommand(command);
}

/** Handles linear help viewer navigation and exit keys. */
function handleHelpViewModeInput(code: string): void {
  if (helpViewerLines.length === 0) {
    state.mode = 'normal';
    updateStatus('Help unavailable.');
    audio.sfxUiCancel();
    return;
  }

  if (code === 'ArrowDown') {
    helpViewerIndex = Math.min(helpViewerLines.length - 1, helpViewerIndex + 1);
    updateStatus(helpViewerLines[helpViewerIndex]);
    audio.sfxUiBlip();
    return;
  }
  if (code === 'ArrowUp') {
    helpViewerIndex = Math.max(0, helpViewerIndex - 1);
    updateStatus(helpViewerLines[helpViewerIndex]);
    audio.sfxUiBlip();
    return;
  }
  if (code === 'Home') {
    helpViewerIndex = 0;
    updateStatus(helpViewerLines[helpViewerIndex]);
    audio.sfxUiBlip();
    return;
  }
  if (code === 'End') {
    helpViewerIndex = helpViewerLines.length - 1;
    updateStatus(helpViewerLines[helpViewerIndex]);
    audio.sfxUiBlip();
    return;
  }
  if (code === 'Escape') {
    state.mode = helpViewerReturnMode;
    updateStatus('Closed help.');
    audio.sfxUiCancel();
  }
}

/** Handles command palette list navigation, tooltips, and execution. */
function handleCommandPaletteModeInput(code: string, key: string): void {
  if (mainCommandMenu.pending) {
    if (code === 'Escape') {
      mainCommandMenu.cancel();
      state.mode = commandPaletteReturnMode;
      updateStatus('Closed commands.');
      audio.sfxUiCancel();
    }
    return;
  }
  if (commandPaletteCommands.length === 0) {
    state.mode = commandPaletteReturnMode;
    updateStatus('No commands available.');
    audio.sfxUiCancel();
    return;
  }
  const control = handleMenuRowKey(code, key, commandPaletteCommands, commandPaletteIndex, {
    label: formatCommandMenuLabel,
    tooltip: (entry) => entry.tooltip,
    updateStatus,
    blip: () => audio.sfxUiBlip(),
    helpBlip: () => audio.sfxUiBlip(),
  });
  if (control.type === 'move') {
    commandPaletteIndex = control.index;
    return;
  }
  if (code === 'Space') return;
  if (control.type === 'select') {
    executeCommandPaletteSelection();
    return;
  }
  if (control.type === 'cancel') {
    state.mode = commandPaletteReturnMode;
    updateStatus('Closed commands.');
    audio.sfxUiCancel();
  }
}

/** Handles chat compose mode including submit/cancel and inline editing keys. */
function handleChatModeInput(code: string, key: string, ctrlKey: boolean): void {
  const editAction = getEditSessionAction(code);
  if (editAction === 'submit') {
    const rawMessage = state.nicknameInput;
    if (rawMessage.trim().length > 0 || privateChatTarget || privateNicknameCompose) {
      chatSubmission.begin(rawMessage, {
        ...(privateChatTarget ? { targetId: privateChatTarget } : {}),
        ...(privateNicknameCompose ? { privateOnly: true } : {}),
      });
    } else {
      state.mode = 'normal';
      audio.sfxUiCancel();
      updateStatus('Cancelled.');
    }
    return;
  }

  if (editAction === 'cancel') {
    chatSubmission.reset();
    state.mode = privateChatTarget ? 'listUsers' : 'normal';
    privateChatTarget = null;
    privateNicknameCompose = false;
    state.nicknameInput = '';
    state.cursorPos = 0;
    updateStatus('Cancelled.');
    audio.sfxUiCancel();
    return;
  }

  applyTextInputEdit(code, key, textInputMaxLengthForMode('chat')!, ctrlKey);
}

/** Handles direct microphone gain editing mode with keyboard stepping and validation. */
function handleMicGainEditModeInput(code: string, key: string, ctrlKey: boolean): void {
  const adjustment = applyNumericPropertyKey(code, state, MIC_GAIN_METADATA, {
    setReplaceTextOnNextType: (replace) => { replaceTextOnNextType = replace; },
    updateStatus,
    cue: (success) => success ? audio.sfxUiBlip() : audio.sfxUiCancel(),
  }, audio.getOutboundInputGain());
  if (adjustment) {
    audio.setOutboundInputGain(Number(adjustment.value));
    return;
  }

  const editAction = getEditSessionAction(code);
  if (editAction === 'submit') {
    const value = Number(state.nicknameInput.trim());
    if (!Number.isFinite(value)) {
      updateStatus(`Volume must be between ${MIC_CALIBRATION_MIN_GAIN} and ${MIC_CALIBRATION_MAX_GAIN}.`);
      audio.sfxUiCancel();
      return;
    }
    const snapped = snapNumberToStep(value, MIC_INPUT_GAIN_STEP, MIC_CALIBRATION_MIN_GAIN);
    if (snapped < MIC_CALIBRATION_MIN_GAIN || snapped > MIC_CALIBRATION_MAX_GAIN) {
      updateStatus(`Volume must be between ${MIC_CALIBRATION_MIN_GAIN} and ${MIC_CALIBRATION_MAX_GAIN}.`);
      audio.sfxUiCancel();
      return;
    }
    const applied = audio.setOutboundInputGain(snapped);
    persistMicInputGain(applied);
    state.mode = 'normal';
    replaceTextOnNextType = false;
    restoreLoopbackAfterMicGainEdit();
    announcePropertyValue(updateStatus, formatSteppedNumber(applied, MIC_INPUT_GAIN_STEP));
    audio.sfxUiConfirm();
    return;
  }

  if (editAction === 'cancel') {
    state.mode = 'normal';
    replaceTextOnNextType = false;
    restoreLoopbackAfterMicGainEdit();
    updateStatus('Cancelled.');
    audio.sfxUiCancel();
    return;
  }

  applyTextInputEdit(code, key, 8, ctrlKey, true);
}

/** Handles effect menu list navigation and selection. */
function handleEffectSelectModeInput(code: string, key: string): void {
  const control = handleListControlKey(code, key, EFFECT_SEQUENCE, state.effectSelectIndex, (effect) => effect.label);
  if (control.type === 'move') {
    state.effectSelectIndex = control.index;
    updateStatus(EFFECT_SEQUENCE[state.effectSelectIndex].label);
    audio.sfxUiBlip();
    return;
  }

  if (control.type === 'select') {
    const selected = EFFECT_SEQUENCE[state.effectSelectIndex];
    const effect = audio.setOutboundEffect(selected.id);
    state.mode = 'normal';
    updateStatus(effect.label);
    audio.sfxUiBlip();
    return;
  }

  if (control.type === 'cancel') {
    state.mode = 'normal';
    updateStatus('Cancelled.');
    audio.sfxUiCancel();
  }
}

function travelToListTarget(targetKind: 'user' | 'item', targetId: string | undefined): void {
  if (!targetId) return;
  state.mode = 'normal';
  signaling.send({ type: 'teleport_to', targetKind, targetId });
}

/** Handles list navigation for nearby/known users and teleport-on-select. */
function handleListModeInput(code: string, key: string): void {
  if (state.sortedPeerIds.length === 0) {
    state.mode = 'normal';
    return;
  }

  if (code === 'ArrowLeft' || code === 'ArrowRight') {
    const peerId = state.sortedPeerIds[state.listIndex];
    const entry = state.peers.get(peerId);
    if (!entry) return;
    const current = getPeerListenGainForNickname(entry.nickname);
    const adjustment = adjustPropertyValue(code, current, MIC_GAIN_METADATA)!;
    const next = Number(adjustment.value);
    setPeerListenGainForNickname(entry.nickname, next);
    peerManager.setPeerListenGain(peerId, next);
    announcePropertyValue(updateStatus, adjustment.displayValue);
    if (adjustment.hitBoundary) audio.sfxUiCancel();
    else audio.sfxUiBlip();
    return;
  }

  const control = handleListControlKey(
    code,
    key,
    state.sortedPeerIds,
    state.listIndex,
    (peerId) => state.peers.get(peerId)?.nickname ?? '',
  );
  if (control.type === 'move') {
    state.listIndex = control.index;
    const entry = state.peers.get(state.sortedPeerIds[state.listIndex]);
    if (!entry) return;
    updateStatus(describeUserListRow(entry));
    if (control.reason === 'initial') {
      audio.sfxUiBlip();
    }
    return;
  }

  if (control.type === 'select') {
    travelToListTarget('user', state.sortedPeerIds[state.listIndex]);
    return;
  }

  if (control.type === 'cancel') {
    state.mode = 'normal';
    updateStatus('Exit list mode.');
    audio.sfxUiCancel();
  }
}

/** Handles item list navigation and teleport-on-select. */
function handleListItemsModeInput(code: string, key: string): void {
  if (state.sortedItemIds.length === 0) {
    state.mode = 'normal';
    return;
  }

  const control = handleListControlKey(code, key, state.sortedItemIds, state.itemListIndex, (itemId) => {
    const item = state.items.get(itemId);
    return item ? itemLabel(item) : '';
  });
  if (control.type === 'move') {
    state.itemListIndex = control.index;
    const item = state.items.get(state.sortedItemIds[state.itemListIndex]);
    if (!item) return;
    updateStatus(worldReadouts.get('items', item.id)?.description ?? itemLabel(item));
    if (control.reason === 'initial') {
      audio.sfxUiBlip();
    }
    return;
  }
  if (control.type === 'select') {
    travelToListTarget('item', state.sortedItemIds[state.itemListIndex]);
    return;
  }
  if (control.type === 'cancel') {
    state.mode = 'normal';
    updateStatus('Exit item list mode.');
    audio.sfxUiCancel();
  }
}

/** Handles add-item type selection and item-type tooltip readout. */
function handleAddItemModeInput(code: string, key: string): void {
  const itemTypeSequence = getItemTypeSequence();
  if (itemTypeSequence.length === 0) {
    state.mode = 'normal';
    updateStatus('No item types available.');
    audio.sfxUiCancel();
    return;
  }
  const control = handleMenuRowKey(code, key, itemTypeSequence, state.addItemTypeIndex, {
    label: (itemType) => `${itemTypeLabel(itemType)}.`,
    searchLabel: itemTypeLabel,
    tooltip: getItemTypeTooltip,
    updateStatus,
    blip: () => audio.sfxUiBlip(),
    helpBlip: () => audio.sfxUiBlip(),
  });
  if (control.type === 'move') {
    state.addItemTypeIndex = control.index;
    return;
  }
  if (code === 'Space') return;
  if (control.type === 'select') {
    signaling.send({ type: 'item_add', itemType: itemTypeSequence[state.addItemTypeIndex] });
    state.mode = 'normal';
    return;
  }
  if (control.type === 'cancel') {
    state.mode = 'normal';
    updateStatus('Cancelled.');
    audio.sfxUiCancel();
  }
}


/** Handles generic selected-item list flow used by pickup/delete/edit/use/inspect contexts. */
function handleSelectItemModeInput(code: string, key: string): void {
  itemInteractionController.handleSelectItemModeInput(code, key);
}

/** Handles item-management action menu (`z`) for the selected square item. */
function handleItemManageOptionsModeInput(code: string, key: string): void {
  itemInteractionController.handleItemManageOptionsModeInput(code, key);
}

/** Handles target-user selection for item transfer action. */
function handleItemManageTransferUserModeInput(code: string, key: string): void {
  itemInteractionController.handleItemManageTransferUserModeInput(code, key);
}

/** Handles top-level Shift+Z admin menu action selection. */
function handleAdminMenuModeInput(code: string, key: string): void {
  adminController.handleAdminMenuModeInput(code, key);
}

/** Handles role list selection flow, including add-role entry. */
function handleAdminRoleListModeInput(code: string, key: string): void {
  adminController.handleAdminRoleListModeInput(code, key);
}

/** Handles role permission toggle and delete flow. */
function handleAdminRolePermissionListModeInput(code: string, key: string): void {
  adminController.handleAdminRolePermissionListModeInput(code, key);
}

/** Handles replacement-role selection while deleting a role. */
function handleAdminRoleDeleteReplacementModeInput(code: string, key: string): void {
  adminController.handleAdminRoleDeleteReplacementModeInput(code, key);
}

/** Handles user list selection for change-role/ban/unban flows. */
function handleAdminUserListModeInput(code: string, key: string): void {
  adminController.handleAdminUserListModeInput(code, key);
}

/** Handles role selection for a previously selected user target. */
function handleAdminUserRoleSelectModeInput(code: string, key: string): void {
  adminController.handleAdminUserRoleSelectModeInput(code, key);
}

/** Handles yes/no confirmation for delete-account admin flow. */
function handleAdminUserDeleteConfirmModeInput(code: string, key: string): void {
  adminController.handleAdminUserDeleteConfirmModeInput(code, key);
}

/** Handles text edit for new-role creation from admin role list. */
function handleAdminRoleNameEditModeInput(code: string, key: string, ctrlKey: boolean): void {
  adminController.handleAdminRoleNameEditModeInput(code, key, ctrlKey);
}

const itemPropertyEditor = createItemPropertyEditor({
  state,
  signalingSend: (message) => signaling.send(message as OutgoingMessage),
  getItemPropertyValue,
  itemPropertyLabel,
  isItemPropertyEditable,
  getItemPropertyOptionValues,
  openOptionSelector: (request) => optionSelector.open(request),
  describeItemPropertyHelp,
  closeOptionSelector: (request) => optionSelector.close(request),
  isOptionSelectorActive: (request) => optionSelector.isActive(request),
  getItemPropertyMetadata,
  validateNumericItemPropertyInput,
  applyTextInputEdit,
  setReplaceTextOnNextType: (value) => {
    replaceTextOnNextType = value;
  },
  onPreviewPropertyChange: (item, key, value) => {
    itemBehaviorRegistry.onPropertyPreviewChange(item, key, value);
  },
  updateStatus,
  sfxUiBlip: () => audio.sfxUiBlip(),
  sfxUiCancel: () => audio.sfxUiCancel(),
});

/** Handles nickname edit mode submission/cancel and text editing keys. */
function handleNicknameModeInput(code: string, key: string, ctrlKey: boolean): void {
  const editAction = getEditSessionAction(code);
  if (editAction === 'submit') {
    const clean = state.nicknameInput;
    if (clean) {
      const payload: OutgoingMessage = { type: 'update_nickname', nickname: clean };
      signaling.send(payload);
    } else {
      updateStatus('Cancelled.');
      audio.sfxUiCancel();
    }
    state.mode = 'normal';
    replaceTextOnNextType = false;
    return;
  }

  if (editAction === 'cancel') {
    state.mode = 'normal';
    replaceTextOnNextType = false;
    updateStatus('Cancelled.');
    audio.sfxUiCancel();
    return;
  }

  applyTextInputEdit(code, key, state.textPolicy?.nicknameInputMaxLength ?? 0, ctrlKey, true);
}

function handleModeInput(input: ModeInput): void {
  if (state.mode === 'doorKeypad') {
    doorControls.handleKeypadInput(input.code, input.key);
    return;
  }
  if (state.mode === 'doorSettings' || state.mode === 'doorSettingsEdit') {
    doorControls.handleSettingsInput(state.mode, input.code, input.key, input.ctrlKey);
    return;
  }
  if (itemBehaviorRegistry.handleModeInput(state.mode, input)) {
    return;
  }
  dispatchModeInput({
    mode: state.mode,
    input,
    handlers: {
      nickname: ({ code: currentCode, key: currentKey, ctrlKey: currentCtrlKey }) =>
        handleNicknameModeInput(currentCode, currentKey, currentCtrlKey),
      chat: ({ code: currentCode, key: currentKey, ctrlKey: currentCtrlKey }) =>
        handleChatModeInput(currentCode, currentKey, currentCtrlKey),
      micGainEdit: ({ code: currentCode, key: currentKey, ctrlKey: currentCtrlKey }) =>
        handleMicGainEditModeInput(currentCode, currentKey, currentCtrlKey),
      commandPalette: ({ code: currentCode, key: currentKey }) => handleCommandPaletteModeInput(currentCode, currentKey),
      effectSelect: ({ code: currentCode, key: currentKey }) => handleEffectSelectModeInput(currentCode, currentKey),
      helpView: ({ code: currentCode }) => handleHelpViewModeInput(currentCode),
      listUsers: ({ code: currentCode, key: currentKey }) => handleListModeInput(currentCode, currentKey),
      listItems: ({ code: currentCode, key: currentKey }) => handleListItemsModeInput(currentCode, currentKey),
      addItem: ({ code: currentCode, key: currentKey }) => handleAddItemModeInput(currentCode, currentKey),
      selectItem: ({ code: currentCode, key: currentKey }) => handleSelectItemModeInput(currentCode, currentKey),
      itemManageOptions: ({ code: currentCode, key: currentKey }) => handleItemManageOptionsModeInput(currentCode, currentKey),
      itemManageTransferUser: ({ code: currentCode, key: currentKey }) =>
        handleItemManageTransferUserModeInput(currentCode, currentKey),
      confirmYesNo: ({ code: currentCode, key: currentKey }) => confirmationController.handleInput(currentCode, currentKey),
      optionSelect: ({ code: currentCode, key: currentKey }) => optionSelector.handleInput(currentCode, currentKey),
      adminMenu: ({ code: currentCode, key: currentKey }) => handleAdminMenuModeInput(currentCode, currentKey),
      adminGridSettings: ({ code, key, ctrlKey }) => gridSettingsController.handleInput(code, key, ctrlKey),
      adminGridSettingsEdit: ({ code, key, ctrlKey }) => gridSettingsController.handleInput(code, key, ctrlKey),
      adminRoleList: ({ code: currentCode, key: currentKey }) => handleAdminRoleListModeInput(currentCode, currentKey),
      adminRolePermissionList: ({ code: currentCode, key: currentKey }) =>
        handleAdminRolePermissionListModeInput(currentCode, currentKey),
      adminRoleDeleteReplacement: ({ code: currentCode, key: currentKey }) =>
        handleAdminRoleDeleteReplacementModeInput(currentCode, currentKey),
      adminUserList: ({ code: currentCode, key: currentKey }) => handleAdminUserListModeInput(currentCode, currentKey),
      adminUserRoleSelect: ({ code: currentCode, key: currentKey }) => handleAdminUserRoleSelectModeInput(currentCode, currentKey),
      adminUserDeleteConfirm: ({ code: currentCode, key: currentKey }) => handleAdminUserDeleteConfirmModeInput(currentCode, currentKey),
      adminRoleNameEdit: ({ code: currentCode, key: currentKey, ctrlKey: currentCtrlKey }) =>
        handleAdminRoleNameEditModeInput(currentCode, currentKey, currentCtrlKey),
      checkpointMenu: ({ code, key }) => worldBuilderController.handleCheckpointInput(code, key),
      checkpointLabel: ({ code, key, ctrlKey }) => worldBuilderController.handleCheckpointInput(code, key, ctrlKey),
      checkpointList: ({ code, key }) => worldBuilderController.handleCheckpointInput(code, key),
      checkpointPreview: ({ code, key }) => worldBuilderController.handleCheckpointInput(code, key),
      worldBuilder: ({ code: currentCode, key: currentKey }) => worldBuilderController.handleRoot(currentCode, currentKey),
      worldBuilderPreset: ({ code: currentCode, key: currentKey }) => worldBuilderController.handlePreset(currentCode, currentKey),
      worldBuilderDirection: ({ code: currentCode, key: currentKey }) => worldBuilderController.handleDirection(currentCode, currentKey),
      worldBuilderWallList: ({ code: currentCode, key: currentKey }) => worldBuilderController.handleWallList(currentCode, currentKey),
      worldBuilderWallActions: ({ code: currentCode, key: currentKey }) => worldBuilderController.handleWallActions(currentCode, currentKey),
      worldBuilderPropertyList: ({ code: currentCode, key: currentKey }) => worldBuilderController.handlePropertyList(currentCode, currentKey),
      worldBuilderRegionList: ({ code, key }) => worldBuilderController.handleRegionList(code, key),
      worldBuilderTravelatorList: ({ code, key }) => worldBuilderController.travelators.handleList(code, key),
      worldBuilderTravelatorActions: ({ code, key }) => worldBuilderController.travelators.handleActions(code, key),
      worldBuilderTravelatorEdit: ({ code, key, ctrlKey }) => worldBuilderController.travelators.handleEdit(code, key, ctrlKey),
      worldBuilderInclineList: ({ code, key }) => worldBuilderController.inclines.handleList(code, key),
      worldBuilderInclineActions: ({ code, key }) => worldBuilderController.inclines.handleActions(code, key),
      worldBuilderInclineEdit: ({ code, key, ctrlKey }) => worldBuilderController.inclines.handleEdit(code, key, ctrlKey),
      worldBuilderPlatformList: ({ code, key }) => worldBuilderController.handlePlatformList(code, key),
      worldBuilderPlatformActions: ({ code, key }) => worldBuilderController.handlePlatformActions(code, key),
      worldBuilderPlatformEdit: ({ code, key, ctrlKey }) => worldBuilderController.handlePlatformEdit(code, key, ctrlKey),
      worldBuilderRegionActions: ({ code, key }) => worldBuilderController.handleRegionActions(code, key),
      worldBuilderRegionEdit: ({ code, key, ctrlKey }) => worldBuilderController.handleRegionEdit(code, key, ctrlKey),
      worldBuilderAmbianceList: ({ code, key }) => worldBuilderController.handleAmbianceList(code, key),
      worldBuilderAmbianceActions: ({ code, key }) => worldBuilderController.handleAmbianceActions(code, key),
      worldBuilderAmbianceEdit: ({ code, key, ctrlKey }) => worldBuilderController.handleAmbianceEdit(code, key, ctrlKey),
      worldBuilderPropertyEdit: ({ code: currentCode, key: currentKey, ctrlKey: currentCtrlKey }) =>
        worldBuilderController.handlePropertyEdit(currentCode, currentKey, currentCtrlKey),
      itemProperties: ({ code: currentCode, key: currentKey }) =>
        itemPropertyEditor.handleItemPropertiesModeInput(currentCode, currentKey),
      itemPropertyEdit: ({ code: currentCode, key: currentKey, ctrlKey: currentCtrlKey }) =>
        itemPropertyEditor.handleItemPropertyEditModeInput(currentCode, currentKey, currentCtrlKey),
    },
    onNormalMode: handleNormalModeInput,
  });
}

/** Enumerates audio devices, updates selectors, and persists preferred choices. */
async function populateAudioDevices(): Promise<void> {
  await mediaSession.populateAudioDevices();
}

/** Opens settings modal and focuses device controls. */
function openSettings(): void {
  lastFocusedElement = document.activeElement;
  dom.settingsModal.classList.remove('hidden');
  settingsOwnsMicCapture = !mediaSession.getOutboundStream() && (!state.running || state.commandAccess?.toggleMute !== true);
  void (async () => {
    if (!state.running || authController.getVoiceSendAllowed()) {
      await microphoneCapture.ensureForLocalUse();
    }
    await populateAudioDevices();
  })();
  dom.audioInputSelect.focus();
}

/** Closes settings modal and restores focus back to prior element or game canvas. */
function closeSettings(): void {
  dom.settingsModal.classList.add('hidden');
  if (settingsOwnsMicCapture && !audio.isLoopbackEnabled() && state.commandAccess?.toggleMute !== true) {
    microphoneCapture.stop();
  }
  settingsOwnsMicCapture = false;
  if (lastFocusedElement instanceof HTMLElement) {
    lastFocusedElement.focus();
  } else {
    dom.canvas.focus();
  }
}

function getMobileTextEntry(): MobileTextEntry | null {
  const itemTextEntry = itemBehaviorRegistry.getTextEntry();
  if (itemTextEntry) return itemTextEntry;
  if (state.mode === 'doorKeypad') return doorControls.getKeypadTextEntry();
  if (state.mode === 'doorSettingsEdit') return doorControls.getSettingsTextEntry();
  if (state.mode === 'adminGridSettingsEdit') return gridSettingsController.getTextEntry();
  const maxLength = textInputMaxLengthForMode(state.mode);
  if (maxLength === null) return null;
  if (state.mode === 'chat') {
    const label = (privateChatTarget ? activeCommandPrompt?.title : activeCommandPrompt?.label) ?? 'Chat message';
    return { label, value: state.nicknameInput, maxLength, inputMode: 'text', submitLabel: activeCommandPrompt?.submitLabel ?? 'Send' };
  }
  if (state.mode === 'nickname') {
    return { label: activeCommandPrompt?.label ?? 'Nickname', value: state.nicknameInput, maxLength, inputMode: 'text', submitLabel: activeCommandPrompt?.submitLabel ?? 'Save' };
  }
  if (state.mode === 'itemPropertyEdit') {
    const key = state.editingPropertyKey;
    return {
      label: key ? itemPropertyLabel(key) : 'Property value',
      value: state.nicknameInput,
      maxLength,
      inputMode: 'text',
      submitLabel: 'Save',
    };
  }
  if (state.mode === 'micGainEdit') {
    return { label: 'Microphone gain', value: state.nicknameInput, maxLength, inputMode: 'decimal', submitLabel: 'Save' };
  }
  if (state.mode === 'checkpointLabel') {
    const field = state.checkpointUi?.labelField;
    return { label: field?.label ?? '', value: state.nicknameInput, maxLength, inputMode: 'text', submitLabel: state.checkpointUi?.pages.home.find(row => row.id === 'save')?.label ?? '' };
  }
  if (state.mode === 'worldBuilderRegionEdit') {
    return { label: 'Region name', value: state.nicknameInput, maxLength, inputMode: 'text', submitLabel: 'Save' };
  }
  const draftEditor = worldBuilderController.draftTextEditor(state.mode);
  if (draftEditor) return draftEditor.getTextEntry();
  if (state.mode === 'worldBuilderPlatformEdit') {
    return worldBuilderController.getPlatformTextEntry();
  }
  if (state.mode === 'worldBuilderAmbianceEdit') {
    const label = worldBuilderController.getEditingAmbiancePropertyLabel();
    return { label, value: state.nicknameInput, maxLength, inputMode: label === 'Name' ? 'text' : 'decimal', submitLabel: 'Save' };
  }
  if (state.mode === 'worldBuilderPropertyEdit') {
    const label = worldBuilderController.getEditingPropertyLabel();
    return {
      label,
      value: state.nicknameInput,
      maxLength,
      inputMode: label === 'Contact sound' ? 'text' : 'decimal',
      submitLabel: 'Save',
    };
  }
  const roleName = adminController.roleNameField();
  return roleName ? { label: roleName.fieldLabel, value: state.nicknameInput, maxLength, inputMode: 'text', submitLabel: 'Save' } : null;
}

function pressMobileDirection(code: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
  if (!state.running || state.mode !== 'normal' || activeTeleport || teleportTransition.isActive()) return;
  state.keysPressed[code] = true;
}

function releaseMobileDirection(code: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
  state.keysPressed[code] = false;
}

function getMobileCommands(): MobileCommand[] {
  return getAvailableCommandPaletteEntriesForMode(state.mode).map((command) => ({
    id: command.id,
    label: command.label,
    section: command.section,
    tooltip: command.tooltip,
    run: command.run,
  }));
}

function requestMobileCommands(apply: (commands: MobileCommand[]) => void): void {
  if (state.mode === 'normal') {
    if (!requestNormalCommands(() => apply(getMobileCommands()))) apply([]);
    return;
  }
  if (state.mode === 'listItems') {
    const itemId = state.sortedItemIds[state.itemListIndex];
    if (!itemId) { apply([]); return; }
    itemActionRequests.request(itemId, false, () => {
      if (!state.running || state.mode !== 'listItems' || state.sortedItemIds[state.itemListIndex] !== itemId) return;
      apply(getMobileCommands());
    });
    return;
  }
  apply(getMobileCommands());
}

setupKeyboardInputHandlers({
  dom: {
    settingsModal: dom.settingsModal,
    settingsButton: dom.settingsButton,
    mobileCommandDialog: dom.mobileCommandDialog,
    canvas: dom.canvas,
  },
  state,
  isTextEditingMode,
  closeSettings,
  hasBlockedArrowTeleport: (code, shiftKey) => Boolean((activeTeleport || teleportTransition.isActive())
    && (code.startsWith('Arrow') || (state.mode === 'normal' && (CLIMBING_KEYS.has(code) || (!shiftKey && WALKING_LETTERS.has(code)))))),
  handleModeInput,
  canOpenCommandPaletteInMode,
  openCommandPalette,
  onPointerContextMenu: openPointerItemMenu,
  getModeKeyUpTarget: (activeMode) => itemBehaviorRegistry.getModeKeyUpTarget(activeMode, commandPaletteReturnMode),
  onModeKeyUp: (mode, { code, shiftKey }) => {
    itemBehaviorRegistry.handleModeKeyUp(mode, {
      code,
      shiftKey,
    });
  },
  onReleaseAllKeys: () => itemBehaviorRegistry.releaseHeldKeys(),
  pasteIntoActiveTextInput,
  updateStatus,
  setReplaceTextOnNextType: (value) => {
    replaceTextOnNextType = value;
  },
});
mobileControls = setupMobileControls({
  dom: {
    container: dom.mobileControls,
    body: dom.mobileControlsBody,
    toggle: dom.mobileControlsToggle,
    enabled: dom.mobileControlsEnabled,
    up: dom.mobileUp,
    down: dom.mobileDown,
    left: dom.mobileLeft,
    right: dom.mobileRight,
    use: dom.mobileUse,
    back: dom.mobileBack,
    chat: dom.mobileChat,
    commands: dom.mobileCommands,
    mute: dom.mobileMute,
    commandDialog: dom.mobileCommandDialog,
    selectedUserRow: dom.mobileSelectedUserRow,
    commandTitle: dom.mobileCommandTitle,
    commandList: dom.mobileCommandList,
    commandClose: dom.mobileCommandClose,
    textForm: dom.mobileTextEntry,
    textLabel: dom.mobileTextEntryLabel,
    textInput: dom.mobileTextInput,
    textSubmit: dom.mobileTextSubmit,
    textCancel: dom.mobileTextCancel,
  },
  getRunning: () => state.running,
  getMode: () => state.mode,
  getMuted: () => state.isMuted,
  getCommands: getMobileCommands,
  requestCommands: requestMobileCommands,
  canRequestCommands: (mode) => mode === 'normal' || mode === 'listItems',
  getSelectedUserLabel: () => {
    const peer = state.mode === 'listUsers' ? selectedUser() : undefined;
    return peer ? userListLabel(peer) : null;
  },
  dispatchInput: handleModeInput,
  pressDirection: pressMobileDirection,
  releaseDirection: releaseMobileDirection,
  openChat: () => executeGridCommand('openChat'),
  focusGrid: () => dom.canvas.focus({ preventScroll: true }),
  toggleMute: () => executeGridCommand('toggleMute'),
  getTextEntry: getMobileTextEntry,
  setTextEntry: (value, cursor) => {
    if (state.mode === 'doorKeypad') {
      doorControls.setKeypadText(value);
      return;
    }
    if (state.mode === 'doorSettingsEdit') {
      doorControls.setSettingsText(value, cursor);
      return;
    }
    if (state.mode === 'chat' && value !== state.nicknameInput) chatSubmission.reset();
    state.nicknameInput = value;
    state.cursorPos = cursor;
    replaceTextOnNextType = false;
  },
  loadEnabled: () => settings.loadMobileControlsEnabled(),
  saveEnabled: (value) => settings.saveMobileControlsEnabled(value),
  loadExpanded: () => settings.loadMobileControlsExpanded(),
  saveExpanded: (value) => settings.saveMobileControlsExpanded(value),
});
setupDomUiHandlers({
  dom,
  updateConnectAvailability,
  connect,
  disconnect,
  openSettings,
  closeSettings,
  updateStatus,
  getGridName: () => activeGridName,
  sfxUiBlip: () => audio.sfxUiBlip(),
  setupLocalMedia,
  setPreferredInput: (id, name) => {
    mediaSession.setPreferredInput(id, name);
  },
  setPreferredOutput: (id, name) => {
    mediaSession.setPreferredOutput(id, name);
  },
  updateDeviceSummary,
  setOutputDevice: (id) => peerManager.setOutputDevice(id),
});
authController.setupUiHandlers({
  connect,
});
authController.initializeUi();
updateDeviceSummary();
if (isVersionReloadedSession()) setConnectionStatus('Client updated, please reconnect.');
void loadGridBranding(withBase('auth/session/branding'), dom.connectionStatus, applyGridName, () => !receivedGridBranding);

// Pointer item actions use the same command palette and confirmation controls as keyboard actions.
function openPointerItemMenu(event: MouseEvent): void {
  if (!state.running || !['normal', 'listItems'].includes(state.mode)) return;
  const cell = renderer.cellAtPointer(event.clientX, event.clientY);
  if (!cell) return;
  event.preventDefault();
  dom.canvas.focus();
  itemActionRequests.request(undefined, false, () => {
    const items = getCurrentInteractionItems();
    if (!items.length) return;
    if (items.length === 1) { openItemContext(items[0].id); return; }
    optionSelector.open({ title: 'Item actions', options: items.map((item) => ({ id: item.id, label: itemLabel(item) })),
      onSelect: openItemContext, onCancel: () => { state.mode = 'normal'; },
    });
  }, [cell[0], cell[1], state.player.z]);
}
