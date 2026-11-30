import { expect, it } from 'vitest';
import { resolveEmitRates } from './emitRates';

it('matches the speed/tempo curve and pitch-preservation gate', () => {
  expect(resolveEmitRates({}, {})).toEqual({ playbackRate: 1, preservePitch: true });
  expect(resolveEmitRates({ emitSoundTempo: 100 }, {})).toEqual({ playbackRate: 2, preservePitch: true });
  expect(resolveEmitRates({ emitSoundSpeed: 100 }, {})).toEqual({ playbackRate: 2, preservePitch: false });
  expect(resolveEmitRates({ emitSoundSpeed: -20, emitSoundTempo: -1 }, {})).toEqual({ playbackRate: 0.25, preservePitch: false });
  expect(resolveEmitRates({ emitSoundSpeed: 1000, emitSoundTempo: 1000 }, {})).toEqual({ playbackRate: 4, preservePitch: false });
  expect(resolveEmitRates({ emitSoundTempo: null }, { emitSoundTempo: 100 }).playbackRate).toBe(2);
  expect(resolveEmitRates({ emitSoundSpeed: '50', emitSoundTempo: '100' }, {}).playbackRate).toBe(2);
});
