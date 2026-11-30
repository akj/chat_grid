import { describe, expect, it, vi } from 'vitest';
import { TravelatorPresentation } from './travelatorMovement';

function setup() {
  const position = { x: 0, y: 0, z: 0, ridingTravelatorId: null as string | null };
  const path = { id: 'belt', startX: 1, startY: 0, endX: 4, endY: 0, floorZ: 0 };
  const paths = new Map([[path.id, path]]);
  const stopLoop = vi.fn();
  const entrance = vi.fn();
  const start = vi.fn();
  const loop = vi.fn(async () => stopLoop);
  const runtime = new TravelatorPresentation({ paths: () => paths.values(), position: () => position,
    playEntrance: entrance, playStart: start, startLoop: loop });
  return { runtime, position, paths, entrance, start, loop, stopLoop };
}

describe('travelator presentation', () => {
  it('plays the entrance but never infers boarding or moves a player', () => {
    const test = setup();
    test.position.x = 1;
    test.runtime.observe(true);
    test.runtime.observe(true);
    expect(test.entrance).toHaveBeenCalledOnce();
    test.position.x = 2;
    test.runtime.observe(true);
    expect(test.position.x).toBe(2);
    expect(test.runtime.riding).toBe(false);
    expect(test.start).not.toHaveBeenCalled();
    expect(test.loop).not.toHaveBeenCalled();
  });

  it('starts once on canonical boarding, continues when blocked, and stops on disembark', async () => {
    const test = setup();
    test.position.x = 2;
    test.position.ridingTravelatorId = 'belt';
    test.runtime.observe(true);
    await Promise.resolve();
    test.runtime.observe(true);
    test.position.x = 3;
    test.runtime.observe(true);
    expect(test.runtime.riding).toBe(true);
    expect(test.start).toHaveBeenCalledOnce();
    expect(test.loop).toHaveBeenCalledOnce();
    test.position.ridingTravelatorId = null;
    test.runtime.observe(true);
    expect(test.stopLoop).toHaveBeenCalledOnce();
    expect(test.runtime.riding).toBe(false);
  });

  it('reconciles mute changes without replaying the boarding cue', async () => {
    const test = setup();
    test.position.x = 2;
    test.position.ridingTravelatorId = 'belt';
    test.runtime.observe(false);
    test.runtime.observe(true);
    await Promise.resolve();
    expect(test.start).not.toHaveBeenCalled();
    expect(test.loop).toHaveBeenCalledOnce();
    test.runtime.observe(false);
    expect(test.stopLoop).toHaveBeenCalledOnce();
    expect(test.position.x).toBe(2);
  });

  it('cancels pending playback when a belt or world is replaced', async () => {
    const test = setup();
    test.position.x = 3;
    test.position.ridingTravelatorId = 'belt';
    test.runtime.observe(true);
    test.paths.clear();
    test.runtime.observe(true);
    await Promise.resolve();
    expect(test.stopLoop).toHaveBeenCalledOnce();
    expect(test.runtime.riding).toBe(false);
    test.runtime.cleanup();
  });
});
