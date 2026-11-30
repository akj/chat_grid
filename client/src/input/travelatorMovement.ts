import type { Travelator } from '../state/gameState';

type Position = { x: number; y: number; z: number };
export type TravelatorPath = Omit<Travelator, 'name'>;

/** Find the straight, inclusive belt beneath a world position. */
export function travelatorAt(paths: Iterable<TravelatorPath>, position: Position): TravelatorPath | undefined {
  for (const path of paths) {
    if (position.z === path.floorZ
      && position.x >= Math.min(path.startX, path.endX) && position.x <= Math.max(path.startX, path.endX)
      && position.y >= Math.min(path.startY, path.endY) && position.y <= Math.max(path.startY, path.endY)) return path;
  }
}

export function isTravelatorEntrance(path: TravelatorPath, position: Position): boolean {
  return position.x === path.startX && position.y === path.startY && position.z === path.floorZ;
}

type Dependencies = {
  paths: () => Iterable<TravelatorPath>;
  position: () => Position & { ridingTravelatorId?: string | null };
  playEntrance: () => void;
  playStart: () => void;
  startLoop: () => Promise<(() => void) | null>;
};

/** Present canonical boarding and looping audio; the server owns belt movement. */
export class TravelatorPresentation {
  private previousPosition: Position | null = null;
  private activeId: string | null = null;
  private stopLoop: (() => void) | null = null;
  private loopGeneration = 0;
  private loopEnabled = false;

  constructor(private readonly deps: Dependencies) {}

  get riding(): boolean {
    return this.activeId !== null;
  }

  /** Reconcile walking, teleport arrivals, deletion, and changes to a belt. */
  observe(soundEnabled: boolean): TravelatorPath | undefined {
    const position = this.deps.position();
    const path = travelatorAt(this.deps.paths(), position);
    const changed = !this.previousPosition || position.x !== this.previousPosition.x
      || position.y !== this.previousPosition.y || position.z !== this.previousPosition.z;
    if (path && changed && isTravelatorEntrance(path, position) && soundEnabled) this.deps.playEntrance();
    const activeId = path && path.id === position.ridingTravelatorId ? path.id : null;
    if (activeId !== this.activeId) {
      this.activeId = activeId;
      if (activeId && soundEnabled) this.deps.playStart();
    }
    this.previousPosition = { ...position };
    this.setLoopEnabled(soundEnabled && activeId !== null);
    return activeId ? path : undefined;
  }

  /** Stop playback immediately when the session or world is replaced. */
  cleanup(): void {
    this.activeId = null;
    this.previousPosition = null;
    this.setLoopEnabled(false);
  }

  private setLoopEnabled(enabled: boolean): void {
    if (enabled === this.loopEnabled) return;
    this.loopEnabled = enabled;
    const generation = ++this.loopGeneration;
    this.stopLoop?.();
    this.stopLoop = null;
    if (!enabled) return;
    void this.deps.startLoop().then((stop) => {
      if (generation === this.loopGeneration && this.loopEnabled) this.stopLoop = stop;
      else stop?.();
    });
  }
}
