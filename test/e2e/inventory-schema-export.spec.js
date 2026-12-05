import fs from 'node:fs';
import { expect, test } from './fixtures.js';
import { createCategory, unique } from './helpers.js';

/*
  Inventory Schema Export (#109) in the Batch Add editor: the folded disclosure under the JSON editor,
  Copy schema and Download JSON with fresh definitions, the manual-copy fallback, a failed read with
  retry, and no side effect on the draft, the category, or the inventory.
*/

async function openBatch(page, category) {
  await page.goto('/items');
  // A fresh headless page keeps the pointer at (0, 0), which expands the folded sidebar.
  await page.mouse.move(600, 400);
  if (category) await page.getByLabel('Category').selectOption({ label: category });
  await page.getByRole('button', { name: 'More ways to add an item' }).click();
  await page.getByRole('button', { name: 'Batch Add from JSON' }).click();
  return page.getByRole('dialog');
}

const categoryCount = async request => (await (await request.get('/api/categories')).json()).length;
const categoryOf = (schema, name) => schema.categories.find(category => category.name === name);
const toggleOf = dialog => dialog.getByRole('button', { name: 'Export inventory schema' });

test('the disclosure starts folded under the editor, opens with the category count, and folds again on every opening', async ({ page, request }) => {
  await createCategory(request, unique('Schema Fold'));
  const dialog = await openBatch(page);

  const toggle = toggleOf(dialog);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(dialog.getByRole('button', { name: 'Copy schema' })).toHaveCount(0);
  // The last row of the scrolling body: after the editor, directly above the footer once scrolled to.
  expect(await toggle.evaluate(button => button.closest('.modal-body') !== null)).toBe(true);
  await toggle.scrollIntoViewIfNeeded();
  const editorBox = await dialog.getByLabel('Item import JSON').boundingBox();
  const toggleBox = await toggle.boundingBox();
  const footerBox = await dialog.locator('.modal-footer').boundingBox();
  expect(toggleBox.y).toBeGreaterThan(editorBox.y + editorBox.height);
  expect(toggleBox.y + toggleBox.height).toBeLessThanOrEqual(footerBox.y);
  expect(toggleBox.height).toBeGreaterThanOrEqual(44);

  // The keyboard opens and closes it.
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const count = await categoryCount(request);
  await expect(dialog.getByText(`${count} ${count === 1 ? 'category' : 'categories'}`, { exact: true })).toBeVisible();
  await expect(dialog.getByText(/contains no items or personal records/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Copy schema' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Download JSON' })).toBeVisible();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(dialog.getByRole('button', { name: 'Download JSON' })).toHaveCount(0);

  await toggle.click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  const reopened = await openBatch(page);
  await expect(toggleOf(reopened)).toHaveAttribute('aria-expanded', 'false');
});

