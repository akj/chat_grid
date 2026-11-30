type Position = { x: number; y: number; z: number };
export type TravelatorPath = {
  id: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  floorZ: number;
};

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

/** Resolve boarding consistently for local movement and nearby riders' audio. */
export function activeTravelatorId(path: TravelatorPath | undefined, position: Position, previousId: string | null): string | null {
  return path && (path.id === previousId || !isTravelatorEntrance(path, position)) ? path.id : null;
}

type Dependencies = {
  paths: () => Iterable<TravelatorPath>;
  position: () => Position;
  intervalMs: () => number;
  move: (dx: number, dy: number, travelatorId: string) => void;
  playEntrance: () => void;
  playStart: () => void;
  startLoop: () => Promise<(() => void) | null>;
};

/** Observe landings and run belt steps independently of held-arrow movement. */
export class TravelatorMovement {
  private previousPosition: Position | null = null;
  private activeId: string | null = null;
  private nextStepAt = 0;
  private stopLoop: (() => void) | null = null;
  private loopGeneration = 0;
  private loopEnabled = false;

  constructor(private readonly deps: Dependencies) {}

  get riding(): boolean {
    return this.activeId !== null;
  }

  /** Stop a departing rider while preserving playback for a teleport along this belt. */
  prepareTeleport(destination: Position): void {
    const target = travelatorAt(this.deps.paths(), destination);
    if (!target || target.id !== this.activeId || isTravelatorEntrance(target, destination)) this.cleanup();
  }

  /** Reconcile walking, teleport arrivals, deletion, and changes to a belt. */
  observe(now: number, soundEnabled: boolean): void {
    const position = this.deps.position();
    const path = travelatorAt(this.deps.paths(), position);
    const changed = !this.previousPosition || position.x !== this.previousPosition.x
      || position.y !== this.previousPosition.y || position.z !== this.previousPosition.z;
    if (path && changed && isTravelatorEntrance(path, position) && soundEnabled) this.deps.playEntrance();
    const activeId = activeTravelatorId(path, position, this.activeId);
    if (activeId !== this.activeId) {
      this.activeId = activeId;
      this.nextStepAt = now + this.deps.intervalMs();
      if (activeId && soundEnabled) this.deps.playStart();
    }
    this.previousPosition = { ...position };
    this.setLoopEnabled(soundEnabled && activeId !== null);
  }

  /** Attempt one ordinary validated step, including collision handling. */
  tick(now: number, soundEnabled: boolean): void {
    this.observe(now, soundEnabled);
    if (!this.activeId || now < this.nextStepAt) return;
    const path = travelatorAt(this.deps.paths(), this.deps.position());
    if (!path) return;
    this.nextStepAt = now + this.deps.intervalMs();
    this.deps.move(Math.sign(path.endX - path.startX), Math.sign(path.endY - path.startY), path.id);
    this.observe(now, soundEnabled);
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
