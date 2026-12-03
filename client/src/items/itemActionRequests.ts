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
  let order: string[] = [];
  let defaultUse: string | null = null;
  let pending: { id: string; context: string; apply: (actions: Actions) => void } | null = null;
  return {
    get: (itemId: string) => actions[itemId] ?? [],
    order: () => order,
    defaultUse: () => defaultUse,
    reset() { pending = null; actions = {}; order = []; defaultUse = null; },
    request(itemId: string | undefined, nearby: boolean, apply: (actions: Actions) => void, position?: [number, number, number]) {
      const id = `item-actions-${++sequence}`;
      pending = { id, context: deps.context(), apply };
      deps.send({ type: 'item_actions', requestId: id, itemId, nearby, position });
    },
    handle(message: Extract<IncomingMessage, { type: 'item_actions_result' }>) {
      if (!pending || pending.id !== message.requestId) return;
      const current = pending;
      pending = null;
      if (current.context !== deps.context()) return;
      actions = message.items;
      order = message.itemOrder ?? Object.keys(message.items);
      defaultUse = message.defaultUseItemId ?? null;
      current.apply(message.items);
    },
  };
}
