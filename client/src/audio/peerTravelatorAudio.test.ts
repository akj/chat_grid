import { describe, expect, it, vi } from 'vitest';
import type { SpatialAudioPosition, SpatialSampleLoop } from './audioEngine';
import { PeerTravelatorAudio } from './peerTravelatorAudio';

const listener: SpatialAudioPosition = { x: 0, y: 0, z: 0, acousticZoneId: 'floor:0' };
const peer = (id: string, x: number) => ({ ...listener, id, x, ridingTravelatorId: x > 1 && x <= 5 ? 'belt' : null });

function setup() {
  const handles: SpatialSampleLoop[] = [];
  const startLoop = vi.fn(async () => {
    const handle = { updateSource: vi.fn(), stop: vi.fn() };
    handles.push(handle);
    return handle;
  });
  const canHear = vi.fn(() => true);
  const runtime = new PeerTravelatorAudio({ startLoop, canHear });
  return { runtime, startLoop, canHear, handles };
}

describe('peer travelator audio', () => {
  it('waits at the entrance, follows the rider, and keeps playing when a wall stops them', async () => {
    const test = setup();
    test.runtime.update([peer('rider', 1)], listener, true);
    expect(test.startLoop).not.toHaveBeenCalled();
    test.runtime.update([peer('rider', 2)], listener, true);
    await Promise.resolve();
    test.runtime.update([peer('rider', 4)], listener, true);
    test.runtime.update([peer('rider', 4)], listener, true);
    expect(test.startLoop).toHaveBeenCalledOnce();
    expect(test.handles[0].updateSource).toHaveBeenLastCalledWith(expect.objectContaining({ x: 4 }));
    expect(test.handles[0].stop).not.toHaveBeenCalled();
    test.runtime.update([peer('rider', 6)], listener, true);
    expect(test.handles[0].stop).toHaveBeenCalledOnce();
  });

  it('resumes a muted or occluded rider without replaying the boarding cue', async () => {
    const test = setup();
    test.runtime.update([peer('rider', 3)], listener, false);
    expect(test.startLoop).not.toHaveBeenCalled();
    test.runtime.update([peer('rider', 3)], listener, true);
    await Promise.resolve();
    test.canHear.mockReturnValue(false);
    test.runtime.update([peer('rider', 3)], listener, true);
    expect(test.handles[0].stop).toHaveBeenCalledOnce();
    test.canHear.mockReturnValue(true);
    test.runtime.update([peer('rider', 3)], listener, true);
    expect(test.startLoop).toHaveBeenCalledTimes(2);
  });

  it('uses three-dimensional hearing range and excludes elevator passengers', () => {
    const test = setup();
    test.runtime.update([peer('rider', 3)], { ...listener, z: 30 }, true);
    test.runtime.update([{ ...peer('passenger', 3), ridingTravelatorId: null, acousticZoneId: 'elevator:car' }], listener, true);
    expect(test.startLoop).not.toHaveBeenCalled();
    test.runtime.update([peer('rider', 3)], { ...listener, x: 30 }, true);
    expect(test.startLoop).not.toHaveBeenCalled();
    test.runtime.update([peer('rider', 3)], listener, true);
    expect(test.startLoop).toHaveBeenCalledOnce();
  });

  it('handles several riders independently and follows canonical disembarkation', async () => {
    const test = setup();
    test.runtime.update([peer('one', 2), peer('two', 4)], listener, true);
    await Promise.resolve();
    test.runtime.update([peer('one', 3)], listener, true);
    expect(test.handles[0].stop).not.toHaveBeenCalled();
    expect(test.handles[1].stop).toHaveBeenCalledOnce();
    test.runtime.update([{...peer('one',3),ridingTravelatorId:null}], listener, true);
    expect(test.handles[0].stop).toHaveBeenCalledOnce();
  });

  it('stops a teleport to the entrance while retaining one between interior belt squares', async () => {
    const test = setup();
    test.runtime.update([peer('rider', 3)], listener, true);
    await Promise.resolve();
    test.runtime.update([peer('rider',4)], listener, true);
    expect(test.handles[0].stop).not.toHaveBeenCalled();
    test.runtime.update([peer('rider',1)], listener, true);
    test.runtime.update([peer('rider', 1)], listener, true);
    expect(test.handles[0].stop).toHaveBeenCalledOnce();
    expect(test.startLoop).toHaveBeenCalledOnce();
  });

  it('follows stationary boarding updates from the grid', () => {
    const test = setup();
    test.runtime.update([peer('rider', 1)], listener, true);
    test.runtime.update([{ ...peer('rider', 1), ridingTravelatorId: 'belt' }], listener, true);
    expect(test.startLoop).toHaveBeenCalledOnce();
  });

  it.each(['leave', 'cleanup'])('cancels a loop that finishes loading after %s', async (action) => {
    let finish: (handle: SpatialSampleLoop) => void = () => {};
    const handle = { updateSource: vi.fn(), stop: vi.fn() };
    const runtime = new PeerTravelatorAudio({
      canHear: () => true,
      startLoop: () => new Promise((resolve) => { finish = resolve; }),
    });
    runtime.update([peer('rider', 3)], listener, true);
    if (action === 'leave') runtime.update([], listener, true);
    else runtime.cleanup();
    finish(handle);
    await Promise.resolve();
    expect(handle.stop).toHaveBeenCalledOnce();
    expect(handle.updateSource).not.toHaveBeenCalled();
  });
});
