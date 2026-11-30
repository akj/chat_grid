import keyboard from './keyboard.json';
import {
  DEFAULT_PIANO_SETTINGS_BY_INSTRUMENT,
  PianoSynth,
  isPianoInstrumentId,
  type PianoInstrumentId,
  type PianoSpatialSource,
} from '../../../audio/pianoSynth';
import { worldItemAcousticZoneId } from '../../../audio/acousticZones';
import type { AcousticMix } from '../../../audio/acoustics';
import type { SpatialAudioPosition } from '../../../audio/audioEngine';
import { type CommandDescriptor, type ModeInput } from '../../../input/commandTypes';
import { type OutgoingMessage } from '../../../network/protocol';
import { type GameMode, type WorldItem } from '../../../state/gameState';
import { getItemPropertyOptionValues } from '../../itemRegistry';



type PianoModeCommandId =
  | 'openHelp'
  | 'stopUseMode'
  | 'playDemo'
  | 'toggleRecord'
  | 'playbackRecording'
  | 'stopPlaybackAndRecording'
  | 'octaveDown'
  | 'octaveUp'
  | 'instrumentPreset1'
  | 'instrumentPreset2'
  | 'instrumentPreset3'
  | 'instrumentPreset4'
  | 'instrumentPreset5'
  | 'instrumentPreset6'
  | 'instrumentPreset7'
  | 'instrumentPreset8'
  | 'instrumentPreset9'
  | 'instrumentPreset10';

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

type PianoControllerDeps = {
  state: {
    mode: GameMode;
    items: Map<string, WorldItem>;
    peers: ReadonlyMap<string, { acousticZoneId: string }>;
    player: { id: string | null; x: number; y: number; z: number; acousticZoneId: string };
  };
  audio: {
    ensureContext: () => Promise<void>;
    context: AudioContext | null;
    getOutputDestinationNode: () => AudioNode | null;
    registerSpatialUpdater: (update: () => void) => () => void;
    resolveSpatialTransmission: (source: SpatialAudioPosition, listener: SpatialAudioPosition) => AcousticMix;
    sfxUiBlip: () => void;
    sfxUiCancel: () => void;
  };
  signalingSend: (message: OutgoingMessage) => void;
  updateStatus: (message: string) => void;
  openHelpViewer: (lines: string[], returnMode: GameMode) => void;
  getWallAcousticMix: (sourceX: number, sourceY: number, sourceZ: number) => { gain: number; lowpassHz: number };
};

/** Encapsulates all client-side piano item behavior and per-mode runtime state. */
export class PianoController {
  private readonly deps: PianoControllerDeps;

  private readonly pianoSynth = new PianoSynth();

  private readonly activePianoKeys = new Set<string>();
  private readonly activePianoCommandKeys = new Set<string>();
  private readonly activePianoKeyMidi = new Map<string, number>();
  private readonly activePianoHeldOrder: string[] = [];
  private readonly activeRemotePianoKeys = new Set<string>();

  private helpViewerLines: string[] = [];
  private activePianoItemId: string | null = null;
  private activePianoMonophonicKey: string | null = null;
  private activePianoDemoItemId: string | null = null;
  private activePianoRecordingState: 'idle' | 'recording' | 'paused' = 'idle';
  private pianoPreviewTimeoutId: number | null = null;

  constructor(deps: PianoControllerDeps) {
    this.deps = deps;
    this.deps.audio.registerSpatialUpdater(() => this.updateSpatialAudio());
  }

