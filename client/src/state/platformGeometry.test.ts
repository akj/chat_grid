import { describe, expect, it } from 'vitest';
import { canWalkTo, legacyPlatforms, platformAt } from './platformGeometry';

describe('flat platform geometry', () => {
  const [ground, upper] = legacyPlatforms(41);
  const bridge = { ...ground, id: 'bridge', startX: -4, endX: -1, startY: 1, endY: 1 };
  const island = { ...bridge, id: 'island', startX: -7, endX: -6 };
  const platforms = new Map([ground, upper, bridge, island].map((p) => [p.id, p]));

  it('walks through an edge across a negative coordinate and stops at a gap', () => {
    expect(canWalkTo(platforms, 0, 1, 0, -1, 1)).toBe(true);
    expect(canWalkTo(platforms, -4, 1, 0, -5, 1)).toBe(false);
    expect(canWalkTo(platforms, -4, 1, 0, -6, 1)).toBe(false);
    expect(platformAt(platforms, -1, 1, 40)).toBeUndefined();
  });

  it('checks both sides of a diagonal step', () => {
    expect(canWalkTo(platforms, 1, 1, 0, 0, 0)).toBe(true);
    expect(canWalkTo(platforms, 0, 0, 0, -1, 1)).toBe(false);
  });

});