test('Download JSON and Copy schema export every current category without touching the draft', async ({ page, context, request }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const selected = unique('Schema Selected');
  const other = unique('Schema Other ✓ Ґ');
  await createCategory(request, selected, [{ name: 'Brand', type: 'text' }]);
  const otherCategory = await createCategory(request, other, [
    { name: 'Weight', type: 'number' }, { name: 'Bought', type: 'date' }, { name: 'Works', type: 'boolean' }, { name: 'Shade', type: 'color' }
  ]);
  const empty = unique('Schema Empty');
  await createCategory(request, empty);

  // The Items page is filtered by one category; the export still covers all of them.
  const dialog = await openBatch(page, selected);
  const editor = dialog.getByLabel('Item import JSON');
  const draft = '{ "version": 1, "category": "draft in progress", "items": [] }';
  await editor.fill(draft);
  await toggleOf(dialog).click();
  const requests = [];
  page.on('request', sent => { if (sent.url().includes('/api/') && sent.method() !== 'GET') requests.push(sent.url()); });

  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download JSON' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('inventory-schema.json');
  const downloaded = fs.readFileSync(await download.path(), 'utf8');
  const schema = JSON.parse(downloaded);
  const count = await categoryCount(request);
  await expect(dialog.getByRole('status')).toHaveText(`Downloaded inventory-schema.json: ${count} categories.`);
  expect(schema.format).toBe('inventory-atlas-schema');
  expect(schema.schemaVersion).toBe(1);
  expect(schema.itemImportVersion).toBe(1);
  expect(schema.categories).toHaveLength(count);
  expect(categoryOf(schema, empty)).toEqual({ name: empty, fields: [], template: expect.objectContaining({ version: 1, category: empty }) });
  expect(categoryOf(schema, other).fields).toEqual([
    { name: 'Weight', type: 'number' }, { name: 'Bought', type: 'date' }, { name: 'Works', type: 'boolean' }, { name: 'Shade', type: 'color' }
  ]);
  expect(categoryOf(schema, other).template.items[0].customFields).toEqual({ Weight: null, Bought: null, Works: null, Shade: null });
  expect(Object.keys(categoryOf(schema, selected).template.items[0])).toContain('sourceUrl');

  // A field added after the first export is in the next one: every action reads the definitions again.
  await request.post(`/api/categories/${otherCategory.id}/fields`, { data: { name: 'Added later', type: 'text' } });
  await dialog.getByRole('button', { name: 'Copy schema' }).click();
  await expect(dialog.getByRole('status')).toHaveText(`Schema copied: ${count} categories.`);
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const copiedSchema = JSON.parse(copied);
  expect(categoryOf(copiedSchema, other).fields.map(field => field.name)).toEqual(['Weight', 'Bought', 'Works', 'Shade', 'Added later']);
  // The same serialization: only the timestamp and the new field differ.
  const normalize = text => text.replace(/"exportedAt": "[^"]+"/, '"exportedAt": ""');
  const withoutAdded = JSON.parse(normalize(copied));
  categoryOf(withoutAdded, other).fields.pop();
  delete categoryOf(withoutAdded, other).template.items[0].customFields['Added later'];
  expect(withoutAdded).toEqual(JSON.parse(normalize(downloaded)));

  // Nothing was written, and the draft and category are as they were.
  expect(requests).toEqual([]);
  await expect(editor).toHaveValue(draft);
  await expect(dialog.getByLabel('Category')).toHaveText(new RegExp(selected));
  await expect(dialog.getByRole('heading', { name: `Batch Add Items from JSON for ${selected}` })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Preview' })).toBeEnabled();
});

test('the schema works with no category selected and the Insert Template, Preview, and Create flow is unchanged', async ({ page, request }) => {
  const name = unique('Schema Flow');
  await createCategory(request, name, [{ name: 'Brand', type: 'text' }]);
  const dialog = await openBatch(page);
  await toggleOf(dialog).click();
  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download JSON' }).click();
  const schema = JSON.parse(fs.readFileSync(await (await downloading).path(), 'utf8'));
  await expect(dialog.getByLabel('Item import JSON')).toHaveValue('');

  // A per-category document written from the exported template is accepted as an ordinary import.
  const document = structuredClone(categoryOf(schema, name).template);
  const item = unique('Schema Item');
  Object.assign(document.items[0], { name: item, customFields: { Brand: 'Acme' } });
  await dialog.getByLabel('Category').selectOption({ label: name });
  await dialog.getByRole('button', { name: 'Insert Template' }).click();
  await expect(dialog.getByLabel('Item import JSON')).toHaveValue(/"Brand": ""/);
  await dialog.getByLabel('Item import JSON').fill(JSON.stringify(document));
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await dialog.getByRole('button', { name: 'Create 1 Item' }).click();
  await expect(page.getByRole('status')).toHaveText(`Created 1 item in ${name}.`);
  await expect(page.getByRole('link', { name: item, exact: true })).toBeVisible();

  // The envelope itself is refused by Preview.
  const again = await openBatch(page, name);
  await again.getByLabel('Item import JSON').fill(JSON.stringify(schema));
  await again.getByRole('button', { name: 'Preview' }).click();
  await expect(again.getByRole('alert')).toContainText('format');
  await expect(again.getByRole('region', { name: /^Proposed item/ })).toHaveCount(0);
});

test('without clipboard access the schema is selected for copying by hand', async ({ page, request }) => {
  await createCategory(request, unique('Schema Manual'));
  // A plain-HTTP deployment has no navigator.clipboard.
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => undefined }); });
  const dialog = await openBatch(page);
  await toggleOf(dialog).click();
  await dialog.getByRole('button', { name: 'Copy schema' }).click();

  await expect(dialog.getByRole('alert')).toHaveText(/did not allow copying, so the schema was not copied/);
  await expect(dialog.getByText(/Schema copied/)).toHaveCount(0);
  const manual = dialog.getByLabel('Inventory schema (JSON)');
  await expect(manual).toBeFocused();
  const text = await manual.inputValue();
  expect(JSON.parse(text).format).toBe('inventory-atlas-schema');
  expect(await manual.evaluate(field => field.selectionEnd - field.selectionStart)).toBe(text.length);
});

