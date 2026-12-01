import { describe, expect, it } from 'vitest';
import type { WallStructure } from './gameState';
import {
  adjacentWallDescriptions,
  wallContainsEdge,
  wallEdgeAnchor,
  wallTransmissionBetween,
  wallAcousticMixBetween,
} from './structureGeometry';

function wall(overrides: Partial<WallStructure> = {}): WallStructure {
  return {
    id: 'wall-1',
    floorZ: 0,
    startX: 2,
    startY: 3,
    orientation: 'horizontal',
    length: 3,
    title: 'Wall',
    movementBlocked: true,
    soundTransmission: 0,
    occlusionLowpassHz: 800,
    height: 40,
    preset: 'brick',
    contactSound: '/sounds/wall.ogg',
    ...overrides,
  };
}

describe('wall structure geometry', () => {
  it.each(['horizontal', 'vertical'] as const)('inherits current wall acoustics at a closed %s door', (orientation) => {
    const run = wall({
      startX: 4, startY: 5, orientation, length: 3,
      doors: [{
        id: 'door', offset: 0, title: 'Door', isOpen: false, isLocked: false,
        hasPin: false, unlockMode: 'none', keypadSides: 'both', pinRequiredFor: 'unlock',
        unlockTimeoutSeconds: 0, revision: 0,
      }],
    });
    const positive = { x: 4, y: 5, z: 0 };
    const negative = orientation === 'horizontal' ? { x: 4, y: 4, z: 0 } : { x: 3, y: 5, z: 0 };
    expect(wallAcousticMixBetween([run], negative, positive)).toEqual({ gain: 0, lowpassHz: 800 });
    expect(wallAcousticMixBetween([run], positive, negative)).toEqual({ gain: 0, lowpassHz: 800 });
    run.soundTransmission = 0.6;
    run.occlusionLowpassHz = 2200;
    expect(wallAcousticMixBetween([run], negative, positive)).toEqual({ gain: 0.6, lowpassHz: 2200 });
    run.doors![0].isOpen = true;
    expect(wallAcousticMixBetween([run], negative, positive)).toEqual({ gain: 1, lowpassHz: 20_000 });
  });
  it('expands a wall run into its covered edges', () => {
    const run = wall();
    expect(wallContainsEdge(run, 'horizontal', 2, 3)).toBe(true);
    expect(wallContainsEdge(run, 'horizontal', 4, 3)).toBe(true);
    expect(wallContainsEdge(run, 'horizontal', 5, 3)).toBe(false);
  });

  it('reports inclusive first and last occupied edge anchors', () => {
    expect(wallEdgeAnchor(wall({ length: 1 }), 'end')).toEqual([2, 3, 0]);
    expect(wallEdgeAnchor(wall({ length: 3 }), 'end')).toEqual([4, 3, 0]);
    expect(wallEdgeAnchor(wall({ orientation: 'vertical', length: 2 }), 'end')).toEqual([2, 4, 0]);
  });

  it('describes walls bordering a cell for accessible inspection', () => {
    const north = wall({ id: 'north', startX: 4, startY: 5, length: 1 });
    const east = wall({ id: 'east', title: 'Curtain', startX: 5, startY: 4, orientation: 'vertical', length: 1 });
    expect(adjacentWallDescriptions([north, east], 4, 4, 0)).toEqual(['Wall north', 'Curtain east']);
  });

  it('multiplies every transmission crossed by an audio ray', () => {
    const first = wall({ id: 'first', startX: 1, startY: 1, orientation: 'vertical', soundTransmission: 0.5 });
    const second = wall({ id: 'second', startX: 3, startY: 1, orientation: 'vertical', soundTransmission: 0.25 });
    expect(wallTransmissionBetween([first, second], { x: 0, y: 1, z: 0 }, { x: 4, y: 1, z: 0 })).toBe(0.125);
  });

  it('tapers an actual wall endpoint but fully blocks a closed corner', () => {
    const north = wall({ id: 'north', startX: 4, startY: 5, length: 1, soundTransmission: 0 });
    const east = wall({ id: 'east', startX: 5, startY: 4, orientation: 'vertical', length: 1, soundTransmission: 0.5 });
    const listener = { x: 4, y: 4, z: 0 };
    const source = { x: 5, y: 5, z: 0 };
    expect(wallAcousticMixBetween([north], listener, source)).toEqual({ gain: 0.5, lowpassHz: 4000 });
    expect(wallTransmissionBetween([north, east], listener, source)).toBe(0);
  });

  it('applies endpoint muffling and closed-corner blocking in both directions', () => {
    const north = wall({ id: 'north', startX: 4, startY: 5, length: 1 });
    const east = wall({ id: 'east', startX: 5, startY: 4, orientation: 'vertical', length: 1 });
    const listener = { x: 4, y: 4, z: 0 };
    const source = { x: 5, y: 5, z: 0 };
    expect(wallAcousticMixBetween([north], source, listener))
      .toEqual(wallAcousticMixBetween([north], listener, source));
    expect(wallAcousticMixBetween([north, east], source, listener))
      .toEqual({ gain: 0, lowpassHz: 800 });
  });

  it('keeps transmission reciprocal for all corner edge combinations and both diagonals', () => {
    const edges = [
      wall({ id: 'west', startX: 4, startY: 5, length: 1, soundTransmission: 0.2 }),
      wall({ id: 'east', startX: 5, startY: 5, length: 1, soundTransmission: 0.4 }),
      wall({ id: 'south', startX: 5, startY: 4, orientation: 'vertical', length: 1, soundTransmission: 0.6 }),
      wall({ id: 'north', startX: 5, startY: 5, orientation: 'vertical', length: 1, soundTransmission: 0.8 }),
    ];
    for (let mask = 0; mask < 16; mask += 1) {
      const walls = edges.filter((_, index) => mask & (1 << index));
      for (const [a, b] of [
        [{ x: 4, y: 4, z: 0 }, { x: 5, y: 5, z: 0 }],
        [{ x: 4, y: 5, z: 0 }, { x: 5, y: 4, z: 0 }],
      ]) {
        expect(wallAcousticMixBetween(walls, a, b)).toEqual(wallAcousticMixBetween(walls, b, a));
      }
    }
  });

  it('does not count a continuous wall twice at a corner', () => {
    const run = wall({ startX: 4, startY: 5, length: 2, soundTransmission: 0.5 });
    const a = { x: 4, y: 4, z: 0 };
    const b = { x: 5, y: 5, z: 0 };
    expect(wallAcousticMixBetween([run], a, b)).toEqual({ gain: 0.5, lowpassHz: 800 });
    expect(wallAcousticMixBetween([run], b, a)).toEqual({ gain: 0.5, lowpassHz: 800 });
  });

  it('fully occludes an exact corner where the wall continues', () => {
    const run = wall({ startX: 4, startY: 5, length: 2, soundTransmission: 0 });
    expect(wallTransmissionBetween([run], { x: 4, y: 4, z: 0 }, { x: 5, y: 5, z: 0 })).toBe(0);
  });

  it('multiplies gain and uses the lowest crossed low-pass cutoff', () => {
    const glass = wall({ id: 'glass', startX: 1, startY: 1, orientation: 'vertical', soundTransmission: 0.65, occlusionLowpassHz: 7000 });
    const curtain = wall({ id: 'curtain', startX: 3, startY: 1, orientation: 'vertical', soundTransmission: 0.5, occlusionLowpassHz: 2200 });
    expect(wallAcousticMixBetween([glass, curtain], { x: 0, y: 1, z: 0 }, { x: 4, y: 1, z: 0 }))
      .toEqual({ gain: 0.325, lowpassHz: 2200 });
  });
});
