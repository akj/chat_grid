import type { WallDoor, WallStructure } from './gameState';

export type WallEdgeIndex = ReadonlyMap<string, WallStructure>;
export type WallAcousticMix = { gain: number; lowpassHz: number };
export const OPEN_AIR_LOWPASS_HZ = 20_000;
const ENDPOINT_GRAZE_STRENGTH = 0.5;

/** Return the first or last occupied unit-edge anchor used by wall editing. */
export function wallEdgeAnchor(
  wall: WallStructure,
  endpoint: 'start' | 'end',
): [number, number, number] {
  if (endpoint === 'start') return [wall.startX, wall.startY, wall.floorZ];
  const endOffset = wall.length - 1;
  return [
    wall.startX + (wall.orientation === 'horizontal' ? endOffset : 0),
    wall.startY + (wall.orientation === 'vertical' ? endOffset : 0),
    wall.floorZ,
  ];
}

function edgeKey(
  floorZ: number,
  orientation: WallStructure['orientation'],
  lineX: number,
  lineY: number,
): string {
  return `${floorZ}:${orientation}:${lineX}:${lineY}`;
}

/** Build a constant-time lookup index for every unit edge in wall runs. */
export function buildWallEdgeIndex(structures: Iterable<WallStructure>): WallEdgeIndex {
  const index = new Map<string, WallStructure>();
  for (const wall of structures) {
    for (let offset = 0; offset < wall.length; offset += 1) {
      const lineX = wall.startX + (wall.orientation === 'horizontal' ? offset : 0);
      const lineY = wall.startY + (wall.orientation === 'vertical' ? offset : 0);
      const door = wall.doors?.find((candidate) => candidate.offset === offset);
      if (door?.isOpen) continue;
      const effectiveWall = door
        ? { ...wall, title: door.title, movementBlocked: true }
        : wall;
      index.set(edgeKey(wall.floorZ, wall.orientation, lineX, lineY), effectiveWall);
    }
  }
  return index;
}

/** Return whether one wall run contains a canonical unit edge. */
export function wallContainsEdge(
  wall: WallStructure,
  orientation: WallStructure['orientation'],
  lineX: number,
  lineY: number,
): boolean {
  if (wall.orientation !== orientation) return false;
  if (orientation === 'horizontal') {
    return wall.startY === lineY && lineX >= wall.startX && lineX < wall.startX + wall.length;
  }
  return wall.startX === lineX && lineY >= wall.startY && lineY < wall.startY + wall.length;
}

function wallAt(
  index: WallEdgeIndex,
  floorZ: number,
  orientation: WallStructure['orientation'],
  lineX: number,
  lineY: number,
): WallStructure | null {
  return index.get(edgeKey(floorZ, orientation, lineX, lineY)) ?? null;
}

