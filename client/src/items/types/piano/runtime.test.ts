import { applyServerItemUiDefinitions } from '../../itemRegistry';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AcousticMix } from '../../../audio/acoustics';
import type { PianoSpatialSource } from '../../../audio/pianoSynth';
import type { SpatialAudioPosition } from '../../../audio/audioEngine';
import type { WorldItem } from '../../../state/gameState';
import { PianoController } from './runtime';
import controls from './controls.fixture.json';
import deniedControls from './denied-controls.fixture.json';
import projectedPitches from './pitch-map.fixture.json';
import { itemPianoStatusSchema } from '../../../network/protocol';

const piano = vi.hoisted(() => {
  class MockPianoSynth {
    static instances: MockPianoSynth[] = [];
    noteOn = vi.fn();
    noteOff = vi.fn();
    updateSpatialAudio = vi.fn();

    constructor() {
      MockPianoSynth.instances.push(this);
    }
  }
  return { MockPianoSynth };
});

vi.mock('../../../audio/pianoSynth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../audio/pianoSynth')>()),
  PianoSynth: piano.MockPianoSynth,
}));

function createItem(): WorldItem {
  return {
    id: 'piano-1',
    type: 'piano',
    title: 'Piano',
    x: 4,
    y: 5,
    z: 40,
    createdBy: 'owner',
    updatedBy: 'owner',
    createdAt: 1,
    updatedAt: 1,
    version: 1,
    capabilities: [],
    params: { instrument: 'piano', voiceMode: 'poly', emitRange: 15 },
    pianoPitchMap: Array.from({length:128}, (_,midi) => midi),
    occupiedOffsets: [{ x: 0, y: 0 }],
  };
}

function setup() {
  const item = createItem();
  const items = new Map([[item.id, item]]);
  const listener: SpatialAudioPosition = { x: 0, y: 0, z: 0, acousticZoneId: 'floor:0' };
  let updateSpatialAudio = () => {};
  const transmission: AcousticMix = { gain: 0.25, lowpassHz: 900 };
  const audio = {
    ensureContext: vi.fn(async () => undefined),
    context: {} as AudioContext,
    getOutputDestinationNode: vi.fn(() => ({} as AudioNode)),
    registerSpatialUpdater: vi.fn((update: () => void) => {
      updateSpatialAudio = update;
      return vi.fn();
    }),
    resolveSpatialTransmission: vi.fn((_source: SpatialAudioPosition, _listener: SpatialAudioPosition) => transmission),
    sfxUiBlip: vi.fn(),
    sfxUiCancel: vi.fn(),
  };
  const state = {
    mode: 'normal' as const,
    peers: new Map(),
    items,
    player: { id: 'listener', x: listener.x, y: listener.y, z: listener.z, acousticZoneId: listener.acousticZoneId },
  };
  const signalingSend = vi.fn();
  const requestPropertyChange = vi.fn();
  const updateStatus = vi.fn();
  const controller = new PianoController({
    state,
    audio,
    signalingSend,
    requestPropertyChange,
    updateStatus,
    openHelpViewer: vi.fn(),
    getWallAcousticMix: vi.fn(() => ({ gain: 1, lowpassHz: 20_000 })),
  });
  return { updateStatus, state, audio, controller, item, items, listener, signalingSend, requestPropertyChange, transmission, updateSpatialAudio };
}

function project(controller: PianoController, item: WorldItem, ids = controls.map(row => row.id)) {
  controller.onPianoStatus(itemPianoStatusSchema.parse({type:'item_piano_status',sessionId:'session-1',itemId:item.id,event:'controls',controls:[...controls.filter(row => ids.includes(row.id)), {id:'future',label:'Future',shortcut:'',tooltip:'',field:'instrument',operation:'future'}]}));
}

