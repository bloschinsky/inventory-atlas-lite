import fs from 'node:fs';
import { expect, test } from './fixtures.js';
import { createCategory, createItem, unique } from './helpers.js';
import { demoURL } from './environment.js';
import { createDemoFixture } from '../../client/src/demo/fixture.js';

/*
  The Report Generator of the Items page (#130): the Report action beside the selection, the dialog
  made from the list's own query, the bounded server preview, Custom fields, and Copy and Download of
  the complete report, for an administrator, a viewer, a phone, an empty result, and the demo.
*/
const signedOut = { cookies: [], origins: [] };
const phone = { width: 390, height: 844 };
const pad = n => String(n).padStart(3, '0');

async function openItems(page, url = '/items') {
  await page.goto(url);
  // A fresh headless page keeps the pointer at (0, 0), which expands the folded sidebar.
  await page.mouse.move(600, 400);
}
async function openReport(page) {
  await page.getByRole('button', { name: 'Report', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Report Generator' });
  await expect(dialog).toBeVisible();
  return dialog;
}
// The configuration buttons are Tabler button-style radios: the visible label is what a person presses.
const choose = (dialog, name) => dialog.getByText(name, { exact: true }).click();
const preview = dialog => dialog.getByTestId('report-preview');
const previewStatus = dialog => dialog.getByTestId('report-preview-status');
async function download(page, dialog, name) {
  const started = page.waitForEvent('download');
  await dialog.getByRole('button', { name }).click();
  const file = await started;
  return { name: file.suggestedFilename(), text: fs.readFileSync(await file.path(), 'utf8') };
}

// A category of `count` items named "<prefix> 001…", each with a Shelf value, created in parallel.
async function seed(request, prefix, count) {
  const category = await createCategory(request, unique(`${prefix} category`));
  const field = await (await request.post(`/api/categories/${category.id}/fields`, { data: { name: 'Shelf', type: 'text' } })).json();
  const names = Array.from({ length: count }, (_, index) => `${prefix} ${pad(index + 1)}`);
  for (let start = 0; start < count; start += 20) {
    await Promise.all(names.slice(start, start + 20).map((name, offset) => createItem(request, {
      name, category_id: category.id, serial_number: `SN-${pad(start + offset + 1)}`, field_values: { [field.id]: `S${pad(start + offset + 1)}` }
    })));
  }
  return { category, field, names };
}

test('a filtered list of 137 items reports every match in its order, customized, copied, and downloaded', async ({ page, context, request }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const prefix = unique('Rpt');
  const { category, names } = await seed(request, prefix, 137);
  await openItems(page);
  await page.getByLabel('Category').selectOption({ label: category.name });
  await expect(page.getByText('137 items')).toBeVisible();
  // Sorted by name descending, on page 2 of the list: the report keeps the sort but not the page.
  await page.getByRole('button', { name: /^Name/ }).first().click();
  await expect(page.getByRole('link', { name: names[136], exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Page 2 of 12')).toBeVisible();
  const requests = [];
  page.on('request', sent => { if (sent.url().includes('/api/')) requests.push(`${sent.method()} ${new URL(sent.url()).pathname}`); });

  const dialog = await openReport(page);
  await expect(dialog.getByLabel('Report title')).toBeFocused();
  await expect(dialog.getByTestId('report-source')).toContainText('Active items');
  await expect(dialog.getByLabel('All matching records: 137')).toBeChecked();
  await expect(dialog.getByLabel('Standard Report')).toBeChecked();
  await expect(dialog.getByLabel('Format')).toHaveValue('txt');
  await expect(dialog.getByLabel('Layout')).toHaveValue('table');
  await expect(previewStatus(dialog)).toHaveText('Preview of the first 25 of 137 records. Copy and Download include every record.');
  await expect(preview(dialog)).toContainText(names[136]);
  await expect(preview(dialog)).not.toContainText(names[0]);
  // Standard Report shows no sensitive field, so there is no warning.
  await expect(dialog.getByText(/may be private/)).toHaveCount(0);

  // Custom: the Shelf field of the category, moved above Category, and the serial number with its warning.
  await choose(dialog, 'Custom');
  await dialog.getByLabel(/^Shelf/).check();
  await dialog.getByRole('button', { name: 'Move Shelf up' }).click();
  await dialog.getByRole('button', { name: 'Move Shelf up' }).click();
  await dialog.getByRole('button', { name: 'Move Shelf up' }).click();
  await expect(dialog.getByRole('button', { name: 'Move Shelf up' })).toBeFocused();
  await dialog.getByLabel(/^Serial Number/).check();
  await expect(dialog.getByRole('status').filter({ hasText: 'may be private' })).toContainText('Serial Number');
  await dialog.getByLabel('Report title').fill('Shelf audit');
  await expect(preview(dialog)).toContainText('Shelf audit');
  const header = (await preview(dialog).textContent()).split('\n').find(line => line.startsWith('| Name'));
  expect(header.indexOf('Shelf')).toBeLessThan(header.indexOf('Category'));
  expect(header).toContain('Serial Number');

  // Download: every one of the 137 records in the list's order (name descending), fixed-width borders intact.
  await dialog.getByLabel('Width').selectOption('auto');
  await expect(dialog.getByText('Updating the preview…')).toHaveCount(0);
  const txt = await download(page, dialog, 'Download .txt');
  expect(txt.name).toMatch(/^Shelf-audit-\d{4}-\d{2}-\d{2}\.txt$/);
  await expect(dialog.getByRole('status').filter({ hasText: 'Download started' })).toContainText('137 records');
  const rows = txt.text.split('\n').filter(line => line.startsWith(`| ${prefix} `));
  expect(rows.map(line => line.slice(2, 2 + names[0].length))).toEqual([...names].reverse());
  const widths = new Set(txt.text.split('\n').filter(line => /^[|+]/.test(line)).map(line => line.length));
  expect(widths.size).toBe(1);
  expect(rows[0]).toContain('S137');
  expect(rows[0]).toContain('SN-137');

  // Copy Markdown: the complete source, not the preview.
  await dialog.getByLabel('Format').selectOption('md');
  await expect(dialog.getByLabel('Width')).toHaveCount(0);
  await expect(preview(dialog)).toContainText('# Shelf audit');
  await dialog.getByRole('button', { name: 'Copy Report' }).click();
  await expect(dialog.getByRole('status').filter({ hasText: 'Copied the complete report' })).toContainText('137 records');
  // The Windows clipboard hands text back with CRLF line endings.
  const copied = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
  expect(copied.startsWith('# Shelf audit\n')).toBe(true);
  expect(copied).toMatch(/\n\| --- \|/);
  expect(copied.split('\n').filter(line => line.startsWith(`| ${prefix} `))).toHaveLength(137);
  // The report never fetched the inventory as rows: only the report routes and the saved presets were called.
  expect(requests.filter(entry => !entry.startsWith('POST /api/items/report') && entry !== 'GET /api/report-presets')).toEqual([]);

  // Escape closes the dialog; the list keeps its filter, sort, and page, and focus returns to Report.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Report', exact: true })).toBeFocused();
  await expect(page.getByLabel('Category')).toHaveValue(String(category.id));
  await expect(page.getByText('Page 2 of 12')).toBeVisible();
});

test('the report follows the lifecycle view and the search, offers the current page, and guides a table that is too wide', async ({ page, request }) => {
  const prefix = unique('Rlc');
  const { category, names } = await seed(request, prefix, 3);
  const items = (await (await request.get(`/api/items?categoryId=${category.id}&pageSize=10`)).json()).items;
  const retired = items.find(item => item.name === names[1]);
  expect((await request.patch(`/api/items/${retired.id ?? retired.uuid}/lifecycle`, { data: { status: 'retired', reason: 'sold' } })).ok()).toBeTruthy();

  await openItems(page);
  await page.getByLabel('Category').selectOption({ label: category.name });
  await page.getByText('Retired', { exact: true }).click();
  await expect(page.getByRole('link', { name: names[1], exact: true })).toBeVisible();
  // The search typed last is captured at once, even before the list's debounced request answers.
  await page.getByLabel('Search').fill(names[1]);
  let dialog = await openReport(page);
  await expect(dialog.getByTestId('report-source')).toContainText('Retired items');
  await expect(previewStatus(dialog)).toHaveText('The preview shows the complete report: 1 record.');
  await expect(preview(dialog)).toContainText(names[1]);
  await expect(preview(dialog)).not.toContainText(names[0]);
  // Standard adds the status column whenever retired items can be in the report.
  await expect(preview(dialog)).toContainText('Status');
  await expect(dialog.getByLabel(/Current Items page only: page 1 of 1, 1 record/)).toBeVisible();

  // Too many fields for 80 characters: the guidance switches to a width that fits.
  await choose(dialog, 'Custom');
  for (const label of ['Description', 'Location', 'Serial Number', 'Purchase Price', 'Purchase Date', 'Condition Notes', 'Specific location', 'Transferred To']) {
    await dialog.getByLabel(new RegExp(`^${label}`)).check();
  }
  await expect(dialog.getByRole('alert')).toContainText('The table needs at least');
  await expect(dialog.getByRole('button', { name: 'Copy Report' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Use Auto width' }).click();
  await expect(dialog.getByLabel('Width')).toHaveValue('auto');
  await expect(preview(dialog)).toContainText(names[1]);
  await expect(dialog.getByRole('button', { name: 'Copy Report' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(dialog).toBeHidden();

  // A search that matches nothing is explained and still gives a truthful empty report.
  await page.getByLabel('Search').fill(unique('nothing-matches'));
  dialog = await openReport(page);
  await expect(dialog.getByText(/No items match the current search and filters/)).toBeVisible();
  await expect(preview(dialog)).toContainText('No items match this report.');
});

test('a browser without clipboard access gets the complete report selected for copying by hand', async ({ page, request }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }));
  const prefix = unique('Rcb');
  const { category, names } = await seed(request, prefix, 30);
  await openItems(page);
  await page.getByLabel('Category').selectOption({ label: category.name });
  const dialog = await openReport(page);
  await dialog.getByLabel('Layout').selectOption('records');
  await expect(preview(dialog)).toContainText(names[0]);
  await dialog.getByRole('button', { name: 'Copy Report' }).click();
  await expect(dialog.getByRole('alert')).toContainText('The browser did not allow copying');
  const manual = dialog.getByLabel('Complete report text');
  await expect(manual).toBeFocused();
  const text = await manual.inputValue();
  // The preview stopped at 25 records; the manual text holds all 30.
  for (const name of [names[0], names[29]]) expect(text).toContain(name);
});

test.describe('viewer', () => {
  test.use({ storageState: signedOut });

  test('a viewer opens the report from the Items page and downloads it', async ({ page, request }) => {
    const prefix = unique('Rvw');
    const { category, names } = await seed(request, prefix, 2);
    const viewer = { username: `viewer-${Date.now().toString(36)}`, password: 'viewer-e2e-password' };
    expect((await request.post('/api/security/users', { data: { ...viewer, role: 'viewer' } })).ok()).toBeTruthy();
    await page.goto('/items');
    await page.getByLabel('Username').fill(viewer.username);
    await page.getByLabel('Password', { exact: true }).fill(viewer.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/items$/);
    await page.mouse.move(600, 400);
    await expect(page.getByRole('button', { name: 'Move to…' })).toHaveCount(0);
    await page.getByLabel('Category').selectOption({ label: category.name });
    const dialog = await openReport(page);
    await choose(dialog, 'Quick List');
    await expect(preview(dialog)).toContainText(names[1]);
    const file = await download(page, dialog, 'Download .txt');
    expect(file.text).toContain(names[0]);
    expect(file.text).toContain(names[1]);
  });
});

test('on a Ukrainian phone the compact Report action opens a full-screen dialog whose table scrolls sideways', async ({ page, request }) => {
  await page.setViewportSize(phone);
  await page.addInitScript(() => localStorage.setItem('inventory-atlas.locale', 'uk'));
  const prefix = unique('Rph');
  const { category, names } = await seed(request, prefix, 3);
  await page.goto('/items');
  await page.getByLabel('Категорія').selectOption({ label: category.name });
  const action = page.getByRole('button', { name: 'Звіт', exact: true });
  await expect(action).toBeVisible();
  // Only the icon is shown at this width; its name stays available to assistive technology.
  expect((await action.innerText()).trim()).toBe('');
  await action.click();
  const dialog = page.getByRole('dialog', { name: 'Генератор звітів' });
  await expect(dialog).toBeVisible();
  const box = await dialog.locator('.modal-content').boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(phone.width - 1);
  await dialog.getByLabel('Ширина').selectOption('132');
  await expect(preview(dialog)).toContainText(names[0]);
  await expect(preview(dialog)).toContainText('Назва');
  const scroll = await preview(dialog).evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }));
  expect(scroll.scroll).toBeGreaterThan(scroll.client);
  // The page itself never scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  await dialog.getByRole('button', { name: 'Закрити' }).last().click();
  await expect(dialog).toBeHidden();
});

test('the public demo makes the report in the browser without any server request', async ({ page }) => {
  const { items } = createDemoFixture('en');
  const requests = [];
  page.on('request', sent => requests.push(sent.url()));
  await page.goto(`${demoURL}#/items`);
  await page.mouse.move(600, 400);
  const dialog = await openReport(page);
  await expect(preview(dialog)).toContainText('Inventory report');
  const file = await download(page, dialog, 'Download .txt');
  const listed = items.filter(item => file.text.includes(item.name));
  expect(listed.length).toBeGreaterThan(0);
  expect(requests.some(url => url.includes('/api/'))).toBe(false);
});

/*
  Holds the report requests that `match` selects (by their JSON body) until the test releases them,
  and lets every other request through. `held()` waits for the next held request.
*/
async function holdReports(page, match) {
  const queue = [];
  const waiters = [];
  await page.route('**/api/items/report', async route => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    if (!match(body)) return route.continue();
    const entry = { route, body };
    const released = new Promise(resolve => { entry.release = resolve; });
    const waiter = waiters.shift();
    if (waiter) waiter(entry); else queue.push(entry);
    await released;
  });
  return { held: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise(resolve => waiters.push(resolve))) };
}
const isFull = body => !body.preview;
async function watchUnhandledRejections(page) {
  await page.addInitScript(() => {
    window.unhandledRejections = [];
    window.addEventListener('unhandledrejection', event => { window.unhandledRejections.push(String(event.reason)); });
  });
  return () => page.evaluate(() => window.unhandledRejections);
}
// Lets the page finish what a just completed response started before checking that nothing changed.
const settle = page => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)));

