import { describe, expect, it } from 'vitest';
import { parseChatSubmission } from './privateMessages';
describe('private chat submission', () => {
  it.each(['/msg aLeX hello', "' aLeX hello", '  /msg aLeX hello', "  'aLeX hello"])('parses the complete nickname for %s', (text) => {
    expect(parseChatSubmission(text)).toEqual({ kind: 'private', nickname: 'aLeX', message: 'hello' });
  });

  it('supports quoted and escaped names and leaves the body literal', () => {
    expect(parseChatSubmission('/msg "Alex Lee" /me waves')).toEqual({ kind: 'private', nickname: 'Alex Lee', message: '/me waves' });
    expect(parseChatSubmission('/msg "Alex \\"Ace\\" Lee" hi')).toEqual({ kind: 'private', nickname: 'Alex "Ace" Lee', message: 'hi' });
  });

  it('rejects an unmatched opening quote', () => {
    expect(parseChatSubmission('/msg "Alex secret').kind).toBe('error');
  });

  it('preserves backslashes in unquoted names', () => {
    expect(parseChatSubmission('/msg Alex\\"Ace secret')).toEqual({
      kind: 'private', nickname: 'Alex\\"Ace', message: 'secret',
    });
  });

  it.each(['/msg', "'Alex", '/msg "Alex Lee" ', '/msg "Alex Lee secret'])('keeps invalid private commands out of public chat: %s', (text) => {
    expect(parseChatSubmission(text).kind).toBe('error');
  });

  it('enforces the body limit separately from the prefix', () => {
    expect(parseChatSubmission('/msg "Alex Lee" ' + 'x'.repeat(500)).kind).toBe('private');
    expect(parseChatSubmission('/msg Alex ' + 'x'.repeat(501)).kind).toBe('error');
    expect(parseChatSubmission('x'.repeat(501)).kind).toBe('error');
  });

  it('preserves ordinary public input', () => {
    expect(parseChatSubmission('  hello everyone')).toEqual({ kind: 'public', message: '  hello everyone' });
  });

  it('rejects an empty or oversized nickname before requesting lookup', () => {
    expect(parseChatSubmission('/msg "" secret').kind).toBe('error');
    expect(parseChatSubmission('/msg ' + 'a'.repeat(129) + ' secret').kind).toBe('error');
  });

  it('sends a private draft without a command prefix and preserves typed punctuation', () => {
    expect(parseChatSubmission("Alex 'tis fine", true)).toEqual({ kind: 'private', nickname: 'Alex', message: "'tis fine" });
    expect(parseChatSubmission('Alex secret', true)).toEqual({ kind: 'private', nickname: 'Alex', message: 'secret' });
    expect(parseChatSubmission('hello everyone', true)).toEqual({ kind: 'private', nickname: 'hello', message: 'everyone' });
    expect(parseChatSubmission('', true).kind).toBe('error');
  });
});
