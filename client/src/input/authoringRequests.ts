/** Correlate builder writes and serialize arrow adjustments across server replies. */
export function createAuthoringRequests<Property extends string>(prefix: string) {
  type Operation = {
    kind: 'add' | 'update' | 'delete'; requestId: string; session: number;
    objectId?: string; property?: Property; value?: string | number | boolean;
  };
  let sequence = 0;
  let session = 0;
  let pending: Operation | null = null;
  let steps: Array<{ property: Property; code: string }> = [];
  return {
    get pending() { return pending; },
    get session() { return session; },
    reset() { session += 1; pending = null; steps = []; },
    begin(kind: Operation['kind'], objectId: string | null, property?: Property, value?: string | number | boolean): string {
      const requestId = `${prefix}-${++sequence}`;
      pending = { kind, requestId, session, objectId: objectId ?? undefined, property, value };
      return requestId;
    },
    takeResult(requestId?: string): Operation | null {
      if (!pending || pending.requestId !== requestId) return null;
      const operation = pending;
      pending = null;
      return operation;
    },
    queueStep(property: Property, code: string) { steps.push({ property, code }); },
    nextStep() { return steps.shift(); },
    get hasSteps() { return steps.length > 0; },
    clearSteps() { steps = []; },
    discardProperty(property?: Property) { steps = steps.filter((step) => step.property !== property); },
  };
}
