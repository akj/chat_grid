import { describe, expect, it } from 'vitest';
import { builderFieldsSchema, builderProjectionSchema } from './builderCatalog';

describe('optional builder controls', () => {
  const known = { id: 'name', label: 'Name', tooltip: '', valueType: 'text', value: 'Bridge' };
  it('ignores future controls before interpreting their optional structured values', () => {
    const fields = [known, { id: 'gradient', valueType: 'gradient', value: { colors: [] }, options: { future: true } }];
    expect(builderFieldsSchema.parse(fields)).toEqual([known]);
    expect(builderProjectionSchema.parse({ revision: 'v1', fields }).fields).toEqual([known]);
  });
  it('still rejects malformed supported controls and missing authoritative revisions', () => {
    expect(builderFieldsSchema.safeParse([{ ...known, value: { invalid: true } }]).success).toBe(false);
    expect(builderProjectionSchema.safeParse({ fields: [known] }).success).toBe(false);
  });
});
