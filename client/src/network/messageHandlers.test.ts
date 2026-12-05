import { incomingMessageSchema } from './protocol';
import readouts from '../state/fixtures/worldReadouts.json';
import accessCases from '../input/commandAccess.fixture.json';
import movementSounds from '../audio/movementSounds.fixture.json';
import { runGridCommand } from '../input/mainModeCommands';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState, type WallStructure, type WorldItem } from '../state/gameState';
import { createOnMessageHandler } from './messageHandlers';
import { createInteractionBehavior } from '../items/types/interactionBehavior';
import type { ItemBehaviorDeps } from '../items/types/runtimeShared';

function setupRemoteMovement() {
  const state = createInitialState();
  state.player.id = 'self';
  state.player.acousticZoneId = 'elevator:car-1';
  state.peers.set('peer-1', {
    id: 'peer-1',
    nickname: 'Other user',
    x: 4,
    y: 4,
    z: 0,
    facingDeg: 0,
    acousticZoneId: 'floor:0',
  });
  const playWorldSound = vi.fn();
  const playSample = vi.fn();
  const updateStatus = vi.fn();
  const pushChatMessage = vi.fn();
  const audioUiConfirm = vi.fn();
  const audioUiCancel = vi.fn();
  const handleLocalPosition = vi.fn();
  const handleMovementLanding = vi.fn();
  const handleLocationArrival = vi.fn();
  const shouldAnnounceItemPropertyEcho = vi.fn(() => true);
  const peerManager = {
    ensurePeer: vi.fn(),
    setPeerPosition: vi.fn(),
    setListenerPosition: vi.fn(),
    setPeerNickname: vi.fn(),
  };
  const provided = {
    refreshAudioSubscriptions: vi.fn(),
    handleLocalPosition,
    handleMovementLanding,
    handleLocationArrival,
    state,
    peerManager,
    refreshAcousticModel: vi.fn(),
    playWorldSound,
    playSample,
    resolveIncomingSoundUrl: (url: string) => url,
    PRIVATE_SOUND_URL: '/sounds/private.ogg',
    updateStatus,
    pushChatMessage,
    audioUiConfirm,
    audioUiCancel,
    getItemPropertyValue: (item: WorldItem, key: string) => key === 'title' ? item.title : String(item.params[key]),
    shouldAnnounceItemPropertyEcho,
  };
  const deps = new Proxy(provided, {
    get(target, property, receiver) {
      return Reflect.has(target, property) ? Reflect.get(target, property, receiver) : vi.fn();
    },
  }) as unknown as Parameters<typeof createOnMessageHandler>[0];

  return {
    handleLocalPosition,
    handleMovementLanding,
    handleLocationArrival,
    deps,
    handler: createOnMessageHandler(deps),
    playWorldSound,
    playSample,
    updateStatus,
    pushChatMessage,
    audioUiConfirm,
    audioUiCancel,
    shouldAnnounceItemPropertyEcho,
    state,
    peerManager,
  };
}

it('speaks the located item across elevations using the grid result even without a cached item', async () => {
  const { deps, updateStatus, audioUiCancel } = setupRemoteMovement();
  const playLocateToneAt = vi.fn();
  const handler = createOnMessageHandler({ ...deps, playLocateToneAt, updateStatus, audioUiCancel });
  const { id, x, y, z, description } = readouts.crossElevationItems[0];
  await handler(incomingMessageSchema.parse({ type: 'locate_result', kind: 'item', target: { id, x, y, z, description } }));
  expect(playLocateToneAt).toHaveBeenCalledWith(x, y, z);
  expect(updateStatus).toHaveBeenCalledWith(description);
  expect(audioUiCancel).not.toHaveBeenCalled();
});

it('leaves gameplay and world state untouched by version preflight', async () => {
  const { handler, state, peerManager } = setupRemoteMovement();
  const peers = new Map(state.peers);
  await handler(incomingMessageSchema.parse({
    type: 'welcome', preflight: true, id: 'joining', users: [],
    player: { id: 'joining', nickname: 'Joining', x: 9, y: 8, z: 40, facingDeg: 90, acousticZoneId: 'floor:40' },
    serverInfo: { instanceId: 'grid', serverVersion: '0.2.5' },
  }));
  expect(state.running).toBe(false);
  expect(state.player.id).toBe('self');
  expect(state.peers).toEqual(peers);
  expect(peerManager.setListenerPosition).not.toHaveBeenCalled();
});

