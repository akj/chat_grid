import { describe, expect, it, vi } from 'vitest';
import { CanvasRenderer } from './canvasRenderer';
import { createInitialState, type WorldItem } from '../state/gameState';

describe('canvas item selection', () => {
  it('selects the full item footprint at the displayed scale and current elevation', () => {
    const state = createInitialState();
    const item = { id: 'broad', type: 'widget', x: 1, y: 1, z: 0, endX: 3, endY: 2, endZ: 0,
      params: { endX: 3, endY: 2, endZ: 0 }, carrierId: null, occupiedOffsets: [{ x: 0, y: 0 }] } as unknown as WorldItem;
    state.items.set(item.id, item);
    const canvas = { width: 410, height: 410, getContext: vi.fn(() => ({})),
      getBoundingClientRect: () => ({ left: 50, top: 20, width: 820, height: 820 }) } as unknown as HTMLCanvasElement;
    const renderer = new CanvasRenderer(canvas);
    expect(renderer.itemsAtPointer(state, 100, 800).map((entry) => entry.id)).toEqual(['broad']);
    state.player.z = 40;
    expect(renderer.itemsAtPointer(state, 100, 800)).toEqual([]);
  });
});
