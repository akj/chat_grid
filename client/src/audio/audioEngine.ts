import { hearingRadius } from '../state/gameState';
import VOICE_PRESENTATION from './voicePresentation.json';
import {
  EFFECT_SEQUENCE,
  clampEffectLevel,
  connectEffectChain,
  disconnectEffectRuntime,
  type EffectId,
  type EffectRuntime,
} from './effects';
import {
  applySpatialMixToNodes,
  configureSpatialAudio,
  createSpatialPanner,
  disconnectSpatialPanner,
  resolveSpatialMix,
  updateSpatialPanner,
  type SpatialMode,
} from './spatial';
import { applyAcousticLowpass, normalizeAcousticMix, type AcousticMix } from './acoustics';

export type SpatialPeerRuntime = {
  nickname: string;
  x: number;
  y: number;
  z: number;
  acousticGain?: number;
  occlusionLowpassHz?: number;
  listenGain?: number;
  voiceMuted?: boolean;
  gain?: GainNode;
  occlusionFilter?: BiquadFilterNode;
  panner?: PannerNode;
  audioElement?: HTMLAudioElement;
};

type SoundSpec = {
  freq: number;
  duration: number;
  type?: OscillatorType;
  gain?: number;
  sourcePosition?: { x: number; y: number; z: number };
  delay?: number;
};

type OutputMode = 'stereo' | 'mono';
export type SpatialAudioPosition = { x: number; y: number; z: number; acousticZoneId: string };

type SpatialSamplePosition = SpatialAudioPosition & { itemId?: string };

export type SpatialSampleLoop = {
  updateSource: (position: SpatialAudioPosition) => void;
  stop: () => void;
};

export type SpatialTransmissionResolver = (
  source: SpatialAudioPosition,
  listener: SpatialAudioPosition,
) => AcousticMix;
const ONE_SHOT_ATTACK_SECONDS = 0.02;
type ActiveSpatialSampleRuntime = {
  sourceX: number;
  sourceY: number;
  sourceZ: number;
  sourceAcousticZoneId: string;
  range: number;
  baseGain: number;
  gainNode: GainNode;
  occlusionFilter: BiquadFilterNode;
  pannerNode: PannerNode | null;
  sourceNode: AudioBufferSourceNode;
};

export class AudioEngine {
  private audioCtx: AudioContext | null = null;
  private outputDeviceId = '';
  private masterGainNode: GainNode | null = null;
  private worldGainNode: GainNode | null = null;
  private sfxGainNode: GainNode | null = null;
  private worldTransitionGain = 1;
  private worldTransitionRamp: { from: number; to: number; start: number; end: number } | null = null;
  private readonly sampleCache = new Map<string, AudioBuffer>();
  private readonly sampleLoaders = new Map<string, Promise<AudioBuffer>>();
  private readonly activeSpatialSamples = new Set<ActiveSpatialSampleRuntime>();
  private readonly peerAttachments = new WeakMap<SpatialPeerRuntime, symbol>();
  private readonly spatialUpdaters = new Set<() => void>();
  private spatialTransmissionResolver: SpatialTransmissionResolver = () => ({ gain: 1, lowpassHz: 20_000 });

  private outboundSource: MediaStreamAudioSourceNode | null = null;
  private outboundInputGain: GainNode | null = null;
  private outboundInputGainValue = 1;
  private outboundDestination: MediaStreamAudioDestinationNode | null = null;
  private outboundEffectRuntime: EffectRuntime | null = null;
  private loopbackEnabled = false;
  private loopbackRuntime: EffectRuntime | null = null;
  private outputMode: OutputMode = 'stereo';
  private spatialMode: SpatialMode = 'standard';
  private facingDeg = 0;
  private masterVolume = 50;
  private voiceLayerEnabled = true;
  private effectIndex = EFFECT_SEQUENCE.findIndex((effect) => effect.id === 'off');
  private readonly effectValues: Record<EffectId, number> = {
    reverb: 50,
    echo: 50,
    flanger: 50,
    high_pass: 50,
    low_pass: 50,
    off: 0,
  };

