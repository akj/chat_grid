type Peer = { id: string; nickname: string };
type LookupResult = { requestId: string; targetId?: string; peerNickname?: string; error?: string };

type LookupDeps = {
  getDraft: () => string | null;
  getPeers: () => Iterable<Peer>;
  sendLookup: (requestId: string, nickname: string) => boolean;
  sendMessage: (targetId: string, message: string) => boolean;
  complete: () => void;
  error: (message: string) => void;
};

/** Correlate server nickname lookup with the exact draft and online roster that requested it. */
export class PrivateRecipientLookup {
  private sequence = 0;
  private pending: { requestId: string; draft: string; message: string; peers: Map<string, string> } | null = null;

  constructor(private readonly deps: LookupDeps) {}

  reset(): void {
    this.pending = null;
  }

  begin(nickname: string, message: string): void {
    const draft = this.deps.getDraft();
    if (draft === null || this.pending?.draft === draft) return;
    const requestId = `private-recipient-${++this.sequence}`;
    const peers = new Map([...this.deps.getPeers()].map((peer) => [peer.id, peer.nickname]));
    if (this.deps.sendLookup(requestId, nickname)) this.pending = { requestId, draft, message, peers };
  }

  handleResult(result: LookupResult): void {
    const pending = this.pending;
    if (!pending || result.requestId !== pending.requestId) return;
    this.pending = null;
    if (this.deps.getDraft() !== pending.draft) return;
    if (result.error) {
      this.deps.error(result.error);
      return;
    }
    const originalNickname = result.targetId ? pending.peers.get(result.targetId) : undefined;
    const current = [...this.deps.getPeers()].find((peer) => peer.id === result.targetId);
    if (!current || originalNickname === undefined || current.nickname !== originalNickname || current.nickname !== result.peerNickname) {
      this.deps.error('That user has left or changed their nickname. Check the recipient and try again.');
      return;
    }
    if (this.deps.sendMessage(current.id, pending.message)) this.deps.complete();
  }
}
