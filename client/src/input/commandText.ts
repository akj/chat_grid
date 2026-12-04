import type { IncomingMessage, OutgoingMessage, TextCommand } from '../network/protocol';

type Result = Extract<IncomingMessage, { type: 'command_text_result' }>;
type Request = Extract<OutgoingMessage, { type: 'command_text_request' }>;
export type CommandPrompt = NonNullable<Result['prompt']>;

/** A late response must never open an editor after the user has moved on. */
export function createCommandText(
  send: (packet: Request) => boolean,
  present: (id: TextCommand, prompt: CommandPrompt, targetId?: string) => void,
  denied: (message: string) => void,
) {
  let sequence = 0;
  let pending: Request | null = null;
  return {
    cancel() { pending = null; },
    open(commandId: TextCommand, targetId?: string) {
      pending = { type: 'command_text_request', commandId, requestId: `text-${++sequence}`, ...(targetId ? { targetId } : {}) };
      if (!send(pending)) {
        pending = null;
        denied('Connect to the grid first.');
      }
    },
    result(message: Result) {
      if (!pending || pending.requestId !== message.requestId || pending.commandId !== message.commandId) return;
      const { targetId } = pending;
      pending = null;
      if (message.ok && message.prompt) present(message.commandId, message.prompt, targetId);
      else denied(message.message ?? 'This command is unavailable on this grid.');
    },
  };
}
