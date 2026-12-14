import type { Replay } from './scenarios';

const rate = 48_000;
const listener = { x: 0, y: 0, z: 0, acousticZoneId: 'floor:0' };

export function rms(buffer: AudioBuffer, start: number, end: number, channel = 0) {
  const data = buffer.getChannelData(channel);
  const from = Math.floor(start * buffer.sampleRate), to = Math.floor(end * buffer.sampleRate);
  let energy = 0;
  for (let i = from; i < to; i++) energy += data[i] ** 2;
  return Math.sqrt(energy / (to - from));
}

// Inject the offline clock on this engine only. Playback still decodes the
// bundled samples and runs the client's spatial and environmental processing.
export async function offlineEngine(context: OfflineAudioContext, output: AudioNode = context.destination) {
  const { AudioEngine } = await import('../src/audio/audioEngine');
  const audio = new AudioEngine();
  Object.assign(audio, {
    audioCtx: context, sfxGainNode: output, worldGainNode: output,
    ensureContext: async () => {},
  });
  return audio;
}

const crossing = [-3, -2, -1, 0, 1, 2, 3].map((x, index) => ({ x, start: .6 + index * .42 }));

async function renderSteps(scenario: 'crossing' | 'delayed') {
  const { configureSourceEnvironments } = await import('../src/audio/environmentGraph');
  const { WORLD_FOOTSTEP_GAIN } = await import('../src/audio/worldAudio');
  const delayed = scenario === 'delayed';
  const context = new OfflineAudioContext(2, rate * (delayed ? 2 : 4), rate);
  const steps = delayed ? [{ x: 0, start: 0 }] : crossing;
  configureSourceEnvironments(source => source.acousticAnchorId === 'lab:delayed' ? {
    source: { id: 'lab:delay', revision: 'one', effects: [{ effect: 'delay', value: 50, amount: 0, bypass: false }] },
  } : {});

  const controller = new AbortController();
  try {
    await Promise.all(steps.map(async (step, index) => {
      // Space the rendered steps on the audio clock. Firefox cannot pause an offline render.
      const output = context.createDelay(4);
      // Keep stereo while the queued sound drains after its source disconnects.
      output.channelCountMode = 'explicit';
      output.delayTime.value = step.start;
      output.connect(context.destination);
      const audio = await offlineEngine(context, output);
      const url = `/sounds/steps/default/step-${index + 1}.ogg`;
      const position = {
        ...listener, x: step.x, y: delayed ? 0 : 1,
        acousticAnchorId: delayed ? 'lab:delayed' : `lab:${index}`,
      };
      const playback = await audio.startOwnedSpatialSample(url, position, () => listener,
        WORLD_FOOTSTEP_GAIN, 6, controller.signal);
      if (!playback) throw new Error(`Could not play footstep ${index + 1}.`);
      audio.updateSpatialSamples(listener);
    }));

    // Where supported, let the 355 ms input retire before checking the 500 ms tail.
    const pause = delayed && context.suspend?.(.41);
    const rendering = context.startRendering();
    if (pause) {
      await pause;
      await new Promise(resolve => setTimeout(resolve, 0));
      await context.resume();
    }
    return await rendering;
  } finally {
    controller.abort();
  }
}

async function renderCrossing() {
  const buffer = await renderSteps('crossing');
  const sides = crossing.map(({ start }) => {
    const left = rms(buffer, start, start + .36, 0);
    const right = rms(buffer, start, start + .36, 1);
    if (!(Math.max(left, right) > .00001)) return 'silent';
    if (Math.min(left, right) <= .00001) return 'missing channel';
    return left > 1.1 * right ? 'left' : right > 1.1 * left ? 'right' : 'center';
  });
  const passed = sides.join(' ') === 'left left left center right right right';
  return { buffer, measurement: { passed, detail: `Channel balance was ${sides.join(', ')}.` } };
}

export async function renderDelayedFootstep() {
  const buffer = await renderSteps('delayed');
  const early = Math.max(rms(buffer, 0, .5, 0), rms(buffer, 0, .5, 1));
  const late = Math.min(rms(buffer, .51, .68, 0), rms(buffer, .51, .68, 1));
  const quiet = early < .000001;
  const audible = late > .00001;
  const passed = quiet && audible;
  const detail = !quiet ? 'Sound arrived before half a second.'
    : !audible ? 'The delayed step was missing from one or both channels.'
    : 'Both channels were quiet for half a second, then played the step.';
  return { buffer, early, late, measurement: { passed, detail } };
}

export const replays = [
  {
    id: 'footsteps', title: 'Footsteps crossing in front of you',
    instructions: 'Listen for seven footsteps moving from left to right. The fourth should be centered.',
    render: renderCrossing,
  },
  {
    id: 'delayed-footstep', title: 'Footstep after a half-second delay',
    instructions: 'Listen for half a second of silence followed by one centered footstep.',
    render: renderDelayedFootstep,
  },
] satisfies Replay[];
