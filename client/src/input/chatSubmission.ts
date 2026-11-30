export const PRIVATE_MESSAGE_MAX_LENGTH = 500;
export const CHAT_COMPOSE_MAX_LENGTH = 600;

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

  constructor(private readonly deps: Dependencies) {}

  reset(): void {
    this.pending = null;
  }

  begin(message: string, options: { privateOnly?: boolean; targetId?: string }): void {
    const draft = this.deps.getDraft();
    if (draft === null || this.pending?.draft === draft) return;
    const requestId = `chat-submit-${++this.sequence}`;
    if (this.deps.send({ type: 'chat_submit', requestId, message, ...options })) {
      this.pending = { requestId, draft };
    } else {
      this.deps.error('Disconnected. Your message was not sent.');
    }
  }

  handleResult(result: SubmitResult): void {
    const pending = this.pending;
    if (!pending || pending.requestId !== result.requestId) return;
    this.pending = null;
    if (pending.draft !== this.deps.getDraft()) return;
    if (!result.ok) {
      this.deps.error(result.message);
      return;
    }
    this.deps.complete();
    if (!result.private && !result.action) this.deps.confirm();
  }
}
