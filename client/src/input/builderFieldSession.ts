import type { BuilderAuthoring, IncomingMessage } from '../network/protocol';
import type { BuilderField } from '../state/builderCatalog';
import { adjustPropertyValue, formatPropertyValue } from './propertyControls';

type Result = Extract<IncomingMessage, { type: 'builder_authoring_result' }>;
export type ProjectedBuilderField = BuilderField & {
  value?: string | number | boolean;
  displayValue?: string;
};
type Value = string | number | boolean;
type Change = { field: string; value?: Value; code?: string; pin?: string; announce: boolean };
let sequence = 0;

/** Keep semantic field edits ordered against the grid's latest accepted revision. */
export function createBuilderFieldSession(deps: {
  send: (packet: BuilderAuthoring) => void;
  status: (message: string) => void;
  cue: (ok: boolean) => void;
}) {
  let target: { kind: BuilderAuthoring['kind']; id: string; parentId?: string } | null = null;
  let projection: Result | null = null;
  let pending: { id: string; change?: Change; ready?: () => void } | null = null;
  let queued: Change[] = [];

  function field(id: string): ProjectedBuilderField | undefined {
    return projection?.fields?.find((row) => row.id === id);
  }
  function display(row: ProjectedBuilderField): string {
    return row.displayValue ?? formatPropertyValue(row.value ?? '', row);
  }
  function next() {
    if (pending || !target || !projection?.revision) return;
    const change = queued.shift();
    if (!change) return;
    const row = field(change.field);
    if (!row) {
      queued = [];
      deps.status('This property is not currently editable.');
      deps.cue(false);
      return;
    }
    let value = change.value;
    if (change.code) {
      const adjustment = adjustPropertyValue(change.code, row.value, row);
      if (!adjustment || adjustment.value === row.value) {
        deps.status(display(row));
        deps.cue(false);
        next();
        return;
      }
      value = adjustment.value;
    }
    const id = `builder-field-${++sequence}`;
    pending = { id, change };
    deps.send({
      type: 'builder_authoring', requestId: id, kind: target.kind, action: 'set',
      targetId: target.id, parentId: target.parentId, expectedRevision: projection.revision,
      field: change.field, value, pin: change.pin,
    });
  }
  function reset() {
    target = null; projection = null; pending = null; queued = [];
  }
  return {
    field,
    fields: (): ProjectedBuilderField[] => projection?.fields ?? [],
    entity: () => projection?.entity ?? null,
    display,
    reset,
    refresh() {
      if (!target || pending) return;
      const requestId = `builder-field-${++sequence}`;
      pending = { id: requestId };
      deps.send({ type: 'builder_authoring', requestId, kind: target.kind, targetId: target.id, parentId: target.parentId, action: 'inspect' });
    },
    open(kind: BuilderAuthoring['kind'], id: string, parentId: string | undefined, ready: () => void) {
      reset();
      target = { kind, id, parentId };
      const requestId = `builder-field-${++sequence}`;
      pending = { id: requestId, ready };
      deps.send({ type: 'builder_authoring', requestId, kind, targetId: id, parentId, action: 'inspect' });
    },
    set(key: string, value: Value | undefined, pin?: string, announce = true) {
      queued.push({ field: key, value, pin, announce }); next();
    },
    adjust(key: string, code: string): boolean {
      const row = field(key);
      if (!row || !['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(code)
        || !['number', 'list', 'boolean'].includes(row.valueType ?? '')) return false;
      queued.push({ field: key, code, announce: true }); next(); return true;
    },
    result(reply: Result): boolean {
      if (!pending || reply.requestId !== pending.id) return false;
      const operation = pending;
      pending = null;
      projection = reply;
      if (!reply.ok) {
        queued = [];
        deps.status(reply.message); deps.cue(false); return true;
      }
      if (operation.ready) operation.ready();
      else if (operation.change) {
        const row = field(operation.change.field);
        if (operation.change.announce) {
          if (row) deps.status(display(row));
          deps.cue(true);
        }
      }
      next();
      return true;
    },
  };
}
