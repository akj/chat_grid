import { expect, type Page } from '@playwright/test';
import { addItem, deleteItem, login, pressUntil, status, chatLine, step, trackAudio, trackEmitterMedia, watch, type Watched, test, position, walkTo } from './grid';

/** Reads the player's square with C, as a player would, waiting for a fresh readout. */
async function square(page: Page, app: Watched) {
  const heard = (await app.spoken()).length;
  await page.keyboard.press('c');
  let text = '';
  // Speech groups lines that arrive together, such as reconnect messages, so find the readout within one.
  const readout = /-?\d+, -?\d+, -?\d+, .*Ground floor[.]$/;
  await expect.poll(async () => (text = (await app.spoken()).slice(heard).map(entry => readout.exec(entry)?.[0]).find(Boolean) ?? ''))
    .toMatch(readout);
  return text;
}

async function reconnect(page: Page) {
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.locator('#gameCanvas')).toBeHidden();
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.locator('#gameCanvas')).toBeFocused({ timeout: 15_000 });
}

test('late listener joins an ordinary emitter at the grid playhead', async ({ browser }) => {
  test.setTimeout(90_000);
  const emitter = await browser.newPage();
  const lateListener = await browser.newPage();
  const emitterApp = await watch(emitter);
  const listenerApp = await watch(lateListener);
  const emitterMedia = await trackEmitterMedia(emitter);
  const listenerMedia = await trackEmitterMedia(lateListener);
  await login(emitter);
  await login(lateListener, 'helper');
  const origin = position(emitterApp);
  await Promise.all([
    walkTo(emitter, emitterApp, { x: 8, y: 8 }),
    walkTo(lateListener, listenerApp, { x: 8, y: 8 }),
  ]);
  await lateListener.getByRole('button', { name: 'Disconnect' }).click();
  await expect(lateListener.locator('#gameCanvas')).toBeHidden();
  // The logout can otherwise replace the Add item prompt on the emitter's page.
  await expect(status(emitter)).toHaveText('helper has logged out.');
  await addItem(emitter, 'c', 'clock');

  await expect.poll(async () => (await emitterMedia()).media.some(media => !media.paused && media.duration > 0)).toBe(true);
  const startPacket = emitterApp.received('item_upsert').map(packet => packet.item as {
    id: string; type: string; soundPlayback?: { sequence?: number; elapsedMs?: number };
  }).find(item => item.type === 'clock');
  expect(startPacket?.soundPlayback?.sequence).toBeGreaterThan(0);
  const emitterItemPackets = () => emitterApp.received('item_upsert').filter(packet =>
    (packet.item as { id?: string } | undefined)?.id === startPacket?.id).length;
  const packetCountBeforeLateJoin = emitterItemPackets();

  await emitter.waitForTimeout(12_000);
  expect(emitterItemPackets()).toBe(packetCountBeforeLateJoin);
  await lateListener.getByRole('button', { name: 'Connect' }).click();
  await expect(lateListener.locator('#gameCanvas')).toBeFocused({ timeout: 15_000 });
  const itemId = startPacket!.id;
  const latestItem = (app: Watched) => [
    ...app.received('welcome').flatMap(packet => (packet.items as Array<{
      id: string; soundPlayback?: { sequence?: number; elapsedMs?: number };
    }> | undefined) ?? []),
    ...app.received('item_upsert').map(packet => packet.item as {
      id: string; soundPlayback?: { sequence?: number; elapsedMs?: number };
    }),
  ].filter(item => item.id === itemId).at(-1);
  await expect.poll(() => latestItem(listenerApp)?.soundPlayback?.elapsedMs ?? 0).toBeGreaterThan(8_000);
  expect(latestItem(listenerApp)?.soundPlayback?.sequence).toBe(startPacket?.soundPlayback?.sequence);
  await expect.poll(async () => (await listenerMedia()).media.some(media => !media.paused && media.duration > 0)).toBe(true);
  await expect.poll(async () => {
    const first = (await emitterMedia()).media.find(media => !media.paused);
    const second = (await listenerMedia()).media.find(media => !media.paused);
    if (!first || !second) return Number.POSITIVE_INFINITY;
    const duration = Math.min(first.duration, second.duration);
    const difference = Math.abs((first.currentTime % duration) - (second.currentTime % duration));
    return Math.min(difference, duration - difference);
  }).toBeLessThan(0.35);
  const listenerSeekWrites = (await listenerMedia()).seekWrites;
  await lateListener.waitForTimeout(1000);
  expect((await listenerMedia()).seekWrites).toBe(listenerSeekWrites);

  await deleteItem(emitter, 'clock');
  await walkTo(emitter, emitterApp, origin);
  expect(emitterApp.errors).toEqual([]);
  expect(listenerApp.errors).toEqual([]);
});

