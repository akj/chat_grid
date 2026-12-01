import supported from './mainCommands.json';
import type { CommandDescriptor } from './commandTypes';
import type { MainModeCommand } from './mainCommandRouter';

import type { IncomingMessage, OutgoingMessage } from '../network/protocol';

export type MainPaletteCommand = MainModeCommand | 'chooseElevatorFloor';
export const SUPPORTED_MAIN_COMMANDS = supported as MainPaletteCommand[];
type Result = Extract<IncomingMessage, { type: 'command_menu_result' }>;
type Packet = Extract<OutgoingMessage, { type: 'command_menu' }>;

/** Render server order, labels and help while excluding unsupported semantic actions. */
export function projectMainModeCommands(rows: Result['actions']): CommandDescriptor<MainPaletteCommand>[] {
  return rows.filter(row => SUPPORTED_MAIN_COMMANDS.includes(row.id as MainPaletteCommand))
    .map(row => ({ ...row, id: row.id as MainPaletteCommand, tooltip: row.tooltip ?? '' }));
}

/** Correlate a fresh world projection with the menu that requested it. */
export function createMainCommandMenu(deps: {
  send: (packet: Packet) => boolean;
  accept: (rows: CommandDescriptor<MainPaletteCommand>[]) => void;
  isCurrent: () => boolean;
}) {
  let sequence = 0;
  let pending: string | null = null;
  return {
    get pending() { return pending !== null; },
    cancel() { pending = null; },
    open(localFacts: { mainHelpAvailable: boolean; chatMessageCount: boolean }): boolean {
      pending = `command-menu-${++sequence}`;
      if (deps.send({ type: 'command_menu', requestId: pending, supportedIds: SUPPORTED_MAIN_COMMANDS, localFacts })) return true;
      pending = null;
      return false;
    },
    result(message: Result): void {
      if (message.requestId !== pending) return;
      pending = null;
      if (deps.isCurrent()) deps.accept(projectMainModeCommands(message.actions));
    },
  };
}
