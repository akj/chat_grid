import type { MovementPolicy } from '../network/protocol';

export const WALKING_LETTERS: ReadonlySet<string> = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
export const CLIMBING_KEYS: ReadonlySet<string> = new Set(['PageUp', 'PageDown']);
export const MOVEMENT_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ...WALKING_LETTERS, ...CLIMBING_KEYS];

export type MovementIntent =
  | { type: 'move'; dx: -1 | 0 | 1; dy: -1 | 0 | 1; relativeToFacing: boolean }
  | { type: 'climb'; direction: 'up' | 'down' };

/** Use the grid's current interval for the kind of movement being requested. */
export function movementInterval(
  intent: MovementIntent,
  policy: MovementPolicy | null,
  fallback: number,
): number {
  if (!policy) return fallback;
  if (intent.type === 'move') return policy.walkMs;
  return intent.direction === 'up' ? policy.climbUpMs : policy.climbDownMs;
}

function axis(positive = false, negative = false): -1 | 0 | 1 {
  if (positive === negative) return 0;
  return positive ? 1 : -1;
}

/**
 * Encode held keys without predicting a coordinate or rotating a stale heading.
 * Page Up or Page Down asks the grid to climb or descend; otherwise arrows/WASD walk.
 */
export function resolveMovementIntent(keys: Record<string, boolean>, relativeToFacing: boolean): MovementIntent | null {
  const climb = axis(keys.PageUp, keys.PageDown);
  if (climb !== 0) return { type: 'climb', direction: climb > 0 ? 'up' : 'down' };
  const dx = axis(keys.ArrowRight || keys.KeyD, keys.ArrowLeft || keys.KeyA);
  const dy = axis(keys.ArrowUp || keys.KeyW, keys.ArrowDown || keys.KeyS);
  if (dx === 0 && dy === 0) return null;
  return { type: 'move', dx, dy, relativeToFacing };
}
