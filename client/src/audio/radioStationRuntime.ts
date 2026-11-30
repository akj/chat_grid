import { HEARING_RADIUS, type WorldItem } from '../state/gameState';
import { EFFECT_IDS, clampEffectLevel, connectEffectChain, disconnectEffectRuntime, type EffectId, type EffectRuntime } from './effects';
import { AudioEngine } from './audioEngine';
import { freshRadioPlaybackUrl } from './mediaUrl';
import {
  applySpatialMixToNodes,
  createSpatialPanner,
  disconnectSpatialPanner,
  resolveSpatialMix,
} from './spatial';
import { volumePercentToGain } from './volume';
import { applyAcousticLowpass, normalizeAcousticMix, type AcousticMix } from './acoustics';
import { itemInListenerRange, resolveWorldItemSourcePosition } from './worldItemPosition';

export const RADIO_CHANNEL_OPTIONS = ['stereo', 'mono', 'left', 'right'] as const;
export type RadioChannelMode = (typeof RADIO_CHANNEL_OPTIONS)[number];

type SharedRadioSource = {
  streamUrl: string;
  element: HTMLAudioElement;
  source: MediaElementAudioSourceNode;
  refCount: number;
};

type ItemRadioOutput = {
  streamUrl: string;
  channel: RadioChannelMode;
  sharedSource: MediaElementAudioSourceNode;
  sourceInput: GainNode;
  channelSplitter: ChannelSplitterNode | null;
  channelMerger: ChannelMergerNode | null;
  channelLeftGain: GainNode | null;
  channelRightGain: GainNode | null;
  effectInput: GainNode;
  effectRuntime: EffectRuntime | null;
  effect: EffectId;
  effectValue: number;
  gain: GainNode;
  occlusionFilter: BiquadFilterNode;
  panner: PannerNode;
  wasAudible: boolean;
};

export function normalizeRadioEffect(effect: unknown): EffectId {
  if (typeof effect !== 'string') return 'off';
  const normalized = effect.trim().toLowerCase() as EffectId;
  return EFFECT_IDS.has(normalized) ? normalized : 'off';
}

export function normalizeRadioEffectValue(effectValue: unknown): number {
  if (typeof effectValue !== 'number' || !Number.isFinite(effectValue)) {
    return 50;
  }
  return clampEffectLevel(effectValue);
}

export function normalizeRadioChannel(channel: unknown): RadioChannelMode {
  if (typeof channel !== 'string') return 'stereo';
  const normalized = channel.trim().toLowerCase() as RadioChannelMode;
  return (RADIO_CHANNEL_OPTIONS as readonly string[]).includes(normalized) ? normalized : 'stereo';
}

/** Connects a shared radio media source according to channel mode. */
function connectRadioChannelSource(
  audioCtx: AudioContext,
  sharedSource: MediaElementAudioSourceNode,
  channel: RadioChannelMode,
  destination: GainNode,
): {
  sourceInput: GainNode;
  channelSplitter: ChannelSplitterNode | null;
  channelMerger: ChannelMergerNode | null;
  channelLeftGain: GainNode | null;
  channelRightGain: GainNode | null;
} {
  const sourceInput = audioCtx.createGain();
  sourceInput.gain.value = 1;

  if (channel === 'stereo') {
    sharedSource.connect(sourceInput);
    sourceInput.connect(destination);
    return {
      sourceInput,
      channelSplitter: null,
      channelMerger: null,
      channelLeftGain: null,
      channelRightGain: null,
    };
  }

  const splitter = audioCtx.createChannelSplitter(2);
  const merger = audioCtx.createChannelMerger(1);
  sharedSource.connect(splitter);

  let leftGain: GainNode | null = null;
  let rightGain: GainNode | null = null;
  if (channel === 'mono') {
    leftGain = audioCtx.createGain();
    rightGain = audioCtx.createGain();
    leftGain.gain.value = 0.5;
    rightGain.gain.value = 0.5;
    splitter.connect(leftGain, 0);
    splitter.connect(rightGain, 1);
    leftGain.connect(merger, 0, 0);
    rightGain.connect(merger, 0, 0);
  } else if (channel === 'left') {
    splitter.connect(merger, 0, 0);
  } else {
    splitter.connect(merger, 1, 0);
  }

  merger.connect(sourceInput);
  sourceInput.connect(destination);
  return {
    sourceInput,
    channelSplitter: splitter,
    channelMerger: merger,
    channelLeftGain: leftGain,
    channelRightGain: rightGain,
  };
}

