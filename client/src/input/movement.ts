export const WALKING_LETTERS: ReadonlySet<string> = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
export const MOVEMENT_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ...WALKING_LETTERS];

/** Encode held arrows/WASD without predicting a coordinate or rotating a stale heading. */
export function resolveMovementIntent(keys: Record<string, boolean>, relativeToFacing: boolean): {
  type: 'move'; dx: -1 | 0 | 1; dy: -1 | 0 | 1; relativeToFacing: boolean;
} {
  let dx: -1 | 0 | 1 = 0;
  let dy: -1 | 0 | 1 = 0;
  if (keys.ArrowUp || keys.KeyW) dy = 1;
  if (keys.ArrowDown || keys.KeyS) dy = -1;
  if (keys.ArrowLeft || keys.KeyA) dx = -1;
  if (keys.ArrowRight || keys.KeyD) dx = 1;
  return { type: 'move', dx, dy, relativeToFacing };
}
