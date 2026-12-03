import { describe, expect, it } from 'vitest';
import { resolveMovementIntent } from './movement';
import movementCases from './movement.fixture.json';

describe('walking intents', () => {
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
    expect(resolveMovementIntent({ ArrowUp: true, KeyW: true, KeyD: true }, false).dy).toBe(1);
    expect(resolveMovementIntent({ ArrowUp: false, KeyW: true }, false).dy).toBe(1);
  });

  it('matches the shared movement contract fixture', () => {
    for (const { keys, dx, dy } of movementCases) {
      const held = Object.fromEntries(keys.map((key) => [key, true]));
      expect(resolveMovementIntent(held, false)).toMatchObject({ dx, dy });
    }
  });
});