it('uses live grants for direct commands and dismisses an add menu when eligibility changes', async () => {
  const { handler, state, updateStatus } = setupRemoteMovement();
  const run = vi.fn();
  const denied = vi.fn();
  const add = () => runGridCommand(state.commandAccess, 'addItem', run, denied);
  add();
  expect(denied).toHaveBeenCalledOnce();
  await handler(incomingMessageSchema.parse({ type: 'command_access', commandAccess: accessCases.granted }));
  add();
  expect(run).toHaveBeenCalledOnce();
  state.mode = 'addItem';
  await handler(incomingMessageSchema.parse({ type: 'command_access', commandAccess: accessCases.atQuota }));
  expect(state.mode).toBe('normal');
  expect(updateStatus).toHaveBeenCalledExactlyOnceWith(accessCases.atQuota.addItem);
  add();
  expect(denied).toHaveBeenLastCalledWith(accessCases.atQuota.addItem);
  await handler(incomingMessageSchema.parse({ type: 'auth_permissions', voiceSendAllowed: false, role: 'guest', commandAccess: accessCases.revoked }));
  add();
  expect(denied).toHaveBeenLastCalledWith(accessCases.revoked.addItem);
  expect(run).toHaveBeenCalledOnce();
});

it('updates pushed door choices quietly before any menu is opened', async () => {
  const test = setupRemoteMovement();
  const target = { structureId: 'wall', doorId: 'door', revision: 2, direction: 'north',
    label: 'Studio, north', discoveryLabel: 'Door north (Studio)', secondaryLabel: 'Unlock Studio, north' };
  await test.handler({ type: 'door_actions', targets: [target] });
  expect(test.state.doorActions).toEqual([target]);
  await test.handler({ type: 'door_actions', targets: [] });
  expect(test.state.doorActions).toEqual([]);
  expect(test.updateStatus).not.toHaveBeenCalled();
});

it('dispatches a replaced session without treating it as ordinary chat or a reconnect status', async () => {
  const handleSessionReplaced = vi.fn();
  const handler = createOnMessageHandler({ handleSessionReplaced } as unknown as Parameters<typeof createOnMessageHandler>[0]);
  const packet = incomingMessageSchema.parse({ type: 'session_replaced', message: 'You were signed out because this account logged in elsewhere.' });
  await handler(packet);
  expect(handleSessionReplaced).toHaveBeenCalledExactlyOnceWith(packet);
});

describe('other elevator passengers', () => {
  it('presents server notices once and does not infer a duplicate from movement', async () => {
    const { handler, pushChatMessage } = setupRemoteMovement();
    const position = { type: 'update_position' as const, id: 'peer-1', x: 4, y: 4, z: 40, facingDeg: 0 as const };
    await handler({ ...position, acousticZoneId: 'elevator:car-1' });
    const notice = { type: 'elevator_passenger', itemId: 'car-1', playerId: 'peer-1', event: 'entered', message: 'Other user entered West lift.' };
    await handler(incomingMessageSchema.parse(notice));
    await handler({ ...position, z: 0, acousticZoneId: 'floor:0' });
    await handler(incomingMessageSchema.parse({ ...notice, event: 'left', message: 'Other user left West lift.' }));
    expect(pushChatMessage.mock.calls).toEqual([['Other user entered West lift.'], ['Other user left West lift.']]);
  });
});

