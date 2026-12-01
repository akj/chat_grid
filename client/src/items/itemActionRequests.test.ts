import { describe, expect, it, vi } from 'vitest';
import { createItemActionRequests } from './itemActionRequests';

describe('item action requests', () => {
  it('keeps canonical nearby order and the server default for cabin Enter', () => {
    const send = vi.fn();
    const requests = createItemActionRequests({ send, context: () => 'grid' });
    requests.request(undefined, true, vi.fn());
    requests.handle({
      type: 'item_actions_result', requestId: send.mock.lastCall![0].requestId,
      items: { floor: [], held: [], car: [{ id: 'use', label: 'Use', tooltip: 'Use' }] },
      itemOrder: ['held', 'car'], defaultUseItemId: 'car',
    });
    expect(requests.order()).toEqual(['held', 'car']);
    expect(requests.defaultUse()).toBe('car');
    requests.reset();
    expect(requests.defaultUse()).toBeNull();
  });

  it('discards old, navigated-away and disconnected responses', () => {
    let mode = 'listItems';
    const send = vi.fn();
    const apply = vi.fn();
    const requests = createItemActionRequests({ send, context: () => mode });
    const response = (requestId: string) => ({
      type: 'item_actions_result' as const, requestId,
      items: { one: [{ id: 'edit', label: 'Edit', tooltip: 'Grid help' }] },
    });
    requests.request('one', false, apply);
    requests.request('one', false, apply);
    requests.handle(response('item-actions-1'));
    expect(apply).not.toHaveBeenCalled();
    mode = 'normal';
    requests.handle(response('item-actions-2'));
    expect(apply).not.toHaveBeenCalled();
    requests.request('one', false, apply);
    requests.reset();
    requests.handle(response('item-actions-3'));
    expect(apply).not.toHaveBeenCalled();
    requests.request('one', false, apply);
    requests.handle(response('item-actions-4'));
    expect(requests.get('one')[0].tooltip).toBe('Grid help');
    expect(apply).toHaveBeenCalledOnce();
    requests.request('one', false, apply);
    requests.handle({ type: 'item_actions_result', requestId: 'item-actions-5', items: {} });
    expect(requests.get('one')).toEqual([]);
  });
});