  async ensureContext(): Promise<void> {
    if (!this.audioCtx) {
      const Ctor =
        window.AudioContext ||
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.audioCtx = new Ctor();
      this.refreshSpatialScene();
      this.masterGainNode = this.audioCtx.createGain();
      this.masterGainNode.gain.value = this.masterVolume / 100;
      this.masterGainNode.connect(this.audioCtx.destination);
      this.worldGainNode = this.audioCtx.createGain();
      this.worldGainNode.gain.value = this.worldTransitionGain;
      this.worldGainNode.connect(this.masterGainNode);
      this.sfxGainNode = this.audioCtx.createGain();
      this.sfxGainNode.connect(this.masterGainNode);
      // An unavailable saved speaker must not prevent microphone setup or playback.
      await this.setOutputDevice(this.outputDeviceId).catch(() => undefined);
    }
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }
  }

  get context(): AudioContext | null {
    return this.audioCtx;
  }

  getOutputDestinationNode(): AudioNode | null {
    return this.worldGainNode ?? this.masterGainNode ?? this.audioCtx?.destination ?? null;
  }

  /** Routes non-positional UI audio around the shared world transition gain. */
  getUiOutputDestinationNode(): AudioNode | null {
    return this.masterGainNode ?? this.audioCtx?.destination ?? null;
  }

  /** Schedules a shared fade for all positional/world audio. */
  setWorldTransitionGain(targetGain: number, durationMs: number): void {
    const nextGain = Math.max(0, Math.min(1, Number.isFinite(targetGain) ? targetGain : 1));
    const gainParam = this.worldGainNode?.gain;
    const audioCtx = this.audioCtx;
    if (!gainParam || !audioCtx) {
      this.worldTransitionGain = nextGain;
      this.worldTransitionRamp = null;
      return;
    }

    const now = audioCtx.currentTime;
    const safeDurationMs = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
    // AudioParam.value can remain stale while the world bus has no active input.
    // Derive the ramp's current value from its scheduled audio-clock times.
    const ramp = this.worldTransitionRamp;
    const progress = ramp ? Math.max(0, Math.min(1, (now - ramp.start) / (ramp.end - ramp.start))) : 1;
    const currentGain = ramp ? ramp.from + (ramp.to - ramp.from) * progress : this.worldTransitionGain;
    this.worldTransitionGain = nextGain;
    this.worldTransitionRamp = safeDurationMs > 0
      ? { from: currentGain, to: nextGain, start: now, end: now + safeDurationMs / 1000 }
      : null;
    gainParam.cancelScheduledValues(now);
    gainParam.setValueAtTime(currentGain, now);
    if (safeDurationMs > 0) {
      gainParam.linearRampToValueAtTime(nextGain, now + safeDurationMs / 1000);
    } else {
      gainParam.setValueAtTime(nextGain, now);
    }
  }

  /** Routes all Web Audio output, retaining the selection until a context exists. */
  async setOutputDevice(deviceId: string): Promise<void> {
    this.outputDeviceId = deviceId;
    const context = this.audioCtx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (typeof context?.setSinkId === 'function') {
      await context.setSinkId(deviceId);
    }
  }

  async configureOutboundStream(inputStream: MediaStream): Promise<MediaStream> {
    await this.ensureContext();
    if (!this.audioCtx) {
      return inputStream;
    }

    if (this.outboundSource) {
      this.outboundSource.disconnect();
    }

    this.outboundSource = this.audioCtx.createMediaStreamSource(inputStream);
    if (!this.outboundInputGain) {
      this.outboundInputGain = this.audioCtx.createGain();
    }
    this.outboundInputGain.gain.value = this.outboundInputGainValue;
    if (!this.outboundDestination) {
      this.outboundDestination = this.audioCtx.createMediaStreamDestination();
    }

    this.outboundSource.connect(this.outboundInputGain);
    this.rebuildOutboundEffectGraph();

    return this.outboundDestination.stream;
  }

  cycleOutboundEffect(): { id: EffectId; label: string } {
    this.effectIndex = (this.effectIndex + 1) % EFFECT_SEQUENCE.length;
    this.rebuildOutboundEffectGraph();
    return EFFECT_SEQUENCE[this.effectIndex];
  }

  setOutboundEffect(effectId: EffectId): { id: EffectId; label: string } {
    const nextIndex = EFFECT_SEQUENCE.findIndex((effect) => effect.id === effectId);
    this.effectIndex = nextIndex >= 0 ? nextIndex : this.effectIndex;
    this.rebuildOutboundEffectGraph();
    return EFFECT_SEQUENCE[this.effectIndex];
  }

  getCurrentEffect(): { id: EffectId; label: string; value: number; defaultValue: number } {
    const effect = EFFECT_SEQUENCE[this.effectIndex];
    return {
      id: effect.id,
      label: effect.label,
      value: this.effectValues[effect.id],
      defaultValue: effect.defaultValue,
    };
  }

  adjustCurrentEffectLevel(step: number): { id: EffectId; label: string; value: number; defaultValue: number } | null {
    const effect = EFFECT_SEQUENCE[this.effectIndex];
    if (effect.id === 'off') {
      return null;
    }

    const next = this.clampLevel(this.effectValues[effect.id] + step);
    this.effectValues[effect.id] = next;
    this.rebuildOutboundEffectGraph();

    return {
      id: effect.id,
      label: effect.label,
      value: next,
      defaultValue: effect.defaultValue,
    };
  }

  setEffectLevels(levels: Partial<Record<EffectId, number>>): void {
    for (const effect of EFFECT_SEQUENCE) {
      if (effect.id === 'off') continue;
      const value = levels[effect.id];
      if (typeof value !== 'number') continue;
      this.effectValues[effect.id] = this.clampLevel(value);
    }
    this.rebuildOutboundEffectGraph();
  }

  getEffectLevels(): Record<EffectId, number> {
    return { ...this.effectValues };
  }

  setOutputMode(mode: OutputMode): void {
    this.outputMode = mode;
    this.refreshSpatialScene();
  }

  setSpatialMode(mode: SpatialMode): void {
    this.spatialMode = mode;
    this.refreshSpatialScene();
  }

  getSpatialMode(): SpatialMode {
    return this.spatialMode;
  }

  setListenerFacing(facingDeg: number): void {
    this.facingDeg = facingDeg;
    this.refreshSpatialScene();
  }

  private refreshSpatialScene(): void {
    if (this.audioCtx) configureSpatialAudio(this.audioCtx, this.spatialMode, this.outputMode, this.facingDeg);
  }

  registerSpatialUpdater(update: () => void): () => void {
    this.spatialUpdaters.add(update);
    return () => this.spatialUpdaters.delete(update);
  }

  resolveSpatialTransmission(source: SpatialAudioPosition, listener: SpatialAudioPosition): AcousticMix {
    return normalizeAcousticMix(this.spatialTransmissionResolver(source, listener));
  }

  /** Sets shared wall and acoustic-zone transmission for world audio. */
  setSpatialTransmissionResolver(resolver: SpatialTransmissionResolver): void {
    this.spatialTransmissionResolver = resolver;
  }

  setMasterVolume(value: number): number {
    const next = Math.max(0, Math.min(100, Number.isFinite(value) ? Math.round(value) : 50));
    this.masterVolume = next;
    if (this.masterGainNode && this.audioCtx) {
      this.masterGainNode.gain.setValueAtTime(next / 100, this.audioCtx.currentTime);
    }
    return this.masterVolume;
  }

  adjustMasterVolume(step: number): number {
    return this.setMasterVolume(this.masterVolume + step);
  }

  getMasterVolume(): number {
    return this.masterVolume;
  }

  toggleOutputMode(): OutputMode {
    this.setOutputMode(this.outputMode === 'stereo' ? 'mono' : 'stereo');
    return this.outputMode;
  }

  getOutputMode(): OutputMode {
    return this.outputMode;
  }

  setVoiceLayerEnabled(enabled: boolean): void {
    this.voiceLayerEnabled = enabled;
  }

  isVoiceLayerEnabled(): boolean {
    return this.voiceLayerEnabled;
  }

  setOutboundInputGain(value: number): number {
    const next = Math.max(0.01, Number.isFinite(value) ? value : 1);
    this.outboundInputGainValue = next;
    if (this.outboundInputGain && this.audioCtx) {
      this.outboundInputGain.gain.setValueAtTime(next, this.audioCtx.currentTime);
    }
    return next;
  }

  getOutboundInputGain(): number {
    return this.outboundInputGainValue;
  }

  toggleLoopback(): boolean {
    this.loopbackEnabled = !this.loopbackEnabled;
    this.rebuildOutboundEffectGraph();
    return this.loopbackEnabled;
  }

  /** Returns current loopback monitor state. */
  isLoopbackEnabled(): boolean {
    return this.loopbackEnabled;
  }

  /** Sets loopback monitor state directly. */
  setLoopbackEnabled(enabled: boolean): boolean {
    this.loopbackEnabled = enabled;
    this.rebuildOutboundEffectGraph();
    return this.loopbackEnabled;
  }

  async attachRemoteStream(
    peer: SpatialPeerRuntime,
    stream: MediaStream,
    canAttach: () => boolean = () => true,
  ): Promise<void> {
    const attachment = Symbol();
    this.peerAttachments.set(peer, attachment);
    await this.ensureContext();
    if (!this.audioCtx || !canAttach() || this.peerAttachments.get(peer) !== attachment) return;
    this.cleanupPeerAudio(peer);
    this.peerAttachments.set(peer, attachment);

    const audioElement = new Audio();
    audioElement.srcObject = stream;
    audioElement.muted = true;

    await audioElement.play().catch(() => undefined);
    if (!canAttach() || this.peerAttachments.get(peer) !== attachment) {
      audioElement.pause();
      audioElement.srcObject = null;
      return;
    }
    document.body.appendChild(audioElement);

    const sourceNode = this.audioCtx.createMediaStreamSource(stream);
    const gainNode = this.audioCtx.createGain();
    gainNode.gain.value = 0;
    const occlusionFilter = this.audioCtx.createBiquadFilter();
    occlusionFilter.type = 'lowpass';
    occlusionFilter.frequency.value = 20_000;
    sourceNode.connect(gainNode);

    const pannerNode = createSpatialPanner(this.audioCtx);
    if (this.voiceLayerEnabled) {
      gainNode.connect(occlusionFilter).connect(pannerNode).connect(this.worldGainNode ?? this.masterGainNode ?? this.audioCtx.destination);
    }

    peer.audioElement = audioElement;
    peer.gain = gainNode;
    peer.occlusionFilter = occlusionFilter;
    peer.panner = pannerNode;
  }

  updateSpatialAudio(peers: Iterable<SpatialPeerRuntime>, playerPosition: { x: number; y: number; z: number }): void {
    if (!this.audioCtx) return;

    for (const peer of peers) {
      if (!peer.gain) continue;
      const acousticGain = Number.isFinite(peer.acousticGain)
        ? Math.max(0, Math.min(1, peer.acousticGain as number))
        : 1;
      const mix = acousticGain > 0 ? resolveSpatialMix({
        dx: peer.x - playerPosition.x,
        dy: peer.y - playerPosition.y,
        dz: peer.z - playerPosition.z,
        range: hearingRadius,
        nearFieldDistance: VOICE_PRESENTATION.nearFieldDistance,
        nearFieldGain: VOICE_PRESENTATION.nearFieldGain,
      }) : null;
      const listenGain = Number.isFinite(peer.listenGain) ? Math.max(0, peer.listenGain as number) : 1;
      const scaledMix = mix ? { ...mix, gain: peer.voiceMuted ? 0 : mix.gain * listenGain * acousticGain } : null;
      if (peer.occlusionFilter) {
        applyAcousticLowpass(this.audioCtx, peer.occlusionFilter, peer.occlusionLowpassHz ?? 20_000);
      }
      applySpatialMixToNodes({
        audioCtx: this.audioCtx,
        gainNode: peer.gain,
        pannerNode: peer.panner ?? null,
        mix: scaledMix,
        transition: 'target',
      });
    }
  }

  /** Updates sampled and synthesized world audio against the current listener. */
  updateSpatialSamples(playerPosition: SpatialAudioPosition): void {
    if (!this.audioCtx) return;
    for (const update of this.spatialUpdaters) update();
    for (const sample of Array.from(this.activeSpatialSamples)) {
      this.applySpatialSampleRuntime(sample, playerPosition);
    }
  }

  sfxLocate(peer: { x: number; y: number; z: number }): void {
    this.playSound({ freq: 880, duration: 0.2, type: 'sine', gain: 0.5, sourcePosition: peer });
  }

  sfxUiConfirm(): void {
    this.playSound({ freq: 880, duration: 0.1, gain: 0.5 });
  }

  sfxUiCancel(): void {
    this.playSound({ freq: 440, duration: 0.1, type: 'sawtooth', gain: 0.3 });
  }

  sfxUiBlip(frequency = 660): void {
    this.playSound({ freq: frequency, duration: 0.05, type: 'triangle', gain: 0.35 });
  }

  sfxEffectLevel(isDefault: boolean): void {
    this.playSound({ freq: isDefault ? 659.25 : 440, duration: 0.1, type: 'sine', gain: 0.35 });
  }

  sfxTileDiscoveryPing({ hasItem, hasDoor }: { hasItem: boolean; hasDoor: boolean }): void {
    const duration = 0.12;
    if (hasItem) this.playSound({ freq: 1320, duration, type: 'sine', gain: 0.45 });
    if (hasDoor) this.playSound({ freq: 1760, duration, type: 'sine', gain: 0.45, delay: hasItem ? duration : 0 });
  }

  sfxTileUserPing(): void {
    this.playSound({ freq: 880, duration: 0.12, type: 'sine', gain: 0.45 });
  }

  async playSpatialSample(
    url: string,
    sourcePosition: SpatialSamplePosition,
    playerPosition: SpatialAudioPosition,
    gain = 1,
    range = hearingRadius,
  ): Promise<void> {
    await this.startSpatialSample(url, sourcePosition, playerPosition, gain, range, false);
  }

  /** Loop one world sample while allowing its source to follow a moving peer. */
  async startLoopingSpatialSample(
    url: string,
    sourcePosition: SpatialSamplePosition,
    playerPosition: SpatialAudioPosition,
    gain = 1,
    range = hearingRadius,
  ): Promise<SpatialSampleLoop | null> {
    return this.startSpatialSample(url, sourcePosition, playerPosition, gain, range, true);
  }

  private async startSpatialSample(
    url: string,
    sourcePosition: SpatialSamplePosition,
    playerPosition: SpatialAudioPosition,
    gain: number,
    range: number,
    loop: boolean,
  ): Promise<SpatialSampleLoop | null> {
    await this.ensureContext();
    const { audioCtx, sfxGainNode } = this;
    if (!audioCtx || !sfxGainNode) return null;

    try {
      const buffer = await this.getSampleBuffer(url);
      const source = audioCtx.createBufferSource();
      source.buffer = buffer;
      source.loop = loop;
      const gainNode = audioCtx.createGain();
      const occlusionFilter = audioCtx.createBiquadFilter();
      occlusionFilter.type = 'lowpass';
      occlusionFilter.frequency.value = 20_000;
      gainNode.gain.setValueAtTime(0, audioCtx.currentTime);
      source.connect(gainNode);
      const pannerNode = createSpatialPanner(audioCtx, sourcePosition.itemId ? 'item' : undefined);
      gainNode.connect(occlusionFilter).connect(pannerNode).connect(this.worldGainNode ?? sfxGainNode);
      const runtime: ActiveSpatialSampleRuntime = {
        sourceX: sourcePosition.x,
        sourceY: sourcePosition.y,
        sourceZ: sourcePosition.z,
        sourceAcousticZoneId: sourcePosition.acousticZoneId,
        range: Math.max(1, range),
        baseGain: gain,
        gainNode,
        occlusionFilter,
        pannerNode,
        sourceNode: source,
      };
      this.activeSpatialSamples.add(runtime);
      this.applySpatialSampleRuntime(runtime, playerPosition, true);
      source.onended = () => {
        this.activeSpatialSamples.delete(runtime);
        try {
          source.disconnect();
        } catch {
          // Ignore stale graph disconnects.
        }
        gainNode.disconnect();
        occlusionFilter.disconnect();
        disconnectSpatialPanner(pannerNode);
      };
      source.start();
      let stopped = false;
      return {
        updateSource: (position) => {
          runtime.sourceX = position.x;
          runtime.sourceY = position.y;
          runtime.sourceZ = position.z;
          runtime.sourceAcousticZoneId = position.acousticZoneId;
        },
        stop: () => {
          if (stopped) return;
          stopped = true;
          this.activeSpatialSamples.delete(runtime);
          source.stop();
        },
      };
    } catch {
      // Ignore sample decode/load errors.
      return null;
    }
  }

  /** Plays one spatial sample and resolves when playback finishes. */
  async playSpatialSampleAndWait(
    url: string,
    sourcePosition: SpatialAudioPosition,
    playerPosition: SpatialAudioPosition,
    gain = 1,
    range = hearingRadius,
  ): Promise<void> {
    await this.ensureContext();
    const { audioCtx, sfxGainNode } = this;
    if (!audioCtx || !sfxGainNode) return;

    try {
      const buffer = await this.getSampleBuffer(url);
      const source = audioCtx.createBufferSource();
      source.buffer = buffer;
      const gainNode = audioCtx.createGain();
      const occlusionFilter = audioCtx.createBiquadFilter();
      occlusionFilter.type = 'lowpass';
      occlusionFilter.frequency.value = 20_000;
      gainNode.gain.setValueAtTime(0, audioCtx.currentTime);
      source.connect(gainNode);
      const pannerNode = createSpatialPanner(audioCtx);
      gainNode.connect(occlusionFilter).connect(pannerNode).connect(this.worldGainNode ?? sfxGainNode);
      const runtime: ActiveSpatialSampleRuntime = {
        sourceX: sourcePosition.x,
        sourceY: sourcePosition.y,
        sourceZ: sourcePosition.z,
        sourceAcousticZoneId: sourcePosition.acousticZoneId,
        range: Math.max(1, range),
        baseGain: gain,
        gainNode,
        occlusionFilter,
        pannerNode,
        sourceNode: source,
      };
      this.activeSpatialSamples.add(runtime);
      this.applySpatialSampleRuntime(runtime, playerPosition, true);
      await new Promise<void>((resolve) => {
        source.onended = () => {
          this.activeSpatialSamples.delete(runtime);
          try {
            source.disconnect();
          } catch {
            // Ignore stale graph disconnects.
          }
          gainNode.disconnect();
          occlusionFilter.disconnect();
          disconnectSpatialPanner(pannerNode);
          resolve();
        };
        source.start();
      });
    } catch {
      // Ignore sample decode/load errors.
    }
  }

  async playSample(url: string, gain = 1, fadeInMs = 0, waitForEnd = false): Promise<void> {
    await this.ensureContext();
    const { audioCtx, sfxGainNode } = this;
    if (!audioCtx || !sfxGainNode) return;
    if (gain <= 0) return;

    try {
      const buffer = await this.getSampleBuffer(url);
      const source = audioCtx.createBufferSource();
      source.buffer = buffer;
      const gainNode = audioCtx.createGain();
      const safeFadeMs = Number.isFinite(fadeInMs) ? Math.max(0, fadeInMs) : 0;
      if (safeFadeMs > 0) {
        gainNode.gain.setValueAtTime(0, audioCtx.currentTime);
        gainNode.gain.linearRampToValueAtTime(gain, audioCtx.currentTime + safeFadeMs / 1000);
      } else {
        gainNode.gain.setValueAtTime(0, audioCtx.currentTime);
        gainNode.gain.setTargetAtTime(gain, audioCtx.currentTime, ONE_SHOT_ATTACK_SECONDS);
      }
      source.connect(gainNode).connect(sfxGainNode);
      const ended = waitForEnd ? new Promise<void>((resolve) => { source.onended = () => resolve(); }) : null;
      source.start();
      if (ended) await ended;
    } catch {
      // Ignore sample decode/load errors.
    }
  }

  /** Starts a looping sample and returns a stop callback for explicit teardown. */
  async startLoopingSample(url: string, gain = 1): Promise<(() => void) | null> {
    await this.ensureContext();
    const { audioCtx, sfxGainNode } = this;
    if (!audioCtx || !sfxGainNode || gain <= 0) return null;
    try {
      const buffer = await this.getSampleBuffer(url);
      const source = audioCtx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const gainNode = audioCtx.createGain();
      gainNode.gain.value = gain;
      source.connect(gainNode).connect(sfxGainNode);
      source.start();
      return () => {
        try {
          source.stop();
        } catch {
          // Ignore already-stopped source.
        }
        source.disconnect();
        gainNode.disconnect();
      };
    } catch {
      return null;
    }
  }

  cleanupPeerAudio(peer: SpatialPeerRuntime): void {
    this.peerAttachments.delete(peer);
    if (peer.audioElement) {
      peer.audioElement.pause();
      peer.audioElement.srcObject = null;
      peer.audioElement.remove();
    }
    peer.gain?.disconnect();
    peer.occlusionFilter?.disconnect();
    disconnectSpatialPanner(peer.panner);
    peer.audioElement = undefined;
    peer.gain = undefined;
    peer.occlusionFilter = undefined;
    peer.panner = undefined;
  }

  private rebuildOutboundEffectGraph(): void {
    if (!this.audioCtx || !this.outboundInputGain || !this.outboundDestination) {
      return;
    }

    disconnectEffectRuntime(this.outboundEffectRuntime);
    this.outboundEffectRuntime = null;
    this.outboundInputGain.disconnect();

    const effect = EFFECT_SEQUENCE[this.effectIndex].id;
    this.outboundEffectRuntime = connectEffectChain(
      this.audioCtx,
      this.outboundInputGain,
      this.outboundDestination,
      effect,
      this.effectValues[effect],
    );
    this.rebuildLoopbackGraph(effect, this.effectValues[effect]);
  }

  private rebuildLoopbackGraph(effect: EffectId, effectValue: number): void {
    if (!this.audioCtx || !this.outboundInputGain) {
      return;
    }
    disconnectEffectRuntime(this.loopbackRuntime);
    this.loopbackRuntime = null;
    if (!this.loopbackEnabled) {
      return;
    }
    this.loopbackRuntime = connectEffectChain(
      this.audioCtx,
      this.outboundInputGain,
      this.masterGainNode ?? this.audioCtx.destination,
      effect,
      effectValue,
    );
  }

  private clampLevel(value: number): number {
    return clampEffectLevel(value);
  }

  private playSound(spec: SoundSpec): void {
    const { audioCtx, sfxGainNode } = this;
    if (!audioCtx || !sfxGainNode) return;

    const baseGain = spec.gain ?? 1;
    const resolved = spec.sourcePosition
      ? resolveSpatialMix({
          dx: spec.sourcePosition.x,
          dy: spec.sourcePosition.y,
          dz: spec.sourcePosition.z,
          range: hearingRadius,
          baseGain,
        })
      : { gain: baseGain, distance: 0, pan: 0, dx: 0, dy: 0, dz: 0 };
    if (!resolved) return;
    const finalGain = resolved.gain;

    if (finalGain <= 0) return;

    const startTime = audioCtx.currentTime + (spec.delay ?? 0);
    const oscillator = audioCtx.createOscillator();
    oscillator.type = spec.type ?? 'sine';
    oscillator.frequency.setValueAtTime(spec.freq, startTime);

    const gainNode = audioCtx.createGain();
    gainNode.gain.setValueAtTime(finalGain, startTime);
    gainNode.gain.exponentialRampToValueAtTime(0.001, startTime + spec.duration);

    oscillator.connect(gainNode);
    let panner: PannerNode | null = null;
    if (spec.sourcePosition) {
      panner = createSpatialPanner(audioCtx);
      updateSpatialPanner(panner, resolved);
      gainNode.connect(panner).connect(this.worldGainNode ?? sfxGainNode);
    } else {
      gainNode.connect(sfxGainNode);
    }
    oscillator.onended = () => {
      oscillator.disconnect();
      gainNode.disconnect();
      disconnectSpatialPanner(panner);
    };

    oscillator.start(startTime);
    oscillator.stop(startTime + spec.duration);
  }

  private applySpatialSampleRuntime(
    sample: ActiveSpatialSampleRuntime,
    playerPosition: SpatialAudioPosition,
    initial = false,
  ): void {
    if (!this.audioCtx) return;
    const acoustic = this.resolveSpatialTransmission(
      {
        x: sample.sourceX,
        y: sample.sourceY,
        z: sample.sourceZ,
        acousticZoneId: sample.sourceAcousticZoneId,
      },
      playerPosition,
    );
    const acousticGain = acoustic.gain;
    applyAcousticLowpass(this.audioCtx, sample.occlusionFilter, acoustic.lowpassHz);
    const baseMix = acousticGain > 0 ? resolveSpatialMix({
      dx: sample.sourceX - playerPosition.x,
      dy: sample.sourceY - playerPosition.y,
      dz: sample.sourceZ - playerPosition.z,
      range: sample.range,
      baseGain: sample.baseGain,
    }) : null;
    const mix = baseMix ? { ...baseMix, gain: baseMix.gain * acousticGain } : null;
    if (initial) {
      const gainValue = mix?.gain ?? 0;
      sample.gainNode.gain.setTargetAtTime(gainValue, this.audioCtx.currentTime, ONE_SHOT_ATTACK_SECONDS);
      if (sample.pannerNode) updateSpatialPanner(sample.pannerNode, mix);
      return;
    }
    applySpatialMixToNodes({
      audioCtx: this.audioCtx,
      gainNode: sample.gainNode,
      pannerNode: sample.pannerNode,
      mix,
      transition: 'target',
    });
  }

  private async getSampleBuffer(url: string): Promise<AudioBuffer> {
    if (!this.audioCtx) {
      throw new Error('Audio context not initialized');
    }
    if (this.sampleCache.has(url)) {
      return this.sampleCache.get(url)!;
    }
    if (!this.sampleLoaders.has(url)) {
      this.sampleLoaders.set(
        url,
        fetch(url)
          .then((response) => {
            if (!response.ok) throw new Error(`Failed to fetch sample: ${url}`);
            return response.arrayBuffer();
          })
          .then((data) => this.audioCtx!.decodeAudioData(data))
          .then((buffer) => {
            this.sampleCache.set(url, buffer);
            this.sampleLoaders.delete(url);
            return buffer;
          })
          .catch((error) => {
            this.sampleLoaders.delete(url);
            throw error;
          }),
      );
    }
    return this.sampleLoaders.get(url)!;
  }
}