beforeEach(() => {
  piano.MockPianoSynth.instances = [];
  vi.stubGlobal('window', { setTimeout, clearTimeout });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PianoController spatial audio', () => {
  it('routes remote notes across floors through the shared transmission resolver', () => {
    const { audio, controller, item, listener, transmission } = setup();
    controller.playRemoteNote({
      itemId: item.id,
      senderId: 'remote',
      keyId: 'KeyA',
      midi: 60,
      instrument: 'piano',
      voiceMode: 'poly',
      octave: 0,
      attack: 10,
      decay: 40,
      release: 30,
      brightness: 50,
      x: item.x,
      y: item.y,
      z: item.z,
      emitRange: 15,
    });

    expect(audio.resolveSpatialTransmission).toHaveBeenCalledWith(
      { x: item.x, y: item.y, z: item.z, acousticZoneId: 'floor:40' },
      listener,
    );
    const synth = piano.MockPianoSynth.instances[0]!;
    const spatial = synth.noteOn.mock.calls[0]?.[10] as PianoSpatialSource;
    expect(spatial.acousticGain).toBe(transmission.gain);
    expect(spatial.occlusionLowpassHz).toBe(transmission.lowpassHz);
    expect(spatial.x).toBe(item.x - listener.x);
    expect(spatial.z).toBe(item.z - listener.z);
  });

  it('updates a remote voice after its item moves and mutes it when the item is deleted', () => {
    const { controller, item, items, updateSpatialAudio } = setup();
    controller.playRemoteNote({
      itemId: item.id,
      senderId: 'remote',
      keyId: 'KeyA',
      midi: 60,
      instrument: 'piano',
      voiceMode: 'poly',
      octave: 0,
      attack: 10,
      decay: 40,
      release: 30,
      brightness: 50,
      x: item.x,
      y: item.y,
      z: item.z,
      emitRange: 15,
    });
    const synth = piano.MockPianoSynth.instances[0]!;
    const spatial = synth.noteOn.mock.calls[0]?.[10] as PianoSpatialSource;
    item.x = 8;
    updateSpatialAudio();
    expect(spatial.getPosition?.()).toMatchObject({ x: 8, y: item.y, z: item.z });
    items.delete(item.id);
    expect(spatial.getPosition?.()).toBeNull();
    expect(synth.updateSpatialAudio).toHaveBeenCalledWith(
      expect.objectContaining({ x: 0, y: 0, z: 0, acousticZoneId: 'floor:0' }),
      expect.any(Function),
    );
  });

  it('keeps played notes on shared transmission while previews stay local', async () => {
    const { audio, controller, item } = setup();
    await controller.startUseMode(item.id, 'session-1');
    controller.handleModeInput({ code: 'KeyA', key: 'a', ctrlKey: false, shiftKey: false });
    const synth = piano.MockPianoSynth.instances[0]!;
    let spatial = synth.noteOn.mock.calls[synth.noteOn.mock.calls.length - 1]?.[10] as PianoSpatialSource;
    expect(spatial.useTransmission).toBe(true);
    expect(audio.resolveSpatialTransmission).toHaveBeenCalled();

    controller.onPreviewPropertyChange(item, 'attack', 30);
    await Promise.resolve();
    await Promise.resolve();
    spatial = synth.noteOn.mock.calls[synth.noteOn.mock.calls.length - 1]?.[10] as PianoSpatialSource;
    expect(spatial.useTransmission).toBe(false);
  });
});

describe('PianoController held notes', () => {
  it('keeps the reopened session controls when an earlier session status arrives', async () => {
    const {controller,item} = setup();
    await controller.startUseMode(item.id, 'fresh-session');
    controller.onPianoStatus(itemPianoStatusSchema.parse({type:'item_piano_status',itemId:item.id,sessionId:'fresh-session',event:'controls',controls}));
    const current = controller.getModeCommands();
    controller.onPianoStatus(itemPianoStatusSchema.parse({type:'item_piano_status',itemId:item.id,sessionId:'expired-session',event:'controls',controls:[]}));
    expect(controller.getModeCommands()).toEqual(current);
  });
  it('releases held notes when help opens', async () => {
    const { controller, item, signalingSend } = setup();
    await controller.startUseMode(item.id, 'session-1');
    controller.handleModeInput({ code: 'KeyA', key: 'a', ctrlKey: false, shiftKey: false });
    const synth = piano.MockPianoSynth.instances[0]!;
    signalingSend.mockClear();

    controller.handleModeInput({ code: 'Slash', key: '?', ctrlKey: false, shiftKey: true });

    expect(synth.noteOff).toHaveBeenCalledWith('KeyA');
    expect(signalingSend).toHaveBeenCalledWith(expect.objectContaining({
      type: 'item_piano_note', sessionId: 'session-1', itemId: item.id, keyId: 'KeyA', on: false,
    }));
  });

  it('releases held notes without leaving piano mode', async () => {
    const { controller, item, signalingSend } = setup();
    await controller.startUseMode(item.id, 'session-1');
    controller.handleModeInput({ code: 'KeyA', key: 'a', ctrlKey: false, shiftKey: false });
    const synth = piano.MockPianoSynth.instances[0]!;
    signalingSend.mockClear();

    controller.releaseHeldNotes();
    controller.handleModeKeyUp({ code: 'KeyA', shiftKey: false });

    expect(synth.noteOff).toHaveBeenCalledTimes(1);
    expect(signalingSend).toHaveBeenCalledTimes(1);
    controller.handleModeInput({ code: 'KeyA', key: 'a', ctrlKey: false, shiftKey: false });
    expect(synth.noteOn).toHaveBeenCalledTimes(2);
  });
});


