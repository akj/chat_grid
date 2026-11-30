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

/** Capture one selected item while validating access again when an action runs. */
export function getItemActions(itemId: string, deps: Dependencies): Array<CommandDescriptor & { run: () => void }> {
  const item = deps.getItem(itemId);
  if (!item) return [];
  const action = (id: string, label: string, tooltip: string, run: (item: WorldItem) => void) => ({
    id, label, tooltip, shortcut: '', section: 'Item actions',
    run: () => {
      const current = deps.getItem(itemId);
      if (!current) { deps.announce('Item no longer exists.'); return; }
      if (!deps.isAccessible(current)) { deps.announce('Move onto the item before using this action.'); return; }
      run(current);
    },
  });
  const commands = [];
  if (deps.canEdit(item)) commands.push(action('editItem', 'Edit item', "Open this item's editable properties.", deps.edit));
  if (item.capabilities.includes('carryable') && deps.canPickup(item)) commands.push(action('pickupDropItem', item.carrierId ? 'Drop item' : 'Pick up item', 'Pick up or drop this item on your square.', deps.pickupDrop));
  if (deps.canDelete(item)) commands.push(action('deleteItem', 'Delete item', 'Delete this item after confirmation.', deps.delete));
  return commands;
}