const clipboardPaths = {
  'a ClipboardItem write': null,
  'a writeText write': () => { delete window.ClipboardItem; }
};
for (const [label, script] of Object.entries(clipboardPaths)) {
  test(`a copy still running when the dialog closes or the session lapses never reaches the clipboard (${label})`, async ({ page, context, request }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const unhandled = await watchUnhandledRejections(page);
    if (script) await page.addInitScript(script);
    const prefix = unique('Rcl');
    const { category, names } = await seed(request, prefix, 3);
    await openItems(page);
    await page.evaluate(() => navigator.clipboard.writeText('clipboard before'));
    await page.getByLabel('Category').selectOption({ label: category.name });
    const reports = await holdReports(page, isFull);

    // Closed while the complete report is still being generated.
    let dialog = await openReport(page);
    await expect(preview(dialog)).toContainText(names[0]);
    await dialog.getByRole('button', { name: 'Copy Report' }).click();
    let held = await reports.held();
    // The settings are locked while the export runs; closing stays possible.
    await expect(dialog.getByLabel('Format')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // The export was cancelled with its request; if the answer could still arrive, it would change nothing.
    await held.route.continue().catch(() => {});
    held.release();
    await settle(page);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('clipboard before');

    // The session lapses while the report is being generated: the sign-in page, and still nothing copied.
    dialog = await openReport(page);
    await expect(preview(dialog)).toContainText(names[0]);
    await dialog.getByRole('button', { name: 'Copy Report' }).click();
    held = await reports.held();
    await held.route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'AUTH_REQUIRED', params: {} } }) });
    held.release();
    await expect(page).toHaveURL(/\/login/);
    await settle(page);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('clipboard before');
    expect(await unhandled()).toEqual([]);
  });
}

