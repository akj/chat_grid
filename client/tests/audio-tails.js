// Development-only regression using real Web Audio rendering.
import { offlineEngine, renderDelayedFootstep, rms } from '../listening/replays.ts';
import { AudioEngine } from '../src/audio/audioEngine.ts';
import { configureSourceEnvironments } from '../src/audio/environmentGraph.ts';
import { environmentBusPool } from '../src/audio/environmentBus.ts';
import { configureSourceOutputLayers, refreshSourceOutputLayers } from '../src/audio/sourceOutput.ts';
import { sourceRegistry } from '../src/audio/sourceRegistry.ts';

const rate = 48000;
const stage = (effect, value) => ({ effect, value, amount: 0, bypass: false });
const location = { x: 0, y: 0, z: 0, acousticZoneId: 'floor:0', acousticAnchorId: 'sound:tail-test' };

async function render({ route, effects, cancel, sibling = false, centered = false, footstep = false, repeat = false, seconds = 2, lateWindow, sourceX = 0, overlap = false, cutoff = 20000, tone = false }) {
  const context = new OfflineAudioContext(2, rate * seconds, rate);
  let buffer;
  if (footstep) {
    const response = await fetch('/sounds/steps/default/step-1.ogg');
    if (!response.ok) throw new Error('Bundled footstep unavailable');
    buffer = await context.decodeAudioData(await response.arrayBuffer());
  } else {
    buffer = context.createBuffer(1, rate * .2, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = .5 * Math.sin(2 * Math.PI * (tone ? 4000 : 440) * i / rate) * (tone ? 1 : Math.sin(Math.PI * i / data.length) ** 2);
  }
  const quiet = context.createBuffer(1, buffer.length, buffer.sampleRate);
  let world = true;
  configureSourceOutputLayers(layer => layer !== 'world' || world);
  configureSourceEnvironments(() => ({
    source: route === 'source' || route === 'both' ? { id: 'test:source', revision: 'one', effects } : undefined,
    listener: route === 'listener' || route === 'both' ? { id: 'test:listener', revision: 'one', effects } : undefined,
  }));
  const audio = await offlineEngine(context);
  audio.getSampleBuffer = async url => url === 'quiet' ? quiet : buffer;
  audio.setSpatialTransmissionResolver(() => ({ gain: 1, lowpassHz: cutoff }));
  const controller = new AbortController();
  let playback;
  if (centered) await audio.playLocalWorldSample('pulse', 1, {}, footstep);
  else playback = await audio.startOwnedSpatialSample('pulse', { ...location, x: sourceX, itemId: footstep ? undefined : 'pulse' }, () => location, 1, 20, controller.signal);
  const second = overlap && await audio.startOwnedSpatialSample('pulse', { ...location, itemId: 'second' }, () => location, 1, 20, new AbortController().signal);
  if (sibling) await audio.startOwnedSpatialSample('quiet', { ...location, itemId: 'quiet' }, () => location, 1, 20, new AbortController().signal);
  // An immediate update must not replace a fresh step's short attack with the movement fade.
  if (footstep && !centered) audio.updateSpatialSamples(location);
  const pausedAt = buffer.duration + .05;
  const pause = context.suspend(pausedAt);
  const rendering = context.startRendering();
  await pause;
  await new Promise(resolve => setTimeout(resolve, 0));
  const liveAfterInput = sourceRegistry(context).sources.size;
  let repeatAt, reused;
  if (repeat) {
    // Let the idle route fade for 100 ms of audio time, before its wall-clock retirement.
    const next = context.suspend(context.currentTime + .1);
    await context.resume();
    await next;
    const pool = environmentBusPool(context);
    const idle = pool.size;
    repeatAt = context.currentTime;
    await audio.playLocalWorldSample('pulse', 1, {}, true);
    // A fresh output destination would need a second listener bus.
    reused = idle === 1 && pool.size === 1;
  }
  if (cancel === 'abort') controller.abort();
  if (cancel === 'owner') sourceRegistry(context).releaseOwner('pulse');
  if (cancel === 'disconnect') audio.cleanupLocalWorldAudio();
  if (cancel === 'layer') {
    world = false; refreshSourceOutputLayers(); audio.cleanupLocalWorldSamples();
    world = true; refreshSourceOutputLayers();
    await audio.playLocalWorldSample('quiet', 1, {});
  }
  await context.resume();
  const rendered = await rendering;
  if (!sibling && !centered) await playback.finished;
  if (second) await second.finished;
  const resourcesAfterRetirement = sourceRegistry(context).sources.size;
  // Offline contexts have finished their complete audio timeline. Explicitly
  // release silent siblings/centered test owners without waiting on wall timers.
  for (const owner of new Set([...sourceRegistry(context).sources.values()].map(source => source.ownerId))) sourceRegistry(context).releaseOwner(owner);
  environmentBusPool(context).dispose();
  return { reused, repeatAttack: repeat && rms(rendered, repeatAt, repeatAt + .03),
    attack: rms(rendered, 0, .03), input: rms(buffer, 0, .03),
    duration: buffer.duration, liveAfterInput, early: rms(rendered, .05, Math.min(.18, buffer.duration)),
    left: rms(rendered, .05, .18, 0), right: rms(rendered, .05, .18, 1),
    late: rms(rendered, ...(lateWindow ?? [
      effects[0]?.effect === 'delay' ? (route === 'both' ? 1.01 : .51) : buffer.duration + .08,
      effects[0]?.effect === 'delay' ? (route === 'both' ? 1 : .5) + Math.min(buffer.duration - .01, .18) : buffer.duration + .25])),
    resourcesAfterRetirement,
    resourcesAfterCleanup: sourceRegistry(context).sources.size };
}

// Exercise the real master and layer routing, including a saved mono preference
// and two live changes on a single uninterrupted sound.
async function renderOutput(ui) {
  const context = new OfflineAudioContext(2, rate, rate);
  const audio = new AudioEngine();
  audio.setOutputMode('mono');
  let playback;
  const native = window.AudioContext;
  const resume = context.resume.bind(context);
  try {
    window.AudioContext = function () { return context; };
    context.resume = async () => {}; // Offline rendering starts only after graph setup.
    await audio.ensureContext();
    const buffer = context.createBuffer(ui ? 2 : 1, rate, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = .4 * Math.sin(2 * Math.PI * 440 * i / rate);
    audio.getSampleBuffer = async () => buffer;
    if (ui) await audio.playSample('left-only');
    else {
      configureSourceEnvironments(() => ({ listener: { id: 'room', revision: '1', effects: [stage('reverb', 50)] } }));
      playback = await audio.startLoopingSpatialSample('center', location, location, 1, 20);
    }
  } finally {
    window.AudioContext = native;
    context.resume = resume;
  }
  const stereo = context.suspend(.3);
  const mono = context.suspend(.7);
  const rendering = context.startRendering();
  await stereo;
  audio.setOutputMode('stereo');
  await context.resume();
  await mono;
  audio.setOutputMode('mono');
  await context.resume();
  const result = await rendering;
  const left = result.getChannelData(0), right = result.getChannelData(1);
  const difference = start => {
    let energy = 0;
    for (let i = start * rate; i < (start + .1) * rate; i++) energy += (left[i] - right[i]) ** 2;
    return energy;
  };
  playback?.stop();
  return { saved: difference(.1), stereo: difference(.5), toggled: difference(.8),
    early: rms(result, .1, .2), late: rms(result, .8, .9) };
}

window.runMonoChecks = async () => {
  const results = [];
  for (const ui of [true, false]) {
    const mix = await renderOutput(ui);
    results.push({ case: ui ? 'mono UI sample' : 'mono listener reverb', ...mix,
      passed: mix.saved === 0 && mix.toggled === 0 && mix.stereo > .001 && mix.early > .001 && mix.late > .001 });
  }
  return results;
};

export async function runAudioTailChecks() {
  const results = [];
  for (const route of ['source', 'listener']) {
    for (const [effect, value] of [['delay', 50], ['echo', 20], ['reverb', 10]]) {
      const result = await render({ route, effects: [stage(effect, value)] });
      const passed = result.liveAfterInput === 1 && result.late > .00001 && result.resourcesAfterCleanup === 0
        && (effect !== 'delay' || result.early < .000001);
      results.push({ case: `${route} ${effect} natural end`, passed, ...result });
    }
  }
  for (const cancel of ['abort', 'owner']) {
    const result = await render({ route: 'listener', effects: [stage('delay', 50)], cancel, sibling: true });
    results.push({ case: `${cancel} with shared-profile sibling`, passed: result.late < .000001, ...result });
  }
  for (const cancel of ['layer', 'disconnect']) {
    const result = await render({ route: 'listener', effects: [stage('delay', 50)], cancel, centered: true });
    results.push({ case: `${cancel} during centered tail`, passed: result.late < .000001, ...result });
  }
  const serial = await render({ route: 'both', effects: [stage('delay', 50)] });
  results.push({ case: 'serial source and listener delay', passed: serial.late > .00001 && serial.early < .000001, ...serial });
  const local = await render({ effects: [], footstep: true, centered: true });
  const remote = await render({ effects: [], footstep: true });
  const repeatStep = () => render({ route: 'listener', effects: [stage('low_pass', 10)], footstep: true, centered: true, repeat: true });
  let repeated = await repeatStep();
  if (!repeated.reused) repeated = await repeatStep();
  results.push({ case: 'local, nearby and repeated footsteps preserve the first 30 ms',
    passed: local.input > 0 && local.attack > local.input * .6 && Math.abs(local.attack / remote.attack - 1) < .01
      && repeated.reused && repeated.liveAfterInput === 0 && repeated.attack > 0 && Math.abs(repeated.repeatAttack / repeated.attack - 1) < .01,
    reused: repeated.reused, first: repeated.attack, second: repeated.repeatAttack,
    local: local.attack, remote: remote.attack, input: local.input });
  const open = await render({ effects: [], tone: true });
  const blocked = await render({ effects: [], tone: true, cutoff: 800 });
  results.push({ case: 'a 4 kHz tone starts behind the barrier',
    passed: open.attack > 0 && blocked.attack > 0 && blocked.attack < open.attack * .06,
    open: open.attack, blocked: blocked.attack });
  const { early, late, measurement } = await renderDelayedFootstep();
  results.push({ case: 'bundled footstep delayed', passed: measurement.passed, early, late });
  for (const [effect, route, seconds, lateWindow] of [
    ['echo', 'source', 8, [1.32, 1.46]],
    ['reverb', 'listener', 5.5, [1.2, 1.4]],
  ]) {
    const result = await render({ route, effects: [stage(effect, 100)], seconds, lateWindow });
    results.push({ case: `${route} ${effect} tail beyond 500 ms`,
      passed: result.late > .00001 && result.resourcesAfterRetirement === 0, ...result });
  }
  const dry = await render({ route: 'none', effects: [], lateWindow: [.3, .5] });
  const east = await render({ route: 'none', effects: [], sourceX: 5, lateWindow: [.3, .5] });
  results.push({ case: 'source to the east plays louder on the right', passed: east.right > 1.5 * east.left && Math.abs(dry.left - dry.right) < dry.left * .05, ...east });
  const overlapping = await render({ route: 'none', effects: [], overlap: true, lateWindow: [.3, .5] });
  results.push({ case: 'overlapping samples sum and both retire', passed: overlapping.early > 1.5 * dry.early
    && overlapping.late < .000001 && overlapping.resourcesAfterRetirement === 0, ...overlapping });
  document.querySelector('#results').textContent = JSON.stringify(results, null, 2);
  return results;
}
window.runAudioTailChecks = runAudioTailChecks;
document.querySelector('#run').onclick = runAudioTailChecks;

async function navigation(cue, cancel) {
  const context = new OfflineAudioContext(2, rate * 3, rate);
  const room = { id: 'local', revision: 'one', effects: [stage('delay', 50), stage('echo', 40)] };
  configureSourceOutputLayers(() => true);
  configureSourceEnvironments(() => ({ source: room, listener: room }));
  const audio = new AudioEngine();
  Object.assign(audio, { audioCtx: context, sfxGainNode: context.destination });
  const east = cue === 'Locate';
  if (east) audio.sfxLocate({ x: 10, y: 0, z: 0 });
  else audio.sfxTileDiscoveryPing(false, [{ dx: -1, dy: 0, dz: 0 }]);

  // Pause after both possible tone durations, before the first echo at 283 ms.
  const pause = context.suspend(.25);
  const rendering = context.startRendering();
  await pause;
  if (cancel) audio.cleanupLocalWorldAudio();
  await context.resume();
  const rendered = await rendering;
  const near = east ? 1 : 0;
  const early = rms(rendered, .005, .08, near);
  const far = rms(rendered, .005, .08, 1 - near);
  const gap = rms(rendered, .22, .24, near);
  const echo = rms(rendered, .29, .35, near);
  const remaining = sourceRegistry(context).sources.size;
  return { case: cue + (cancel ? ' cancelled' : '') + ' in a delayed room', early, far, gap, echo, remaining,
    passed: early > .01 && early > 2 * far && gap < .000001 && (cancel ? echo < .000001 : echo > .001) && remaining === 0 };
}

window.runNavigationChecks = async () => [
  await navigation('Locate', false), await navigation('Discovery', false), await navigation('Locate', true),
];
