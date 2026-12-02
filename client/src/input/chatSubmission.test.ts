import { describe, expect, it, vi } from 'vitest';
import type { ChatDeliveryPolicy } from '../network/protocol';
import { ChatSubmissionController } from './chatSubmission';

describe('server-owned chat submission', () => {
  function setup(policy?: ChatDeliveryPolicy) {
    let draft: string | null = '/msg Alex hello';
    const deps = { getDraft: () => draft, send: vi.fn(() => true), complete: vi.fn(), error: vi.fn(), confirm: vi.fn() };
    const controller = new ChatSubmissionController(deps);
    if (policy) controller.setPolicy(policy);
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

  it('uses the welcome timeout and copy without retrying an unconfirmed draft', () => {
    vi.useFakeTimers();
    try {
      const { deps, controller } = setup({ acknowledgementTimeoutMs: 1_250, acknowledgementTimeoutMessage: 'Custom delivery wait message.' });
      controller.begin('/msg Alex hello', {});
      vi.advanceTimersByTime(1_249);
      expect(deps.error).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(deps.error).toHaveBeenCalledWith('Custom delivery wait message.');
      expect(deps.send).toHaveBeenCalledOnce();
      expect(deps.complete).not.toHaveBeenCalled();

      controller.begin('/msg Alex hello', {});
      expect(deps.send).toHaveBeenCalledTimes(2);
      controller.handleResult({ requestId: 'chat-submit-1', ok: true, message: '', private: true, action: false });
      expect(deps.complete).not.toHaveBeenCalled();
      controller.handleResult({ requestId: 'chat-submit-2', ok: true, message: '', private: true, action: false });
      expect(deps.complete).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['reset', 'edited draft'])('keeps the timeout quiet after %s', (change) => {
    vi.useFakeTimers();
    try {
      const { deps, controller, setDraft } = setup({ acknowledgementTimeoutMs: 1_250, acknowledgementTimeoutMessage: 'Custom delivery wait message.' });
      controller.begin('/msg Alex hello', {});
      if (change === 'reset') controller.reset();
      else setDraft('A changed draft');
      vi.advanceTimersByTime(1_250);
      expect(deps.error).not.toHaveBeenCalled();
      expect(deps.complete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels an older timeout when a new draft is submitted', () => {
    vi.useFakeTimers();
    try {
      const { deps, controller, setDraft } = setup({ acknowledgementTimeoutMs: 1_250, acknowledgementTimeoutMessage: 'Custom delivery wait message.' });
      controller.begin('/msg Alex hello', {});
      setDraft('new draft');
      controller.begin('new draft', {});
      vi.advanceTimersByTime(1_250);
      expect(deps.error).toHaveBeenCalledOnce();
      expect(deps.error).toHaveBeenCalledWith('Custom delivery wait message.');
    } finally {
      vi.useRealTimers();
    }
  });
});
