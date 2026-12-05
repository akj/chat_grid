import { describe, expect, it, vi } from 'vitest';
import fixture from '../state/fixtures/worldReadouts.json';
import { createWorldReadouts } from './worldReadouts';

describe('canonical opening-time readouts', () => {
  it('presents the server item snapshot across elevations without filtering its targets', () => {
    const send = vi.fn();
    const show = vi.fn();
    const readouts = createWorldReadouts({ send, context: () => 'grid' });
    readouts.request('items', show);
    const reply = { type: 'world_readout_result' as const, requestId: send.mock.lastCall![0].requestId,
      kind: 'items' as const, entries: fixture.crossElevationItems, text: '', hasStructures: false };
    readouts.handle(reply);
    expect(show).toHaveBeenCalledWith(reply);
    expect(readouts.get('items', 'upper-box')?.z).toBe(40);
    expect(readouts.get('items', 'upper-box')?.description).toBe(fixture.crossElevationItems[0].description);
  });

  it('keeps server order and descriptions while ignoring stale navigation replies', () => {
    let context = 'grid';
    const send = vi.fn();
    const show = vi.fn();
    const readouts = createWorldReadouts({ send, context: () => context });
    readouts.request('items', show);
    const requestId = send.mock.lastCall![0].requestId;
    const reply = { type: 'world_readout_result' as const, requestId, kind: 'items' as const,
      entries: fixture.items, text: '', hasStructures: false };
    context = 'settings';
    readouts.handle(reply);
    expect(show).not.toHaveBeenCalled();
    expect(readouts.get('items', 'box')).toBeUndefined();
    readouts.request('items', show);
    readouts.handle({ ...reply, requestId: send.mock.lastCall![0].requestId });
    expect(show).toHaveBeenCalledOnce();
    expect(readouts.get('items', 'box')?.description).toBe(fixture.items[0].description);
    readouts.reset();
    readouts.handle(reply);
    expect(show).toHaveBeenCalledOnce();
  });
});
