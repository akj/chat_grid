import { expect, type Page } from '@playwright/test';
import { chatLine, deleteItem, login, makePlaylist, position, pressUntil, setTesterRole, status, test, walkTo, watch } from './grid';

async function openImport(page: Page) {
  await page.keyboard.press('Shift+A');
  await expect(status(page)).toContainText('Add item.');
  await pressUntil(page, 'i', 'Import template.');
  await page.keyboard.press('Space');
  await expect(status(page)).toHaveText('Paste text exported with Export template to check it, then place a new copy here that you own.');
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Edit Import template.');
}

test('an exported wheel imports for another account, and rules need rule rights', async ({ page, browser }) => {
  test.slow();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write', 'microphone']);
  const exporter = await watch(page);
  await login(page, 'helper');
  // Other scenarios can leave tester without rule-writing permission.
  await setTesterRole(page, exporter, 'admin');
  const start = position(exporter);
  await walkTo(page, exporter, { x: 12, y: 3 });
  await page.keyboard.press('Shift+A');
  await expect(status(page)).toContainText('Add item.');
  await pressUntil(page, 'w', 'Wheel, preset.');
  await page.keyboard.press('Enter');
  await expect(chatLine(page)).toHaveText(/^You placed wheel \(widget\) at 12, 3, /);

  await page.keyboard.press('z');
  await expect(status(page)).toContainText('Items.');
  await pressUntil(page, 'e', 'Export template');
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Template for wheel is ready. Copy it with Control+C.');
  await expect(page.locator('#gameCanvas')).toBeFocused();
  await page.keyboard.press('Control+A');
  await expect(status(page)).toHaveText('Template selected.');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('x');
  await page.keyboard.press('Control+X');
  await page.keyboard.press('Control+V');
  await page.keyboard.press('Control+C');
  await expect(status(page)).toHaveText('copied');
  const exported = exporter.received('item_template_result').at(-1)!;
  const text = String(exported.text);
  expect(JSON.parse(text)).toMatchObject({ version: 1, type: 'widget', title: 'wheel', params: { rules: [{ id: 'spin' }] } });
  expect(text).not.toContain('authorId');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  // A blocked clipboard must not announce success to a builder sharing text.
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', { value: () => Promise.reject(new Error('Denied')) });
  });
  await page.keyboard.press('Control+C');
  await expect(status(page)).toHaveText('Could not copy. Check clipboard access and try again.');
  await page.keyboard.press('Escape');
  await expect(status(page)).toHaveText('Closed.');

  const importerPage = await browser.newPage();
  const importer = await watch(importerPage);
  await login(importerPage, 'tester');
  const importerStart = position(importer);
  await walkTo(importerPage, importer, { x: 14, y: 5 });
  await openImport(importerPage);
  await importerPage.keyboard.press('Control+V');
  await expect(status(importerPage)).toHaveText('pasted');
  await importerPage.keyboard.press('Enter');
  await expect(status(importerPage)).toHaveText(
    /^Place wheel, a widget, at 14, 5, \d+, .+\? It has 1 rule and 1 variable\. No\.$/,
  );
  await expect(importerPage.locator('#gameCanvas')).toBeFocused();
  await expect.poll(importer.spoken).toContain('Place wheel, a widget, at 14, 5, 0, Ground floor? It has 1 rule and 1 variable. No.');
  // No returns to the same text, so a builder can check it before placing.
  await importerPage.keyboard.press('Enter');
  await expect(status(importerPage)).toHaveText('Not placed. Back to Import template.');
  await importerPage.keyboard.press('Enter');
  await expect(status(importerPage)).toHaveText(/^Place wheel, a widget, at 14, 5, .+ No[.]$/);
  // An admin revokes rule rights after the preview. Confirming must not place the item.
  await page.bringToFront();
  await setTesterRole(page, exporter, 'user');
  await importerPage.bringToFront();
  expect(importer.sent('item_template').map(packet => packet.action)).toEqual(['preview', 'preview']);
  await importerPage.keyboard.press('ArrowDown');
  await expect(status(importerPage)).toHaveText('Yes');
  await importerPage.keyboard.press('Enter');
  await expect(status(importerPage)).toHaveText('You do not have permission to add item rules or variables.');
  expect(importer.received('item_template_result').at(-1)).toMatchObject({ action: 'import', ok: false });
  await page.bringToFront();
  await setTesterRole(page, exporter, 'admin');
  await importerPage.bringToFront();
  // Retry the preserved draft with restored rights.
  await importerPage.keyboard.press('Enter');
  await expect(status(importerPage)).toHaveText(/^Place wheel, a widget, at 14, 5, .+ No[.]$/);
  await importerPage.keyboard.press('ArrowDown');
  await importerPage.keyboard.press('Enter');
  await expect(chatLine(importerPage)).toHaveText(/^You placed wheel \(widget\) at 14, 5, /);
  const imports = importer.sent('item_template');
  expect(imports.map(packet => packet.action)).toEqual(['preview', 'preview', 'import', 'preview', 'import']);
  expect(imports.map(packet => packet.text)).toEqual([text, text, text, text, text]);
  const placed = importer.received('item_template_result').at(-1)!;
  expect(placed).toMatchObject({ action: 'import', ok: true });
  const original = exporter.received('item_upsert').map(packet => packet.item as { id: string; title: string })
    .find(item => item.title === 'wheel')!;
  const copy = importer.received('item_upsert').map(packet => packet.item as { id: string; createdByName: string })
    .find(item => item.id === placed.itemId)!;
  expect(copy.createdByName).toBe('tester');
  expect(copy.id).not.toBe(original.id);

  // The imported rules run for their new owner on use, not on import.
  await importerPage.keyboard.press('Enter');
  await expect(chatLine(importerPage)).toHaveText('You spin wheel.');

  for (const [owner, app, back] of [[importerPage, importer, importerStart], [page, exporter, start]] as const) {
    await owner.bringToFront();
    await owner.keyboard.press('z');
    await expect(status(owner)).toContainText('Items.');
    await pressUntil(owner, 'd', 'Delete item');
    await owner.keyboard.press('Enter');
    await expect(status(owner)).toHaveText('Delete wheel? No.');
    await owner.keyboard.press('ArrowDown');
    await expect(status(owner)).toHaveText('Yes');
    await owner.keyboard.press('Enter');
    await expect(chatLine(owner)).toHaveText('You deleted wheel (widget).');
    await walkTo(owner, app, back);
    expect(app.errors).toEqual([]);
  }
});

