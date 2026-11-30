import { describe, expect, it } from 'vitest';
import { travelatorSchema } from './protocol';

const travelator = { id: 'belt', name: 'Belt', startX: 0, startY: 0, endX: 5, endY: 0, floorZ: 0 };

describe('travelator speed protocol', () => {
  it('supplies the original speed for older saved belts', () => {
    expect(travelatorSchema.parse(travelator).secondsPerSquare).toBe(0.1);
  });

  it.each([0.05, 0.1, 0.29, 1])('accepts a hundredth within the speed range: %s', (secondsPerSquare) => {
    expect(travelatorSchema.parse({ ...travelator, secondsPerSquare }).secondsPerSquare).toBe(secondsPerSquare);
  });

  it.each([0.04, 1.01, 0.055, NaN, Infinity])('rejects an invalid speed: %s', (secondsPerSquare) => {
    expect(travelatorSchema.safeParse({ ...travelator, secondsPerSquare }).success).toBe(false);
  });
});
