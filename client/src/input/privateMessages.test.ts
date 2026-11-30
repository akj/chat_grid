import { describe, expect, it } from 'vitest';
import { parseChatSubmission } from './privateMessages';
import type { PeerState } from '../state/gameState';

const peer = (id: string, nickname: string): PeerState => ({
  id, nickname, x: 0, y: 0, z: 0, facingDeg: 0, acousticZoneId: 'floor:0',
});

describe('private chat submission', () => {
  const peers = [peer('a', 'Alex'), peer('b', 'Alex Lee'), peer('c', 'Alex "Ace" Lee')];

  it.each(['/msg aLeX hello', "' aLeX hello", '  /msg aLeX hello', "  'aLeX hello"])('resolves the full online nickname for %s', (text) => {
    expect(parseChatSubmission(text, peers)).toEqual({ kind: 'private', targetId: 'a', message: 'hello' });
  });

  it('supports quoted and escaped names and leaves the body literal', () => {
    expect(parseChatSubmission('/msg "Alex Lee" /me waves', peers)).toEqual({ kind: 'private', targetId: 'b', message: '/me waves' });
    expect(parseChatSubmission('/msg "Alex \\"Ace\\" Lee" hi', peers)).toEqual({ kind: 'private', targetId: 'c', message: 'hi' });
  });

  it.each(['/msg', "'Alex", '/msg Al secret', '/msg "Alex Lee" ', '/msg "Alex Lee secret'])('keeps invalid private commands out of public chat: %s', (text) => {
    expect(parseChatSubmission(text, peers).kind).toBe('error');
  });

  it('rejects ambiguity and enforces the body limit separately from the prefix', () => {
    expect(parseChatSubmission('/msg Alex secret', [...peers, peer('d', 'ALEX')]).kind).toBe('error');
    expect(parseChatSubmission('/msg "Alex Lee" ' + 'x'.repeat(500), peers).kind).toBe('private');
    expect(parseChatSubmission('/msg Alex ' + 'x'.repeat(501), peers).kind).toBe('error');
    expect(parseChatSubmission('x'.repeat(501), peers).kind).toBe('error');
  });

  it('preserves ordinary public input', () => {
    expect(parseChatSubmission('  hello everyone', peers)).toEqual({ kind: 'public', message: '  hello everyone' });
  });

  it('keeps the apostrophe shortcut composer private after the prefix is removed', () => {
    expect(parseChatSubmission('Alex secret', peers, true)).toEqual({ kind: 'private', targetId: 'a', message: 'secret' });
    expect(parseChatSubmission('hello everyone', peers, true).kind).toBe('error');
    expect(parseChatSubmission('', peers, true).kind).toBe('error');
  });
});
