import { describe, expect, it, vi } from 'vitest';
import { getItemActions } from './itemActions';
import type { WorldItem } from '../state/gameState';
const item = { id: 'one', capabilities: ['carryable'], carrierId: null } as WorldItem;
function setup() {
  const deps = { getItem: vi.fn(() => item as WorldItem | undefined), isAccessible: vi.fn(() => true), canEdit: () => true, canDelete: () => true, canPickup: () => true, edit: vi.fn(), pickupDrop: vi.fn(), delete: vi.fn(), announce: vi.fn() };
  return { deps, commands: getItemActions('one', deps) };
}
describe('item context actions', () => {
  it('offers editing, pickup and deletion callbacks for the captured item', () => {
    const { deps, commands } = setup();
    expect(commands.map((entry) => entry.label)).toEqual(['Edit item', 'Pick up item', 'Delete item']);
    commands[0].run();
    expect(deps.edit).toHaveBeenCalledWith(item);
  });
  it('checks current existence and proximity before acting', () => {
    const { deps, commands } = setup();
    deps.isAccessible.mockReturnValue(false);
    commands[1].run();
    expect(deps.pickupDrop).not.toHaveBeenCalled();
    deps.getItem.mockReturnValue(undefined);
    commands[2].run();
    expect(deps.delete).not.toHaveBeenCalled();
    expect(deps.announce).toHaveBeenLastCalledWith('Item no longer exists.');
  });
  it('honors edit and delete permission when constructing actions', () => {
    const { deps } = setup();
    expect(getItemActions('one', { ...deps, canEdit: () => false, canDelete: () => false }).map((entry) => entry.id)).toEqual(['pickupDropItem']);
  });
});
