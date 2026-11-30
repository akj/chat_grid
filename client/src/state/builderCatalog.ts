import { z } from 'zod';

export const builderFieldSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  tooltip: z.string(),
  valueType: z.string().optional(),
  range: z.object({ min: z.number(), max: z.number(), step: z.number().optional(), anchor: z.number().optional() }).optional(),
  options: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
  maxLength: z.number().int().positive().optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  context: z.enum(['list', 'draft', 'existing']).optional(),
});

export type BuilderField = z.infer<typeof builderFieldSchema>;
export type BuilderCatalog = Record<string, BuilderField[]>;
