import type { WallStructure } from './gameState';

export type WallEdgeIndex = ReadonlyMap<string, WallStructure>;
export type WallAcousticMix = { gain: number; lowpassHz: number };
export const OPEN_AIR_LOWPASS_HZ = 20_000;
const ENDPOINT_GRAZE_STRENGTH = 0.5;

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
