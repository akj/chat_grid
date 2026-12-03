import { hearingRadius } from '../state/gameState';
import type { SpatialAudioPosition, SpatialSampleLoop } from './audioEngine';
import { resolveSpatialMix } from './spatial';

type Peer = SpatialAudioPosition & { id: string; ridingTravelatorId?: string | null };
type Dependencies = {
  startLoop: (source: SpatialAudioPosition, listener: SpatialAudioPosition) => Promise<SpatialSampleLoop | null>;
  canHear: (source: SpatialAudioPosition, listener: SpatialAudioPosition) => boolean;
};
type Rider = {
  beltId: string | null;
  source: SpatialAudioPosition;
  loop: SpatialSampleLoop | null;
  audible: boolean;
  generation: number;
};

/** Keep nearby riders' slide loops positioned at the people riding each belt. */
export class PeerTravelatorAudio {
  private readonly riders = new Map<string, Rider>();

  constructor(private readonly deps: Dependencies) {}

  /** Reconcile movement, listener position, sound muting and current belt geometry. */
  update(peers: Iterable<Peer>, listener: SpatialAudioPosition, enabled: boolean): void {
    const present = new Set<string>();
    for (const peer of peers) {
      present.add(peer.id);
      let rider = this.riders.get(peer.id);
      if (!rider) {
        rider = { beltId: null, source: peer, loop: null, audible: false, generation: 0 };
        this.riders.set(peer.id, rider);
      }
      const beltId = peer.ridingTravelatorId ?? null;
      if (rider.beltId !== beltId) this.stop(rider);
      rider.beltId = beltId;
      rider.source = { x: peer.x, y: peer.y, z: peer.z, acousticZoneId: peer.acousticZoneId };
      const audible = enabled && beltId !== null
        && (resolveSpatialMix({
          dx: peer.x - listener.x, dy: peer.y - listener.y, dz: peer.z - listener.z,
          range: hearingRadius, baseGain: 1,
        })?.gain ?? 0) > 0
        && this.deps.canHear(rider.source, listener);
      if (!audible) this.stop(rider);
      else if (!rider.audible) this.start(rider, listener);
      rider.loop?.updateSource(rider.source);
    }
    for (const [id, rider] of this.riders) {
      if (present.has(id)) continue;
      this.stop(rider);
      this.riders.delete(id);
    }
  }

  /** Release active and pending playback when the world or connection is replaced. */
  cleanup(): void {
    for (const rider of this.riders.values()) this.stop(rider);
    this.riders.clear();
  }

  private stop(rider: Rider): void {
    rider.generation += 1;
    rider.audible = false;
    rider.loop?.stop();
    rider.loop = null;
  }

  private start(rider: Rider, listener: SpatialAudioPosition): void {
    rider.audible = true;
    const generation = ++rider.generation;
    void this.deps.startLoop(rider.source, listener).then((loop) => {
      if (generation !== rider.generation || !rider.audible) {
        loop?.stop();
        return;
      }
      rider.loop = loop;
      loop?.updateSource(rider.source);
    });
  }
}