describe('travelator position audio', () => {
  it('renders the shared server recordings with centered actor feedback and spatial peer output', async () => {
    const { handler, playSample, playWorldSound } = setupRemoteMovement();
    await handler(incomingMessageSchema.parse(movementSounds.step));
    expect(playSample).toHaveBeenCalledWith(movementSounds.step.sound, movementSounds.step.gain);
    await handler(incomingMessageSchema.parse({...movementSounds.entrance,actorId:'peer-1'}));
    expect(playWorldSound).toHaveBeenCalledWith(movementSounds.entrance.sound,expect.objectContaining({x:3,gain:movementSounds.entrance.gain}));
  });
  it('presents a confirmed walking landing once and ignores unmarked corrections', async () => {
    const { handler, handleMovementLanding, state } = setupRemoteMovement();
    const previous = { x: state.player.x, y: state.player.y, z: state.player.z };
    const packet = { type: 'update_position', id: 'self', x: previous.x + 1,
      y: previous.y, z: previous.z, facingDeg: 0, acousticZoneId: 'floor:0' };
    await handler(incomingMessageSchema.parse(packet));
    expect(handleMovementLanding).not.toHaveBeenCalled();
    const accepted = { ...packet, x: previous.x + 2, movement: 'walk' };
    await handler(incomingMessageSchema.parse(accepted));
    await handler(incomingMessageSchema.parse(accepted));
    expect(handleMovementLanding).toHaveBeenCalledExactlyOnceWith('walk');
  });

  it('presents an automatic local landing only after canonical state changes', async () => {
    const { handler, handleMovementLanding, state } = setupRemoteMovement();
    state.player.x = 3;
    state.player.y = 4;
    state.player.acousticZoneId = 'floor:0';
    const packet = incomingMessageSchema.parse({ type: 'update_position', id: 'self', x: 4, y: 4, z: 0,
      facingDeg: 0, acousticZoneId: 'floor:0', travelatorId: 'belt', ridingTravelatorId: 'belt', movement: 'travelator' });
    handleMovementLanding.mockImplementation(() => {
      expect(state.player.x).toBe(4);
      expect(state.player.ridingTravelatorId).toBe('belt');
    });
    await handler(packet);
    await handler(packet);
    expect(handleMovementLanding).toHaveBeenCalledExactlyOnceWith('travelator');
  });

  it('renders a step and both discovery cues from their respective grid events', async () => {
    const { handler, handleMovementLanding, handleLocationArrival, state } = setupRemoteMovement();
    state.player.x = 0;
    const position = { type: 'update_position', id: 'self', x: 1, y: 1, z: 0, facingDeg: 0, acousticZoneId: 'floor:0' };
    await handler(incomingMessageSchema.parse({ ...position, movement: 'walk' }));
    expect(handleLocationArrival).not.toHaveBeenCalled();
    await handler(incomingMessageSchema.parse(readouts.arrival));
    await handler(incomingMessageSchema.parse(position));
    expect(handleMovementLanding).toHaveBeenCalledExactlyOnceWith('walk');
    expect(handleLocationArrival).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ hasItem: true, hasDoor: true }));
  });

  it('presents the canonical arrival only at its matching position and cabin', async () => {
    const { handler, handleLocationArrival, state } = setupRemoteMovement();
    await handler(incomingMessageSchema.parse(readouts.arrival));
    expect(handleLocationArrival).not.toHaveBeenCalled();
    state.player.x = 1; state.player.y = 1; state.player.z = 0;
    state.player.acousticZoneId = 'floor:0';
    await handler(incomingMessageSchema.parse(readouts.arrival));
    expect(handleLocationArrival).toHaveBeenCalledExactlyOnceWith(readouts.arrival);
    state.player.acousticZoneId = 'elevator:car';
    await handler(incomingMessageSchema.parse(readouts.arrival));
    expect(handleLocationArrival).toHaveBeenCalledOnce();
  });

  it('retains canonical peer boarding changes even without movement', async () => {
    const { handler, state, playWorldSound } = setupRemoteMovement();
    const packet = { type: 'update_position', id: 'peer-1', x: 4, y: 4, z: 0, facingDeg: 0, acousticZoneId: 'floor:0' };
    await handler(incomingMessageSchema.parse({ ...packet, ridingTravelatorId: 'belt' }));
    expect(state.peers.get('peer-1')?.ridingTravelatorId).toBe('belt');
    await handler(incomingMessageSchema.parse({ ...packet, ridingTravelatorId: null }));
    expect(state.peers.get('peer-1')?.ridingTravelatorId).toBeNull();
    expect(playWorldSound).not.toHaveBeenCalled();
  });

  it('plays the platform footstep for a manual step between two belt-driven moves', async () => {
    const { handler, playWorldSound, state } = setupRemoteMovement();
    state.travelators.set('belt', { id: 'belt', name: 'Bridge belt', startX: 3, startY: 4, endX: 9, endY: 4, floorZ: 0 });
    const position = { type: 'update_position', id: 'peer-1', y: 4, z: 0, facingDeg: 0, acousticZoneId: 'floor:0' };
    await handler(incomingMessageSchema.parse({ ...position, x: 5, travelatorId: 'belt' }));
    await handler(incomingMessageSchema.parse({ ...position, x: 6, travelatorId: 'belt' }));
    await handler(incomingMessageSchema.parse({ ...position, x: 5, movement: 'walk' }));
    await handler(incomingMessageSchema.parse({type:'world_sound',sound:'/sounds/steps/bridge/plank.ogg',actorId:'peer-1',gain:0.7,x:5,y:4,z:0,acousticZoneId:'floor:0'}));
    await handler(incomingMessageSchema.parse({ ...position, x: 6, travelatorId: 'belt' }));
    expect(playWorldSound).toHaveBeenCalledTimes(1);
    expect(playWorldSound).toHaveBeenCalledWith('/sounds/steps/bridge/plank.ogg', expect.objectContaining({ x: 5, y: 4 }));
  });

  it('updates a carried peer without generating a walking footstep', async () => {
    const { handler, playWorldSound, state } = setupRemoteMovement();
    await handler(incomingMessageSchema.parse({
      type: 'update_position', id: 'peer-1', x: 5, y: 4, z: 0, facingDeg: 0,
      acousticZoneId: 'floor:0', travelatorId: 'belt',
    }));
    expect(state.peers.get('peer-1')?.x).toBe(5);
    expect(playWorldSound).not.toHaveBeenCalled();
  });
});

