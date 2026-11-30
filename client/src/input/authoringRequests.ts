/** Correlate builder writes and optionally serialize arrow adjustments across replies. */
export function createAuthoringRequests<Property extends string>(prefix: string, options: { concurrent?: boolean } = {}) {
  type Operation = {
    kind: 'add' | 'update' | 'delete'; requestId: string; session: number; sequence: number;
    objectId?: string; property?: Property; value?: string | number | boolean;
  };
  let sequence = 0;
  let session = 0;
  const pending = new Map<string, Operation>();
  let steps: Array<{ property: Property; code: string }> = [];
  return {
    get pending() { return pending.values().next().value ?? null; },
    get operations() { return [...pending.values()]; },
    get session() { return session; },
    reset() { session += 1; pending.clear(); steps = []; },
    begin(kind: Operation['kind'], objectId: string | null, property?: Property, value?: string | number | boolean): string {
      const requestId = `${prefix}-${++sequence}`;
      if (!options.concurrent) pending.clear();
      pending.set(requestId, { kind, requestId, sequence, session, objectId: objectId ?? undefined, property, value });
      return requestId;
    },
    takeResult(requestId?: string): Operation | null {
      const operation = requestId ? pending.get(requestId) : undefined;
      if (!operation) return null;
      pending.delete(operation.requestId);
      if (options.concurrent) {
        for (const candidate of pending.values()) {
          if (candidate.objectId === operation.objectId && candidate.sequence < operation.sequence) pending.delete(candidate.requestId);
        }
      }
      return operation;
    },
    queueStep(property: Property, code: string) { steps.push({ property, code }); },
    nextStep() { return steps.shift(); },
    get hasSteps() { return steps.length > 0; },
    clearSteps() { steps = []; },
    discardProperty(property?: Property) { steps = steps.filter((step) => step.property !== property); },
  };
}
