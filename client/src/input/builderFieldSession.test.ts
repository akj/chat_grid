import { describe, expect, it, vi } from 'vitest';
import type { BuilderAuthoring, IncomingMessage } from '../network/protocol';
import { createBuilderFieldSession } from './builderFieldSession';

describe('server builder field sessions', () => {
  it('confirms an action even when its row disappears after success', () => {
    const send = vi.fn<(packet: BuilderAuthoring) => void>();
    const status = vi.fn();
    const cue = vi.fn();
    const session = createBuilderFieldSession({ send, status, cue });
    session.open('door', 'door', 'wall', vi.fn());
    session.result({
      type: 'builder_authoring_result', requestId: send.mock.lastCall![0].requestId,
      kind: 'door', action: 'inspect', ok: true, message: '', revision: 'a',
      fields: [{ id: 'clearPin', label: 'Clear PIN', tooltip: '', valueType: 'action' }],
    });
    session.set('clearPin', undefined);
    session.result({
      type: 'builder_authoring_result', requestId: send.mock.lastCall![0].requestId,
      kind: 'door', action: 'set', ok: true, message: '', revision: 'b', fields: [],
    });
    expect(cue).toHaveBeenCalledExactlyOnceWith(true);
    expect(status).not.toHaveBeenCalled();
  });

  it('queues keys against accepted values and revisions and announces each value once', () => {
    const send = vi.fn<(packet: BuilderAuthoring) => void>();
    const status = vi.fn();
    const cue = vi.fn();
    const ready = vi.fn();
    const session = createBuilderFieldSession({ send, status, cue });
    session.open('wall', 'wall', undefined, ready);
    const respond = (value: number, revision: string) => session.result({
      type: 'builder_authoring_result', requestId: send.mock.lastCall![0].requestId,
      kind: 'wall', action: send.mock.lastCall![0].action, ok: true, message: '',
      revision, entity: {}, fields: [{ id: 'slide', label: 'Slide vertically', tooltip: 'Grid help',
        value, range: { min: -2, max: 20, step: 2 }, valueType: 'number' }],
    });
    respond(0, 'a');
    expect(ready).toHaveBeenCalledOnce();
    session.adjust('slide', 'ArrowRight');
    session.adjust('slide', 'ArrowRight');
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.lastCall![0]).toMatchObject({ expectedRevision: 'a', field: 'slide', value: 2 });
    expect(status).not.toHaveBeenCalled();
    respond(2, 'b');
    expect(send.mock.lastCall![0]).toMatchObject({ expectedRevision: 'b', value: 4 });
    respond(4, 'c');
    expect(status.mock.calls).toEqual([['2'], ['4']]);
    expect(cue.mock.calls).toEqual([[true], [true]]);
  });

  it('refreshes server visibility after rejection and drops old navigation replies', () => {
    const send = vi.fn<(packet: BuilderAuthoring) => void>();
    const status = vi.fn();
    const session = createBuilderFieldSession({ send, status, cue: vi.fn() });
    session.open('door', 'door', 'wall', vi.fn());
    const reply: Extract<IncomingMessage, { type: 'builder_authoring_result' }> = {
      type: 'builder_authoring_result', requestId: send.mock.lastCall![0].requestId,
      kind: 'door', action: 'inspect', ok: true, message: '', revision: 'a', entity: {},
      fields: [{ id: 'keypadSides', label: 'Sides', tooltip: '', valueType: 'list',
        value: 'both', options: [{ id: 'both', label: 'Both' }, { id: 'positive', label: 'North' }] }],
    };
    session.result(reply);
    session.adjust('keypadSides', 'ArrowRight');
    session.adjust('keypadSides', 'ArrowRight');
    session.result({ ...reply, requestId: send.mock.lastCall![0].requestId, action: 'set',
      ok: false, message: 'Object changed.', revision: 'b', fields: [] });
    expect(session.fields()).toEqual([]);
    expect(status).toHaveBeenLastCalledWith('Object changed.');
    expect(send).toHaveBeenCalledTimes(2);
    session.open('door', 'other', 'wall', vi.fn());
    session.reset();
    expect(session.result({ ...reply, requestId: send.mock.lastCall![0].requestId })).toBe(false);
  });
});