describe('elevator landing doors', () => {
  function setup() {
    const test = setupRemoteMovement();
    test.state.player.x = 1;
    test.state.player.y = 1;
    test.state.elevatorItemId = 'car';
    const wall: WallStructure = {
      id: 'wall', title: 'Wall', floorZ: 0, orientation: 'horizontal', startX: 0, startY: 2, length: 3,
      movementBlocked: true, soundTransmission: 0, occlusionLowpassHz: 500, height: 40, preset: 'brick', contactSound: '',
      doors: [{
        id: 'door', title: 'Door', offset: 1, revision: 1, hasPin: false, isLocked: false, isOpen: false,
        unlockMode: 'none', keypadSides: 'both', pinRequiredFor: 'unlock', unlockTimeoutSeconds: 10,
      }],
    };
    test.state.structures.set(wall.id, wall);
    return test;
  }

  it('leaves discovery to the server while reading normal exit results', async () => {
    const { handler, updateStatus, pushChatMessage } = setup();
    await handler({ type: 'item_elevator_status', itemId: 'car', event: 'exited', z: 0 });
    expect(updateStatus).not.toHaveBeenCalled();
    await handler({ type: 'item_action_result', itemId: 'car', action: 'use', ok: true, message: 'You exit Elevator on Ground.' });
    expect(pushChatMessage).toHaveBeenLastCalledWith('You exit Elevator on Ground.');
    await handler({ type: 'item_action_result', itemId: 'car', action: 'use', ok: true, message: 'The elevator door is opening.' });
    expect(pushChatMessage).toHaveBeenLastCalledWith('The elevator door is opening.');
  });

  it('keeps the canonical unexpected-exit message intact', async () => {
    const { handler, updateStatus, pushChatMessage } = setup();
    await handler({ type: 'item_elevator_status', itemId: 'car', event: 'exited', z: 0, message: 'Elevator stopped unexpectedly.' });
    expect(updateStatus).toHaveBeenLastCalledWith('Elevator stopped unexpectedly.');
    expect(pushChatMessage).not.toHaveBeenCalled();
  });

  it.each(['entered', 'moving', 'arrived'] as const)('does not announce landing doors while %s', async (event) => {
    const { handler, updateStatus, pushChatMessage } = setup();
    await handler({ type: 'item_elevator_status', itemId: 'car', event, z: 0 });
    expect(updateStatus).not.toHaveBeenCalled();
    expect(pushChatMessage).not.toHaveBeenCalled();
  });

  it('discards a pending landing after the player changes squares', async () => {
    const { handler, state, pushChatMessage } = setup();
    await handler({ type: 'item_elevator_status', itemId: 'car', event: 'exited', z: 0 });
    state.player.x = 4;
    await handler({ type: 'item_action_result', itemId: 'car', action: 'use', ok: true, message: 'You exit Elevator.' });
    expect(pushChatMessage).toHaveBeenLastCalledWith('You exit Elevator.');
  });
});

describe('private message announcements', () => {
  it.each(['incoming', 'outgoing'] as const)('adds one labeled history line and private cue for %s delivery', async (direction) => {
    const { handler, pushChatMessage, playSample } = setupRemoteMovement();
    await handler(incomingMessageSchema.parse({ type: 'private_message', direction, peerNickname: 'Alex', message: 'secret' }));
    expect(pushChatMessage.mock.calls).toEqual([[`Private ${direction === 'incoming' ? 'from' : 'to'} Alex: secret`]]);
    expect(playSample.mock.calls).toEqual([['/sounds/private.ogg', 1]]);
  });
});

