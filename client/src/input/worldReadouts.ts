import type { IncomingMessage, OutgoingMessage } from '../network/protocol';

type Result = Extract<IncomingMessage, { type: 'world_readout_result' }>;
export type ReadoutEntry = Result['entries'][number];
export type ReadoutKind = Result['kind'];

/** Correlate opening-time snapshots with the current grid and navigation context. */
export function createWorldReadouts(deps: {
  send: (packet: OutgoingMessage) => void;
  context: () => string;
}) {
  let sequence = 0;
  let pending: { id: string; context: string; apply: (result: Result) => void } | null = null;
  const snapshots = new Map<ReadoutKind, ReadoutEntry[]>();
  return {
    get: (kind: ReadoutKind, id: string) => snapshots.get(kind)?.find(entry => entry.id === id),
    reset() { pending = null; snapshots.clear(); },
    request(kind: ReadoutKind, apply: (result: Result) => void) {
      const requestId = `world-readout-${++sequence}`;
      pending = { id: requestId, context: deps.context(), apply };
      deps.send({ type: 'world_readout', requestId, kind });
    },
    handle(result: Result) {
      if (!pending || result.requestId !== pending.id) return;
      const request = pending;
      pending = null;
      if (request.context !== deps.context()) return;
      snapshots.set(result.kind, result.entries);
      request.apply(result);
    },
  };
}
