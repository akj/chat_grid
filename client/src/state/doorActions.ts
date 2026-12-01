import { z } from 'zod';

/** Canonical nearby door choices, updated by the grid with world changes. */
export const doorActionTargetSchema = z.object({
  structureId: z.string(),
  doorId: z.string(),
  revision: z.number().int(),
  direction: z.string(),
  label: z.string(),
  discoveryLabel: z.string(),
  secondaryLabel: z.string().optional(),
});
export type DoorActionTarget = z.infer<typeof doorActionTargetSchema>;