describe('remote account identity', () => {
  it('learns newly joining accounts and preserves identity across ordinary movement', async () => {
    const { handler, state } = setupRemoteMovement();
    const position = { type: 'update_position' as const, id: 'new-session', x: 3, y: 3, z: 0, facingDeg: 0 as const, acousticZoneId: 'floor:0' };
    await handler(incomingMessageSchema.parse({ ...position, userId: 'speaker-account' }));
    expect(state.peers.get('new-session')?.userId).toBe('speaker-account');
    await handler(incomingMessageSchema.parse({ ...position, x: 4 }));
    expect(state.peers.get('new-session')?.userId).toBe('speaker-account');
    await handler(incomingMessageSchema.parse({ ...position, id: 'placeholder' }));
    expect(state.peers.get('placeholder')?.userId).toBeNull();
    await handler(incomingMessageSchema.parse({ ...position, id: 'placeholder', userId: 'late-account' }));
    expect(state.peers.get('placeholder')?.userId).toBe('late-account');
  });
});

describe('ordinary interaction routing', () => {
  it('opens a server view without a generic chat or locate cue', async () => {
    const { state, updateStatus, pushChatMessage, deps } = setupRemoteMovement();
    const behavior = createInteractionBehavior({state,updateStatus,signalingSend:vi.fn(),audio:{sfxUiBlip:vi.fn(),sfxUiCancel:vi.fn()},confirm:vi.fn(),closeConfirmation:vi.fn(),applyTextInputEdit:vi.fn(),setReplaceTextOnNextType:vi.fn()} as unknown as ItemBehaviorDeps);
    const playLocateToneAt=vi.fn();
    const handler=createOnMessageHandler({...deps,handleItemBehaviorIncomingMessage:message=>behavior.onIncomingMessage?.(message)??false,playLocateToneAt});
    await handler(incomingMessageSchema.parse({type:'item_interaction_result',ok:true,itemId:'any-kind',view:{id:'choices',kind:'list',title:'Choices',rows:[{id:'one',label:'First',tooltip:'Help',action:{id:'select'}}]}}));
    expect(state.mode).toBe('itemInteraction');
    expect(updateStatus).toHaveBeenLastCalledWith('First');
    expect(pushChatMessage).not.toHaveBeenCalled();
    expect(playLocateToneAt).not.toHaveBeenCalled();
  });
});

describe('item property update announcements', () => {
  it('announces the new parked height with an accepted elevator stop list', async () => {
    const { handler, updateStatus, state } = setupRemoteMovement();
    const item: WorldItem = {
      id: 'elevator', type: 'elevator', title: 'Elevator', x: 4, y: 4, z: 0,
      createdBy: 'owner', updatedBy: 'owner', createdAt: 0, updatedAt: 0, version: 1,
      params: { floorZs: [0, 40], currentZ: 0 }, capabilities: [], occupiedOffsets: [{ x: 0, y: 0 }],
    };
    state.items.set(item.id, item);
    state.selectedItemId = item.id;
    state.mode = 'itemProperties';
    state.itemPropertyKeys = ['floorZs'];
    state.itemPropertyIndex = 0;
    await handler({ type: 'item_upsert', item: { ...item, params: { floorZs: [20, 40], currentZ: 20 } } });
    expect(updateStatus).toHaveBeenLastCalledWith('20,40. Car parked at height 20.');
  });

  it('replaces the authored world after a restore and drops stale selection', async () => {
    const { handler, state } = setupRemoteMovement();
    state.mode = 'itemProperties';
    state.selectedItemId = 'gone';
    state.itemPropertyKeys = ['title'];
    state.elevatorItemId = 'gone';
    state.regions.set('gone', { id: 'gone', name: 'Removed', floorZ: 0, startX: 0, startY: 0, endX: 0, endY: 0 });
    await handler(incomingMessageSchema.parse({ type: 'world_restored', items: [], structures: [], ambiances: [], regions: [{ id: 'new', name: 'Studio', floorZ: 0, startX: 1, startY: 1, endX: 2, endY: 2 }] }));
    expect([...state.regions.keys()]).toEqual(['new']);
    expect(state.selectedItemId).toBeNull();
    expect(state.itemPropertyKeys).toEqual([]);
    expect(state.elevatorItemId).toBeNull();
    expect(state.mode).toBe('normal');
    expect(state.peers.has('peer-1')).toBe(true);
  });

  function selectedItem(): WorldItem {
    return {
      id: 'radio', type: 'radio_station', title: 'Studio radio',
      x: 0, y: 0, z: 0, createdBy: 'self', updatedBy: 'self',
      createdAt: 1, updatedAt: 1, version: 1,
      capabilities: [], carrierId: null, occupiedOffsets: [{ x: 0, y: 0 }],
      params: { volume: 50 },
    };
  }

  it('announces only the changed selected value and ignores unrelated property updates', async () => {
    const { handler, updateStatus, state } = setupRemoteMovement();
    const item = selectedItem();
    state.items.set(item.id, item);
    state.selectedItemId = item.id;
    state.mode = 'itemProperties';
    state.itemPropertyKeys = ['volume'];
    state.itemPropertyIndex = 0;

    await handler({ type: 'item_upsert', item: { ...item, title: 'Renamed radio', version: 2 } });
    expect(updateStatus).not.toHaveBeenCalled();
    await handler({ type: 'item_upsert', item: { ...item, version: 3, params: { volume: 55 } } });
    expect(updateStatus.mock.calls).toEqual([['55']]);
  });

  it('honors local arrow feedback suppression when the server confirms a changed value', async () => {
    const { handler, updateStatus, state, shouldAnnounceItemPropertyEcho } = setupRemoteMovement();
    const item = selectedItem();
    state.items.set(item.id, item);
    state.selectedItemId = item.id;
    state.mode = 'itemProperties';
    state.itemPropertyKeys = ['volume'];
    state.itemPropertyIndex = 0;
    shouldAnnounceItemPropertyEcho.mockReturnValue(false);

    await handler({ type: 'item_upsert', item: { ...item, version: 2, params: { volume: 55 } } });
    expect(updateStatus).not.toHaveBeenCalled();
    expect(state.items.get(item.id)?.params.volume).toBe(55);
  });
});

