import { describe, expect, it, vi } from 'vitest';
import type { SpatialAudioPosition, SpatialSampleLoop } from './audioEngine';
import { PeerTravelatorAudio } from './peerTravelatorAudio';

const listener: SpatialAudioPosition = { x: 0, y: 0, z: 0, acousticZoneId: 'floor:0' };
const path = { id: 'belt', startX: 1, startY: 0, endX: 5, endY: 0, floorZ: 0 };
const peer = (id: string, x: number) => ({ ...listener, id, x, ridingTravelatorId: x > 1 && x <= 5 ? 'belt' : null });

function setup() {
  const handles: SpatialSampleLoop[] = [];
  const playStart = vi.fn();
  const startLoop = vi.fn(async () => {
    const handle = { updateSource: vi.fn(), stop: vi.fn() };
    handles.push(handle);
    return handle;
  });
  const canHear = vi.fn(() => true);
  const runtime = new PeerTravelatorAudio({ playStart, startLoop, canHear });
  return { runtime, playStart, startLoop, canHear, handles };
}

describe('peer travelator audio', () => {
  it('waits at the entrance, follows the rider, and keeps playing when a wall stops them', async () => {
    const test = setup();
    test.runtime.update([peer('rider', 1)], [path], listener, true);
    expect(test.startLoop).not.toHaveBeenCalled();
    test.runtime.update([peer('rider', 2)], [path], listener, true);
    await Promise.resolve();
    test.runtime.update([peer('rider', 4)], [path], listener, true);
    test.runtime.update([peer('rider', 4)], [path], listener, true);
    expect(test.playStart).toHaveBeenCalledOnce();
    expect(test.startLoop).toHaveBeenCalledOnce();
    expect(test.handles[0].updateSource).toHaveBeenLastCalledWith(expect.objectContaining({ x: 4 }));
    expect(test.handles[0].stop).not.toHaveBeenCalled();
    test.runtime.update([peer('rider', 6)], [path], listener, true);
    expect(test.handles[0].stop).toHaveBeenCalledOnce();
  });

  it('resumes a muted or occluded rider without replaying the boarding cue', async () => {
    const test = setup();
    test.runtime.update([peer('rider', 3)], [path], listener, false);
    expect(test.startLoop).not.toHaveBeenCalled();
    test.runtime.update([peer('rider', 3)], [path], listener, true);
    await Promise.resolve();
    test.canHear.mockReturnValue(false);
    test.runtime.update([peer('rider', 3)], [path], listener, true);
    expect(test.handles[0].stop).toHaveBeenCalledOnce();
    test.canHear.mockReturnValue(true);
    test.runtime.update([peer('rider', 3)], [path], listener, true);
    expect(test.startLoop).toHaveBeenCalledTimes(2);
    expect(test.playStart).not.toHaveBeenCalled();
  });

  it('uses three-dimensional hearing range and excludes elevator passengers', () => {
    const test = setup();
    test.runtime.update([peer('rider', 3)], [path], { ...listener, z: 30 }, true);
    test.runtime.update([{ ...peer('passenger', 3), acousticZoneId: 'elevator:car' }], [path], listener, true);
    expect(test.startLoop).not.toHaveBeenCalled();
    test.runtime.update([peer('rider', 3)], [path], { ...listener, x: 30 }, true);
    expect(test.startLoop).not.toHaveBeenCalled();
    test.runtime.update([peer('rider', 3)], [path], listener, true);
    expect(test.startLoop).toHaveBeenCalledOnce();
  });

  it('handles several riders independently and tears down removed peers and belts', async () => {
    const test = setup();
    test.runtime.update([peer('one', 2), peer('two', 4)], [path], listener, true);
    await Promise.resolve();
    test.runtime.update([peer('one', 3)], [path], listener, true);
    expect(test.handles[0].stop).not.toHaveBeenCalled();
    expect(test.handles[1].stop).toHaveBeenCalledOnce();
    test.runtime.update([peer('one', 3)], [], listener, true);
    expect(test.handles[0].stop).toHaveBeenCalledOnce();
  });

  it('stops a teleport to the entrance while retaining one between interior belt squares', async () => {
    const test = setup();
    test.runtime.update([peer('rider', 3)], [path], listener, true);
    await Promise.resolve();
    test.runtime.prepareTeleport('rider', peer('rider', 4), [path]);
    expect(test.handles[0].stop).not.toHaveBeenCalled();
    test.runtime.prepareTeleport('rider', peer('rider', 1), [path]);
    test.runtime.update([peer('rider', 1)], [path], listener, true);
    expect(test.handles[0].stop).toHaveBeenCalledOnce();
    expect(test.startLoop).toHaveBeenCalledOnce();
  });

  it('reconciles live belt edits beneath a stationary peer', () => {
    const test = setup();
    test.runtime.update([peer('rider', 1)], [path], listener, true);
    test.runtime.update([{ ...peer('rider', 1), ridingTravelatorId: 'belt' }], [{ ...path, startX: 0 }], listener, true);
    expect(test.startLoop).toHaveBeenCalledOnce();
  });

  it.each(['leave', 'cleanup'])('cancels a loop that finishes loading after %s', async (action) => {
    let finish: (handle: SpatialSampleLoop) => void = () => {};
    const handle = { updateSource: vi.fn(), stop: vi.fn() };
    const runtime = new PeerTravelatorAudio({
      playStart: vi.fn(), canHear: () => true,
      startLoop: () => new Promise((resolve) => { finish = resolve; }),
    });
    runtime.update([peer('rider', 3)], [path], listener, true);
    if (action === 'leave') runtime.update([], [path], listener, true);
    else runtime.cleanup();
    finish(handle);
    await Promise.resolve();
    expect(handle.stop).toHaveBeenCalledOnce();
    expect(handle.updateSource).not.toHaveBeenCalled();
  });
});
