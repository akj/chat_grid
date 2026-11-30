import { describe, expect, it, vi } from 'vitest';
import { getItemActions } from './itemActions';
import type { WorldItem } from '../state/gameState';
const item = { id: 'one', capabilities: ['carryable'], carrierId: null } as WorldItem;
function setup() {
  const deps = { getItem: vi.fn(() => item as WorldItem | undefined), isAccessible: vi.fn(() => true), canEdit: vi.fn(() => true), canDelete: () => true, canPickup: () => true, edit: vi.fn(), pickupDrop: vi.fn(), delete: vi.fn(), announce: vi.fn() };
  return { deps, commands: getItemActions('one', deps) };
}
describe('item context actions', () => {
  it('opens the editor for the selected item without checking proximity', () => {
    const { deps, commands } = setup();
    deps.isAccessible.mockReturnValue(false);
    expect(commands.map((entry) => entry.label)).toEqual(['Edit item', 'Pick up item', 'Delete item']);
    commands[0].run();
    expect(deps.edit).toHaveBeenCalledWith(item);
    expect(deps.isAccessible).not.toHaveBeenCalled();
  });
  it('checks current existence and proximity before acting', () => {
    const { deps, commands } = setup();
    deps.isAccessible.mockReturnValue(false);
    commands[1].run();
    commands[2].run();
    expect(deps.pickupDrop).not.toHaveBeenCalled();
    expect(deps.delete).not.toHaveBeenCalled();
    expect(deps.announce).toHaveBeenLastCalledWith('Move onto the item before using this action.');
    deps.getItem.mockReturnValue(undefined);
    commands[0].run();
    expect(deps.edit).not.toHaveBeenCalled();
    expect(deps.announce).toHaveBeenLastCalledWith('Item no longer exists.');
  });
  it('rechecks edit availability against the live item when the action runs', () => {
    const { deps, commands } = setup();
    const carried = { ...item, carrierId: 'other' };
    deps.getItem.mockReturnValue(carried);
    deps.canEdit.mockReturnValue(false);
    commands[0].run();
    expect(deps.canEdit).toHaveBeenLastCalledWith(carried);
    expect(deps.edit).not.toHaveBeenCalled();
    expect(deps.announce).toHaveBeenLastCalledWith('This item action is no longer available.');
  });
  it('honors edit and delete permission when constructing actions', () => {
    const { deps } = setup();
    expect(getItemActions('one', { ...deps, canEdit: () => false, canDelete: () => false }).map((entry) => entry.id)).toEqual(['pickupDropItem']);
  });
});