test('a preview answer for settings that changed meanwhile is never shown as the current report', async ({ page, request }) => {
  const prefix = unique('Rst');
  const { category, names } = await seed(request, prefix, 3);
  await openItems(page);
  await page.getByLabel('Category').selectOption({ label: category.name });
  const dialog = await openReport(page);
  await expect(preview(dialog)).toContainText(names[0]);
  await choose(dialog, 'Custom');
  await expect(preview(dialog)).toContainText(names[0]);

  // The preview with the serial number is held; the field is removed before it answers.
  const previews = await holdReports(page, body => Boolean(body.preview) && body.fields?.includes('core:serialNumber'));
  await dialog.getByLabel(/^Serial Number/).check();
  const held = await previews.held();
  await expect(dialog.getByRole('button', { name: 'Copy Report' })).toBeDisabled();
  await dialog.getByLabel(/^Serial Number/).uncheck();
  await held.route.continue().catch(() => {});
  held.release();
  await settle(page);
  // Only the preview of the current settings appears: no serial numbers and no warning about them.
  await expect(preview(dialog)).toContainText(names[0]);
  await expect(preview(dialog)).not.toContainText('SN-');
  await expect(dialog.getByText(/may be private/)).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Copy Report' })).toBeEnabled();
});

test('the result of an export belongs to its settings: a change clears the message and the manual text', async ({ page, request }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }));
  const prefix = unique('Rex');
  const { category, names } = await seed(request, prefix, 3);
  await openItems(page);
  await page.getByLabel('Category').selectOption({ label: category.name });
  const dialog = await openReport(page);
  await expect(preview(dialog)).toContainText(names[0]);
  await dialog.getByRole('button', { name: 'Copy Report' }).click();
  await expect(dialog.getByLabel('Complete report text')).toBeVisible();
  await dialog.getByLabel('Layout').selectOption('records');
  await expect(dialog.getByLabel('Complete report text')).toHaveCount(0);
  await expect(dialog.getByText('The browser did not allow copying')).toHaveCount(0);

  const file = await download(page, dialog, 'Download .txt');
  expect(file.text).toContain(names[2]);
  await expect(dialog.getByText(/Download started/)).toBeVisible();
  await dialog.getByLabel('Format').selectOption('md');
  await expect(dialog.getByText(/Download started/)).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'No file? Show the report text' })).toHaveCount(0);
});

