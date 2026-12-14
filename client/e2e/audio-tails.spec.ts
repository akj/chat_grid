import { expect } from '@playwright/test';
import { test } from './grid';

type TailResult = { case: string; passed: boolean } & Record<string, unknown>;

test('the crossing replay distinguishes a centered footstep from a missing one', async ({ page }) => {
  await page.goto('/tests/audio-tails.html');
  const results = await page.evaluate(async () => {
    const modulePath = '/listening/replays.ts';
    const { replays }: typeof import('../listening/replays') = await import(modulePath);
    const crossing = replays.find(replay => replay.id === 'footsteps')!;
    const healthy = await crossing.render();

    // Simulate a dropped step in the browser's rendered output.
    const render = OfflineAudioContext.prototype.startRendering;
    OfflineAudioContext.prototype.startRendering = async function () {
      const buffer = await render.call(this);
      for (const channel of [0, 1]) buffer.getChannelData(channel).fill(0, 1.8 * buffer.sampleRate, 2.25 * buffer.sampleRate);
      return buffer;
    };
    const missing = await crossing.render();
    return { healthy: healthy.measurement, missing: missing.measurement };
  });
  expect(results.healthy?.passed).toBe(true);
  expect(results.healthy?.detail).toContain('left, left, left, center, right, right, right');
  expect(results.missing?.passed).toBe(false);
  expect(results.missing?.detail).toContain('left, left, left, silent, right, right, right');
});

test('mono combines both channels after listener reverb and for UI samples', async ({ page }) => {
  await page.goto('/tests/audio-tails.html');
  const results = await page.evaluate(() => (window as unknown as { runMonoChecks(): Promise<TailResult[]> }).runMonoChecks());
  expect(results).toHaveLength(2);
  for (const { case: name, passed, ...measured } of results) {
    expect.soft(passed, `${name}: ${JSON.stringify(measured)}`).toBe(true);
  }
});

// The cases live in tests/audio-tails.js so the interactive page and CI share them.
test('native Web Audio tails and cleanup', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/tests/audio-tails.html');
  const results = await page.evaluate(() => (window as unknown as { runAudioTailChecks(): Promise<TailResult[]> }).runAudioTailChecks());
  expect(results).toHaveLength(18);
  for (const { case: name, passed, ...measured } of results) {
    expect.soft(passed, `${name}: ${JSON.stringify(measured)}`).toBe(true);
  }
  expect(errors).toEqual([]);
});

test('navigation tones keep direction and echo without room delay', async ({ page }) => {
  await page.goto('/tests/audio-tails.html');
  const results = await page.evaluate(() => (window as unknown as { runNavigationChecks(): Promise<TailResult[]> }).runNavigationChecks());
  expect(results).toHaveLength(3);
  for (const { case: name, passed, ...measured } of results) {
    expect.soft(passed, `${name}: ${JSON.stringify(measured)}`).toBe(true);
  }
});
