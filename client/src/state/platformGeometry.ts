import type { BuilderProjection } from './builderCatalog';

export type Platform = {
  id: string;
  name: string;
  z: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  footstepSet?: string;
  teleportable?: boolean;
  travelTimeMs?: number;
  editor?: BuilderProjection;
  sortKey?: string;
  listEntry?: import('./builderCatalog').BuilderListEntry | null;
};

export type FootstepSet = { id: string; title: string; urls: string[] };

/** Older servers describe their full-square floors by elevation and grid size. */
export function legacyPlatforms(size: number, floors = [
  { id: 'ground', name: 'Ground floor', z: 0 },
  { id: 'second-floor', name: 'Second floor', z: 40 },
]): Platform[] {
  return floors.map((floor) => ({ ...floor, startX: 0, startY: 0, endX: size - 1, endY: size - 1, teleportable: true }));
}

export function platformAt(platforms: ReadonlyMap<string, Platform>, x: number, y: number, z: number): Platform | undefined {
  for (const platform of platforms.values()) {
    if (z === platform.z && x >= platform.startX && x <= platform.endX && y >= platform.startY && y <= platform.endY) return platform;
  }
  return undefined;
}