type RadioSpatialConfig = {
  range: number;
  directional: boolean;
  facingDeg: number;
};

const SUBSCRIBE_PRELOAD_SQUARES = 5;
const UNSUBSCRIBE_HYSTERESIS_SQUARES = 8;
const STREAM_PLAY_RETRY_MS = 5000;
const STREAM_PLAY_MAX_RETRIES = 6;
const STREAM_PLAY_RESET_COOLDOWN_MS = 60000;
const STREAM_PLAY_START_TIMEOUT_MS = 15000;

export class RadioStationRuntime {
  private readonly sharedRadioSources = new Map<string, SharedRadioSource>();
  private readonly itemRadioOutputs = new Map<string, ItemRadioOutput>();
  private readonly pendingSharedStarts = new Set<string>();
  private readonly nextSharedStartAtMs = new Map<string, number>();
  private readonly sharedStartFailureCount = new Map<string, number>();
  private readonly sharedStartAttemptIds = new Map<string, number>();
  private readonly sharedStartTimeouts = new Map<string, number>();
  private nextSharedStartAttemptId = 0;
  private layerEnabled = true;
  private listenerPositions: Array<{ x: number; y: number; z: number }> = [];

  constructor(
    private readonly audio: AudioEngine,
    private readonly getSpatialConfig: (item: WorldItem) => RadioSpatialConfig,
    private readonly getAcousticMix: (item: WorldItem) => AcousticMix = () => ({ gain: 1, lowpassHz: 20_000 }),
    private readonly isAcousticallyReachable: (item: WorldItem) => boolean = () => true,
  ) {}

  cleanup(itemId: string): void {
    const output = this.itemRadioOutputs.get(itemId);
    if (!output) return;
    if (output.channelSplitter) {
      try {
        output.sharedSource.disconnect(output.channelSplitter);
      } catch {
        // Ignore stale graph disconnects.
      }
    } else {
      try {
        output.sharedSource.disconnect(output.sourceInput);
      } catch {
        // Ignore stale graph disconnects.
      }
    }
    output.channelLeftGain?.disconnect();
    output.channelRightGain?.disconnect();
    output.channelSplitter?.disconnect();
    output.channelMerger?.disconnect();
    output.sourceInput.disconnect();
    output.effectInput.disconnect();
    disconnectEffectRuntime(output.effectRuntime);
    output.gain.disconnect();
    output.occlusionFilter.disconnect();
    disconnectSpatialPanner(output.panner);
    this.itemRadioOutputs.delete(itemId);
    this.releaseSharedSource(output.streamUrl);
  }

  cleanupAll(): void {
    for (const id of Array.from(this.itemRadioOutputs.keys())) {
      this.cleanup(id);
    }
  }

  async setLayerEnabled(
    enabled: boolean,
    items: Iterable<WorldItem>,
    listenerPosition: { x: number; y: number; z: number } | null = null,
  ): Promise<void> {
    this.layerEnabled = enabled;
    this.listenerPositions = listenerPosition ? [{ ...listenerPosition }] : [];
    if (!enabled) {
      this.cleanupAll();
      return;
    }
    await this.sync(items, this.listenerPositions);
  }

