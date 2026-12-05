import { z } from 'zod';

/** Private input limits and prompts published by the grid for door keypads. */
export const pinPolicySchema = z.object({
  minLength: z.number().int().positive(),
  maxLength: z.number().int().positive(),
  label: z.string(),
  entryPrompt: z.string(),
  setupPrompt: z.string(),
  confirmationPrompt: z.string(),
  mismatchMessage: z.string(),
  invalidMessage: z.string(),
  idleTimeoutMs: z.number().int().positive(),
});
export type PinPolicy = z.infer<typeof pinPolicySchema>;

export function acceptsPinInput(value: string, policy: PinPolicy): boolean {
  return policy.minLength <= policy.maxLength && /^[0-9]*$/.test(value) && value.length <= policy.maxLength;
}
