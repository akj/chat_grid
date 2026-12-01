import { describe, expect, it } from 'vitest';
import { travelatorSchema } from './protocol';

const travelator = { id: 'belt', name: 'Belt', startX: 0, startY: 0, endX: 5, endY: 0, floorZ: 0 };

describe('travelator speed protocol', () => {
  it('accepts snapshots without a travel interval', () => {
    expect(travelatorSchema.parse(travelator).secondsPerSquare).toBeUndefined();
  });

  it.each([0.025, 0.05, 0.1, 0.29, 1, 1.25])('accepts a positive interval supplied by the grid: %s', (secondsPerSquare) => {
    expect(travelatorSchema.parse({ ...travelator, secondsPerSquare }).secondsPerSquare).toBe(secondsPerSquare);
  });

  it.each([-1, 0, NaN, Infinity])('rejects an invalid speed: %s', (secondsPerSquare) => {
    expect(travelatorSchema.safeParse({ ...travelator, secondsPerSquare }).success).toBe(false);
  });
});
