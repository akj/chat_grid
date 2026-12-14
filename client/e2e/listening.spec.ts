import { expect, test } from '@playwright/test';
import { appendFile, readFile } from 'node:fs/promises';
import { position, watch } from './grid';
import { startLab } from '../listening/server';

// The Lab opens the grid in a fresh tab. Keep the browser's default autoplay policy.
test.use({ launchOptions: { args: ['--mute-audio'] }, permissions: [] });

test('a listening verdict, its measurement and its notes belong to the reviewed run', async ({ page }, info) => {
  const file = info.outputPath('listening.jsonl');
  const lab = await startLab(['footsteps'], file);
  try {
    // Exercise both replays with Firefox's offline audio API surface.
    await page.addInitScript(() => { Reflect.deleteProperty(OfflineAudioContext.prototype, 'suspend'); });
    await page.goto(lab.url);
    await page.getByRole('link', { name: 'Footsteps crossing in front of you' }).press('Enter');
    const play = page.getByRole('button', { name: 'Play from start' });
    await expect(play).toBeVisible();
    await expect(page.locator('[aria-live="polite"]')).toContainText('Audio ready. Automatic check');
    // Observe each playback separately so ignoring a second Play cannot look like a restart.
    const sources = await page.evaluateHandle(() => {
      const states: string[] = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        start.apply(this, args);
        const index = states.push('playing') - 1;
        this.addEventListener('ended', () => { states[index] = 'ended'; });
      };
      return states;
    });
    await play.press('Enter');
    await expect.poll(() => sources.jsonValue()).toEqual(['playing']);
    await play.press('Enter');
    await expect.poll(() => sources.jsonValue(), { timeout: 1500 }).toEqual(['ended', 'playing']);
    await page.getByRole('button', { name: 'Stop', exact: true }).press('Space');
    await expect.poll(() => sources.jsonValue(), { timeout: 1500 }).toEqual(['ended', 'ended']);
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
    // Playwright evaluations can grant user activation. Let the new tab report
    // its own progress before inspecting focus or running anything in the tab.
    await page.context().addInitScript(() => {
      const connect = AudioContext.prototype.createMediaElementSource;
      AudioContext.prototype.createMediaElementSource = function (element) {
        const source = connect.call(this, element);
        let start: number | undefined;
        const advancing = () => {
          if (!element.src.endsWith('/sounds/clock.ogg') || element.paused || this.state !== 'running') return;
          start ??= element.currentTime;
          if (element.currentTime === start) return;
          element.removeEventListener('timeupdate', advancing);
          console.debug('Clock advanced in a running audio context');
        };
        element.addEventListener('timeupdate', advancing);
        return source;
      };
    });
    const opened = page.waitForEvent('popup');
    await page.getByRole('link', { name: /Open temporary grid/ }).press('Enter');
    const grid = await opened;
    await grid.waitForEvent('console', {
      predicate: message => message.text() === 'Clock advanced in a running audio context',
      timeout: 10_000,
    });
    await expect(grid.locator('#gameCanvas')).toBeFocused();
    await expect(grid.locator('#authUsername')).toHaveValue('tester');
    // Reconnect with the network observer installed before the first packet.
    const app = await watch(grid);
    await grid.reload();
    await expect(grid.locator('#gameCanvas')).toBeFocused();
    expect(app.received('auth_result').at(-1)).toMatchObject({ role: 'user' });
    const { x, y, z } = position(app);
    expect(app.received('welcome').at(-1)?.items).toContainEqual(expect.objectContaining({
      type: 'clock', x: x + 2, y, z,
    }));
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
      expect((await request.get(endpoint, { headers: { host: 'elsewhere.example' } })).status()).toBe(403);
      expect((await request.post(endpoint, { headers: { origin: other }, data })).status()).toBe(403);
      expect((await request.post(endpoint.replace(origin, other), { headers: { origin: other }, data })).status()).toBe(404);
      expect((await request.post(endpoint, { headers: { origin }, data: { ...data, scenario: 'unknown' } })).status()).toBe(400);
      expect((await request.post(endpoint, { headers: { origin }, data })).ok()).toBe(true);
      await page.goto(first.url.replace(origin, other));
      await expect(page.getByRole('alert')).toHaveText('Could not load tests. Open the current run link.');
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

test('a broken final record leaves earlier and later results readable', async ({ request }, info) => {
  const file = info.outputPath('interrupted.jsonl');
  const lab = await startLab([], file);
  try {
    const { origin, searchParams } = new URL(lab.url);
    const endpoint = origin + '/__listening/' + searchParams.get('run');
    const save = (notes: string) => request.post(endpoint, {
      headers: { origin }, data: { scenario: 'clock', verdict: 'Unsure', notes },
    });
    expect((await save('Before')).ok()).toBe(true);
    await appendFile(file, '{"missingRun":true}\n{"at":');
    const history = await request.get(endpoint);
    expect(history.ok()).toBe(true);
    expect((await history.json()).results).toMatchObject([{ notes: 'Before' }]);
    expect((await save('After')).ok()).toBe(true);
    expect((await (await request.get(endpoint)).json()).results).toMatchObject([{ notes: 'After' }, { notes: 'Before' }]);
  } finally { await lab.close(); }
});
