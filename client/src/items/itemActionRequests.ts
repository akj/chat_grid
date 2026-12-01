import type { IncomingMessage, OutgoingMessage } from '../network/protocol';

export type ItemAction = { id: string; label: string; tooltip: string };
type Actions = Record<string, ItemAction[]>;

/** Correlate action queries and discard replies after navigation or disconnect. */
export function createItemActionRequests(deps: {
  send: (packet: OutgoingMessage) => void;
  context: () => string;
}) {
  let sequence = 0;
  let actions: Actions = {};
  let pending: { id: string; context: string; apply: (actions: Actions) => void } | null = null;
  return {
    get: (itemId: string) => actions[itemId] ?? [],
    reset() { pending = null; actions = {}; },
    request(itemId: string | undefined, nearby: boolean, apply: (actions: Actions) => void) {
      const id = `item-actions-${++sequence}`;
      pending = { id, context: deps.context(), apply };
      deps.send({ type: 'item_actions', requestId: id, itemId, nearby });
    },
    handle(message: Extract<IncomingMessage, { type: 'item_actions_result' }>) {
      if (!pending || pending.id !== message.requestId) return;
      const current = pending;
      pending = null;
      if (current.context !== deps.context()) return;
      actions = message.items;
      current.apply(message.items);
    },
  };
}
