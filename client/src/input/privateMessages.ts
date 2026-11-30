import type { PeerState } from '../state/gameState';

export const PRIVATE_MESSAGE_MAX_LENGTH = 500;
export const CHAT_COMPOSE_MAX_LENGTH = 600;

type ParsedChat =
  | { kind: 'public'; message: string }
  | { kind: 'private'; targetId: string; message: string }
  | { kind: 'error'; message: string };

/** Resolve a private command once, using a complete online display name. */
export function parseChatSubmission(raw: string, peers: Iterable<PeerState>, privateOnly = false): ParsedChat {
  const command = raw.trimStart();
  const prefix = command.startsWith("'") ? 1 : /^\/msg(?:\s|$)/i.exec(command)?.[0].length;
  if (prefix === undefined) {
    if (privateOnly) return parseChatSubmission("'" + raw, peers);
    return raw.length <= PRIVATE_MESSAGE_MAX_LENGTH
      ? { kind: 'public', message: raw }
      : { kind: 'error', message: 'Chat messages can have up to 500 characters.' };
  }
  const remainder = command.slice(prefix).trimStart();
  const match = /^(?:"((?:[^"\\]|\\["\\])*)"|(\S+))\s+([\s\S]+)$/.exec(remainder);
  if (!match || !match[3].trim()) {
    return { kind: 'error', message: 'Use /msg name message. Put names with spaces in double quotes.' };
  }
  const nickname = (match[1] ?? match[2]).replace(/\\(["\\])/g, '$1');
  const matches = [...peers].filter((peer) => peer.nickname.toLowerCase() === nickname.toLowerCase());
  if (matches.length !== 1) {
    return { kind: 'error', message: matches.length ? 'More than one user has that nickname.' : `${nickname} is not online.` };
  }
  if (match[3].length > PRIVATE_MESSAGE_MAX_LENGTH) {
    return { kind: 'error', message: 'Private messages can have up to 500 characters.' };
  }
  return { kind: 'private', targetId: matches[0].id, message: match[3] };
}