describe('shared piano controls and authoritative demo', () => {
  it('requests demo playback from the server and stops only its own demo on exit', async () => {
    const { controller, item, signalingSend } = setup();
    await controller.startUseMode(item.id, 'session-1');
    project(controller, item);
    controller.handleModeInput({ code: 'Enter', key: 'Enter', shiftKey: false, ctrlKey: false });
    expect(signalingSend).toHaveBeenLastCalledWith({ type: 'item_piano_recording', sessionId: 'session-1', itemId: item.id, action: 'demo' });
    expect(piano.MockPianoSynth.instances[0].noteOn).not.toHaveBeenCalled();
    controller.stopUseMode();
    expect(signalingSend).toHaveBeenLastCalledWith({ type: 'item_session_exit', sessionId: 'session-1', itemId: item.id });
  });

  it('refreshes current controls on menu entry and uses the server choice value', async () => {
    const { controller, item, signalingSend, requestPropertyChange } = setup();
    await controller.startUseMode(item.id, 'session-1');
    controller.refreshControls();
    expect(signalingSend).toHaveBeenLastCalledWith({type:'item_piano_recording',sessionId:'session-1',itemId:item.id,action:'controls'});
    controller.onPianoStatus({itemId:item.id,sessionId:'session-1',event:'controls',controls:[{id:'serverPreset',label:'Grid preset',shortcut:'',tooltip:'Grid help',field:'instrument',value:'organ'}]});
    expect(controller.getModeCommands()).toContainEqual(expect.objectContaining({id:'serverPreset',label:'Grid preset',tooltip:'Grid help'}));
    controller.runModeCommand('serverPreset');
    expect(requestPropertyChange).toHaveBeenCalledWith(expect.objectContaining({key:'instrument',value:'organ'}));
    controller.onPianoStatus({itemId:item.id,sessionId:'session-1',event:'controls',controls:[]});
    expect(controller.runModeCommand('serverPreset')).toBe(false);
  });

  it.each(['recording', 'paused'] as const)('blocks keyboard demo and playback in %s state just like the palette', async (recordingState) => {
    const { controller, item, signalingSend, audio, updateStatus } = setup();
    await controller.startUseMode(item.id, 'session-1');
    controller.onPianoStatus(itemPianoStatusSchema.parse({ type: 'item_piano_status', sessionId: 'session-1', itemId: item.id, event: 'record_started', recordingState, controls: deniedControls }));
    controller.handleModeInput({ code: 'Enter', key: 'Enter', shiftKey: false, ctrlKey: false });
    controller.handleModeInput({ code: 'KeyX', key: 'x', shiftKey: false, ctrlKey: false });
    expect(signalingSend).not.toHaveBeenCalled();
    expect(audio.sfxUiCancel).toHaveBeenCalledTimes(2);
    expect(controller.getModeCommands()).toEqual([]);
    expect(updateStatus.mock.calls.slice(-2)).toEqual([['Stop recording before playback.'], ['Stop recording before playback.']]);
  });

  it('uses grid preview pitches while sending an untransposed base pitch', async () => {
    const { controller, item, signalingSend } = setup();
    item.params.octave = -1;
    item.pianoPitchMap = projectedPitches;
    await controller.startUseMode(item.id, 'pitch-session');
    controller.handleModeInput({code:'KeyA',key:'a',shiftKey:false,ctrlKey:false});
    const synth = piano.MockPianoSynth.instances[0]!;
    expect(synth.noteOn.mock.lastCall![2]).toBe(72);
    expect(signalingSend).toHaveBeenLastCalledWith({type:'item_piano_note',sessionId:'pitch-session',itemId:item.id,keyId:'KeyA',midi:60,on:true});
    item.pianoPitchMap = Array.from({length:128}, (_,base) => Math.max(0,base-12));
    controller.handleModeKeyUp({code:'KeyA',shiftKey:false});
    expect(signalingSend).toHaveBeenLastCalledWith({type:'item_piano_note',sessionId:'pitch-session',itemId:item.id,keyId:'KeyA',midi:60,on:false});
  });

  it('uses the shared map for notes, ignores shifted notes and preserves release MIDI', async () => {
    const { controller, item, signalingSend } = setup();
    await controller.startUseMode(item.id, 'session-1');
    controller.handleModeInput({ code: 'KeyA', key: 'A', shiftKey: true, ctrlKey: false });
    expect(signalingSend).not.toHaveBeenCalled();
    controller.handleModeInput({ code: 'KeyA', key: 'a', shiftKey: false, ctrlKey: false });
    item.params.octave = 1;
    controller.handleModeKeyUp({ code: 'KeyA', shiftKey: false });
    expect(signalingSend).toHaveBeenLastCalledWith({ type: 'item_piano_note', sessionId: 'session-1', itemId: item.id, keyId: 'KeyA', midi: 60, on: false });
  });
});