test('losing the highlighted Import row cannot place the neighboring preset', async ({ page, browser }) => {
  const admin = await watch(page);
  await login(page, 'helper');
  await setTesterRole(page, admin, 'admin');
  const builder = await browser.newPage();
  const app = await watch(builder);
  await login(builder, 'tester');
  await builder.keyboard.press('Shift+A');
  await expect(status(builder)).toContainText('Add item.');
  await pressUntil(builder, 'i', 'Import template.');
  await page.bringToFront();
  await setTesterRole(page, admin, 'maker');
  try {
    await expect.poll(() => app.received('auth_permissions').at(-1)?.role).toBe('maker');
    await builder.bringToFront();
    const heard = (await app.spoken()).length;
    await builder.keyboard.press('Insert');
    await builder.keyboard.press('Enter');
    await expect.poll(async () => (await app.spoken()).slice(heard)).toContain('Import template is no longer available. Wheel, preset.');
    expect(app.sent('item_add')).toEqual([]);
    expect(app.sent('item_template')).toEqual([]);
    await expect(builder.locator('#gameCanvas')).toBeFocused();
    await builder.keyboard.press('Escape');
  } finally {
    await page.bringToFront();
    await setTesterRole(page, admin, 'admin');
  }
});

test('a preview goes stale when another builder adds the playlist it was missing', async ({ page, browser }) => {
  test.slow();
  const admin = await watch(page);
  await login(page, 'helper');
  await setTesterRole(page, admin, 'admin');
  const builder = await browser.newPage();
  await builder.context().grantPermissions(['clipboard-read', 'clipboard-write', 'microphone']);
  const app = await watch(builder);
  await login(builder, 'tester');
  // A widget needs a rule before it can be used, and using it plays its use sound.
  const text = JSON.stringify({ version: 1, type: 'widget', title: 'Jukebox', params: {
    useSound: { name: 'Stale mix', kind: 'playlist' },
    rules: [{ id: 'play', when: { kind: 'used' }, actions: [{ kind: 'say', args: { text: 'Now playing.', who: 'actor' } }] }],
  } });
  await builder.evaluate(value => navigator.clipboard.writeText(value), text);
  await openImport(builder);
  await builder.keyboard.press('Control+V');
  await expect(status(builder)).toHaveText('pasted');
  await builder.keyboard.press('Enter');
  await expect(status(builder)).toHaveText(/Use sound has no unique available match[.] Importing without the playlist Stale mix[.] No[.]$/);

  // The other builder saves a playlist of that name while the confirmation is open.
  await page.bringToFront();
  await makePlaylist(page, 'Stale mix');
  const playlist = (admin.received('sound_library_update').at(-1)!.sounds as { id: string; name: string }[])
    .find(sound => sound.name === 'Stale mix')!;

  // Yes confirms the preview that said the sound would be left out, so nothing is placed.
  await builder.bringToFront();
  await builder.keyboard.press('ArrowDown');
  await expect(status(builder)).toHaveText('Yes');
  await builder.keyboard.press('Enter');
  await expect(status(builder)).toHaveText("This template's preview is out of date. Check it again before placing it.");
  expect(app.received('item_template_result').at(-1)).toMatchObject({ action: 'import', ok: false });
  const jukeboxes = () => app.received('item_upsert').map(packet => packet.item as { id: string; title: string; params: { useSound?: string } })
    .filter(item => item.title === 'Jukebox');
  expect(jukeboxes()).toEqual([]);

  // The draft is still there. Checking it again describes the playlist that will be used.
  await builder.keyboard.press('Enter');
  await expect(status(builder)).toHaveText(/Use sound will use the local playlist Stale mix[.] No[.]$/);
  await builder.keyboard.press('ArrowDown');
  await builder.keyboard.press('Enter');
  await expect(chatLine(builder)).toHaveText(/^You placed Jukebox \(widget\) at /);
  const requests = app.sent('item_template');
  expect(requests.map(packet => packet.action)).toEqual(['preview', 'import', 'preview', 'import']);
  const previews = app.received('item_template_result').filter(packet => packet.action === 'preview');
  expect(requests[1].previewToken).toBe(previews[0].previewToken);
  expect(requests[3].previewToken).toBe(previews[1].previewToken);
  expect(previews[1].previewToken).not.toBe(previews[0].previewToken);
  expect(jukeboxes().at(-1)!.params.useSound).toBe(`sound:${playlist.id}`);
  // Using the new item plays one of the playlist's recordings.
  await builder.keyboard.press('Enter');
  await expect.poll(() => app.received('item_use_sound').map(packet => packet.itemId)).toEqual([jukeboxes().at(-1)!.id]);
  expect(String(app.received('item_use_sound')[0].sound)).toMatch(/^[/]sounds[/](clock|roll)/);

  await deleteItem(builder, 'widget');
  // The library still has the saved playlist selected.
  await page.bringToFront();
  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('Stale mix. Preview or stop');
  await pressUntil(page, 'd', 'Delete sound');
  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('Delete Stale mix?');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => admin.received('sound_library_result').map(packet => packet.message)).toContain('Sound removed.');
  expect(app.errors).toEqual([]);
  expect(admin.errors).toEqual([]);
});

