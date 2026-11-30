import { describe, expect, it } from 'vitest';
import { createAuthoringRequests } from './authoringRequests';

describe('authoring reply correlation', () => {
  it('keeps the existing single-request contract by default', () => {
    const requests = createAuthoringRequests<'volume'>('single');
    const old = requests.begin('update', 'one', 'volume', 10);
    const current = requests.begin('update', 'one', 'volume', 20);
    expect(requests.takeResult(old)).toBeNull();
    expect(requests.takeResult(current)?.value).toBe(20);
    expect(requests.pending).toBeNull();
  });

  it('preserves newer drafts after an earlier reply and retires stale previews', () => {
    const requests = createAuthoringRequests<'volume' | 'name'>('concurrent', { concurrent: true });
    const first = requests.begin('update', 'one', 'volume', 10);
    const second = requests.begin('update', 'one', 'volume', 20);
    expect(requests.takeResult(first)?.value).toBe(10);
    expect(requests.operations.map((operation) => operation.value)).toEqual([20]);
    const third = requests.begin('update', 'one', 'name', 'Latest');
    expect(requests.takeResult(third)?.value).toBe('Latest');
    expect(requests.takeResult(second)).toBeNull();
    expect(requests.operations).toEqual([]);
  });

  it('does not consume another entity or a new editor session', () => {
    const requests = createAuthoringRequests<'volume'>('concurrent', { concurrent: true });
    const first = requests.begin('update', 'one', 'volume', 10);
    const second = requests.begin('update', 'two', 'volume', 20);
    requests.takeResult(second);
    expect(requests.takeResult(first)?.objectId).toBe('one');
    const old = requests.begin('update', 'one', 'volume', 30);
    requests.reset();
    const current = requests.begin('update', 'one', 'volume', 40);
    expect(requests.takeResult(old)).toBeNull();
    expect(requests.takeResult(current)?.value).toBe(40);
  });
});
