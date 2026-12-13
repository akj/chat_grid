import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { position, trackEmitterMedia, watch } from './grid';
import { startLab } from '../listening/server';

test('a listening verdict, its measurement and its notes belong to the reviewed run', async ({ page }, info) => {
  const file = info.outputPath('listening.jsonl');
  const lab = await startLab(['footsteps'], file);
  try {
    await page.goto(lab.url);
    await page.getByRole('link', { name: 'Footsteps crossing in front of you' }).press('Enter');
    await page.getByRole('button', { name: 'Play from start' }).press('Enter');
    await page.getByRole('button', { name: 'Stop', exact: true }).press('Space');
    await page.getByRole('radio', { name: 'Fail' }).check();
    await page.getByRole('textbox', { name: /Notes/ }).fill('A click at the center.\n<again>');
    await page.getByRole('button', { name: 'Save result' }).press('Enter');
    await expect(page.getByRole('status')).toContainText(/saved/i);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Back to tests' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Chat Grid Listening Lab' })).toBeVisible();
    await expect(page.getByText('A click at the center. <again>')).toBeVisible();
    await page.getByRole('link', { name: 'Footstep after a half-second delay' }).press('Enter');
    await page.getByRole('radio', { name: 'Pass' }).check();
    await page.getByRole('button', { name: 'Save result' }).press('Enter');
    await expect(page.getByRole('status')).toHaveText('Pass. Result saved.');
    const rows = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      run: { id: new URL(lab.url).searchParams.get('run') },
      scenario: 'footsteps', verdict: 'Fail', notes: 'A click at the center.\n<again>', measurement: { passed: true },
    });
    expect(rows[1]).toMatchObject({ scenario: 'delayed-footstep', verdict: 'Pass', notes: '', measurement: { passed: true } });
  } finally { await lab.close(); }
});

test('the clock link signs the listener in and puts the grid in keyboard focus', async ({ page }, info) => {
  const lab = await startLab(['clock'], info.outputPath('clock.jsonl'));
  try {
    await page.goto(lab.url);
    await page.getByRole('link', { name: 'Walk past a ticking clock' }).press('Enter');
    const opened = page.waitForEvent('popup');
    await page.getByRole('link', { name: /Open temporary grid/ }).press('Enter');
    const grid = await opened;
    await expect(grid.locator('#gameCanvas')).toBeFocused({ timeout: 15_000 });
    await expect(grid.locator('#authUsername')).toHaveValue('tester');
    // Reload with the network and media observers installed before the first packet.
    const app = await watch(grid);
    const clock = await trackEmitterMedia(grid);
    await grid.reload();
    await expect(grid.locator('#gameCanvas')).toBeFocused();
    expect(app.received('auth_result').at(-1)).toMatchObject({ role: 'user' });
    const { x, y, z } = position(app);
    expect(app.received('welcome').at(-1)?.items).toContainEqual(expect.objectContaining({
      type: 'clock', x: x + 2, y, z,
    }));
    await expect.poll(async () => (await clock()).media.some(item => !item.paused && item.currentTime > 0)).toBe(true);
    expect(await page.context().cookies()).toEqual([]);
    await grid.close();
  } finally { await lab.close(); }
});

test('runs share history but only same-origin reviews for this run clear its queue', async ({ page, request }, info) => {
  const file = info.outputPath('shared.jsonl');
  const first = await startLab(['clock'], file);
  try {
    const second = await startLab(['clock'], file);
    try {
      const { origin, searchParams } = new URL(first.url);
      const endpoint = origin + '/__listening/' + searchParams.get('run');
      const other = new URL(second.url).origin;
      const data = { scenario: 'clock', verdict: 'Unsure', notes: 'Try a slower walk.' };
      expect((await request.post(endpoint, { headers: { origin: other }, data })).status()).toBe(403);
      expect((await request.post(endpoint.replace(origin, other), { headers: { origin: other }, data })).status()).toBe(404);
      expect((await request.post(endpoint, { headers: { origin }, data: { ...data, scenario: 'unknown' } })).status()).toBe(400);
      expect((await request.post(endpoint, { headers: { origin }, data })).ok()).toBe(true);
      await page.goto(second.url);
      await expect(page.getByRole('heading', { name: 'Awaiting review' })).toBeVisible();
      await expect(page.getByText('Try a slower walk.')).toBeVisible();
      await page.goto(first.url);
      await expect(page.getByText('Try a slower walk.')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Awaiting review' })).toBeHidden();
      expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject(data);
    } finally { await second.close(); }
  } finally { await first.close(); }
});