test('a failed read exports nothing, says so, and can be retried', async ({ page, request }) => {
  const name = unique('Schema Retry');
  const category = await createCategory(request, name);
  const dialog = await openBatch(page);

  // The count fails first, then one category's fields fail during an export.
  await page.route('**/api/categories', route => route.fulfill({ status: 503, body: '' }), { times: 1 });
  await toggleOf(dialog).click();
  await expect(dialog.getByRole('alert')).toContainText('Could not read the categories');
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog.getByText(/^\d+ categor(y|ies)$/)).toBeVisible();

  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  await page.route(`**/api/categories/${category.id}/fields`, route => route.fulfill({ status: 503, body: '' }), { times: 1 });
  await dialog.getByRole('button', { name: 'Download JSON' }).click();
  await expect(dialog.getByRole('alert')).toContainText('The schema was not exported');
  expect(downloads).toBe(0);

  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download JSON' }).click();
  const schema = JSON.parse(fs.readFileSync(await (await downloading).path(), 'utf8'));
  expect(categoryOf(schema, name)).toBeTruthy();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

// Records unhandled promise rejections of the page, which Playwright does not report on its own.
async function watchUnhandledRejections(page) {
  await page.addInitScript(() => {
    window.unhandledRejections = [];
    window.addEventListener('unhandledrejection', event => { window.unhandledRejections.push(String(event.reason)); });
  });
  return () => page.evaluate(() => window.unhandledRejections);
}

// Lets the page finish what a just completed response started before checking that nothing changed.
const settle = page => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)));

const clipboardFailures = {
  'a clipboard that throws': () => {
    window.ClipboardItem ??= class {};
    Object.defineProperty(Navigator.prototype, 'clipboard', {
      get: () => ({ write: () => { throw new Error('denied'); }, writeText: () => { throw new Error('denied'); } })
    });
  },
  'no clipboard': () => {
    window.ClipboardItem ??= class {};
    Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => undefined });
  }
};

