/** Gain and low-pass filtering contributed by world geometry. */
export type AcousticMix = { gain: number; lowpassHz: number };

export const OPEN_AIR_LOWPASS_HZ = 20_000;

/** Blend a partially open barrier using the same gain and cutoff curve as walls. */
export function acousticBarrierMix(transmission: number, lowpassHz: number, strength = 1): AcousticMix {
  const amount = Math.max(0, Math.min(1, strength));
  const cutoff = Math.max(20, Math.min(OPEN_AIR_LOWPASS_HZ, lowpassHz));
  return {
    gain: 1 - amount * (1 - Math.max(0, Math.min(1, transmission))),
    lowpassHz: OPEN_AIR_LOWPASS_HZ * ((cutoff / OPEN_AIR_LOWPASS_HZ) ** amount),
  };
}

/** Clamp an acoustic mix before applying it to Web Audio nodes. */
export function normalizeAcousticMix(mix: AcousticMix): AcousticMix {
  return {
    gain: Math.max(0, Math.min(1, Number.isFinite(mix.gain) ? mix.gain : 1)),
    lowpassHz: Math.max(20, Math.min(OPEN_AIR_LOWPASS_HZ, Number.isFinite(mix.lowpassHz) ? mix.lowpassHz : OPEN_AIR_LOWPASS_HZ)),
  };
}

/** Smoothly apply an acoustic cutoff without clicks during movement. */
export function applyAcousticLowpass(audioCtx: AudioContext, filter: BiquadFilterNode, lowpassHz: number): void {
  filter.frequency.setTargetAtTime(
    Math.max(20, Math.min(OPEN_AIR_LOWPASS_HZ, lowpassHz)),
    audioCtx.currentTime,
    0.02,
  );
}
