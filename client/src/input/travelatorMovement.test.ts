import { describe, expect, it, vi } from 'vitest';
import { TravelatorPresentation } from './travelatorMovement';

function setup() {
  const position = { x: 0, y: 0, z: 0, ridingTravelatorId: null as string | null };
  const stopLoop = vi.fn();
  const loop = vi.fn(async () => stopLoop);
  const runtime = new TravelatorPresentation({ position: () => position, startLoop: loop });
  return { runtime, position, loop, stopLoop };
}

describe('travelator presentation', () => {
  it('keeps playback silent until the grid confirms boarding', () => {
    const test = setup();
    test.position.x = 1;
    test.runtime.observe(true);
    test.runtime.observe(true);
    test.position.x = 2;
    test.runtime.observe(true);
    expect(test.position.x).toBe(2);
    expect(test.runtime.riding).toBe(false);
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
    test.position.ridingTravelatorId = null;
    test.runtime.observe(true);
    await Promise.resolve();
    expect(test.stopLoop).toHaveBeenCalledOnce();
    expect(test.runtime.riding).toBe(false);
    test.runtime.cleanup();
  });
});