for (const [label, script] of Object.entries(clipboardFailures)) {
  test(`with ${label} and a failed read, Copy schema reports the read without an unhandled rejection`, async ({ page, request }) => {
    const category = await createCategory(request, unique('Schema Clipboard Read'));
    const unhandled = await watchUnhandledRejections(page);
    await page.addInitScript(script);
    const dialog = await openBatch(page);
    await toggleOf(dialog).click();
    await expect(dialog.getByText(/^\d+ categor(y|ies)$/)).toBeVisible();

    await page.route(`**/api/categories/${category.id}/fields`, route => route.fulfill({ status: 503, body: '' }), { times: 1 });
    const failed = page.waitForEvent('requestfinished', sent => sent.url().endsWith(`/api/categories/${category.id}/fields`));
    await dialog.getByRole('button', { name: 'Copy schema' }).click();
    await failed;
    await expect(dialog.getByRole('alert')).toContainText('The schema was not exported');
    await expect(dialog.getByLabel('Inventory schema (JSON)')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Copy schema' })).toBeEnabled();
    await settle(page);
    expect(await unhandled()).toEqual([]);
  });
}

for (const action of ['Copy schema', 'Download JSON']) {
  test(`${action} after a failed count shows the new count without Retry`, async ({ page, context, request }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await createCategory(request, unique('Schema Count Recovered'));
    const dialog = await openBatch(page);
    await page.route('**/api/categories', route => route.fulfill({ status: 503, body: '' }), { times: 1 });
    await toggleOf(dialog).click();
    await expect(dialog.getByRole('alert')).toContainText('Could not read the categories');

    await dialog.getByRole('button', { name: action }).click();
    await expect(dialog.getByText(action === 'Copy schema' ? /^Schema copied/ : /^Downloaded inventory-schema\.json/)).toBeVisible();
    const count = await categoryCount(request);
    await expect(dialog.getByText(`${count} ${count === 1 ? 'category' : 'categories'}`, { exact: true })).toBeVisible();
    await expect(dialog.getByText(/Could not read the categories/)).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  });

  test(`a slower count read that finishes after ${action} never replaces its count`, async ({ page, context, request }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await createCategory(request, unique('Schema Count Order'));
    const dialog = await openBatch(page);

    // The count read of the opening is held; the export's own read of the categories passes.
    let release;
    const held = new Promise(resolve => { release = resolve; });
    let first = null;
    await page.route('**/api/categories', async route => {
      if (first) return route.continue();
      first = route.request();
      await held;
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    });
    const stale = page.waitForEvent('requestfinished', sent => sent === first);
    await toggleOf(dialog).click();
    await expect(dialog.getByText('Counting categories…')).toBeVisible();

    await dialog.getByRole('button', { name: action }).click();
    await expect(dialog.getByText(action === 'Copy schema' ? /^Schema copied/ : /^Downloaded inventory-schema\.json/)).toBeVisible();
    const count = await categoryCount(request);
    const shown = dialog.getByText(`${count} ${count === 1 ? 'category' : 'categories'}`, { exact: true });
    await expect(shown).toBeVisible();

    release();
    await stale;
    await settle(page);
    await expect(shown).toBeVisible();
    await expect(dialog.getByText('0 categories', { exact: true })).toHaveCount(0);
  });
}

test('in Ukrainian and dark mode the disclosure is translated', async ({ page, request }) => {
  await createCategory(request, unique('Schema UK'));
  await page.addInitScript(() => {
    localStorage.setItem('inventory-atlas.locale', 'uk');
    localStorage.setItem('inventory-atlas-theme', 'dark');
  });
  await page.goto('/items');
  await page.mouse.move(600, 400);
  await page.getByRole('button', { name: 'Інші способи додати предмет' }).click();
  await page.getByRole('button', { name: 'Пакетне додавання з JSON' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Експортувати схему інвентарю' }).click();
  await expect(dialog.getByText(/^\d+ категорі(я|ї|й)$/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Копіювати схему' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Завантажити JSON' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-bs-theme', 'dark');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('the open disclosure fits the width, its actions are reachable, and the footer stays usable', async ({ page, request }) => {
    await createCategory(request, unique('Schema Phone'));
    await page.goto('/items');
    await page.getByRole('button', { name: 'More ways to add an item' }).click();
    await page.getByRole('button', { name: 'Batch Add from JSON' }).click();
    const dialog = page.getByRole('dialog');
    await toggleOf(dialog).tap();
    const download = dialog.getByRole('button', { name: 'Download JSON' });
    await download.scrollIntoViewIfNeeded();
    await expect(download).toBeInViewport();
    expect((await download.boundingBox()).height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(await dialog.locator('.modal-body').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeInViewport();
    await expect(dialog.getByRole('button', { name: 'Preview' })).toBeInViewport();
  });
});
