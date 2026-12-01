import { describe, expect, it, vi } from 'vitest';
import { getItemActions } from './itemActions';

describe('item context actions', () => {
  it('uses server order, labels and help without reconstructing permissions', () => {
    const run = vi.fn();
    const actions = getItemActions([
      { id: 'duplicate', label: 'Copy here', tooltip: 'Server copy help.' },
      { id: 'edit', label: 'Edit item', tooltip: 'Server editor help.' },
    ], run);
    expect(actions.map(({ id, label, tooltip }) => ({ id, label, tooltip }))).toEqual([
      { id: 'duplicate', label: 'Copy here', tooltip: 'Server copy help.' },
      { id: 'edit', label: 'Edit item', tooltip: 'Server editor help.' },
    ]);
    actions[1].run();
    expect(run).toHaveBeenCalledWith('edit');
    expect(getItemActions([], run)).toEqual([]);
  });
});