/** Multiply transmission for every wall edge crossed by a center-to-center ray. */
export function wallAcousticMixBetween(
  structures: Iterable<WallStructure>,
  listener: { x: number; y: number; z: number },
  source: { x: number; y: number; z: number },
  existingIndex?: WallEdgeIndex,
): WallAcousticMix {
  if (listener.z !== source.z) return { gain: 1, lowpassHz: OPEN_AIR_LOWPASS_HZ };
  const index = existingIndex ?? buildWallEdgeIndex(structures);
  const listenerX = Math.round(listener.x);
  const listenerY = Math.round(listener.y);
  const sourceX = Math.round(source.x);
  const sourceY = Math.round(source.y);
  const deltaX = sourceX - listenerX;
  const deltaY = sourceY - listenerY;
  if (deltaX === 0 && deltaY === 0) return { gain: 1, lowpassHz: OPEN_AIR_LOWPASS_HZ };

  const stepX = Math.sign(deltaX);
  const stepY = Math.sign(deltaY);
  const deltaTX = deltaX === 0 ? Number.POSITIVE_INFINITY : 1 / Math.abs(deltaX);
  const deltaTY = deltaY === 0 ? Number.POSITIVE_INFINITY : 1 / Math.abs(deltaY);
  let nextTX = deltaTX / 2;
  let nextTY = deltaTY / 2;
  let cellX = listenerX;
  let cellY = listenerY;
  const mix = { gain: 1, lowpassHz: OPEN_AIR_LOWPASS_HZ };

  const applyWall = (target: WallAcousticMix, wall: WallStructure | null, strength = 1): void => {
    if (!wall) return;
    const clampedStrength = Math.max(0, Math.min(1, strength));
    const wallTransmission = Math.max(0, Math.min(1, wall.soundTransmission));
    target.gain *= 1 - clampedStrength * (1 - wallTransmission);
    const cutoff = Number.isFinite(wall.occlusionLowpassHz) ? wall.occlusionLowpassHz : OPEN_AIR_LOWPASS_HZ;
    const clampedCutoff = Math.max(20, Math.min(OPEN_AIR_LOWPASS_HZ, cutoff));
    const effectiveCutoff = OPEN_AIR_LOWPASS_HZ
      * ((clampedCutoff / OPEN_AIR_LOWPASS_HZ) ** clampedStrength);
    target.lowpassHz = Math.min(target.lowpassHz, effectiveCutoff);
  };

  const cornerSideMix = (
    vertical: WallStructure | null,
    horizontal: WallStructure | null,
    otherVertical: WallStructure | null,
    otherHorizontal: WallStructure | null,
  ): WallAcousticMix => {
    const side = { gain: 1, lowpassHz: OPEN_AIR_LOWPASS_HZ };
    const closed = !!vertical && !!horizontal;
    applyWall(side, vertical, closed || otherVertical ? 1 : ENDPOINT_GRAZE_STRENGTH);
    applyWall(side, horizontal, closed || otherHorizontal ? 1 : ENDPOINT_GRAZE_STRENGTH);
    return side;
  };

  while (cellX !== sourceX || cellY !== sourceY) {
    const crossesCorner = Math.abs(nextTX - nextTY) < 1e-10;
    if (!crossesCorner && nextTX < nextTY) {
      applyWall(mix, wallAt(index, listener.z, 'vertical', cellX + (stepX > 0 ? 1 : 0), cellY));
      cellX += stepX;
      nextTX += deltaTX;
    } else if (!crossesCorner && nextTY < nextTX) {
      applyWall(mix, wallAt(index, listener.z, 'horizontal', cellX, cellY + (stepY > 0 ? 1 : 0)));
      cellY += stepY;
      nextTY += deltaTY;
    } else {
      const vertical = wallAt(index, listener.z, 'vertical', cellX + (stepX > 0 ? 1 : 0), cellY);
      const horizontal = wallAt(index, listener.z, 'horizontal', cellX, cellY + (stepY > 0 ? 1 : 0));
      const oppositeVertical = wallAt(index, listener.z, 'vertical', cellX + (stepX > 0 ? 1 : 0), cellY + stepY);
      const oppositeHorizontal = wallAt(index, listener.z, 'horizontal', cellX + stepX, cellY + (stepY > 0 ? 1 : 0));
      const near = cornerSideMix(vertical, horizontal, oppositeVertical, oppositeHorizontal);
      const far = cornerSideMix(oppositeVertical, oppositeHorizontal, vertical, horizontal);
      // Inspect both sides of the vertex so exchanging source and listener gives
      // the same obstruction. Use the stronger mix without counting a crossing twice.
      mix.gain *= Math.min(near.gain, far.gain);
      mix.lowpassHz = Math.min(mix.lowpassHz, near.lowpassHz, far.lowpassHz);
      cellX += stepX;
      cellY += stepY;
      nextTX += deltaTX;
      nextTY += deltaTY;
    }
    if (mix.gain <= 0) return mix;
  }
  return mix;
}

/** Return only wall gain for callers that do not render filtering. */
export function wallTransmissionBetween(
  structures: Iterable<WallStructure>,
  listener: { x: number; y: number; z: number },
  source: { x: number; y: number; z: number },
  existingIndex?: WallEdgeIndex,
): number {
  return wallAcousticMixBetween(structures, listener, source, existingIndex).gain;
}

/** Resolve movement collision using the shared cardinal/diagonal corner rule. */
export function wallsCrossedForMove(
  structures: Iterable<WallStructure>,
  x: number,
  y: number,
  floorZ: number,
  nextX: number,
  nextY: number,
  existingIndex?: WallEdgeIndex,
): WallStructure[] {
  const index = existingIndex ?? buildWallEdgeIndex(structures);
  const dx = nextX - x;
  const dy = nextY - y;
  const crossed: WallStructure[] = [];
  if (dx !== 0) {
    const wall = wallAt(index, floorZ, 'vertical', x + (dx > 0 ? 1 : 0), y);
    if (wall) crossed.push(wall);
  }
  if (dy !== 0) {
    const wall = wallAt(index, floorZ, 'horizontal', x, y + (dy > 0 ? 1 : 0));
    if (wall) crossed.push(wall);
  }
  return crossed;
}

