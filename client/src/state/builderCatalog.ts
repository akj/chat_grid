import { z } from 'zod';
import { pinPolicySchema } from './pinPolicy';

export const builderFieldSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  tooltip: z.string(),
  valueType: z.string().optional(),
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
  displayValue: z.string().optional(),
  range: z.object({ min: z.number(), max: z.number(), step: z.number().optional(), anchor: z.number().optional() }).optional(),
  options: z.array(z.object({ id: z.string(), label: z.string(), tooltip: z.string().optional() })).optional(),
  maxLength: z.number().int().positive().optional(),
  minLength: z.number().int().nonnegative().optional(),
  pinPolicy: pinPolicySchema.optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  context: z.enum(['list', 'draft', 'existing']).optional(),
  section: z.string().optional(),
  confirmation: z.string().optional(),
});

export type BuilderField = z.infer<typeof builderFieldSchema>;
export type BuilderListEntry = { id: string; label: string; tooltip?: string };
export type BuilderCatalog = Record<string, BuilderField[]>;

const supportedControls = new Set(['text', 'number', 'boolean', 'list', 'action', 'readonly']);

/** Ignore unfamiliar optional controls before validating the supported field contracts. */
export const builderFieldsSchema = z.preprocess(value => Array.isArray(value)
  ? value.filter(row => !row || typeof row !== 'object' || !('valueType' in row) || row.valueType === undefined
    || supportedControls.has(String(row.valueType)))
  : value, z.array(builderFieldSchema));

export const builderProjectionSchema = z.object({ revision: z.string(), fields: builderFieldsSchema });
export type BuilderProjection = z.infer<typeof builderProjectionSchema>;
