import { describe, expect, it, vi } from 'vitest';
import { getItemActions } from './itemActions';
import type { WorldItem } from '../state/gameState';
const item = { id: 'one', capabilities: ['carryable'], carrierId: null } as WorldItem;
function setup() {
  const deps = {
    getItem: vi.fn(() => item as WorldItem | undefined),
    isAccessible: vi.fn(() => true),
    canEdit: vi.fn(() => true),
    canPickup: vi.fn(() => true),
    getManagementOptions: vi.fn(() => []),
    runManagementAction: vi.fn(),
    edit: vi.fn(),
    pickupDrop: vi.fn(),
    announce: vi.fn(),
  };
  return { deps, commands: getItemActions('one', deps) };
}
describe('item context actions', () => {
  it('shows remote edit and omits remote pickup when building the menu', () => {
    const { deps } = setup();
    deps.isAccessible.mockReturnValue(false);
    const commands = getItemActions('one', deps);
    expect(commands.map((entry) => entry.label)).toEqual(['Edit item']);
    deps.isAccessible.mockClear();
    commands[0].run();
    expect(deps.edit).toHaveBeenCalledWith(item);
    expect(deps.isAccessible).not.toHaveBeenCalled();
  });
  it('checks current existence and proximity before acting', () => {
    const { deps, commands } = setup();
    deps.isAccessible.mockReturnValue(false);
    commands[1].run();
    expect(deps.pickupDrop).not.toHaveBeenCalled();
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
  it('hides actions when edit and pickup permissions are missing', () => {
    const { deps } = setup();
    deps.canEdit.mockReturnValue(false);
    deps.canPickup.mockReturnValue(false);
    expect(getItemActions('one', deps)).toEqual([]);
  });
  it('checks carryability and preserves the selected pickup or drop intent', () => {
    const { deps, commands } = setup();
    const held = { ...item, carrierId: 'self' };
    deps.getItem.mockReturnValue(held);
    commands[1].run();
    expect(deps.pickupDrop).not.toHaveBeenCalled();
    const drop = getItemActions('one', deps)[1];
    expect(drop.label).toBe('Drop item');
    drop.run();
    expect(deps.pickupDrop).toHaveBeenCalledWith(held);
    deps.getItem.mockReturnValue({ ...item, capabilities: [] });
    expect(getItemActions('one', deps).map((entry) => entry.label)).toEqual(['Edit item']);
  });
});
