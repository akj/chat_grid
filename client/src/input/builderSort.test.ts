import { describe, expect, it } from 'vitest';
import { compareBuilderSortKeys } from './builderSort';

describe('server builder sort keys', () => {
  it('compares the server-provided ASCII key without locale collation', () => {
    const accented = '1000001:c3a974616765!61';
    const latin = '1000001:7a756c75!62';
    expect(compareBuilderSortKeys(accented, latin)).toBeGreaterThan(0);
    expect(compareBuilderSortKeys('1000001:617274!62', '1000001:617274697374!61')).toBeLessThan(0);
    expect(compareBuilderSortKeys('1000001:f09f9880!61', '1000001:ee8080!61')).toBeGreaterThan(0);
    expect(compareBuilderSortKeys('1000001:68616c6c!61', '1000001:68616c6c!62')).toBeLessThan(0);
  });
});
