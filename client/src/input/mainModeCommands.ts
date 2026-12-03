import supported from './mainCommands.json';
import type { CommandDescriptor } from './commandTypes';
import type { MainModeCommand } from './mainCommandRouter';

import type { CommandAccess, IncomingMessage, OutgoingMessage } from '../network/protocol';

export type MainPaletteCommand = MainModeCommand | 'chooseElevatorFloor';
export const SUPPORTED_MAIN_COMMANDS = supported as MainPaletteCommand[];
type Result = Extract<IncomingMessage, { type: 'command_menu_result' }>;
type Packet = Extract<OutgoingMessage, { type: 'command_menu' }>;

export function gridCommandDenial(access: CommandAccess | undefined, id: MainPaletteCommand): string | undefined {
  const grant = access?.[id];
  return grant === true ? undefined : grant ?? 'This command is unavailable on this grid.';
}

/** Shortcuts, touch controls and palette selections use the same live session grant. */
export function runGridCommand(
  access: CommandAccess | undefined, id: MainPaletteCommand,
  run: () => void, denied: (reason: string) => void,
): void {
  const reason = gridCommandDenial(access, id);
  if (reason === undefined) run();
  else denied(reason);
}

/** Render server order, labels and help while excluding unsupported semantic actions. */
export function projectMainModeCommands(rows: Result['actions']): CommandDescriptor<MainPaletteCommand>[] {
  return rows.filter(row => SUPPORTED_MAIN_COMMANDS.includes(row.id as MainPaletteCommand))
    .map(row => ({ ...row, id: row.id as MainPaletteCommand, tooltip: row.tooltip ?? '' }));
}

type AcceptMenu = (rows: CommandDescriptor<MainPaletteCommand>[]) => void;

/** Correlate a fresh world projection with the menu that requested it. */
export function createMainCommandMenu(send: (packet: Packet) => boolean) {
  let sequence = 0;
  let pending: { id: string; accept: AcceptMenu } | null = null;
  return {
    get pending() { return pending !== null; },
    cancel() { pending = null; },
    open(localFacts: { mainHelpAvailable: boolean; chatMessageCount: boolean }, accept: AcceptMenu): boolean {
      pending = { id: `command-menu-${++sequence}`, accept };
      if (send({ type: 'command_menu', requestId: pending.id, supportedIds: SUPPORTED_MAIN_COMMANDS, localFacts })) return true;
      pending = null;
      return false;
    },
    result(message: Result): void {
      if (!pending || message.requestId !== pending.id) return;
      const { accept } = pending;
      pending = null;
      accept(projectMainModeCommands(message.actions));
    },
  };
}