test('movement, discovery, item sound through layer toggles and deletion, restored position', async ({ browser }) => {
  const mover = await browser.newPage();
  const listener = await browser.newPage();
  const moverApp = await watch(mover);
  const listenerApp = await watch(listener);
  const playing = await trackAudio(listener);
  await login(mover);
  await login(listener, 'helper');

  const moverStart = position(moverApp);
  const listenerStart = position(listenerApp);
  await Promise.all([walkTo(mover, moverApp, { x: 8, y: 8 }), walkTo(listener, listenerApp, { x: 8, y: 8 })]);

  const [x, y, z] = (await square(mover, moverApp)).split(', ').map(Number);
  await step(mover, moverApp, 'ArrowRight');
  const moved = await square(mover, moverApp);
  expect(moved).toBe(`${x + 1}, ${y}, ${z}, Ground floor.`);
  await addItem(mover, 'c', 'clock');
  const placed = await chatLine(mover).innerText();
  const speechCount = (await moverApp.spoken()).length;
  await step(mover, moverApp, 'ArrowLeft');
  await step(mover, moverApp, 'ArrowRight');
  await expect.poll(async () => (await moverApp.spoken()).slice(speechCount).some(text => /\bclock\b/.test(text))).toBe(true);
  await expect(chatLine(mover)).toHaveText(placed);
  await mover.keyboard.press('i');
  await expect(status(mover)).toContainText('clock, here');

  // The listener hears the clock, and the item layer silences and restores it.
  await expect.poll(playing).toBe(1);
  await listener.keyboard.press('2');
  await expect(status(listener)).toHaveText('item layer off.');
  await expect.poll(playing).toBe(0);
  await listener.keyboard.press('2');
  await expect(status(listener)).toHaveText('item layer on.');
  await expect.poll(playing).toBe(1);

  // Deleting the item while it plays stops it for the listener.
  await deleteItem(mover, 'clock');
  await expect(chatLine(listener)).toHaveText('tester deleted clock (clock).');
  await expect.poll(playing).toBe(0);

  await reconnect(mover);
  expect(await square(mover, moverApp)).toBe(moved);
  await Promise.all([walkTo(mover, moverApp, moverStart), walkTo(listener, listenerApp, listenerStart)]);
  expect(moverApp.errors).toEqual([]);
  expect(listenerApp.errors).toEqual([]);
});

test('repeated movement, overlapping item sounds and reconnects leave no audio playing', async ({ browser }) => {
  const player = await browser.newPage();
  const listener = await browser.newPage();
  const playerApp = await watch(player);
  const listenerApp = await watch(listener);
  const playing = await trackAudio(listener);
  await login(player);
  await login(listener, 'helper');
  const playerStart = position(playerApp);
  const listenerStart = position(listenerApp);
  await Promise.all([walkTo(player, playerApp, { x: 9, y: 8 }), walkTo(listener, listenerApp, { x: 9, y: 8 })]);
  // The Switch preset announces each use, which the listener counts below.
  await player.keyboard.press('Shift+A');
  await expect(status(player)).toContainText('Add item.');
  await pressUntil(player, 's', 'Switch, preset.');
  await player.keyboard.press('Enter');
  await expect(chatLine(player)).toHaveText(/^You placed Switch/);
  const widgetSquare = position(playerApp);
  await step(player, playerApp, 'ArrowRight');
  await addItem(player, 'c', 'clock');
  await step(player, playerApp, 'ArrowLeft');
  await expect.poll(playing).toBeGreaterThan(0);

  for (let cycle = 0; cycle < 3; cycle++) {
    await step(player, playerApp, 'ArrowRight');
    await step(player, playerApp, 'ArrowLeft');
    expect(position(playerApp)).toEqual(widgetSquare);
    // The widget has a short use cooldown, so a use right after the last may be refused.
    await expect(async () => {
      await player.keyboard.press('Enter');
      await expect.poll(async () => (await listenerApp.spoken()).filter(text => text.startsWith('tester turns')).length,
        { timeout: 1000 }).toBe(cycle + 1);
    }).toPass({ timeout: 10_000 });
    await reconnect(player);
    await reconnect(listener);
  }
  await deleteItem(player, 'widget');
  await step(player, playerApp, 'ArrowRight');
  await deleteItem(player, 'clock');
  await expect.poll(playing, { timeout: 10_000 }).toBe(0);
  await Promise.all([walkTo(player, playerApp, playerStart), walkTo(listener, listenerApp, listenerStart)]);
  expect(playerApp.errors).toEqual([]);
  expect(listenerApp.errors).toEqual([]);
});