  async sync(
    items: Iterable<WorldItem>,
    listenerPositions: Array<{ x: number; y: number; z: number }> | { x: number; y: number; z: number } | null = null,
  ): Promise<void> {
    if (!this.layerEnabled) {
      this.cleanupAll();
      return;
    }
    if (Array.isArray(listenerPositions)) {
      this.listenerPositions = listenerPositions.map((listener) => ({ ...listener }));
    } else if (listenerPositions) {
      this.listenerPositions = [{ ...listenerPositions }];
    }
    const listeners = this.listenerPositions;
    const validIds = new Set<string>();
    for (const item of items) {
      if (item.type !== 'radio_station') continue;
      validIds.add(item.id);
      if (!this.shouldKeepRuntime(item, listeners, this.itemRadioOutputs.has(item.id))) {
        this.cleanup(item.id);
        continue;
      }
      await this.ensureRuntime(item);
    }
    for (const id of Array.from(this.itemRadioOutputs.keys())) {
      if (!validIds.has(id)) {
        this.cleanup(id);
      }
    }
  }

  updateSpatialAudio(items: Map<string, WorldItem>, playerPosition: { x: number; y: number; z: number }): void {
    if (!this.layerEnabled) return;
    const audioCtx = this.audio.context;
    if (!audioCtx) return;
    for (const [itemId, output] of this.itemRadioOutputs.entries()) {
      const item = items.get(itemId);
      if (!item || item.type !== 'radio_station') {
        this.cleanup(itemId);
        continue;
      }
      const streamUrl = String(item.params.streamUrl ?? '').trim();
      const enabled = item.params.enabled !== false;
      const normalizedVolume = volumePercentToGain(item.params.mediaVolume, 50);
      const effect = normalizeRadioEffect(item.params.mediaEffect);
      const effectValue = normalizeRadioEffectValue(item.params.mediaEffectValue);
      this.applyEffect(output, audioCtx, effect, effectValue);
      if (!streamUrl || !enabled) {
        output.gain.gain.linearRampToValueAtTime(0, audioCtx.currentTime + 0.05);
        continue;
      }
      const spatialConfig = this.getSpatialConfig(item);
      const acoustic = normalizeAcousticMix(this.getAcousticMix(item));
      const acousticGain = acoustic.gain;
      applyAcousticLowpass(audioCtx, output.occlusionFilter, acoustic.lowpassHz);
      const sourcePosition = resolveWorldItemSourcePosition(item, playerPosition.z, playerPosition.x, playerPosition.y);
      const mix = acousticGain > 0 ? resolveSpatialMix({
        dx: sourcePosition.x - playerPosition.x,
        dy: sourcePosition.y - playerPosition.y,
        dz: sourcePosition.z - playerPosition.z,
        range: Math.max(1, spatialConfig.range || HEARING_RADIUS),
        baseGain: normalizedVolume,
        nearFieldDistance: 1,
        nearFieldGain: 1,
        nearFieldCenterPan: true,
        directional: {
          enabled: spatialConfig.directional,
          facingDeg: spatialConfig.facingDeg,
          coneDeg: 120,
          rearGain: 0.4,
        },
      }) : null;
      const transmittedMix = mix ? { ...mix, gain: mix.gain * acousticGain } : null;
      const isAudible = transmittedMix !== null && transmittedMix.gain > 0;
      if (isAudible && !output.wasAudible) {
        this.nextSharedStartAtMs.delete(output.streamUrl);
        this.sharedStartFailureCount.delete(output.streamUrl);
      }
      output.wasAudible = isAudible;
      const shared = this.sharedRadioSources.get(output.streamUrl);
      if (shared) {
        this.tryStartSharedPlayback(shared);
      }
      applySpatialMixToNodes({
        audioCtx,
        gainNode: output.gain,
        pannerNode: output.panner,
        mix: transmittedMix,
        transition: 'target',
      });
    }
  }