describe('item duplication results', () => {
  it('announces success once through the usual message flow and stays in normal mode', async () => {
    const { handler, pushChatMessage, audioUiConfirm, audioUiCancel, state } = setupRemoteMovement();
    const message = 'You duplicated Piano (piano) here.';

    await handler({ type: 'item_action_result', action: 'duplicate', ok: true, itemId: 'copy', message });

    expect(pushChatMessage).toHaveBeenCalledOnce();
    expect(pushChatMessage).toHaveBeenCalledWith(message);
    expect(audioUiConfirm).toHaveBeenCalledOnce();
    expect(audioUiCancel).not.toHaveBeenCalled();
    expect(state.mode).toBe('normal');
    expect(state.selectedItemId).toBeNull();
  });

  it('announces duplication failure through the usual error flow', async () => {
    const { handler, pushChatMessage, audioUiConfirm, audioUiCancel, state } = setupRemoteMovement();
    const message = 'You already own the maximum of 500 items.';

    await handler({ type: 'item_action_result', action: 'duplicate', ok: false, message });

    expect(pushChatMessage).toHaveBeenCalledOnce();
    expect(pushChatMessage).toHaveBeenCalledWith(message);
    expect(audioUiCancel).toHaveBeenCalledOnce();
    expect(audioUiConfirm).not.toHaveBeenCalled();
    expect(state.mode).toBe('normal');
  });
});

describe('local facing announcements', () => {
  it('notifies presentation of local authoritative movement while leaving peer movement separate', async () => {
    const { handler, handleLocalPosition } = setupRemoteMovement();
    const position = { type: 'update_position' as const, id: 'peer-1', x: 4, y: 4, z: 0, facingDeg: 0 as const, acousticZoneId: 'floor:0' };
    await handler(position);
    expect(handleLocalPosition).not.toHaveBeenCalled();
    await handler({ ...position, id: 'self' });
    expect(handleLocalPosition).toHaveBeenCalledOnce();
    expect(handleLocalPosition).toHaveBeenCalledWith({ ...position, id: 'self' });
  });

  it('updates listener position for every confirmed local xyz movement', async () => {
    const { handler, peerManager } = setupRemoteMovement();
    await handler({
      type: 'update_position', id: 'self', x: 9, y: 13, z: 25,
      facingDeg: 0, acousticZoneId: 'cabin:1',
    });
    expect(peerManager.setListenerPosition).toHaveBeenCalledWith(9, 13, 25);
  });

  it('announces the grid label for a confirmed local facing change', async () => {
    const { handler, state, updateStatus } = setupRemoteMovement();
    state.facingLabels = { 90: 'sunrise' };

    await handler({
      type: 'update_position',
      id: 'self',
      x: 4,
      y: 4,
      z: 0,
      facingDeg: 90,
      acousticZoneId: 'elevator:car-1',
    });

    expect(updateStatus).toHaveBeenCalledWith('sunrise');
  });

  it('does not announce unchanged local facing or remote facing updates', async () => {
    const { handler, updateStatus } = setupRemoteMovement();

    await handler({
      type: 'update_position',
      id: 'self',
      x: 4,
      y: 4,
      z: 0,
      facingDeg: 0,
      acousticZoneId: 'elevator:car-1',
    });
    await handler({
      type: 'update_position',
      id: 'peer-1',
      x: 4,
      y: 4,
      z: 0,
      facingDeg: 90,
      acousticZoneId: 'floor:0',
      movement: 'walk',
    });

    expect(updateStatus).not.toHaveBeenCalled();
  });
});

