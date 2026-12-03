import { describe, expect, it, vi } from 'vitest';
import { CanvasRenderer } from './canvasRenderer';

describe('canvas item selection', () => {
  it('maps a pointer to the drawn cell for the grid to resolve its items', () => {
    const canvas = { width: 410, height: 410, getContext: vi.fn(() => ({})),
      getBoundingClientRect: () => ({ left: 50, top: 20, width: 820, height: 820 }) } as unknown as HTMLCanvasElement;
    const renderer = new CanvasRenderer(canvas);
    expect(renderer.cellAtPointer(100, 800)).toEqual([2, 1]);
    expect(renderer.cellAtPointer(49, 800)).toBeNull();
  });
});