  private applyEffect(
    output: ItemRadioOutput,
    audioCtx: AudioContext,
    effect: EffectId,
    effectValue: number,
  ): void {
    if (output.effect === effect && output.effectValue === effectValue) {
      return;
    }
    output.effectInput.disconnect();
    disconnectEffectRuntime(output.effectRuntime);
    output.effectRuntime = connectEffectChain(audioCtx, output.effectInput, output.gain, effect, effectValue);
    output.effect = effect;
    output.effectValue = effectValue;
  }

  private releaseSharedSource(streamUrl: string): void {
    const shared = this.sharedRadioSources.get(streamUrl);
    if (!shared) return;
    shared.refCount -= 1;
    if (shared.refCount > 0) return;
    shared.element.pause();
    shared.element.src = '';
    shared.source.disconnect();
    this.sharedRadioSources.delete(streamUrl);
    this.pendingSharedStarts.delete(streamUrl);
    this.nextSharedStartAtMs.delete(streamUrl);
    this.sharedStartFailureCount.delete(streamUrl);
    this.clearSharedStartAttempt(streamUrl);
  }

  private getOrCreateSharedSource(streamUrl: string): SharedRadioSource | null {
    const existing = this.sharedRadioSources.get(streamUrl);
    if (existing) {
      existing.refCount += 1;
      return existing;
    }
    const audioCtx = this.audio.context;
    if (!audioCtx) return null;
    const element = new Audio();
    element.crossOrigin = 'anonymous';
    element.loop = true;
    element.preload = 'none';
    element.src = freshRadioPlaybackUrl(streamUrl);
    const source = audioCtx.createMediaElementSource(element);
    const shared: SharedRadioSource = {
      streamUrl,
      element,
      source,
      refCount: 1,
    };
    this.sharedRadioSources.set(streamUrl, shared);
    this.tryStartSharedPlayback(shared);
    return shared;
  }

  private tryStartSharedPlayback(shared: SharedRadioSource): void {
    if (!shared.element.paused) {
      this.nextSharedStartAtMs.delete(shared.streamUrl);
      return;
    }
    if (this.pendingSharedStarts.has(shared.streamUrl)) {
      return;
    }
    const now = Date.now();
    const retryAt = this.nextSharedStartAtMs.get(shared.streamUrl) ?? 0;
    if (now < retryAt) {
      return;
    }
    this.pendingSharedStarts.add(shared.streamUrl);
    const attemptId = ++this.nextSharedStartAttemptId;
    this.sharedStartAttemptIds.set(shared.streamUrl, attemptId);
    if (shared.element.error) {
      try {
        shared.element.load();
      } catch {
        // Ignore stale media reload failures.
      }
    }
    const timeoutId = window.setTimeout(() => {
      if (this.sharedStartAttemptIds.get(shared.streamUrl) !== attemptId) return;
      this.clearSharedStartAttempt(shared.streamUrl);
      try {
        shared.element.pause();
        shared.element.load();
      } catch {
        // Ignore stale media reset failures.
      }
      this.recordSharedStartFailure(shared.streamUrl);
    }, STREAM_PLAY_START_TIMEOUT_MS);
    this.sharedStartTimeouts.set(shared.streamUrl, timeoutId);
    void shared.element
      .play()
      .then(() => {
        if (this.sharedStartAttemptIds.get(shared.streamUrl) !== attemptId) return;
        this.nextSharedStartAtMs.delete(shared.streamUrl);
        this.sharedStartFailureCount.delete(shared.streamUrl);
      })
      .catch(() => {
        if (this.sharedStartAttemptIds.get(shared.streamUrl) !== attemptId) return;
        this.recordSharedStartFailure(shared.streamUrl);
      })
      .finally(() => {
        if (this.sharedStartAttemptIds.get(shared.streamUrl) !== attemptId) return;
        this.clearSharedStartAttempt(shared.streamUrl);
      });
  }

