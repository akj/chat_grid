import { describe, expect, it, vi } from 'vitest';
import { PrivateRecipientLookup } from './privateRecipientLookup';

function setup() {
  let draft: string | null = '/msg STRASSE secret';
  const peers = new Map([['original', { id: 'original', nickname: 'Straße' }]]);
  const sendLookup = vi.fn<(requestId: string, nickname: string) => boolean>(() => true);
  const sendMessage = vi.fn<(targetId: string, message: string) => boolean>(() => true);
  const complete = vi.fn();
  const error = vi.fn();
  const lookup = new PrivateRecipientLookup({
    getDraft: () => draft,
    getPeers: () => peers.values(),
    sendLookup, sendMessage, complete, error,
  });
  return { lookup, peers, sendLookup, sendMessage, complete, error, setDraft: (value: string | null) => { draft = value; } };
}

describe('private recipient lookup', () => {
  it('allows a retry when disconnected before lookup or send', () => {
    const { lookup, sendLookup, sendMessage, complete } = setup();
    sendLookup.mockReturnValueOnce(false);
    lookup.begin('STRASSE', 'secret');
    lookup.begin('STRASSE', 'secret');
    expect(sendLookup).toHaveBeenCalledTimes(2);
    sendMessage.mockReturnValueOnce(false);
    lookup.handleResult({ requestId: sendLookup.mock.calls[1][0], targetId: 'original', peerNickname: 'Straße' });
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(complete).not.toHaveBeenCalled();
  });
  it('uses server case folding and sends one message after matching a live roster entry', () => {
    const { lookup, sendLookup, sendMessage, complete } = setup();
    lookup.begin('STRASSE', 'secret');
    lookup.begin('STRASSE', 'secret');
    expect(sendLookup).toHaveBeenCalledTimes(1);
    const requestId = sendLookup.mock.calls[0][0];
    lookup.handleResult({ requestId, targetId: 'original', peerNickname: 'Straße' });
    lookup.handleResult({ requestId, targetId: 'original', peerNickname: 'Straße' });
    expect(sendMessage.mock.calls).toEqual([['original', 'secret']]);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('retains the draft and editor after a server error', () => {
    const { lookup, sendLookup, sendMessage, complete, error } = setup();
    lookup.begin('STRASSE', 'secret');
    lookup.handleResult({ requestId: sendLookup.mock.calls[0][0], error: 'No matching online user.' });
    expect(error).toHaveBeenCalledWith('No matching online user.');
    expect(sendMessage).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    lookup.begin('STRASSE', 'secret');
    expect(sendLookup).toHaveBeenCalledTimes(2);
  });

  it.each(['cancel', 'edit', 'otherMode'])('ignores a reply after %s', (change) => {
    const { lookup, sendLookup, sendMessage, setDraft } = setup();
    lookup.begin('STRASSE', 'secret');
    const requestId = sendLookup.mock.calls[0][0];
    if (change === 'cancel') {
      lookup.reset();
      lookup.begin('STRASSE', 'secret');
    } else setDraft(change === 'edit' ? '/msg STRASSE different' : null);
    lookup.handleResult({ requestId, targetId: 'original', peerNickname: 'Straße' });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each(['replacement', 'rename', 'left'])('rejects a changed recipient after %s', (change) => {
    const { lookup, peers, sendLookup, sendMessage, error } = setup();
    lookup.begin('STRASSE', 'secret');
    if (change === 'replacement') {
      peers.delete('original');
      peers.set('new', { id: 'new', nickname: 'Straße' });
    } else if (change === 'rename') peers.set('original', { id: 'original', nickname: 'Elsewhere' });
    else peers.clear();
    lookup.handleResult({
      requestId: sendLookup.mock.calls[0][0],
      targetId: change === 'replacement' ? 'new' : 'original',
      peerNickname: change === 'rename' ? 'Elsewhere' : 'Straße',
    });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
  });
});
