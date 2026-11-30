import { describe, expect, it, vi } from 'vitest';
import { ChatSubmissionController } from './chatSubmission';

describe('server-owned chat submission', () => {
  function setup() {
    let draft: string | null = '/msg Alex hello';
    const deps = { getDraft: () => draft, send: vi.fn(() => true), complete: vi.fn(), error: vi.fn(), confirm: vi.fn() };
    const controller = new ChatSubmissionController(deps);
    return { deps, controller, setDraft: (value: string | null) => { draft = value; } };
  }

  it('sends literal input once and keeps the draft until the matching acknowledgement', () => {
    const { deps, controller } = setup();
    controller.begin('/msg Alex hello', {});
    controller.begin('/msg Alex hello', {});
    expect(deps.send).toHaveBeenCalledOnce();
    expect(deps.send).toHaveBeenCalledWith({ type: 'chat_submit', requestId: 'chat-submit-1', message: '/msg Alex hello' });
    expect(deps.complete).not.toHaveBeenCalled();
    controller.handleResult({ requestId: 'chat-submit-1', ok: true, message: '', private: true, action: false });
    expect(deps.complete).toHaveBeenCalledOnce();
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it('retains failed drafts and ignores results for drafts that were edited or closed', () => {
    const { deps, controller, setDraft } = setup();
    controller.begin('/msg Alex hello', {});
    controller.handleResult({ requestId: 'chat-submit-1', ok: false, message: 'That user is not online.', private: true, action: false });
    expect(deps.error).toHaveBeenCalledWith('That user is not online.');
    expect(deps.complete).not.toHaveBeenCalled();
    controller.begin('/msg Alex hello', {});
    setDraft('Something else');
    controller.handleResult({ requestId: 'chat-submit-2', ok: true, message: '', private: false, action: false });
    expect(deps.complete).not.toHaveBeenCalled();
  });

  it('preserves public confirmation and avoids extra action or private confirmation sounds', () => {
    const { deps, controller } = setup();
    controller.begin('hello', {});
    controller.handleResult({ requestId: 'chat-submit-1', ok: true, message: '', private: false, action: false });
    expect(deps.confirm).toHaveBeenCalledOnce();
    controller.begin('/me waves', {});
    controller.handleResult({ requestId: 'chat-submit-2', ok: true, message: '', private: false, action: true });
    expect(deps.confirm).toHaveBeenCalledOnce();
  });
});
