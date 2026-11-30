import { HEARING_RADIUS } from '../state/gameState';
import { isTravelatorEntrance, travelatorAt, type TravelatorPath } from '../input/travelatorMovement';
import type { SpatialAudioPosition, SpatialSampleLoop } from './audioEngine';
import { resolveSpatialMix } from './spatial';

type Peer = SpatialAudioPosition & { id: string; ridingTravelatorId?: string | null };
type Dependencies = {
  playStart: (source: SpatialAudioPosition) => void;
  startLoop: (source: SpatialAudioPosition, listener: SpatialAudioPosition) => Promise<SpatialSampleLoop | null>;
  canHear: (source: SpatialAudioPosition, listener: SpatialAudioPosition) => boolean;
};
type Rider = {
  beltId: string | null;
  path: TravelatorPath | undefined;
  source: SpatialAudioPosition;
  loop: SpatialSampleLoop | null;
  audible: boolean;
  generation: number;
};

/** Keep nearby riders' slide loops positioned at the people riding each belt. */
export class PeerTravelatorAudio {
  private readonly riders = new Map<string, Rider>();
  private previousPaths: TravelatorPath[] = [];

  constructor(private readonly deps: Dependencies) {}

  /** Reconcile movement, listener position, sound muting and current belt geometry. */
  update(peers: Iterable<Peer>, paths: Iterable<TravelatorPath>, listener: SpatialAudioPosition, enabled: boolean): void {
    const belts = [...paths];
    if (belts.length === 0) {
      this.cleanup();
      return;
    }
    const geometryChanged = belts.length !== this.previousPaths.length
      || belts.some((belt, index) => belt !== this.previousPaths[index]);
    this.previousPaths = belts;
    const present = new Set<string>();
    for (const peer of peers) {
      present.add(peer.id);
      let rider = this.riders.get(peer.id);
      const isNew = !rider;
      if (!rider) {
        rider = { beltId: null, path: undefined, source: peer, loop: null, audible: false, generation: 0 };
        this.riders.set(peer.id, rider);
      }
      const stationary = !isNew && !geometryChanged && rider.source.x === peer.x && rider.source.y === peer.y && rider.source.z === peer.z;
      const path = stationary ? rider.path : travelatorAt(belts, peer);
      rider.path = path;
      const beltId = !peer.acousticZoneId.startsWith('elevator:') && path && path.id === peer.ridingTravelatorId ? path.id : null;
      const boarded = beltId !== null && rider.beltId !== beltId;
      if (rider.beltId !== beltId) this.stop(rider);
      rider.beltId = beltId;
      rider.source = { x: peer.x, y: peer.y, z: peer.z, acousticZoneId: peer.acousticZoneId };
      const audible = enabled && beltId !== null
        && (resolveSpatialMix({
          dx: peer.x - listener.x, dy: peer.y - listener.y, dz: peer.z - listener.z,
          range: HEARING_RADIUS, baseGain: 1,
        })?.gain ?? 0) > 0
        && this.deps.canHear(rider.source, listener);
      if (boarded && audible) this.deps.playStart(rider.source);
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
    this.previousPaths = [];
  }

  /** Stop a departing loop while retaining a teleport between active belt squares. */
  prepareTeleport(peerId: string, destination: SpatialAudioPosition, paths: Iterable<TravelatorPath>): void {
    const rider = this.riders.get(peerId);
    if (!rider) return;
    const path = travelatorAt(paths, destination);
    if (path?.id === rider.beltId && !isTravelatorEntrance(path, destination)) return;
    this.stop(rider);
    rider.beltId = null;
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
