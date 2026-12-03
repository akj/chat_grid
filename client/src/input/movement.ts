export const WALKING_LETTERS: ReadonlySet<string> = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
export const MOVEMENT_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ...WALKING_LETTERS];

function axis(positive = false, negative = false): -1 | 0 | 1 {
  if (positive === negative) return 0;
  return positive ? 1 : -1;
}

/** Encode held arrows/WASD without predicting a coordinate or rotating a stale heading. */
export function resolveMovementIntent(keys: Record<string, boolean>, relativeToFacing: boolean): {
  type: 'move'; dx: -1 | 0 | 1; dy: -1 | 0 | 1; relativeToFacing: boolean;
} {
  const dx = axis(keys.ArrowRight || keys.KeyD, keys.ArrowLeft || keys.KeyA);
  const dy = axis(keys.ArrowUp || keys.KeyW, keys.ArrowDown || keys.KeyS);
  return { type: 'move', dx, dy, relativeToFacing };
}
