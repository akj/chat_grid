import catalog from './mainCommands.json';
import type { CommandDescriptor } from './commandTypes';
import type { MainModeCommand } from './mainCommandRouter';

export type MainModeCommandAvailabilityContext = {
  voiceSendAllowed: boolean;
  mainHelpAvailable: boolean;
  hasAdminActions: boolean;
  hasWorldBuilder: boolean;
  itemTypeCount: number;
  visibleItemCount: number;
  userCount: number;
  chatMessageCount: number;
  hasCarriedItem: boolean;
  squareItemCount: number;
  usableItemCount: number;
  nearbyDoorCount?: number;
  nearbyKeypad?: boolean;
  manageableItemCount: number;
  hasEditableItemTarget: boolean;
  hasInspectableItemTarget: boolean;
};

type MainModeCommandDescriptor = CommandDescriptor<MainModeCommand> & {
  isAvailable: (context: MainModeCommandAvailabilityContext) => boolean;
};

const MAIN_MODE_COMMANDS: MainModeCommandDescriptor[] = catalog.map((entry) => ({
  ...entry,
  id: entry.id as MainModeCommand,
  isAvailable: (context) => entry.whenAny.length === 0 || entry.whenAny.some(
    (key) => Boolean(context[key as keyof MainModeCommandAvailabilityContext]),
  ),
}));

export function getAvailableMainModeCommands(
  context: MainModeCommandAvailabilityContext,
): MainModeCommandDescriptor[] {
  return MAIN_MODE_COMMANDS.filter((command) => command.isAvailable(context));
}