  /** Loads piano-mode help content and stores a flattened line view for `?` help while using piano. */
  async loadHelpFromUrl(url: string): Promise<void> {
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) {
        return;
      }
      const help = (await response.json()) as HelpData;
      if (!Array.isArray(help.sections) || help.sections.length === 0) {
        return;
      }
      this.helpViewerLines = this.buildHelpLines(help);
    } catch {
      // Keep piano help unavailable if loading fails.
    }
  }

  /** Starts local piano key mode for one used piano item. */
  async startUseMode(itemId: string): Promise<void> {
    const item = this.deps.state.items.get(itemId);
    if (!item || item.type !== 'piano') return;
    this.activePianoItemId = itemId;
    this.activePianoKeys.clear();
    this.activePianoKeyMidi.clear();
    this.activePianoHeldOrder.length = 0;
    this.activePianoMonophonicKey = null;
    this.activePianoRecordingState = 'idle';
    this.deps.state.mode = 'pianoUse';
    await this.deps.audio.ensureContext();
    this.deps.updateStatus(`using ${item.title}, press question mark for help.`);
    this.deps.audio.sfxUiBlip();
  }

  /** Exits local piano key mode and releases any held notes. */
  stopUseMode(announce = true): void {
    if (!this.activePianoItemId) return;
    this.stopDemo(true);
    this.releaseHeldNotes();
    this.activePianoItemId = null;
    this.activePianoRecordingState = 'idle';
    this.deps.state.mode = 'normal';
    if (announce) {
      this.deps.updateStatus('Stopped piano.');
      this.deps.audio.sfxUiCancel();
    }
  }

  /** Returns palette-visible commands while piano item mode is active. */
  getModeCommands(): CommandDescriptor<PianoModeCommandId>[] {
    if (!this.activePianoItemId) {
      return [];
    }
    const commands: CommandDescriptor<PianoModeCommandId>[] = [
      {
        id: 'openHelp',
        label: 'Open piano help',
        shortcut: '?',
        tooltip: 'Open piano help.',
        section: 'Piano',
      },
      {
        id: 'stopUseMode',
        label: 'Exit piano mode',
        shortcut: 'Escape',
        tooltip: 'Stop using the current piano.',
        section: 'Piano',
      },
      {
        id: 'playDemo',
        label: 'Play demo',
        shortcut: 'Enter',
        tooltip: 'Play the piano demo melody.',
        section: 'Piano',
      },
      {
        id: 'toggleRecord',
        label: 'Toggle recording',
        shortcut: 'Z',
        tooltip: 'Start, pause, or resume piano recording.',
        section: 'Piano',
      },
      {
        id: 'playbackRecording',
        label: 'Play recording',
        shortcut: 'X',
        tooltip: 'Play the saved piano recording.',
        section: 'Piano',
      },
      {
        id: 'stopPlaybackAndRecording',
        label: 'Stop playback or recording',
        shortcut: 'C',
        tooltip: 'Stop demo playback, recording playback, and active recording.',
        section: 'Piano',
      },
      {
        id: 'octaveDown',
        label: 'Lower octave',
        shortcut: '-',
        tooltip: 'Shift the piano octave down.',
        section: 'Piano',
      },
      {
        id: 'octaveUp',
        label: 'Raise octave',
        shortcut: '=',
        tooltip: 'Shift the piano octave up.',
        section: 'Piano',
      },
    ];
    const instruments = this.getShortcutInstruments();
    for (let index = 0; index < instruments.length; index += 1) {
      const slot = index + 1;
      const instrument = instruments[index];
      if (!instrument) continue;
      commands.push({
        id: `instrumentPreset${slot}` as PianoModeCommandId,
        label: `Switch to ${this.formatInstrumentLabel(instrument)} preset`,
        shortcut: slot === 10 ? '0' : String(slot),
        tooltip: `Switch to instrument preset ${slot}: ${this.formatInstrumentLabel(instrument)}.`,
        section: 'Piano',
      });
    }
    return commands.filter((command) => this.isCommandAvailable(command.id));
  }

  /** Runs one piano mode command by id. */
  runModeCommand(commandId: string): boolean {
    if (!this.activePianoItemId) {
      return false;
    }
    const resolvedId = commandId as PianoModeCommandId;
    if (!this.isCommandAvailable(resolvedId)) {
      return false;
    }
    return this.executeCommand(resolvedId);
  }

  /** Handles realtime keyboard performance while piano item mode is active. */
  handleModeInput(input: ModeInput): void {
    const command = this.resolveCommand(input);
    if (command) {
      if (!keyboard.commands.find((entry) => entry.id === command)?.repeat && this.activePianoCommandKeys.has(input.code)) return;
      this.activePianoCommandKeys.add(input.code);
      if (this.isCommandAvailable(command)) this.executeCommand(command);
      else this.deps.audio.sfxUiCancel();
      return;
    }
    const itemId = this.activePianoItemId;
    if (!itemId) {
      this.deps.state.mode = 'normal';
      return;
    }
    const item = this.deps.state.items.get(itemId);
    if (!item || item.type !== 'piano') {
      this.stopUseMode(false);
      return;
    }
    const midi = this.getPianoMidiForCode(input);
    if (midi === null) return;
    if (this.activePianoKeys.has(input.code)) return;
    const config = this.getPianoParams(item);
    const playedMidi = Math.max(0, Math.min(127, midi + config.octave * 12));
    this.activePianoKeys.add(input.code);
    this.activePianoKeyMidi.set(input.code, playedMidi);
    this.activePianoHeldOrder.push(input.code);
    if (config.voiceMode === 'mono') {
      const previousCode = this.activePianoMonophonicKey;
      if (previousCode && previousCode !== input.code) {
        const previousMidi = this.activePianoKeyMidi.get(previousCode);
        this.pianoSynth.noteOff(previousCode);
        if (typeof previousMidi === 'number' && Number.isFinite(previousMidi)) {
          this.deps.signalingSend({ type: 'item_piano_note', itemId, keyId: previousCode, midi: previousMidi, on: false });
        }
      }
      this.activePianoMonophonicKey = input.code;
    }
    this.playLocalNote(item, itemId, input.code, playedMidi, config);
  }

  /** Sends note-off for every held piano key and clears held-key state. */
  releaseHeldNotes(): void {
    this.activePianoCommandKeys.clear();
    const itemId = this.activePianoItemId;
    if (!itemId) return;
    for (const code of Array.from(this.activePianoKeys)) {
      const midi = this.activePianoKeyMidi.get(code);
      if (typeof midi !== 'number' || !Number.isFinite(midi)) continue;
      this.deps.signalingSend({ type: 'item_piano_note', itemId, keyId: code, midi, on: false });
      this.pianoSynth.noteOff(code);
    }
    this.activePianoKeys.clear();
    this.activePianoKeyMidi.clear();
    this.activePianoHeldOrder.length = 0;
    this.activePianoMonophonicKey = null;
  }

  /** Handles key release while in piano mode, including mono fallback retrigger behavior. */
  handleModeKeyUp(input: Pick<ModeInput, 'code' | 'shiftKey'>): void {
    this.activePianoCommandKeys.delete(input.code);
    const { code } = input;
    if (!this.activePianoKeys.delete(code)) return;
    const orderIndex = this.activePianoHeldOrder.lastIndexOf(code);
    if (orderIndex >= 0) {
      this.activePianoHeldOrder.splice(orderIndex, 1);
    }
    const itemId = this.activePianoItemId;
    const midi = this.activePianoKeyMidi.get(code);
    this.activePianoKeyMidi.delete(code);
    if (!itemId || typeof midi !== 'number' || !Number.isFinite(midi)) {
      this.pianoSynth.noteOff(code);
      if (this.activePianoMonophonicKey === code) {
        this.activePianoMonophonicKey = null;
      }
      return;
    }
    const item = this.deps.state.items.get(itemId);
    if (!item || item.type !== 'piano') {
      this.pianoSynth.noteOff(code);
      if (this.activePianoMonophonicKey === code) {
        this.activePianoMonophonicKey = null;
      }
      return;
    }
    const config = this.getPianoParams(item);
    if (config.voiceMode !== 'mono') {
      this.pianoSynth.noteOff(code);
      this.deps.signalingSend({ type: 'item_piano_note', itemId, keyId: code, midi, on: false });
      return;
    }
    if (this.activePianoMonophonicKey !== code) {
      return;
    }
    this.pianoSynth.noteOff(code);
    this.deps.signalingSend({ type: 'item_piano_note', itemId, keyId: code, midi, on: false });
    const fallbackCode = this.activePianoHeldOrder[this.activePianoHeldOrder.length - 1] ?? null;
    if (!fallbackCode) {
      this.activePianoMonophonicKey = null;
      return;
    }
    const fallbackMidi = this.activePianoKeyMidi.get(fallbackCode);
    if (typeof fallbackMidi !== 'number' || !Number.isFinite(fallbackMidi)) {
      this.activePianoMonophonicKey = null;
      return;
    }
    this.activePianoMonophonicKey = fallbackCode;
    this.playLocalNote(item, itemId, fallbackCode, fallbackMidi, config);
  }

  /** Updates held piano voices as the listener, source item, or acoustic route moves. */
  updateSpatialAudio(): void {
    this.pianoSynth.updateSpatialAudio(
      this.getListenerPosition(),
      (source, listener) => this.deps.audio.resolveSpatialTransmission(source, listener),
    );
  }

  private getListenerPosition(): SpatialAudioPosition {
    return {
      x: this.deps.state.player.x,
      y: this.deps.state.player.y,
      z: this.deps.state.player.z,
      acousticZoneId: this.deps.state.player.acousticZoneId,
    };
  }

  private getItemSourcePosition(item: WorldItem, listener: SpatialAudioPosition): SpatialAudioPosition {
    if (item.carrierId && item.carrierId === this.deps.state.player.id) {
      return {
        x: this.deps.state.player.x,
        y: this.deps.state.player.y,
        z: this.deps.state.player.z,
        acousticZoneId: listener.acousticZoneId,
      };
    }
    return {
      x: item.x,
      y: item.y,
      z: item.z,
      acousticZoneId: worldItemAcousticZoneId(item, this.deps.state),
    };
  }

  private getLocalSpatialSource(
    item: WorldItem,
    range: number,
    listener: SpatialAudioPosition,
    useTransmission = true,
  ): PianoSpatialSource {
    const initial = this.getItemSourcePosition(item, listener);
    const acoustic = useTransmission
      ? this.deps.audio.resolveSpatialTransmission(initial, listener)
      : { gain: 1, lowpassHz: 20_000 };
    return {
      x: initial.x - listener.x,
      y: initial.y - listener.y,
      z: initial.z - listener.z,
      range,
      acousticGain: acoustic.gain,
      occlusionLowpassHz: acoustic.lowpassHz,
      useTransmission,
      getPosition: () => {
        const currentItem = this.deps.state.items.get(item.id);
        return currentItem ? this.getItemSourcePosition(currentItem, this.getListenerPosition()) : null;
      },
    };
  }

  private getRemoteSpatialSource(
    note: { itemId: string; x: number; y: number; z: number; emitRange: number },
    item: WorldItem,
    listener: SpatialAudioPosition,
  ): PianoSpatialSource {
    const initial: SpatialAudioPosition = {
      x: note.x,
      y: note.y,
      z: note.z,
      acousticZoneId: worldItemAcousticZoneId(item, this.deps.state),
    };
    const acoustic = this.deps.audio.resolveSpatialTransmission(initial, listener);
    return {
      x: initial.x - listener.x,
      y: initial.y - listener.y,
      z: initial.z - listener.z,
      range: Math.max(1, Math.round(note.emitRange)),
      acousticGain: acoustic.gain,
      occlusionLowpassHz: acoustic.lowpassHz,
      getPosition: () => {
        const currentItem = this.deps.state.items.get(note.itemId);
        if (!currentItem) return null;
        return this.getItemSourcePosition(currentItem, this.getListenerPosition());
      },
    };
  }

  /** Plays one inbound piano note from another user using item spatial position. */
  playRemoteNote(note: {
    itemId: string;
    senderId: string;
    keyId: string;
    midi: number;
    instrument: string;
    voiceMode: 'mono' | 'poly';
    octave: number;
    attack: number;
    decay: number;
    release: number;
    brightness: number;
    x: number;
    y: number;
    z: number;
    emitRange: number;
  }): void {
    const ctx = this.deps.audio.context;
    const destination = this.deps.audio.getOutputDestinationNode();
    if (!ctx || !destination) return;
    const item = this.deps.state.items.get(note.itemId);
    if (!item) return;
    const runtimeKey = `${note.senderId}:${note.itemId}:${note.keyId}`;
    if (this.activeRemotePianoKeys.has(runtimeKey)) return;
    if (note.voiceMode === 'mono') {
      this.stopRemoteNotesForSource(note.senderId, note.itemId);
    }
    this.activeRemotePianoKeys.add(runtimeKey);
    const listener = this.getListenerPosition();
    const spatial = this.getRemoteSpatialSource(note, item, listener);
    this.pianoSynth.noteOn(
      runtimeKey,
      `remote:${note.senderId}:${note.itemId}`,
      Math.max(0, Math.min(127, Math.round(note.midi))),
      this.normalizePianoInstrument(note.instrument),
      note.voiceMode,
      Math.max(0, Math.min(100, Math.round(note.attack))),
      Math.max(0, Math.min(100, Math.round(note.decay))),
      Math.max(0, Math.min(100, Math.round(note.release))),
      Math.max(0, Math.min(100, Math.round(note.brightness))),
      { audioCtx: ctx, destination },
      spatial,
    );
  }

  /** Stops one inbound piano note previously started for another user. */
  stopRemoteNote(senderId: string, itemId: string, keyId: string): void {
    const runtimeKey = `${senderId}:${itemId}:${keyId}`;
    if (!this.activeRemotePianoKeys.delete(runtimeKey)) return;
    this.pianoSynth.noteOff(runtimeKey);
  }

  /** Stops all currently active remote piano notes for a sender id. */
  stopAllRemoteNotesForSender(senderId: string): void {
    const prefix = `${senderId}:`;
    for (const runtimeKey of Array.from(this.activeRemotePianoKeys)) {
      if (!runtimeKey.startsWith(prefix)) continue;
      this.activeRemotePianoKeys.delete(runtimeKey);
      this.pianoSynth.noteOff(runtimeKey);
    }
  }

  /** Applies server-reported piano mode/recording/playback state transitions. */
  onPianoStatus(message: {
    itemId: string;
    event:
      | 'use_mode_entered'
      | 'record_started'
      | 'record_paused'
      | 'record_resumed'
      | 'record_stopped'
      | 'playback_started'
      | 'playback_stopped';
    recordingState?: 'idle' | 'recording' | 'paused' | 'playback';
  }): void {
    if (message.event === 'use_mode_entered') {
      void this.startUseMode(message.itemId);
    }
    if (!this.activePianoItemId || message.itemId !== this.activePianoItemId) {
      return;
    }
    if (message.event === 'playback_stopped' && this.activePianoDemoItemId === message.itemId) this.activePianoDemoItemId = null;
    const state = message.recordingState;
    if (state === 'recording') {
      this.activePianoRecordingState = 'recording';
      return;
    }
    if (state === 'paused') {
      this.activePianoRecordingState = 'paused';
      return;
    }
    this.activePianoRecordingState = 'idle';
  }

  /** Exits piano mode if the active piano item disappears from local world state. */
  syncAfterWorldUpdate(): void {
    if (this.activePianoItemId && !this.deps.state.items.has(this.activePianoItemId)) {
      this.stopUseMode(false);
    }
  }

  /** Applies live preview hooks for editable piano properties in item property menus. */
  onPreviewPropertyChange(item: WorldItem, key: string, value: unknown): void {
    if (item.type !== 'piano') return;
    if (key === 'instrument') {
      const instrument = this.normalizePianoInstrument(value);
      const defaults = DEFAULT_PIANO_SETTINGS_BY_INSTRUMENT[instrument];
      const octave = this.defaultsOctaveForInstrument(instrument);
      void this.previewSettingChange(item, {
        instrument,
        octave,
        attack: defaults.attack,
        decay: defaults.decay,
        release: defaults.release,
        brightness: defaults.brightness,
      });
      return;
    }
    if (key === 'attack') {
      const attack = Number(value);
      if (!Number.isFinite(attack)) return;
      void this.previewSettingChange(item, { attack });
      return;
    }
    if (key === 'decay') {
      const decay = Number(value);
      if (!Number.isFinite(decay)) return;
      void this.previewSettingChange(item, { decay });
      return;
    }
    if (key === 'release') {
      const release = Number(value);
      if (!Number.isFinite(release)) return;
      void this.previewSettingChange(item, { release });
      return;
    }
    if (key === 'brightness') {
      const brightness = Number(value);
      if (!Number.isFinite(brightness)) return;
      void this.previewSettingChange(item, { brightness });
      return;
    }
    if (key === 'octave') {
      const octave = Number(value);
      if (!Number.isFinite(octave)) return;
      void this.previewSettingChange(item, { octave });
    }
  }

  /** Stops local/remote piano runtime state and timers, used during disconnect cleanup. */
  cleanup(): void {
    this.stopUseMode(false);
    for (const key of Array.from(this.activeRemotePianoKeys)) {
      this.activeRemotePianoKeys.delete(key);
      this.pianoSynth.noteOff(key);
    }
    if (this.pianoPreviewTimeoutId !== null) {
      window.clearTimeout(this.pianoPreviewTimeoutId);
      this.pianoPreviewTimeoutId = null;
    }
  }

  private buildHelpLines(help: HelpData): string[] {
    const lines: string[] = [];
    for (const section of help.sections) {
      lines.push(section.title);
      for (const item of section.items) {
        lines.push(`${item.keys}: ${item.description}`);
      }
    }
    return lines;
  }

  private getPianoParams(item: WorldItem): {
    instrument: PianoInstrumentId;
    voiceMode: 'mono' | 'poly';
    octave: number;
    attack: number;
    decay: number;
    release: number;
    brightness: number;
    emitRange: number;
  } {
    const rawInstrument = String(item.params.instrument ?? 'piano').trim().toLowerCase();
    const instrument: PianoInstrumentId =
      rawInstrument === 'electric_piano' ||
      rawInstrument === 'guitar' ||
      rawInstrument === 'organ' ||
      rawInstrument === 'bass' ||
      rawInstrument === 'violin' ||
      rawInstrument === 'synth_lead' ||
      rawInstrument === 'brass' ||
      rawInstrument === 'nintendo' ||
      rawInstrument === 'drum_kit'
        ? rawInstrument
        : 'piano';
    const rawAttack = Number(item.params.attack);
    const rawDecay = Number(item.params.decay);
    const rawOctave = Number(item.params.octave);
    const rawVoiceMode = String(item.params.voiceMode ?? this.defaultsVoiceModeForInstrument(instrument)).trim().toLowerCase();
    const rawRelease = Number(item.params.release);
    const rawBrightness = Number(item.params.brightness);
    const rawEmitRange = Number(item.params.emitRange ?? 15);
    const defaults = DEFAULT_PIANO_SETTINGS_BY_INSTRUMENT[instrument];
    return {
      instrument,
      voiceMode: rawVoiceMode === 'mono' ? 'mono' : 'poly',
      octave: Math.max(-2, Math.min(2, Number.isFinite(rawOctave) ? Math.round(rawOctave) : this.defaultsOctaveForInstrument(instrument))),
      attack: Math.max(0, Math.min(100, Number.isFinite(rawAttack) ? Math.round(rawAttack) : defaults.attack)),
      decay: Math.max(0, Math.min(100, Number.isFinite(rawDecay) ? Math.round(rawDecay) : defaults.decay)),
      release: Math.max(0, Math.min(100, Number.isFinite(rawRelease) ? Math.round(rawRelease) : defaults.release)),
      brightness: Math.max(0, Math.min(100, Number.isFinite(rawBrightness) ? Math.round(rawBrightness) : defaults.brightness)),
      emitRange: Math.max(5, Math.min(20, Number.isFinite(rawEmitRange) ? Math.round(rawEmitRange) : 15)),
    };
  }

  private defaultsVoiceModeForInstrument(instrument: PianoInstrumentId): 'mono' | 'poly' {
    if (instrument === 'bass' || instrument === 'violin') return 'mono';
    return 'poly';
  }

  private defaultsOctaveForInstrument(instrument: PianoInstrumentId): number {
    return instrument === 'bass' ? -1 : 0;
  }

  private normalizePianoInstrument(value: unknown): PianoInstrumentId {
    const raw = String(value ?? 'piano').trim().toLowerCase();
    if (isPianoInstrumentId(raw)) return raw;
    return 'piano';
  }

  private getShortcutInstruments(): PianoInstrumentId[] {
    const options = getItemPropertyOptionValues('piano', 'instrument') ?? [];
    const normalized: PianoInstrumentId[] = [];
    const seen = new Set<string>();
    for (const option of options) {
      const raw = option.trim().toLowerCase();
      if (!isPianoInstrumentId(raw) || seen.has(raw)) continue;
      seen.add(raw);
      normalized.push(raw);
      if (normalized.length >= 10) break;
    }
    return normalized;
  }

  private formatInstrumentLabel(instrument: PianoInstrumentId): string {
    return instrument.replace(/_/g, ' ');
  }

  private resolveCommand(input: Pick<ModeInput, 'code' | 'shiftKey'>): PianoModeCommandId | null {
    const binding = keyboard.commands.find((entry) => entry.code === input.code && entry.shift === input.shiftKey);
    return binding ? binding.id as PianoModeCommandId : null;
  }

  private isCommandAvailable(commandId: PianoModeCommandId): boolean {
    if (!this.activePianoItemId) {
      return false;
    }
    if (keyboard.commands.find((entry) => entry.id === commandId)?.disabledRecordingStates?.includes(this.activePianoRecordingState)) return false;
    if (commandId.startsWith('instrumentPreset')) {
      const slot = Number(commandId.slice('instrumentPreset'.length));
      return Number.isInteger(slot) && slot >= 1 && slot <= this.getShortcutInstruments().length;
    }
    return true;
  }

  private executeCommand(commandId: PianoModeCommandId): boolean {
    const itemId = this.activePianoItemId;
    if (!itemId) {
      this.deps.state.mode = 'normal';
      return false;
    }
    if (commandId === 'openHelp') {
      this.releaseHeldNotes();
      this.deps.openHelpViewer(this.helpViewerLines, 'pianoUse');
      return true;
    }
    if (commandId === 'stopUseMode') {
      this.stopUseMode(true);
      return true;
    }
    const item = this.deps.state.items.get(itemId);
    if (!item || item.type !== 'piano') {
      this.stopUseMode(false);
      return false;
    }
    if (commandId === 'playDemo') {
      this.activePianoDemoItemId = itemId;
      this.deps.signalingSend({ type: 'item_piano_recording', itemId, action: 'demo' });
      return true;
    }
    if (commandId === 'toggleRecord') {
      this.deps.signalingSend({ type: 'item_piano_recording', itemId, action: 'toggle_record' });
      return true;
    }
    if (commandId === 'playbackRecording') {
      this.stopDemo(true);
      this.deps.signalingSend({ type: 'item_piano_recording', itemId, action: 'playback' });
      return true;
    }
    if (commandId === 'stopPlaybackAndRecording') {
      this.stopDemo(true);
      this.deps.signalingSend({ type: 'item_piano_recording', itemId, action: 'stop_playback' });
      this.deps.signalingSend({ type: 'item_piano_recording', itemId, action: 'stop_record' });
      this.activePianoRecordingState = 'idle';
      this.deps.updateStatus('Stopped piano playback and recording.');
      this.deps.audio.sfxUiCancel();
      return true;
    }
    if (commandId === 'octaveDown' || commandId === 'octaveUp') {
      const current = this.getPianoParams(item).octave;
      const next = Math.max(-2, Math.min(2, current + (commandId === 'octaveUp' ? 1 : -1)));
      item.params.octave = next;
      this.deps.signalingSend({ type: 'item_update', itemId, params: { octave: next } });
      this.deps.updateStatus(`octave ${next}.`);
      this.deps.audio.sfxUiBlip();
      return true;
    }
    if (commandId.startsWith('instrumentPreset')) {
      const slot = Number(commandId.slice('instrumentPreset'.length));
      const instrument = this.getShortcutInstruments()[slot - 1];
      if (!instrument) {
        return false;
      }
      const defaults = DEFAULT_PIANO_SETTINGS_BY_INSTRUMENT[instrument];
      const voiceMode = this.defaultsVoiceModeForInstrument(instrument);
      const octave = this.defaultsOctaveForInstrument(instrument);
      item.params.instrument = instrument;
      item.params.voiceMode = voiceMode;
      item.params.octave = octave;
      item.params.attack = defaults.attack;
      item.params.decay = defaults.decay;
      item.params.release = defaults.release;
      item.params.brightness = defaults.brightness;
      this.deps.signalingSend({
        type: 'item_update',
        itemId,
        params: {
          instrument,
        },
      });
      void this.previewSettingChange(item, {
        instrument,
        octave,
        attack: defaults.attack,
        decay: defaults.decay,
        release: defaults.release,
        brightness: defaults.brightness,
      });
      this.deps.updateStatus(`Instrument ${instrument}.`);
      this.deps.audio.sfxUiBlip();
      return true;
    }
    return false;
  }

  private getPianoMidiForCode(input: Pick<ModeInput, 'code' | 'shiftKey'>): number | null {
    if (input.shiftKey) {
      return null;
    }
    return (keyboard.keys as Partial<Record<string, number>>)[input.code] ?? null;
  }

  private playLocalNote(
    item: WorldItem,
    itemId: string,
    keyId: string,
    midi: number,
    config: ReturnType<PianoController['getPianoParams']>,
    sourceGroupId?: string,
  ): void {
    const ctx = this.deps.audio.context;
    const destination = this.deps.audio.getOutputDestinationNode();
    if (!ctx || !destination) return;
    const listener = this.getListenerPosition();
    this.pianoSynth.noteOn(
      keyId,
      sourceGroupId ?? `local:${itemId}`,
      midi,
      config.instrument,
      config.voiceMode,
      config.attack,
      config.decay,
      config.release,
      config.brightness,
      { audioCtx: ctx, destination },
      this.getLocalSpatialSource(item, config.emitRange, listener),
    );
    this.deps.signalingSend({ type: 'item_piano_note', itemId, keyId, midi, on: true });
  }

  private stopDemo(sendStop = true): boolean {
    const itemId = this.activePianoDemoItemId;
    this.activePianoDemoItemId = null;
    if (itemId && sendStop) this.deps.signalingSend({ type: 'item_piano_recording', itemId, action: 'stop_demo' });
    return itemId !== null;
  }

  private async previewSettingChange(
    item: WorldItem,
    overrides: Partial<{ instrument: PianoInstrumentId; octave: number; attack: number; decay: number; release: number; brightness: number }>,
  ): Promise<void> {
    if (item.type !== 'piano') return;
    await this.deps.audio.ensureContext();
    const ctx = this.deps.audio.context;
    const destination = this.deps.audio.getOutputDestinationNode();
    if (!ctx || !destination) return;
    const current = this.getPianoParams(item);
    const instrument = overrides.instrument ?? current.instrument;
    const octave = Math.max(-2, Math.min(2, Math.round(overrides.octave ?? current.octave)));
    const attack = Math.max(0, Math.min(100, Math.round(overrides.attack ?? current.attack)));
    const decay = Math.max(0, Math.min(100, Math.round(overrides.decay ?? current.decay)));
    const release = Math.max(0, Math.min(100, Math.round(overrides.release ?? current.release)));
    const brightness = Math.max(0, Math.min(100, Math.round(overrides.brightness ?? current.brightness)));
    const previewKeyId = '__piano_preview_c4__';
    this.pianoSynth.noteOff(previewKeyId);
    const listener = this.getListenerPosition();
    this.pianoSynth.noteOn(
      previewKeyId,
      'preview',
      Math.max(0, Math.min(127, 60 + octave * 12)),
      instrument,
      current.voiceMode,
      attack,
      decay,
      release,
      brightness,
      { audioCtx: ctx, destination },
      this.getLocalSpatialSource(item, current.emitRange, listener, false),
    );
    if (this.pianoPreviewTimeoutId !== null) {
      window.clearTimeout(this.pianoPreviewTimeoutId);
    }
    this.pianoPreviewTimeoutId = window.setTimeout(() => {
      this.pianoSynth.noteOff(previewKeyId);
      this.pianoPreviewTimeoutId = null;
    }, 320);
  }

  private stopRemoteNotesForSource(senderId: string, itemId: string): void {
    const prefix = `${senderId}:${itemId}:`;
    for (const runtimeKey of Array.from(this.activeRemotePianoKeys)) {
      if (!runtimeKey.startsWith(prefix)) continue;
      this.activeRemotePianoKeys.delete(runtimeKey);
      this.pianoSynth.noteOff(runtimeKey);
    }
  }
}
