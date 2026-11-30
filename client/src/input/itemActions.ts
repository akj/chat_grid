import type { CommandDescriptor } from './commandTypes';
import type { WorldItem } from '../state/gameState';

type Dependencies = {
  getItem: (id: string) => WorldItem | undefined;
  isAccessible: (item: WorldItem) => boolean;
  canEdit: (item: WorldItem) => boolean;
  canPickup: (item: WorldItem) => boolean;
  canDelete: (item: WorldItem) => boolean;
  edit: (item: WorldItem) => void;
  pickupDrop: (item: WorldItem) => void;
  delete: (item: WorldItem) => void;
  announce: (message: string) => void;
};

/** Capture one selected item and recheck its permissions and any proximity requirement on use. */
export function getItemActions(itemId: string, deps: Dependencies): Array<CommandDescriptor & { run: () => void }> {
  const item = deps.getItem(itemId);
  if (!item) return [];
  const action = (
    id: string,
    label: string,
    tooltip: string,
    allowed: (item: WorldItem) => boolean,
    run: (item: WorldItem) => void,
    requiresProximity = false,
  ) => ({
    id, label, tooltip, shortcut: '', section: 'Item actions',
    run: () => {
      const current = deps.getItem(itemId);
      if (!current) { deps.announce('Item no longer exists.'); return; }
      if (!allowed(current)) { deps.announce('This item action is no longer available.'); return; }
      if (requiresProximity && !deps.isAccessible(current)) { deps.announce('Move onto the item before using this action.'); return; }
      run(current);
    },
  });
  const commands = [];
  const canPickup = (current: WorldItem) => current.capabilities.includes('carryable') && deps.canPickup(current);
  if (deps.canEdit(item)) commands.push(action('editItem', 'Edit item', "Open this item's editable properties.", deps.canEdit, deps.edit));
  if (canPickup(item)) commands.push(action('pickupDropItem', item.carrierId ? 'Drop item' : 'Pick up item', 'Pick up or drop this item on your square.', canPickup, deps.pickupDrop, true));
  if (deps.canDelete(item)) commands.push(action('deleteItem', 'Delete item', 'Delete this item after confirmation.', deps.canDelete, deps.delete, true));
  return commands;
}