describe('remote movement audio', () => {
  it('displays the exact canonical nickname supplied by the grid', async () => {
    const { handler, state, updateStatus, audioUiConfirm } = setupRemoteMovement();
    await handler({ type: 'update_nickname', id: 'peer-1', nickname: '<É> 👩‍💻' });
    expect(state.peers.get('peer-1')?.nickname).toBe('<É> 👩‍💻');
    await handler({ type: 'nickname_result', accepted: true, requestedNickname: ' <É> ', effectiveNickname: '<É>' });
    expect(state.player.nickname).toBe('<É>');
    expect(updateStatus).toHaveBeenCalledExactlyOnceWith('<É>');
    expect(audioUiConfirm).toHaveBeenCalledOnce();
  });

  it('routes footsteps with the authoritative peer acoustic zone', async () => {
    const { handler, playWorldSound } = setupRemoteMovement();

    await handler({
      type: 'update_position',
      id: 'peer-1',
      x: 5,
      y: 4,
      z: 0,
      facingDeg: 90,
      acousticZoneId: 'floor:0',
      movement: 'walk',
    });

    expect(playWorldSound).not.toHaveBeenCalled();
    await handler(incomingMessageSchema.parse({type:'world_sound',sound:'/sounds/steps/custom/one.ogg',actorId:'peer-1',gain:0.7,x:5,y:4,z:0,acousticZoneId:'floor:0'}));
    expect(playWorldSound).toHaveBeenCalledWith('/sounds/steps/custom/one.ogg',expect.objectContaining({acousticZoneId:'floor:0'}));
  });

  it('does not play a footstep for a facing-only presence update', async () => {
    const { handler, playWorldSound } = setupRemoteMovement();

    await handler({
      type: 'update_position',
      id: 'peer-1',
      x: 4,
      y: 4,
      z: 0,
      facingDeg: 135,
      acousticZoneId: 'floor:0',
    });

    expect(playWorldSound).not.toHaveBeenCalled();
  });
});

