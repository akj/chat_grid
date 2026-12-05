import { describe, expect, it } from 'vitest';
import type { WorldItem } from '../state/gameState';
import {
  AcousticZoneRuntime,
  elevatorAcousticZoneId,
  floorAcousticZoneId,
  worldItemAcousticZoneId,
} from './acousticZones';

function elevator(state: string, currentZ = 0): WorldItem {
  return {
    id: 'car-1',
    type: 'elevator',
    title: 'Elevator',
    x: 10,
    y: 10,
    z: 0,
    createdBy: 'user-1',
    updatedBy: 'user-1',
    createdAt: 1,
    updatedAt: 1,
    version: 1,
    capabilities: [],
    params: { state, currentZ },
    occupiedOffsets: [{ x: 0, y: 0 }],
  };
}

describe('AcousticZoneRuntime', () => {
  it('connects outdoor elevations for voice, emitters and one-shots while attenuating a moving cabin', () => {
    const runtime = new AcousticZoneRuntime();
    runtime.setCabinBarrier({ soundTransmission: 0.25, occlusionLowpassHz: 800 });
    const items = new Map([['car-1', elevator('moving', 0)]]);
    runtime.sync(items.values(), 0);

    const ground = floorAcousticZoneId(0);
    const above = floorAcousticZoneId(1);
    expect(runtime.mix(ground, above, items, 1000).gain).toBe(1);
    expect(runtime.canTransmit(above, ground, items)).toBe(true);
    expect(runtime.canTransmit(ground, above, items)).toBe(true);
    expect(runtime.mix(above, elevatorAcousticZoneId('car-1'), items).gain).toBe(0.25);
    expect(runtime.mix(elevatorAcousticZoneId('car-1'), elevatorAcousticZoneId('car-1'), items, 1000).gain).toBe(1);
  });

  it('ramps transmission in while opening and out while closing', () => {
    const runtime = new AcousticZoneRuntime();
    runtime.setCabinBarrier({ soundTransmission: 0.25, occlusionLowpassHz: 800 });
    const opening = elevator('opening');
    opening.elevatorAcousticPhase = { id: 1, state: 'opening', elapsedMs: 0, durationMs: 2600 };
    const items = new Map([['car-1', opening]]);
    runtime.sync(items.values(), 0);

    const cabin = elevatorAcousticZoneId('car-1');
    const floor = floorAcousticZoneId(0);
    expect(runtime.mix(cabin, floor, items, 0).gain).toBe(0.25);
    expect(runtime.mix(cabin, floor, items, 1300).gain).toBe(0.625);

    opening.params.state = 'closing';
    opening.elevatorAcousticPhase = { id: 2, state: 'closing', elapsedMs: 0, durationMs: 3700 };
    runtime.sync(items.values(), 3000);
    expect(runtime.mix(cabin, floor, items, 3000).gain).toBe(1);
    expect(runtime.mix(cabin, floor, items, 7000).gain).toBe(0.25);
  });

  it('joins and reconnects partway through the server phase without restarting its fade', () => {
    const item = elevator('arriving');
    item.elevatorAcousticPhase = { id: 10, state: 'arriving', elapsedMs: 1500, durationMs: 3000 };
    const first = new AcousticZoneRuntime();
    first.sync([item], 100);
    expect(first.doorTransmission(item, 100)).toBe(0.5);
    first.sync([item], 600);
    expect(first.doorTransmission(item, 600)).toBeCloseTo(2 / 3);
    item.elevatorAcousticPhase = { id: 10, state: 'arriving', elapsedMs: 2250, durationMs: 3000 };
    const reconnected = new AcousticZoneRuntime();
    reconnected.sync([item], 0);
    expect(reconnected.doorTransmission(item, 0)).toBe(0.75);
    expect(reconnected.doorTransmission(item, 750)).toBe(1);
  });

  it('keeps a closed landed cabin subscribed and while moving', () => {
    const runtime = new AcousticZoneRuntime();
    runtime.setCabinBarrier({ soundTransmission: 0.25, occlusionLowpassHz: 800 });
    const item = elevator('idle', 40);
    const items = new Map([['car-1', item]]);
    const cabin = elevatorAcousticZoneId('car-1');

    expect(runtime.canTransmit(cabin, floorAcousticZoneId(40), items)).toBe(true);
    item.params.state = 'moving';
    expect(runtime.canTransmit(cabin, floorAcousticZoneId(40), items)).toBe(true);
  });

  it('admits one-shots during door transitions and while landed closed', () => {
    const runtime = new AcousticZoneRuntime();
    runtime.setCabinBarrier({ soundTransmission: 0.25, occlusionLowpassHz: 800 });
    const item = elevator('idle');
    const items = new Map([['car-1', item]]);
    const cabin = elevatorAcousticZoneId('car-1');
    const floor = floorAcousticZoneId(0);

    expect(runtime.canTransmit(cabin, floor, items)).toBe(true);
    item.params.state = 'opening';
    expect(runtime.canTransmit(cabin, floor, items)).toBe(true);
    item.params.state = 'moving';
    expect(runtime.canTransmit(cabin, floor, items)).toBe(true);
  });

  it('applies one wall-style barrier per closed cabin in either direction', () => {
    const runtime = new AcousticZoneRuntime();
    runtime.setCabinBarrier({ soundTransmission: 0.25, occlusionLowpassHz: 800 });
    const items = new Map([['car-1', elevator('moving')], ['car-2', { ...elevator('moving'), id: 'car-2' }]]);
    const a = elevatorAcousticZoneId('car-1'), b = elevatorAcousticZoneId('car-2');
    expect(runtime.mix(a, 'floor:20', items)).toEqual({ gain: 0.25, lowpassHz: 800 });
    expect(runtime.mix('floor:20', a, items)).toEqual(runtime.mix(a, 'floor:20', items));
    expect(runtime.mix(a, b, items)).toEqual({ gain: 0.0625, lowpassHz: 800 });
    expect(runtime.mix(a, a, items)).toEqual({ gain: 1, lowpassHz: 20_000 });
    expect(runtime.canTransmit(a, 'elevator:missing', items)).toBe(false);
  });

  it('places a multi-floor item on the listener-connected landing', () => {
    const car = elevator('door_open', 40);
    car.params.floorZs = [0, 40];
    const state = { player: { id: 'local', z: 40, acousticZoneId: 'floor:40' }, peers: new Map() };
    expect(worldItemAcousticZoneId(car, state)).toBe('floor:40');
    const carried = { ...car, carrierId: 'rider' };
    state.peers.set('rider', { acousticZoneId: 'elevator:other' });
    expect(worldItemAcousticZoneId(carried, state)).toBe('elevator:other');
  });
});