test('touch controls copy an exported template with the Copy button', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write', 'microphone']);
  const app = await watch(page);
  await login(page, 'helper');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Show touch controls').check();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.locator('#gameCanvas').focus();
  await page.keyboard.press('Shift+A');
  await expect(status(page)).toContainText('Add item.');
  await pressUntil(page, 'w', 'Wheel, preset.');
  await page.keyboard.press('Enter');
  await expect(chatLine(page)).toHaveText(/^You placed wheel \(widget\) at /);
  await page.keyboard.press('z');
  await expect(status(page)).toContainText('Items.');
  await pressUntil(page, 'e', 'Export template');
  await page.keyboard.press('Enter');

  const field = page.locator('#mobileTextInput');
  await expect(status(page)).toHaveText('Template for wheel is ready. Choose Copy.');
  await expect(field).toBeFocused();
  await expect(field).toHaveAccessibleName('Template');
  await expect(field).not.toBeEditable();
  const copy = page.getByRole('button', { name: 'Copy', exact: true });
  await copy.click();
  await expect(status(page)).toHaveText('copied');
  const text = await field.inputValue();
  expect(JSON.parse(text)).toMatchObject({ version: 1, type: 'widget', title: 'wheel' });
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  // Copying leaves the text open. Cancel closes it and returns to the grid.
  await expect(field).toHaveValue(text);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(status(page)).toHaveText('Closed.');
  await expect(page.locator('#gameCanvas')).toBeFocused();
  await deleteItem(page, 'widget');
  expect(app.errors).toEqual([]);
});
