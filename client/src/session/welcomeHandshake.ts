import type { IncomingMessage } from '../network/protocol';

/** Acknowledge version preflight before accepting the admission snapshot. */
export function acceptWelcome(
  message: Extract<IncomingMessage, { type: 'welcome' }>,
  refreshForVersion: (version?: string) => boolean,
  acknowledge: () => void,
): boolean {
  if (refreshForVersion(message.serverInfo?.serverVersion)) return false;
  if (!message.preflight) return true;
  acknowledge();
  return false;
}
