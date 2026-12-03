import type { BuilderAuthoring, IncomingMessage, RelativePropertyOperation } from '../network/protocol';
import type { BuilderField } from '../state/builderCatalog';
import { formatPropertyValue, propertyOperation } from './propertyControls';

type Result = Extract<IncomingMessage, { type: 'builder_authoring_result' }>;
export type ProjectedBuilderField = BuilderField & {
  value?: string | number | boolean;
  displayValue?: string;
};
type Value = string | number | boolean;
type Change = { field: string; value?: Value; operation?: RelativePropertyOperation; pin?: string; announce: boolean; expectedRevision?: string };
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
    const operation = change.operation;
    const id = `builder-field-${++sequence}`;
    pending = { id, change };
    deps.send({
      type: 'builder_authoring', requestId: id, kind: target.kind, action: 'set',
      targetId: target.id, parentId: target.parentId, expectedRevision: change.expectedRevision ?? projection.revision,
      field: change.field, ...(operation ? { operation } : { value: change.value }), pin: change.pin,
    });
  }
  function reset() {
    target = null; projection = null; pending = null; queued = [];
  }
  return {
    field,
    fields: (): ProjectedBuilderField[] => projection?.fields ?? [],
    entity: () => projection?.entity ?? null,
    revision: () => projection?.revision ?? undefined,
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
    set(key: string, value: Value | undefined, pin?: string, announce = true, expectedRevision = projection?.revision ?? undefined) {
      queued.push({ field: key, value, pin, announce, expectedRevision }); next();
    },
    adjust(key: string, code: string): boolean {
      const row = field(key);
      if (!row) return false;
      const operation = propertyOperation(code, row);
      if (!operation) return false;
      queued.push({ field: key, operation, announce: true }); next(); return true;
    },
    result(reply: Result, onResult?: (reply: Result) => boolean): boolean {
      if (!pending || reply.requestId !== pending.id) return false;
      const completed = pending;
      pending = null;
      projection = reply;
      if (!reply.ok) {
        queued = [];
        deps.status(reply.message); deps.cue(false); return true;
      }
      if (onResult?.(reply)) { queued = []; return true; }
      if (completed.ready) completed.ready();
      else if (completed.change) {
        const projected = field(completed.change.field);
        if (completed.change.announce) {
          if (projected) deps.status(display(projected));
          deps.cue(true);
        }
      }
      next();
      return true;
    },
  };
}
