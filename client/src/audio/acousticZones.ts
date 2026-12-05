import { type WorldItem } from '../state/gameState';
import { resolveWorldItemSourcePosition } from './worldItemPosition';
import { acousticBarrierMix, OPEN_AIR_LOWPASS_HZ, type AcousticMix } from './acoustics';

type Phase = NonNullable<WorldItem['elevatorAcousticPhase']>;
type Transition = { phase: Phase; receivedAtMs: number };

/** Returns the acoustic zone occupied by a user standing on a floor. */
export function floorAcousticZoneId(z: number): string {
  return `floor:${z}`;
}

/** Returns the acoustic zone occupied by a passenger in an elevator cabin. */
export function elevatorAcousticZoneId(itemId: string): string {
  return `elevator:${itemId}`;
}

/** Locate a held sound in its carrier's acoustic zone and a placed sound at its nearest emitting height. */
export function worldItemAcousticZoneId(item: WorldItem, state: {
  player: { id: string | null; z: number; acousticZoneId: string };
  peers: ReadonlyMap<string, { acousticZoneId: string }>;
}): string {
  if (item.carrierId) {
    const carrier = item.carrierId === state.player.id ? state.player : state.peers.get(item.carrierId);
    if (carrier) return carrier.acousticZoneId;
  }
  return floorAcousticZoneId(resolveWorldItemSourcePosition(item, state.player.z).z);
}

function parseElevatorZone(zoneId: string): string | null {
  return zoneId.startsWith('elevator:') ? zoneId.slice('elevator:'.length) || null : null;
}

/** Tracks local door progress and resolves transmission between acoustic zones. */
export class AcousticZoneRuntime {
  private cabinBarrier = { soundTransmission: 0, occlusionLowpassHz: OPEN_AIR_LOWPASS_HZ };

  setCabinBarrier(barrier: { soundTransmission: number; occlusionLowpassHz: number }): void {
    this.cabinBarrier = barrier;
  }

  private readonly transitions = new Map<string, Transition>();

  sync(items: Iterable<WorldItem>, nowMs = performance.now()): void {
    const validIds = new Set<string>();
    for (const item of items) {
      if (item.type !== 'elevator') continue;
      validIds.add(item.id);
      const phase = item.elevatorAcousticPhase;
      const previous = this.transitions.get(item.id);
      if (!phase) this.transitions.delete(item.id);
      else if (previous?.phase !== phase) this.transitions.set(item.id, { phase, receivedAtMs: nowMs });
    }
    for (const itemId of this.transitions.keys()) {
      if (!validIds.has(itemId)) this.transitions.delete(itemId);
    }
  }

  doorTransmission(item: WorldItem, nowMs = performance.now()): number {
    const state = String(item.params.state ?? 'idle');
    if (state === 'door_open') return 1;
    const transition = this.transitions.get(item.id);
    if (!transition || transition.phase.state !== state) return 0;
    const { phase, receivedAtMs } = transition;
    const progress = Math.min(1, Math.max(0, phase.elapsedMs + nowMs - receivedAtMs) / phase.durationMs);
    if (state === 'opening' || state === 'arriving') return progress;
    if (state === 'closing') return 1 - progress;
    return 0;
  }

  mix(listenerZoneId: string, sourceZoneId: string, items: Map<string, WorldItem>, nowMs = performance.now()): AcousticMix {
    if (listenerZoneId === sourceZoneId) return { gain: 1, lowpassHz: OPEN_AIR_LOWPASS_HZ };
    const listener = this.zoneMix(listenerZoneId, items, nowMs);
    const source = this.zoneMix(sourceZoneId, items, nowMs);
    return { gain: listener.gain * source.gain, lowpassHz: Math.min(listener.lowpassHz, source.lowpassHz) };
  }

  private zoneMix(zoneId: string, items: Map<string, WorldItem>, nowMs: number): AcousticMix {
    if (zoneId.startsWith('floor:')) return { gain: 1, lowpassHz: OPEN_AIR_LOWPASS_HZ };
    const item = this.cabin(zoneId, items);
    return item ? acousticBarrierMix(this.cabinBarrier.soundTransmission, this.cabinBarrier.occlusionLowpassHz, 1 - this.doorTransmission(item, nowMs))
      : { gain: 0, lowpassHz: OPEN_AIR_LOWPASS_HZ };
  }

  /** Keep known cabins connected so distance can reveal sound while they pass a landing. */
  canTransmit(listenerZoneId: string, sourceZoneId: string, items: Map<string, WorldItem>): boolean {
    return listenerZoneId === sourceZoneId || (this.zoneConnects(listenerZoneId, items) && this.zoneConnects(sourceZoneId, items));
  }

  private zoneConnects(zoneId: string, items: Map<string, WorldItem>): boolean {
    return zoneId.startsWith('floor:') || this.cabin(zoneId, items) !== undefined;
  }

  private cabin(zoneId: string, items: Map<string, WorldItem>): WorldItem | undefined {
    const id = parseElevatorZone(zoneId);
    const item = id ? items.get(id) : undefined;
    return item?.type === 'elevator' ? item : undefined;
  }
}
