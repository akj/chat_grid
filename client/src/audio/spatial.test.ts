import { describe, expect, it, vi } from 'vitest';
import { configureSpatialAudio, createSpatialPanner, disconnectSpatialPanner, resolveSpatialMix, SPATIAL_TIME_CONSTANT_SECONDS, updateSpatialPanner } from './spatial';
import VOICE_PRESENTATION from './voicePresentation.json';

function param(initial = 0) {
  return { value: initial, setTargetAtTime: vi.fn(function (this: { value: number }, value: number) { this.value = value; }) };
}
function context() {
  const ctx = {
    currentTime: 0,
    listener: {
      forwardX: param(), forwardY: param(), forwardZ: param(-1),
      upX: param(), upY: param(1), upZ: param(),
    },
    createPanner: () => ({
      context: ctx, positionX: param(), positionY: param(), positionZ: param(),
      disconnect: vi.fn(),
    }),
  };
  return ctx as unknown as AudioContext;
}

describe('shared spatial renderer', () => {
  it('uses the shared voice near-field definition and preserves normal far falloff', () => {
    const adjacent = resolveSpatialMix({
      dx: 1, dy: 0, range: 10,
      nearFieldDistance: VOICE_PRESENTATION.nearFieldDistance,
      nearFieldGain: VOICE_PRESENTATION.nearFieldGain,
    })!;
    const farVoice = resolveSpatialMix({
      dx: 3, dy: 0, range: 10,
      nearFieldDistance: VOICE_PRESENTATION.nearFieldDistance,
      nearFieldGain: VOICE_PRESENTATION.nearFieldGain,
    })!;
    const farWorld = resolveSpatialMix({ dx: 3, dy: 0, range: 10 })!;
    expect(adjacent.gain).toBe(VOICE_PRESENTATION.nearFieldGain);
    expect(farVoice.gain).toBeCloseTo(farWorld.gain);
    expect(farVoice.gain).toBeLessThan(VOICE_PRESENTATION.nearFieldGain);
  });

  it('switches existing and future sources without browser distance attenuation', () => {
    const ctx = context();
    const panner = createSpatialPanner(ctx);
    updateSpatialPanner(panner, resolveSpatialMix({ dx: 4, dy: 2, dz: 3, range: 15 }));
    expect(panner.panningModel).toBe('equalpower');
    expect(panner.rolloffFactor).toBe(0);
    configureSpatialAudio(ctx, 'hrtf', 'stereo', 0);
    expect(panner.panningModel).toBe('HRTF');
    expect(createSpatialPanner(ctx).panningModel).toBe('HRTF');
    expect([panner.positionX.value, panner.positionY.value, panner.positionZ.value]).toEqual([4, 3, -2]);
  });

  it.each(['item', 'ambiance'] as const)('preserves stereo inside a %s and restores HRTF outside', (source) => {
    const ctx = context();
    const panner = createSpatialPanner(ctx, source);
    const center = resolveSpatialMix({ dx: 0, dy: 0, range: 8 });
    updateSpatialPanner(panner, center);
    configureSpatialAudio(ctx, 'hrtf', 'stereo', 90);
    expect(panner.panningModel).toBe('equalpower');
    expect(panner.channelCount).toBe(2);
    updateSpatialPanner(panner, resolveSpatialMix({ dx: 0, dy: 0, dz: 1, range: 8 }));
    expect(panner.panningModel).toBe('HRTF');
    updateSpatialPanner(panner, center);
    expect(panner.panningModel).toBe('equalpower');
    const voice = createSpatialPanner(ctx);
    updateSpatialPanner(voice, center);
    expect(voice.panningModel).toBe('HRTF');
  });

  it.each([0, 45, 90, 135, 180, 225, 270, 315])('rotates an east source smoothly for heading %s', (heading) => {
    const ctx = context();
    const panner = createSpatialPanner(ctx);
    const mix = resolveSpatialMix({ dx: 5, dy: 0, range: 15 })!;
    updateSpatialPanner(panner, mix);
    configureSpatialAudio(ctx, 'hrtf', 'stereo', heading);
    const angle = heading * Math.PI / 180;
    expect(panner.positionX.value).toBeCloseTo(5 * Math.cos(angle));
    expect(panner.positionZ.value).toBeCloseTo(-5 * Math.sin(angle));
    expect(panner.positionX.setTargetAtTime).toHaveBeenLastCalledWith(
      expect.any(Number), ctx.currentTime, SPATIAL_TIME_CONSTANT_SECONDS,
    );
    expect(ctx.listener.forwardX.setTargetAtTime).not.toHaveBeenCalled();
    configureSpatialAudio(ctx, 'standard', 'stereo', heading);
    expect(panner.positionX.value).toBeCloseTo(Math.sin(mix.pan * Math.PI / 2));
    expect(panner.positionY.value).toBe(0);
    expect(panner.positionZ.value).toBeCloseTo(-Math.cos(mix.pan * Math.PI / 2));
  });

  it.each([
    { name: 'right', dx: 1, dy: 0, range: 15, expectedPan: Math.sin(Math.PI / 30) },
    { name: 'left', dx: -1, dy: 0, range: 15, expectedPan: -Math.sin(Math.PI / 30) },
    { name: 'front', dx: 0, dy: 1, range: 15, expectedPan: 0 },
    { name: 'back', dx: 0, dy: -1, range: 15, expectedPan: 0 },
    { name: 'right at a shorter range', dx: 1, dy: 0, range: 10, expectedPan: Math.sin(Math.PI / 20) },
    { name: 'right at a longer range', dx: 1, dy: 0, range: 20, expectedPan: Math.sin(Math.PI / 40) },
  ])('preserves legacy normalized pan for one square $name', ({ dx, dy, range, expectedPan }) => {
    const ctx = context();
    const panner = createSpatialPanner(ctx);
    const mix = resolveSpatialMix({ dx, dy, range })!;

    expect(mix.pan).toBeCloseTo(expectedPan);
    updateSpatialPanner(panner, mix);
    expect(panner.positionX.value).toBeCloseTo(Math.sin(expectedPan * Math.PI / 2));
    expect(panner.positionY.value).toBe(0);
    expect(panner.positionZ.value).toBeCloseTo(-Math.cos(expectedPan * Math.PI / 2));
  });

  it('restores the same source between standard and HRTF modes', () => {
    const ctx = context();
    const panner = createSpatialPanner(ctx);
    const mix = resolveSpatialMix({ dx: 1, dy: 0, range: 15 })!;
    updateSpatialPanner(panner, mix);
    const standardPosition = [panner.positionX.value, panner.positionY.value, panner.positionZ.value];

    configureSpatialAudio(ctx, 'hrtf', 'stereo', 90);
    expect(panner.positionX.value).toBeCloseTo(0);
    expect(panner.positionY.value).toBe(0);
    expect(panner.positionZ.value).toBeCloseTo(-1);
    configureSpatialAudio(ctx, 'standard', 'stereo', 90);
    expect([panner.positionX.value, panner.positionY.value, panner.positionZ.value]).toEqual(standardPosition);
  });

  it('keeps co-located sounds centered throughout turns and restores spatial audio after mono', () => {
    const ctx = context();
    const held = createSpatialPanner(ctx);
    updateSpatialPanner(held, resolveSpatialMix({ dx: 0, dy: 0, range: 15 }));
    for (const heading of [45, 90, 135, 180, 225, 270, 315, 0]) {
      configureSpatialAudio(ctx, 'hrtf', 'stereo', heading);
      expect(held.positionX.value).toBe(0);
      expect(held.positionZ.value).toBe(-1);
    }
    const remote = createSpatialPanner(ctx);
    updateSpatialPanner(remote, resolveSpatialMix({ dx: -4, dy: -6, range: 15 }));
    configureSpatialAudio(ctx, 'hrtf', 'mono', 90);
    expect(remote.panningModel).toBe('equalpower');
    expect(remote.channelCount).toBe(1);
    expect(remote.positionX.value).toBe(0);
    expect(remote.positionZ.value).toBe(-1);
    configureSpatialAudio(ctx, 'hrtf', 'stereo', 90);
    expect(remote.panningModel).toBe('HRTF');
    expect(remote.channelCount).toBe(2);
    expect(remote.positionX.value).toBeCloseTo(6);
    expect(remote.positionZ.value).toBeCloseTo(4);
  });

  it('smooths turns without requiring listener orientation AudioParams', () => {
    const ctx = context();
    const setOrientation = vi.fn();
    Object.defineProperty(ctx, 'listener', { value: { setOrientation } });
    const panner = createSpatialPanner(ctx);
    updateSpatialPanner(panner, resolveSpatialMix({ dx: 5, dy: 0, range: 15 }));
    for (const heading of [0, 90, 180, 270, 45]) {
      expect(() => configureSpatialAudio(ctx, 'hrtf', 'stereo', heading)).not.toThrow();
    }
    expect(setOrientation).not.toHaveBeenCalled();
    expect(panner.positionX.value).toBeCloseTo(5 / Math.sqrt(2));
    expect(panner.positionZ.value).toBeCloseTo(-5 / Math.sqrt(2));
    expect(panner.panningModel).toBe('HRTF');
    expect(createSpatialPanner(ctx).panningModel).toBe('HRTF');
  });

  it('stops updating disposed sources', () => {
    const ctx = context();
    const panner = createSpatialPanner(ctx);
    disconnectSpatialPanner(panner);
    configureSpatialAudio(ctx, 'hrtf', 'stereo', 180);
    expect(panner.disconnect).toHaveBeenCalledOnce();
    expect(panner.panningModel).toBe('equalpower');
  });

  it('includes height in range and preserves horizontal distances', () => {
    expect(resolveSpatialMix({ dx: 0, dy: 0, dz: 40, range: 15 })).toBeNull();
    expect(resolveSpatialMix({ dx: 3, dy: 4, range: 15 })!.distance).toBe(5);
  });

  it('applies directional cones in the horizontal plane while height affects range', () => {
    const directional = { enabled: true, facingDeg: 0, coneDeg: 120, rearGain: 0.4 };
    const horizontal = resolveSpatialMix({ dx: 10, dy: 0, range: 20, directional })!;
    const elevated = resolveSpatialMix({ dx: 8, dy: 0, dz: 6, range: 20, directional })!;
    expect(elevated.distance).toBe(10);
    expect(elevated.gain).toBeCloseTo(horizontal.gain);
    expect(elevated.gain).toBeLessThan(resolveSpatialMix({ dx: 8, dy: 0, range: 20, directional })!.gain);
  });

  it('does not apply horizontal cone attenuation directly above or below a source', () => {
    const directional = { enabled: true, facingDeg: 180, coneDeg: 60, rearGain: 0 };
    const overhead = resolveSpatialMix({ dx: 0, dy: 0, dz: 8, range: 20, directional })!;
    const overheadOmni = resolveSpatialMix({ dx: 0, dy: 0, dz: 8, range: 20 })!;
    expect(overhead.gain).toBeCloseTo(overheadOmni.gain);
    expect(overhead.distance).toBe(8);
  });
});
