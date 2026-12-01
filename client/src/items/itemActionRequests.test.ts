import { describe, expect, it, vi } from 'vitest';
import { createItemActionRequests } from './itemActionRequests';

describe('item action requests', () => {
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
