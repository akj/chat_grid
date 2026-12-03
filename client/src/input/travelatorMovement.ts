type Dependencies = {
  position: () => { ridingTravelatorId?: string | null };
  startLoop: () => Promise<(() => void) | null>;
};

/** Present canonical boarding and looping audio; the server owns belt movement. */
export class TravelatorPresentation {
  private activeId: string | null = null;
  private stopLoop: (() => void) | null = null;
  private loopGeneration = 0;
  private loopEnabled = false;

  constructor(private readonly deps: Dependencies) {}

  get riding(): boolean {
    return this.activeId !== null;
  }

  /** Reconcile walking, teleport arrivals, deletion, and changes to a belt. */
  observe(soundEnabled: boolean): void {
    this.activeId = this.deps.position().ridingTravelatorId ?? null;
    this.setLoopEnabled(soundEnabled && this.activeId !== null);
  }

  /** Stop playback immediately when the session or world is replaced. */
  cleanup(): void {
    this.activeId = null;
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
