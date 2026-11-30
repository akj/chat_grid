import { describe, expect, it, vi } from 'vitest';
import { TravelatorMovement } from './travelatorMovement';

function setup(secondsPerSquare?: number) {
  const position = { x: 0, y: 0, z: 0 };
  const path = { id: 'belt', startX: 1, startY: 0, endX: 4, endY: 0, floorZ: 0, secondsPerSquare };
  const paths = new Map([[path.id, path]]);
  const stopLoop = vi.fn();
  const move = vi.fn((dx: number, dy: number) => { position.x += dx; position.y += dy; });
  const entrance = vi.fn();
  const start = vi.fn();
  const loop = vi.fn(async () => stopLoop);
  const runtime = new TravelatorMovement({
    paths: () => paths.values(), position: () => position,
    move, playEntrance: entrance, playStart: start, startLoop: loop,
  });
  return { runtime, position, paths, move, entrance, start, loop, stopLoop };
}

describe('travelator movement', () => {
  it.each([0.05, 0.29, 1])('waits the configured %s seconds before each step', (speed) => {
    const test = setup(speed);
    const interval = Math.round(speed * 1000);
    test.position.x = 2;
    test.runtime.tick(0, true);
    for (const step of [1, 2]) {
      test.runtime.tick(step * interval - 1, true);
      expect(test.move).toHaveBeenCalledTimes(step - 1);
      test.runtime.tick(step * interval, true);
      expect(test.move).toHaveBeenCalledTimes(step);
    }
  });

  it('applies live speed changes without replaying the boarding cue or catching up missed steps', () => {
    const test = setup(0.1);
    const belt = test.paths.get('belt')!;
    test.position.x = 2;
    test.runtime.tick(0, true);
    test.paths.set(belt.id, { ...belt, secondsPerSquare: 1 });
    test.runtime.tick(900, true);
    expect(test.move).not.toHaveBeenCalled();
    test.paths.set(belt.id, { ...belt, secondsPerSquare: 0.05 });
    test.runtime.tick(920, true);
    test.runtime.tick(921, true);
    expect(test.move).toHaveBeenCalledTimes(1);
    expect(test.start).toHaveBeenCalledTimes(1);
  });
  it('waits at the entrance, then carries a boarded player without held input', () => {
    const test = setup();
    test.position.x = 1;
    test.runtime.tick(0, true);
    test.runtime.tick(500, true);
    expect(test.entrance).toHaveBeenCalledTimes(1);
    expect(test.move).not.toHaveBeenCalled();
    test.position.x = 2;
    test.runtime.tick(500, true);
    expect(test.start).toHaveBeenCalledTimes(1);
    expect(test.loop).toHaveBeenCalledTimes(1);
    test.runtime.tick(599, true);
    expect(test.move).not.toHaveBeenCalled();
    test.runtime.tick(600, true);
    expect(test.move).toHaveBeenCalledWith(1, 0, 'belt');
    test.runtime.tick(700, true);
    test.runtime.tick(800, true);
    expect(test.position.x).toBe(5);
    expect(test.runtime.riding).toBe(false);
  });

  it('boards in the middle after a teleport and stops after stepping sideways', async () => {
    const test = setup();
    test.position.x = 3;
    test.runtime.tick(0, true);
    await Promise.resolve();
    test.position.x = 2;
    test.runtime.tick(50, true);
    expect(test.start).toHaveBeenCalledTimes(1);
    expect(test.loop).toHaveBeenCalledTimes(1);
    test.position.y = 1;
    test.runtime.tick(100, true);
    expect(test.move).not.toHaveBeenCalled();
    expect(test.stopLoop).toHaveBeenCalledTimes(1);
  });

  it('keeps pushing on schedule when movement is blocked without replaying start cues', () => {
    const test = setup();
    test.move.mockImplementation(() => {});
    test.position.x = 4;
    test.runtime.tick(0, true);
    test.runtime.tick(100, true);
    test.runtime.tick(150, true);
    test.runtime.tick(200, true);
    expect(test.move).toHaveBeenCalledTimes(2);
    expect(test.start).toHaveBeenCalledTimes(1);
    expect(test.runtime.riding).toBe(true);
  });

  it('cancels pending loop playback when the belt is deleted', async () => {
    const test = setup();
    test.position.x = 3;
    test.runtime.tick(0, true);
    test.paths.clear();
    test.runtime.tick(50, true);
    await Promise.resolve();
    expect(test.stopLoop).toHaveBeenCalledTimes(1);
    expect(test.runtime.riding).toBe(false);
  });

  it('continues transport with the world sound layer muted', () => {
    const test = setup();
    test.position.x = 3;
    test.runtime.tick(0, false);
    test.runtime.tick(100, false);
    expect(test.position.x).toBe(4);
    expect(test.start).not.toHaveBeenCalled();
    expect(test.loop).not.toHaveBeenCalled();
  });

  it('waits for a fresh boarding step after teleporting back to the entrance', () => {
    const test = setup();
    test.position.x = 3;
    test.runtime.tick(0, true);
    test.runtime.prepareTeleport({ x: 1, y: 0, z: 0 });
    test.position.x = 1;
    test.runtime.tick(500, true);
    expect(test.entrance).toHaveBeenCalledOnce();
    expect(test.runtime.riding).toBe(false);
    expect(test.move).not.toHaveBeenCalled();
  });

  it('stops a teleport away immediately and preserves a teleport along the same belt', async () => {
    const test = setup();
    test.position.x = 3;
    test.runtime.tick(0, true);
    await Promise.resolve();
    test.runtime.prepareTeleport({ x: 2, y: 0, z: 0 });
    expect(test.stopLoop).not.toHaveBeenCalled();
    expect(test.runtime.riding).toBe(true);
    test.runtime.prepareTeleport({ x: 2, y: 1, z: 0 });
    expect(test.stopLoop).toHaveBeenCalledTimes(1);
    expect(test.runtime.riding).toBe(false);
  });
});
