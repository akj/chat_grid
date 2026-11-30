const COMPASS_STEPS = [
  { dx: 0, dy: 1 },
  { dx: 1, dy: 1 },
  { dx: 1, dy: 0 },
  { dx: 1, dy: -1 },
  { dx: 0, dy: -1 },
  { dx: -1, dy: -1 },
  { dx: -1, dy: 0 },
  { dx: -1, dy: 1 },
] as const;

export const WALKING_LETTERS: ReadonlySet<string> = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
export const MOVEMENT_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ...WALKING_LETTERS];

/** Maps arrows and WASD to one grid step without changing the player's heading. */
export function resolveArrowMovement(
  keysPressed: Record<string, boolean>, facingDeg: number, relative: boolean,
): { dx: number; dy: number } {
  let dx = 0;
  let dy = 0;
  if (keysPressed.ArrowUp || keysPressed.KeyW) dy = 1;
  if (keysPressed.ArrowDown || keysPressed.KeyS) dy = -1;
  if (keysPressed.ArrowLeft || keysPressed.KeyA) dx = -1;
  if (keysPressed.ArrowRight || keysPressed.KeyD) dx = 1;
  if (!relative || (dx === 0 && dy === 0)) return { dx, dy };
  const inputOctant = Math.round(Math.atan2(dx, dy) / (Math.PI / 4));
  const octant = ((inputOctant + facingDeg / 45) % 8 + 8) % 8;
  return COMPASS_STEPS[octant];
}