describe('item target message routing', () => {
  it('keeps a broad widget use sound at the nearest edge and preserves its configured range', async () => {
    const state = createInitialState();
    state.player.x = 9;
    state.player.y = 5;
    state.player.z = 2;
    const widget: WorldItem = {
      id: 'wide-widget', type: 'widget', title: 'Widget', x: 2, y: 3, z: 0, endX: 7, endY: 6, endZ: 4,
      createdBy: 'owner', updatedBy: 'owner', createdAt: 0, updatedAt: 0, version: 1,
      params: { emitRange: 6 }, capabilities: [], occupiedOffsets: [{ x: 0, y: 0 }],
    };
    state.items.set(widget.id, widget);
    const playWorldSound = vi.fn();
    const handler = createOnMessageHandler({
      state, playWorldSound, resolveIncomingSoundUrl: (url: string) => url,
    } as unknown as Parameters<typeof createOnMessageHandler>[0]);
    const packet = { type: 'item_use_sound' as const, itemId: widget.id, sound: '/sounds/widget.ogg', x: 2, y: 3, z: 0, acousticZoneId: 'floor:0', range: 6 };
    await handler(packet);
    expect(playWorldSound).toHaveBeenLastCalledWith(packet.sound, expect.objectContaining({ x: 7, y: 5, z: 2, range: 6 }));
    state.player.x = 4;
    await handler(packet);
    expect(playWorldSound).toHaveBeenLastCalledWith(packet.sound, expect.objectContaining({ x: 4, y: 5, z: 2, range: 6 }));
  });

  it('preserves elevator landing and cabin cue positions instead of moving them to the listener floor', async () => {
    const state = createInitialState();
    state.player.z = 40;
    state.player.acousticZoneId = 'floor:40';
    const elevator: WorldItem = {
      id: 'car', type: 'elevator', title: 'Elevator', x: 4, y: 4, z: 0,
      createdBy: 'owner', updatedBy: 'owner', createdAt: 0, updatedAt: 0, version: 1,
      params: { floorZs: [0, 20, 40], currentZ: 0 }, capabilities: [], occupiedOffsets: [{ x: 0, y: 0 }],
    };
    state.items.set(elevator.id, elevator);
    const playWorldSound = vi.fn();
    const handler = createOnMessageHandler({
      state, playWorldSound, resolveIncomingSoundUrl: (url: string) => url,
    } as unknown as Parameters<typeof createOnMessageHandler>[0]);
    for (const acousticZoneId of ['floor:0', 'elevator:car']) {
      const packet = {
        type: 'item_use_sound' as const, itemId: 'car', sound: '/sounds/elevator_up.ogg',
        x: 4, y: 4, z: 0, acousticZoneId, range: 15,
      };
      await handler(packet);
      expect(playWorldSound).toHaveBeenLastCalledWith(packet.sound, packet);
    }
  });

  it('routes hand target responses separately from ownership transfer targets', async () => {
    const handleItemTransferTargets = vi.fn();
    const handleItemHandTargets = vi.fn();
    const provided = {
      state: createInitialState(),
      handleItemTransferTargets,
      handleItemHandTargets,
    };
    const deps = new Proxy(provided, {
      get(target, property, receiver) {
        return Reflect.has(target, property) ? Reflect.get(target, property, receiver) : vi.fn();
      },
    }) as unknown as Parameters<typeof createOnMessageHandler>[0];
    const handler = createOnMessageHandler(deps);

    await handler({
      type: 'item_hand_targets',
      itemId: 'held-item',
      targets: [{ userId: 'nearby-user', username: 'Nearby user', online: true }],
    });

    expect(handleItemHandTargets).toHaveBeenCalledOnce();
    expect(handleItemTransferTargets).not.toHaveBeenCalled();
  });
});

it('validates and forwards each fresh LiveKit token to the voice connection', async () => {
  const connectToLiveKit = vi.fn();
  const handler = createOnMessageHandler({
    connectToLiveKit,
  } as unknown as Parameters<typeof createOnMessageHandler>[0]);

  for (const token of ['initial-token', 'fresh-token']) {
    await handler(incomingMessageSchema.parse({ type: 'livekit_token', url: 'wss://voice.test', token }));
  }

  expect(connectToLiveKit.mock.calls).toEqual([
    ['wss://voice.test', 'initial-token'],
    ['wss://voice.test', 'fresh-token'],
  ]);
});

it('reports an unavailable LiveKit service without attempting a room connection', async () => {
  const updateStatus = vi.fn();
  const audioUiCancel = vi.fn();
  const connectToLiveKit = vi.fn();
  const handler = createOnMessageHandler({ updateStatus, audioUiCancel, connectToLiveKit } as unknown as Parameters<typeof createOnMessageHandler>[0]);
  await handler(incomingMessageSchema.parse({
    type: 'livekit_unavailable',
    message: 'Voice is unavailable on this grid.',
  }));
  expect(updateStatus).toHaveBeenCalledWith('Voice is unavailable on this grid.');
  expect(audioUiCancel).toHaveBeenCalledOnce();
  expect(connectToLiveKit).not.toHaveBeenCalled();
});


it('applies a moving cabin height without boarding an outside listener', async () => {
  const { handler, state, deps } = setupRemoteMovement();
  state.elevatorItemId = null;
  state.items.set('car', {
    id: 'car', type: 'elevator', title: 'Car', x: 10, y: 10, z: 0,
    createdBy: 'self', updatedBy: 'self', createdAt: 1, updatedAt: 1, version: 1,
    capabilities: [], occupiedOffsets: [{ x: 0, y: 0 }], params: { currentZ: 0, state: 'moving' },
  });
  await handler(incomingMessageSchema.parse({ type: 'elevator_position', itemId: 'car', z: 38 }));
  expect(state.items.get('car')!.elevatorTravelZ).toBe(38);
  expect(state.items.get('car')!.params.currentZ).toBe(0);
  expect(state.elevatorItemId).toBeNull();
  expect(deps.refreshAudioSubscriptions).toHaveBeenCalledWith(true);
});