  private clearSharedStartAttempt(streamUrl: string): void {
    const timeoutId = this.sharedStartTimeouts.get(streamUrl);
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
      this.sharedStartTimeouts.delete(streamUrl);
    }
    this.sharedStartAttemptIds.delete(streamUrl);
    this.pendingSharedStarts.delete(streamUrl);
  }

  private recordSharedStartFailure(streamUrl: string): void {
    const failures = (this.sharedStartFailureCount.get(streamUrl) ?? 0) + 1;
    if (failures >= STREAM_PLAY_MAX_RETRIES) {
      this.sharedStartFailureCount.set(streamUrl, 0);
      this.nextSharedStartAtMs.set(streamUrl, Date.now() + STREAM_PLAY_RESET_COOLDOWN_MS);
      return;
    }
    this.sharedStartFailureCount.set(streamUrl, failures);
    this.nextSharedStartAtMs.set(streamUrl, Date.now() + STREAM_PLAY_RETRY_MS);
  }

  private async ensureRuntime(item: WorldItem): Promise<void> {
    const streamUrl = String(item.params.streamUrl ?? '').trim();
    if (!streamUrl) {
      this.cleanup(item.id);
      return;
    }
    await this.audio.ensureContext();
    const audioCtx = this.audio.context;
    if (!audioCtx) return;

    const channel = normalizeRadioChannel(item.params.mediaChannel);
    const existing = this.itemRadioOutputs.get(item.id);
    if (existing && existing.streamUrl === streamUrl && existing.channel === channel) {
      return;
    }
    if (existing) {
      this.cleanup(item.id);
    }

    const shared = this.getOrCreateSharedSource(streamUrl);
    if (!shared) return;

    const gain = audioCtx.createGain();
    const occlusionFilter = audioCtx.createBiquadFilter();
    occlusionFilter.type = 'lowpass';
    occlusionFilter.frequency.value = 20_000;
    gain.gain.value = 0;
    const effectInput = audioCtx.createGain();
    const channelSource = connectRadioChannelSource(audioCtx, shared.source, channel, effectInput);
    const effect = normalizeRadioEffect(item.params.mediaEffect);
    const effectValue = normalizeRadioEffectValue(item.params.mediaEffectValue);
    const effectRuntime = connectEffectChain(audioCtx, effectInput, gain, effect, effectValue);
    const destination = this.audio.getOutputDestinationNode() ?? audioCtx.destination;
    const panner = createSpatialPanner(audioCtx, 'item');
    gain.connect(occlusionFilter).connect(panner).connect(destination);
    this.itemRadioOutputs.set(item.id, {
      streamUrl,
      channel,
      sharedSource: shared.source,
      sourceInput: channelSource.sourceInput,
      channelSplitter: channelSource.channelSplitter,
      channelMerger: channelSource.channelMerger,
      channelLeftGain: channelSource.channelLeftGain,
      channelRightGain: channelSource.channelRightGain,
      effectInput,
      effectRuntime,
      effect,
      effectValue,
      gain,
      occlusionFilter,
      panner,
      wasAudible: false,
    });
  }

  private shouldKeepRuntime(
    item: WorldItem,
    listenerPositions: Array<{ x: number; y: number; z: number }>,
    currentlyActive: boolean,
  ): boolean {
    const streamUrl = String(item.params.streamUrl ?? '').trim();
    if (!streamUrl || item.params.enabled === false || listenerPositions.length === 0) {
      return false;
    }
    if (!this.isAcousticallyReachable(item)) return false;
    const spatialConfig = this.getSpatialConfig(item);
    const baseRange = Math.max(1, spatialConfig.range || HEARING_RADIUS);
    const threshold = baseRange + (currentlyActive ? UNSUBSCRIBE_HYSTERESIS_SQUARES : SUBSCRIBE_PRELOAD_SQUARES);
    return listenerPositions.some((listener) => itemInListenerRange(item, listener, threshold));
  }
}
