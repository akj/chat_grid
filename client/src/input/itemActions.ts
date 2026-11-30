import type { CommandDescriptor } from './commandTypes';
import type { ItemAction } from '../items/itemActionRequests';

/** Present the grid's applicable action rows through the global command menu. */
export function getItemActions(actions: ItemAction[], run: (id: string) => void): Array<CommandDescriptor & { run: () => void }> {
  return actions.map((action) => ({
    ...action, shortcut: '', section: 'Item actions', run: () => run(action.id),
  }));
}
