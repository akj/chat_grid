import { describe, expect, it } from 'vitest';
import { movementInterval, resolveMovementIntent } from './movement';
import movementCases from './movement.fixture.json';

describe('walking intents', () => {
  it('uses the server cadence for walking and each climb direction', () => {
    const policy = { walkMs: 100, climbUpMs: 700, climbDownMs: 1000 };
    expect(movementInterval({ type: 'move', dx: 1, dy: 0, relativeToFacing: false }, policy, 200)).toBe(100);
    expect(movementInterval({ type: 'climb', direction: 'up' }, policy, 200)).toBe(700);
    expect(movementInterval({ type: 'climb', direction: 'down' }, policy, 200)).toBe(1000);
    expect(movementInterval({ type: 'climb', direction: 'up' }, null, 200)).toBe(200);
  });
  it('leaves heading-relative rotation to the server', () => {
    expect(resolveMovementIntent({ ArrowUp: true, ArrowRight: true }, true)).toEqual({
      type: 'move', dx: 1, dy: 1, relativeToFacing: true,
    });
    expect(resolveMovementIntent({ ArrowUp: true }, false)).toEqual({
      type: 'move', dx: 0, dy: 1, relativeToFacing: false,
    });
  });

  it('maps arrows and WASD identically without doubling or losing another held key', () => {
    const aliases = ['KeyW', 'KeyS', 'KeyA', 'KeyD'];
    const arrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    for (let mask = 0; mask < 16; mask++) {
      const keys = Object.fromEntries(aliases.map((key, index) => [key, Boolean(mask & (1 << index))]));
      const arrowKeys = Object.fromEntries(arrows.map((key, index) => [key, Boolean(mask & (1 << index))]));
      expect(resolveMovementIntent(keys, true)).toEqual(resolveMovementIntent(arrowKeys, true));
    }
    expect(resolveMovementIntent({ ArrowUp: true, KeyW: true, KeyD: true }, false)).toMatchObject({ dx: 1, dy: 1 });
    expect(resolveMovementIntent({ ArrowUp: false, KeyW: true }, false)).toMatchObject({ dx: 0, dy: 1 });
  });

  it('matches the shared movement contract fixture', () => {
    for (const { keys, dx, dy } of movementCases) {
      const held = Object.fromEntries(keys.map((key) => [key, true]));
      expect(resolveMovementIntent(held, false)).toEqual(
        dx === 0 && dy === 0 ? null : { type: 'move', dx, dy, relativeToFacing: false },
      );
    }
  });

  it('asks the grid to climb with Page Up and descend with Page Down, ahead of any held arrow', () => {
    expect(resolveMovementIntent({ PageUp: true }, true)).toEqual({ type: 'climb', direction: 'up' });
    expect(resolveMovementIntent({ PageDown: true, ArrowLeft: true }, false)).toEqual({ type: 'climb', direction: 'down' });
    expect(resolveMovementIntent({ PageUp: true, PageDown: true, ArrowUp: true }, false)).toEqual({
      type: 'move', dx: 0, dy: 1, relativeToFacing: false,
    });
    expect(resolveMovementIntent({ PageUp: false }, false)).toBeNull();
  });
});