/** Resolve movement collision using the shared cardinal/diagonal corner rule. */
export function blockingWallForMove(
  structures: Iterable<WallStructure>,
  x: number,
  y: number,
  floorZ: number,
  nextX: number,
  nextY: number,
  existingIndex?: WallEdgeIndex,
): WallStructure | null {
  const dx = nextX - x;
  const dy = nextY - y;
  if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || (dx === 0 && dy === 0)) return null;

  const index = existingIndex ?? buildWallEdgeIndex(structures);
  if (dx !== 0 && dy !== 0) {
    const lineX = x + (dx > 0 ? 1 : 0);
    const lineY = y + (dy > 0 ? 1 : 0);
    const blockingAt = (
      orientation: WallStructure['orientation'],
      edgeX: number,
      edgeY: number,
    ): WallStructure | null => {
      const wall = wallAt(index, floorZ, orientation, edgeX, edgeY);
      return wall?.movementBlocked ? wall : null;
    };
    const xFirstRouteWall = blockingAt('vertical', lineX, y)
      ?? blockingAt('horizontal', nextX, lineY);
    const yFirstRouteWall = blockingAt('horizontal', x, lineY)
      ?? blockingAt('vertical', lineX, nextY);
    return xFirstRouteWall && yFirstRouteWall ? xFirstRouteWall : null;
  }

  return wallsCrossedForMove(structures, x, y, floorZ, nextX, nextY, index)
    .find((wall) => wall.movementBlocked) ?? null;
}

/** Return walls on the current floor ordered by distance from a cell. */
export function nearbyWalls(
  structures: Iterable<WallStructure>,
  x: number,
  y: number,
  floorZ: number,
): WallStructure[] {
  return Array.from(structures)
    .filter((wall) => wall.floorZ === floorZ)
    .sort((left, right) => wallDistance(left, x, y) - wallDistance(right, x, y));
}

export type NearbyDoor = { wall: WallStructure; door: WallDoor; direction: string; freeSide: boolean };

export function adjacentDoors(structures: Iterable<WallStructure>, x: number, y: number, z: number): NearbyDoor[] {
  const result: NearbyDoor[] = [];
  for (const wall of structures) {
    if (wall.floorZ !== z || !wall.doors?.length) continue;
    const horizontal = wall.orientation === 'horizontal';
    const offset = horizontal ? x - wall.startX : y - wall.startY;
    const across = horizontal ? y - wall.startY : x - wall.startX;
    if (across !== 0 && across !== -1) continue;
    const door = wall.doors.find((entry) => entry.offset === offset);
    if (!door) continue;
    const positive = across === 0;
    const direction = horizontal ? (positive ? 'south' : 'north') : (positive ? 'west' : 'east');
    const side = positive ? 'positive' : 'negative';
    result.push({ wall, door, direction, freeSide: door.keypadSides !== 'both' && door.keypadSides !== side });
  }
  return result;
}

/** Name the doors a player can reach from a landing square, using compass directions. */
export function landingDoorLabels(structures: Iterable<WallStructure>, x: number, y: number, z: number): string[] {
  return adjacentDoors(structures, x, y, z).map(({ door, direction }) => {
    const label = `Door ${direction}`;
    return door.title.trim().toLowerCase() === 'door' ? label : `${label} (${door.title})`;
  });
}

/** Describe structures on the four edges surrounding one cell. */
export function adjacentWallDescriptions(
  structures: Iterable<WallStructure>,
  x: number,
  y: number,
  floorZ: number,
): string[] {
  const walls = Array.from(structures).filter((wall) => wall.floorZ === floorZ);
  const edges: Array<[string, WallStructure['orientation'], number, number]> = [
    ['north', 'horizontal', x, y + 1],
    ['south', 'horizontal', x, y],
    ['east', 'vertical', x + 1, y],
    ['west', 'vertical', x, y],
  ];
  const doors = adjacentDoors(walls, x, y, floorZ);
  return edges.flatMap(([direction, orientation, lineX, lineY]) => {
    const nearby = doors.find((entry) => entry.direction === direction);
    if (nearby) return [[nearby.door.title, direction, nearby.door.isOpen ? 'open' : 'closed',
      nearby.door.isLocked ? 'locked' : 'unlocked'].join(', ')];
    const wall = walls.find((candidate) => wallContainsEdge(candidate, orientation, lineX, lineY));
    return wall ? [`${wall.title} ${direction}`] : [];
  });
}

function wallDistance(wall: WallStructure, x: number, y: number): number {
  const endX = wall.startX + (wall.orientation === 'horizontal' ? wall.length : 0);
  const endY = wall.startY + (wall.orientation === 'vertical' ? wall.length : 0);
  const centerX = (wall.startX + endX) / 2;
  const centerY = (wall.startY + endY) / 2;
  return Math.hypot(centerX - (x + 0.5), centerY - (y + 0.5));
}
