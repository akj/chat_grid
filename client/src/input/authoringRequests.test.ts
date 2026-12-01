import { describe, expect, it } from 'vitest';
import { createAuthoringRequests } from './authoringRequests';

describe('authoring reply correlation', () => {
  it('keeps the existing single-request contract by default', () => {
    const requests = createAuthoringRequests<'volume'>('single');
    const old = requests.begin('update', 'one', 'volume');
    const current = requests.begin('update', 'one', 'volume');
    expect(requests.takeResult(old)).toBeNull();
    expect(requests.takeResult(current)?.property).toBe('volume');
    expect(requests.pending).toBeNull();
  });

  it('preserves newer drafts after an earlier reply and retires stale previews', () => {
    const requests = createAuthoringRequests<'volume' | 'name'>('concurrent', { concurrent: true });
    const first = requests.begin('update', 'one', 'volume');
    const second = requests.begin('update', 'one', 'volume');
    expect(requests.takeResult(first)?.property).toBe('volume');
    expect(requests.operations.map((operation) => operation.property)).toEqual(['volume']);
    const third = requests.begin('update', 'one', 'name');
    expect(requests.takeResult(third)?.property).toBe('name');
    expect(requests.takeResult(second)).toBeNull();
    expect(requests.operations).toEqual([]);
  });

  it('does not consume another entity or a new editor session', () => {
    const requests = createAuthoringRequests<'volume'>('concurrent', { concurrent: true });
    const first = requests.begin('update', 'one', 'volume');
    const second = requests.begin('update', 'two', 'volume');
    requests.takeResult(second);
    expect(requests.takeResult(first)?.objectId).toBe('one');
    const old = requests.begin('update', 'one', 'volume');
    requests.reset();
    const current = requests.begin('update', 'one', 'volume');
    expect(requests.takeResult(old)).toBeNull();
    expect(requests.takeResult(current)?.property).toBe('volume');
  });
});
