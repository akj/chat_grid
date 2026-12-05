import { describe, expect, it, vi } from 'vitest';
import { CanvasRenderer } from './canvasRenderer';
import { createInitialState } from '../state/gameState';

describe('canvas item selection', () => {
  it('maps a pointer to the drawn cell for the grid to resolve its items', () => {
    const canvas = { width: 410, height: 410, getContext: vi.fn(() => ({})),
      getBoundingClientRect: () => ({ left: 50, top: 20, width: 820, height: 820 }) } as unknown as HTMLCanvasElement;
    const renderer = new CanvasRenderer(canvas);
    expect(renderer.cellAtPointer(100, 800)).toEqual([2, 1]);
    expect(renderer.cellAtPointer(49, 800)).toBeNull();
  });
});

describe('incline rendering', () => {
  it.each([
    ['east', 1055, 2000, 1050, 2000, 10, 1],
    ['west', 945, 2000, 941, 2000, 10, 1],
    ['north', 1000, 2055, 1000, 2050, 1, 10],
    ['south', 1000, 1945, 1000, 1941, 1, 10],
  ] as const)('draws the %s incline slice and keeps a distant rider in the viewport', (direction, x, y, startX, startY, width, depth) => {
    const painted: Array<{ color: string; box: number[] }> = [];
    const context = {
      fillStyle: '', clearRect: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(),
      beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), fillText: vi.fn(),
      fillRect: (...box: number[]) => painted.push({ color: context.fillStyle, box }),
    };
    const canvas = { width: 410, height: 410, getContext: () => context,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 410, height: 410 }) } as unknown as HTMLCanvasElement;
    const state = createInitialState();
    state.platforms.clear();
    state.player = { ...state.player, x, y, z: 5 };
    state.inclines.set('ramp', { id: 'ramp', name: 'Long ramp', lowerX: 1000, lowerY: 2000, lowerZ: 0,
      direction, length: 1000, riseTenths: 1, travelTimeMs: 200 });
    const renderer = new CanvasRenderer(canvas);
    renderer.draw(state);
    expect(painted.filter(entry => entry.color === '#a16207')).toEqual([
      { color: '#a16207', box: [startX * 10, 410 - (startY + depth) * 10, width * 10, depth * 10] },
    ]);
    expect(renderer.cellAtPointer((x - startX) * 10 + 5, 405 - (y - startY) * 10)).toEqual([x, y]);
  });
});
