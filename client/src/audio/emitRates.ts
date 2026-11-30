import curve from './emit-rates.json';

/** Presentation-only mapping shared with the native audio renderer. */
function playbackRate(raw: unknown): number {
  const value = Number(raw);
  const control = Number.isFinite(value)
    ? Math.max(curve.controlMin, Math.min(curve.controlMax, value)) : curve.controlNeutral;
  return control <= curve.controlNeutral
    ? curve.rateMin + (control - curve.controlMin) / (curve.controlNeutral - curve.controlMin) * (curve.rateNeutral - curve.rateMin)
    : curve.rateNeutral + (control - curve.controlNeutral) / (curve.controlMax - curve.controlNeutral) * (curve.rateMax - curve.rateNeutral);
}

export function resolveEmitRates(
  params: Record<string, unknown>, globals: Record<string, unknown>,
): { playbackRate: number; preservePitch: boolean } {
  const speed = playbackRate(params.emitSoundSpeed ?? globals.emitSoundSpeed ?? curve.controlNeutral);
  const tempo = playbackRate(params.emitSoundTempo ?? globals.emitSoundTempo ?? curve.controlNeutral);
  return {
    playbackRate: Math.max(curve.playbackMin, Math.min(curve.playbackMax, speed * tempo)),
    preservePitch: Math.abs(speed - curve.rateNeutral) < curve.preservePitchEpsilon,
  };
}