test('the dialog keeps the keyboard inside while the page underneath is inert, also while its fields load', async ({ page, request }) => {
  const prefix = unique('Rkb');
  const { category, names } = await seed(request, prefix, 2);
  await openItems(page);
  await page.getByLabel('Category').selectOption({ label: category.name });
  let release;
  const fields = new Promise(resolve => { release = resolve; });
  await page.route('**/api/items/report/fields', async route => { await fields; await route.continue(); }, { times: 1 });

  await page.getByRole('button', { name: 'Report', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Report Generator' });
  await expect(dialog.getByText('Loading the report fields…')).toBeVisible();
  const closeX = dialog.getByRole('button', { name: 'Close' }).first();
  await expect(closeX).toBeFocused();
  await expect(page.locator('.page')).toHaveAttribute('inert', '');
  release();
  await expect(dialog.getByLabel('Report title')).toBeFocused();
  await expect(preview(dialog)).toContainText(names[0]);

  // Shift+Tab from the first control goes to the last one, and Tab from there back to the first.
  await closeX.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Download .txt' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(closeX).toBeFocused();
  for (let step = 0; step < 80; step++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  }

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('.page')).not.toHaveAttribute('inert', '');
  await expect(page.getByRole('button', { name: 'Report', exact: true })).toBeFocused();
});

test('Settings reopened by Forward over the report owns the keyboard, and the report comes back as it was', async ({ page, request }) => {
  const prefix = unique('Rso');
  const { category, names } = await seed(request, prefix, 2);
  await openItems(page);
  await page.getByLabel('Category').selectOption({ label: category.name });
  // A Settings entry after the Items page in the history, closed again.
  await page.getByRole('navigation', { name: 'Main', exact: true }).getByRole('link', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await expect(page).toHaveURL(`/items?categoryId=${category.id}`);

  const dialog = await openReport(page);
  await expect(preview(dialog)).toContainText(names[0]);
  await dialog.getByLabel('Report title').fill('Kept title');
  const panel = page.locator('[aria-labelledby="report-generator-title"]');

  await page.goForward();
  await expect(page).toHaveURL(/\/settings\//);
  await expect(settings).toBeVisible();
  // The report steps aside: hidden, inert, and no longer pulling the focus.
  await expect(dialog).toBeHidden();
  await expect(panel).toHaveAttribute('inert', '');
  const focusInSettings = () => page.evaluate(() => document.activeElement?.closest('[role="dialog"]')?.getAttribute('aria-labelledby') !== 'report-generator-title'
    && Boolean(document.activeElement?.closest('[role="dialog"]')));
  await expect.poll(focusInSettings).toBe(true);
  for (let step = 0; step < 15; step++) {
    await page.keyboard.press('Tab');
    expect(await focusInSettings()).toBe(true);
  }

  // Escape belongs to Settings: it closes, and the report is back with its title and the focus.
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await expect(page).toHaveURL(`/items?categoryId=${category.id}`);
  await expect(dialog).toBeVisible();
  await expect(panel).not.toHaveAttribute('inert', '');
  await expect(dialog.getByLabel('Report title')).toHaveValue('Kept title');
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[role="dialog"]')?.getAttribute('aria-labelledby'))).toBe('report-generator-title');
  await expect(page.locator('.page')).toHaveAttribute('inert', '');
  await expect(preview(dialog)).toContainText('Kept title');
});
