export const PRIVATE_MESSAGE_MAX_LENGTH = 500;
export const CHAT_COMPOSE_MAX_LENGTH = 600;

type ParsedChat =
  | { kind: 'public'; message: string }
  | { kind: 'private'; nickname: string; message: string }
  | { kind: 'error'; message: string };

/** Parse a private command while leaving authoritative nickname lookup to the server. */
export function parseChatSubmission(raw: string, privateOnly = false): ParsedChat {
  const command = raw.trimStart();
  const prefix = command.startsWith("'") ? 1 : /^\/msg(?:\s|$)/i.exec(command)?.[0].length;
  if (prefix === undefined) {
    if (privateOnly) return parseChatSubmission("'" + raw);
    return raw.length <= PRIVATE_MESSAGE_MAX_LENGTH
      ? { kind: 'public', message: raw }
      : { kind: 'error', message: 'Chat messages can have up to 500 characters.' };
  }
  const remainder = command.slice(prefix).trimStart();
  const quoted = remainder.startsWith('"');
  const match = quoted
    ? /^"((?:[^"\\]|\\["\\])*)"\s+([\s\S]+)$/.exec(remainder)
    : /^(\S+)\s+([\s\S]+)$/.exec(remainder);
  if (!match || !match[2].trim()) {
    return { kind: 'error', message: 'Use /msg name message. Put names with spaces in double quotes.' };
  }
  const nickname = quoted ? match[1].replace(/\\(["\\])/g, '$1') : match[1];
  if ([...nickname].length === 0 || [...nickname].length > 128) {
    return { kind: 'error', message: 'Enter a nickname of up to 128 characters.' };
  }
  if (match[2].length > PRIVATE_MESSAGE_MAX_LENGTH) {
    return { kind: 'error', message: 'Private messages can have up to 500 characters.' };
  }
  return { kind: 'private', nickname, message: match[2] };
}
