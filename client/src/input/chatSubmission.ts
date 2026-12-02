import type { ChatDeliveryPolicy } from '../network/protocol';

type SubmitPacket = {
  type: 'chat_submit';
  requestId: string;
  message: string;
  privateOnly?: boolean;
  targetId?: string;
};
type SubmitResult = { requestId: string; ok: boolean; message: string; private: boolean; action: boolean };
type Dependencies = {
  getDraft: () => string | null;
  send: (packet: SubmitPacket) => boolean;
  complete: () => void;
  error: (message: string) => void;
  confirm: () => void;
};

/** Keep the draft until its server-owned parsing and delivery have succeeded. */
export class ChatSubmissionController {
  private sequence = 0;
  private pending: { requestId: string; draft: string } | null = null;
  private timeout: ReturnType<typeof setTimeout> | null = null;
  private policy: ChatDeliveryPolicy | null = null;

  constructor(private readonly deps: Dependencies) {}

  reset(): void {
    this.clearTimeout();
    this.pending = null;
  }

  setPolicy(policy: ChatDeliveryPolicy | null): void {
    this.policy = policy;
  }

  begin(message: string, options: { privateOnly?: boolean; targetId?: string }): void {
    const draft = this.deps.getDraft();
    if (draft === null || this.pending?.draft === draft) return;
    const requestId = `chat-submit-${++this.sequence}`;
    if (this.deps.send({ type: 'chat_submit', requestId, message, ...options })) {
      this.clearTimeout();
      this.pending = { requestId, draft };
      const policy = this.policy;
      if (policy) {
        this.timeout = setTimeout(() => {
          const pending = this.pending;
          if (!pending || pending.requestId !== requestId) return;
          this.pending = null;
          this.timeout = null;
          if (pending.draft === this.deps.getDraft()) this.deps.error(policy.acknowledgementTimeoutMessage);
        }, policy.acknowledgementTimeoutMs);
      }
    } else {
      this.deps.error('Disconnected. Your message was not sent.');
    }
  }

  handleResult(result: SubmitResult): void {
    const pending = this.pending;
    if (!pending || pending.requestId !== result.requestId) return;
    this.clearTimeout();
    this.pending = null;
    if (pending.draft !== this.deps.getDraft()) return;
    if (!result.ok) {
      this.deps.error(result.message);
      return;
    }
    this.deps.complete();
    if (!result.private && !result.action) this.deps.confirm();
  }

  private clearTimeout(): void {
    if (this.timeout !== null) clearTimeout(this.timeout);
    this.timeout = null;
  }
}