it('scopes remote note release by sender, item and key identity', () => {
  const { controller, item, items } = setup();
  const other = { ...item, id: 'other-piano' };
  items.set(other.id, other);
  const note = { senderId: 'peer', keyId: 'KeyA', midi: 60, instrument: 'piano', voiceMode: 'poly' as const, octave: 0, attack: 15, decay: 45, release: 35, brightness: 55, x: item.x, y: item.y, z: item.z, emitRange: 15 };
  controller.playRemoteNote({ ...note, itemId: item.id });
  controller.playRemoteNote({ ...note, itemId: other.id });
  controller.stopRemoteNote('peer', item.id, 'KeyA');
  expect(piano.MockPianoSynth.instances[0].noteOff).toHaveBeenCalledExactlyOnceWith(`peer:${item.id}:KeyA`);
});


it('routes presets and octave shortcuts through the shared accepted-property queue', async () => {
  applyServerItemUiDefinitions({ itemTypes: [{ type: 'piano', editableProperties: ['instrument', 'octave'], propertyMetadata: { instrument: { options: ['piano', 'electric_piano'] } } }] });
  const { controller, item, requestPropertyChange, signalingSend } = setup();
  await controller.startUseMode(item.id, 'session-1');
  project(controller, item);
  const initial = { ...item.params };
  controller.runModeCommand('instrumentPreset2');
  controller.runModeCommand('octaveUp');
  expect(item.params).toEqual(initial);
  expect(signalingSend).not.toHaveBeenCalled();
  expect(requestPropertyChange).toHaveBeenNthCalledWith(1, expect.objectContaining({
    itemId: item.id, key: 'instrument', value: 'electric_piano',
  }));
  expect(requestPropertyChange).toHaveBeenNthCalledWith(2, expect.objectContaining({
    itemId: item.id, key: 'octave', code: 'ArrowRight',
  }));
  const context = requestPropertyChange.mock.calls[0][0].context;
  expect(context.isCurrent()).toBe(true);
  controller.stopUseMode(false);
  await controller.startUseMode(item.id, 'session-1');
  expect(context.isCurrent()).toBe(false);
  expect(piano.MockPianoSynth.instances[0].noteOn).not.toHaveBeenCalled();
});


describe('server-owned piano session lifetime', () => {
  it('ignores stale closure and preserves a remote property editor on current closure', async () => {
    const { controller, item, state, signalingSend } = setup();
    await controller.startUseMode(item.id, 'fresh');
    controller.onSessionClosed({ kind: 'piano', itemId: item.id, sessionId: 'old', reason: '' });
    expect(state.mode).toBe('pianoUse');
    (state as { mode: string }).mode = 'itemPropertyEdit';
    controller.onSessionClosed({ kind: 'piano', itemId: item.id, sessionId: 'fresh', reason: '' });
    expect(state.mode).toBe('itemPropertyEdit');
    expect(signalingSend).not.toHaveBeenCalled();
    controller.stopUseMode(); expect(signalingSend).not.toHaveBeenCalled();
  });
  it('sends an addressed exit once when the player leaves piano mode', async () => {
    const { controller, item, signalingSend } = setup();
    await controller.startUseMode(item.id, 'fresh');
    controller.stopUseMode(false); controller.stopUseMode(false);
    expect(signalingSend.mock.calls).toEqual([[{ type: 'item_session_exit', itemId: item.id, sessionId: 'fresh' }]]);
  });
});
