import { describe, expect, it } from 'vitest';
import { legacyPlatforms, platformAt } from './platformGeometry';

describe('flat platform geometry', () => {
  const [ground, upper] = legacyPlatforms(41);
  const bridge = { ...ground, id: 'bridge', startX: -4, endX: -1, startY: 1, endY: 1 };
  const island = { ...bridge, id: 'island', startX: -7, endX: -6 };
  const platforms = new Map([ground, upper, bridge, island].map((p) => [p.id, p]));

  it('locates inclusive platform edges across negative coordinates and elevations', () => {
    expect(platformAt(platforms, -4, 1, 0)).toBe(bridge);
    expect(platformAt(platforms, -1, 1, 0)).toBe(bridge);
    expect(platformAt(platforms, -5, 1, 0)).toBeUndefined();
    expect(platformAt(platforms, -6, 1, 0)).toBe(island);
    expect(platformAt(platforms, -1, 1, 40)).toBeUndefined();
    expect(platformAt(platforms, 0, 1, 40)).toBe(upper);
  });
});
