import fs from 'node:fs';
import { expect, test } from './fixtures.js';
import { createCategory, createItem, openItemActions, unique } from './helpers.js';
import { demoItemUuid } from '../../client/src/demo/fixture.js';
import { demoURL } from './environment.js';

/*
  Edit as JSON (#116): one item's values as a versioned document that is revised outside, read back
  as a reviewed change set, and applied to the unsaved edit form; Save item stays the only write.
  No AI provider or outside address is ever contacted.
*/
const fieldIds = async (request, category) => (await (await request.get(`/api/categories/${category.id}/fields`)).json()).map(field => field.id);
const itemOf = async (request, id) => (await request.get(`/api/items/${id}`)).json();
const samplePhoto = fs.readFileSync(new URL('./fixtures/sample-photo.png', import.meta.url));

async function setup(request, overrides = {}) {
  const category = await createCategory(request, unique('JSON Books'), [
    { name: 'Author', type: 'text' }, { name: 'Pages', type: 'number' }, { name: 'Signed', type: 'boolean' }, { name: 'Cover', type: 'color' }
  ]);
  const [authorId, pagesId, signedId, coverId] = await fieldIds(request, category);
  const item = await createItem(request, {
    name: unique('Кобзар'), category_id: category.id, description: 'First edition', location: 'Shelf A', condition_grade: 'good',
    purchase_price: { amount: '12.50', currency: 'EUR' },
    field_values: { [authorId]: 'Шевченко', [pagesId]: '0', [signedId]: '0', [coverId]: '{"key":"brown","hex":"#795548"}' },
    ...overrides
  });
  return { category, item, ids: { authorId, pagesId, signedId, coverId } };
}

const editor = dialog => dialog.getByLabel('Item JSON');
const documentIn = async dialog => JSON.parse(await editor(dialog).inputValue());
// Replaces the editor text with the document after `change(document)`.
async function revise(dialog, change) {
  const document = await documentIn(dialog);
  change(document);
  await editor(dialog).fill(JSON.stringify(document, null, 2));
}
const applyRow = (dialog, label) => dialog.getByRole('checkbox', { name: `Apply ${label}`, exact: true });

async function openFromForm(page, item) {
  await page.goto(`/items/${item.id}/edit`);
  await page.mouse.move(600, 400);
  await page.getByRole('button', { name: 'Edit as JSON' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit item as JSON' });
  await expect(editor(dialog)).not.toHaveValue('');
  return dialog;
}

test('from Item Details: reviewed changes go to the form, sensitive ones only when chosen, and Save item stores them', async ({ page, request }) => {
  const { item, ids } = await setup(request);
  const before = await itemOf(request, item.id);
  const requests = [];
  page.on('request', sent => { if (sent.url().includes('/api/') && sent.method() !== 'GET') requests.push(`${sent.method()} ${new URL(sent.url()).pathname}`); });

  await page.goto(`/items/${item.id}`);
  await page.mouse.move(600, 400);
  await openItemActions(page);
  await page.getByRole('link', { name: 'Edit as JSON' }).click();
  await expect(page).toHaveURL(`/items/${item.id}/edit?edit=json`);
  const dialog = page.getByRole('dialog', { name: 'Edit item as JSON' });

  // The export is the item as the form holds it, with its identity and typed values.
  const exported = await documentIn(dialog);
  expect(exported).toMatchObject({ format: 'inventory-atlas-item-edit', version: 1, itemUuid: before.uuid, revision: before.edit_revision, category: before.category_name });
  expect(exported.item.purchasePrice).toEqual({ amount: '12.50', currency: 'EUR' });
  expect(exported.item.customFields).toEqual({ Author: 'Шевченко', Pages: 0, Signed: false, Cover: { key: 'brown', hex: '#795548' } });
  await expect(dialog.getByText('The form has unsaved changes')).toHaveCount(0);

  await revise(dialog, document => {
    document.item = {
      description: 'Second edition, revised', location: 'Shelf B', conditionNotes: '',
      customFields: { Pages: 320, Author: 'Тарас Шевченко' }
    };
  });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog.getByRole('heading', { name: 'Review changes' })).toBeFocused();
  await expect(dialog.getByText('0 added · 4 modified · 0 cleared')).toBeVisible();
  // conditionNotes was already empty: it is no change and stays folded away.
  await expect(dialog.getByRole('button', { name: 'Show unchanged (1)' })).toBeVisible();
  await expect(applyRow(dialog, 'Description')).toBeChecked();
  await expect(applyRow(dialog, 'Pages')).toBeChecked();
  await expect(applyRow(dialog, 'Author')).toBeChecked();
  await expect(applyRow(dialog, 'Location')).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Apply 3 changes' })).toBeEnabled();

  // A proposal is edited in the review with the field's own control, and the location chosen explicitly.
  await dialog.getByLabel('Proposed value of Pages').fill('321');
  await applyRow(dialog, 'Location').check();
  await applyRow(dialog, 'Author').uncheck();
  await dialog.getByRole('button', { name: 'Apply 3 changes' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: '3 changes applied to the form. Save item to keep them.' })).toBeVisible();
  await expect(page.locator('#item-description')).toHaveValue('Second edition, revised');
  await expect(page.locator('#item-location')).toHaveValue('Shelf B');
  await expect(page.locator(`#field-${ids.pagesId}`)).toHaveValue('321');
  await expect(page.locator(`#field-${ids.authorId}`)).toHaveValue('Шевченко');
  expect(requests, 'nothing is written before Save item').toEqual([]);
  expect((await itemOf(request, item.id)).edit_revision).toBe(before.edit_revision);

  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page).toHaveURL(`/items/${item.id}`);
  const after = await itemOf(request, item.id);
  expect(after).toMatchObject({ description: 'Second edition, revised', location: 'Shelf B', condition_grade: 'good', purchase_price: { amount: '12.50', currency: 'EUR' } });
  expect(Object.fromEntries(after.fields.map(field => [field.name, field.value])))
    .toEqual({ Author: 'Шевченко', Pages: '321', Signed: '0', Cover: '{"key":"brown","hex":"#795548"}' });
  expect(requests).toEqual([`PUT /api/items/${item.id}`]);
  const history = await (await request.get(`/api/items/${item.id}/history?type=location`)).json();
  expect(history.events[0]).toMatchObject({ type: 'location_changed', from: 'Shelf A', to: 'Shelf B' });
});

test('a round trip is a no-op, invalid JSON keeps the text, and Cancel leaves the form untouched', async ({ page, request }) => {
  const { item } = await setup(request);
  const dialog = await openFromForm(page, item);
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog.getByText('This JSON changes nothing in the form.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Apply 0 changes' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Back to JSON' }).click();

  await editor(dialog).fill('{ "format": ');
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Invalid JSON');
  await expect(editor(dialog)).toHaveValue('{ "format": ');
  await dialog.getByRole('button', { name: 'Format JSON' }).click();
  await expect(editor(dialog)).toHaveValue('{ "format": ');

  // Protected and unknown data is refused with an actionable error.
  page.once('dialog', confirm => confirm.accept());
  await dialog.getByRole('button', { name: 'Reset to current item' }).click();
  expect((await documentIn(dialog)).item.name).toBe(item.name);
  await revise(dialog, document => { document.item.photos = [{ url: 'https://example.com/a.jpg' }]; });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog.getByRole('alert')).toContainText('"item" has an unsupported property "photos"');
  await revise(dialog, document => { delete document.item.photos; document.category = 'Cameras'; });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog.getByRole('alert')).toContainText('cannot move an item to another category');

  // Closing with edited text asks first; declining keeps the dialog and its text.
  page.once('dialog', confirm => confirm.dismiss());
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeVisible();
  page.once('dialog', confirm => confirm.accept());
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#item-name')).toHaveValue(item.name);
});

test('a stale export is refused after reopening, and a save after another change is refused without losing the form', async ({ page, request }) => {
  const { item } = await setup(request);
  let dialog = await openFromForm(page, item);
  const old = await editor(dialog).inputValue();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // The item changes elsewhere; a new form and dialog still recognize the old export.
  const current = await itemOf(request, item.id);
  expect((await request.put(`/api/items/${item.id}`, { data: { ...current, serial_number: 'SN-1', field_values: {} } })).ok()).toBeTruthy();
  dialog = await openFromForm(page, item);
  await editor(dialog).fill(old.replace('"First edition"', '"Changed"'));
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog.getByRole('alert')).toContainText('The item changed after this JSON was exported');

  // A fresh export is reviewed and applied, then the item changes again before Save item.
  page.once('dialog', confirm => confirm.accept());
  await dialog.getByRole('button', { name: 'Reset to current item' }).click();
  await revise(dialog, document => { document.item = { description: 'Mine' }; });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await dialog.getByRole('button', { name: 'Apply 1 change' }).click();
  const latest = await itemOf(request, item.id);
  expect((await request.put(`/api/items/${item.id}`, { data: { ...latest, description: 'Theirs', field_values: {} } })).ok()).toBeTruthy();
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The item changed elsewhere after you opened it, so nothing was saved.' })).toBeVisible();
  await expect(page).toHaveURL(`/items/${item.id}/edit`);
  await expect(page.locator('#item-description')).toHaveValue('Mine');
  expect((await itemOf(request, item.id)).description).toBe('Theirs');

  // Opening Edit as JSON on that stale form asks for a reload instead of reviewing against old data.
  await page.getByRole('button', { name: 'Edit as JSON' }).click();
  dialog = page.getByRole('dialog', { name: 'Edit item as JSON' });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Reload the item before editing it as JSON');
});

test('unsaved form edits are included and marked; copy, Copy for AI, download, and file loading share one serialization', async ({ page, request }) => {
  const { item } = await setup(request);
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => ({ writeText: async text => { window.copiedText = text; } }) });
  });
  await page.goto(`/items/${item.id}/edit`);
  await page.mouse.move(600, 400);
  await page.locator('#item-description').fill('Edited in the form');
  await page.getByRole('button', { name: 'Edit as JSON' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit item as JSON' });
  await expect(dialog.getByText('The form has unsaved changes, and this JSON includes them.')).toBeVisible();
  const text = await editor(dialog).inputValue();
  expect(JSON.parse(text).item.description).toBe('Edited in the form');

  await dialog.getByRole('button', { name: 'Copy JSON' }).click();
  await expect(dialog.getByText('JSON copied.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.copiedText)).toBe(text);
  await dialog.getByRole('button', { name: 'Copy for AI' }).click();
  await expect(dialog.getByText('JSON copied with instructions for an AI tool.', { exact: true })).toBeVisible();
  const prompt = await page.evaluate(() => window.copiedText);
  expect(prompt).toContain('Never invent facts');
  expect(prompt).toContain('- "Cover": object');
  expect(prompt.endsWith(text.trimEnd())).toBe(true);

  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download JSON' }).click();
  const download = await downloading;
  const before = await itemOf(request, item.id);
  expect(download.suggestedFilename()).toBe(`item-${before.uuid}-edit.json`);
  expect(fs.readFileSync(await download.path(), 'utf8')).toBe(text);

  // A loaded file replaces the text; edited text asks first.
  const revised = JSON.parse(text);
  revised.item = { name: `${item.name} (revised)` };
  await editor(dialog).fill(`${text} `);
  page.once('dialog', confirm => confirm.accept());
  await dialog.locator('input[type=file]').setInputFiles({ name: 'item.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(revised)) });
  await expect(editor(dialog)).toHaveValue(JSON.stringify(revised));
  await dialog.getByRole('button', { name: 'Format JSON' }).click();
  await expect(editor(dialog)).toHaveValue(`${JSON.stringify(revised, null, 2)}\n`);
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(applyRow(dialog, 'Name')).toBeChecked();
  await dialog.getByRole('button', { name: 'Apply 1 change' }).click();
  await expect(page.locator('#item-name')).toHaveValue(`${item.name} (revised)`);
  await expect(page.locator('#item-description')).toHaveValue('Edited in the form');
});

test('without clipboard access the text is selected for copying by hand', async ({ page, request }) => {
  const { item } = await setup(request);
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => undefined }); });
  const dialog = await openFromForm(page, item);
  await dialog.getByRole('button', { name: 'Copy for AI' }).click();
  await expect(dialog.getByRole('alert')).toContainText('The browser did not allow copying.');
  const manual = dialog.getByLabel('Text to copy');
  await expect(manual).toBeFocused();
  expect(await manual.inputValue()).toContain('"format": "inventory-atlas-item-edit"');
});

test('clearing, invalid values, and price changes are never applied without an explicit choice', async ({ page, request }) => {
  const { item } = await setup(request, { serial_number: 'SN-OLD' });
  const dialog = await openFromForm(page, item);
  await revise(dialog, document => {
    document.item = { description: '', serialNumber: 'SN-NEW', purchasePrice: { amount: 15 }, purchaseDate: '2026-02-30', customFields: { Signed: true } };
  });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog.getByText('1 added · 3 modified · 1 cleared')).toBeVisible();
  await expect(applyRow(dialog, 'Description')).not.toBeChecked();
  await expect(dialog.getByText('This clears the current value.')).toBeVisible();
  await expect(applyRow(dialog, 'Serial Number')).not.toBeChecked();
  await expect(applyRow(dialog, 'Purchase Price')).not.toBeChecked();
  await expect(applyRow(dialog, 'Purchase Date')).toBeDisabled();
  await expect(dialog.getByText('Purchase date must be a valid date', { exact: false })).toBeVisible();
  await expect(applyRow(dialog, 'Signed')).toBeChecked();

  await dialog.getByRole('button', { name: 'Select all' }).click();
  await expect(applyRow(dialog, 'Purchase Date')).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Apply 4 changes' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Select none' }).click();
  await expect(dialog.getByRole('button', { name: 'Apply 0 changes' })).toBeDisabled();
  // Fixing the date in the review makes it applicable; the price keeps its currency.
  await dialog.getByLabel('Proposed value of Purchase Date').fill('2026-02-28');
  await applyRow(dialog, 'Purchase Price').check();
  await dialog.getByRole('button', { name: 'Apply 2 changes' }).click();
  await expect(page.locator('#item-purchase-date')).toHaveValue('2026-02-28');
  await expect(page.locator('#item-purchase-price')).toHaveValue('15');
  await expect(page.locator('#item-serial-number')).toHaveValue('SN-OLD');
  await expect(page.locator('#item-description')).toHaveValue('First edition');
});

test('an unset yes/no field stays unset through the JSON and Save item, and a repeated property is refused', async ({ page, request }) => {
  const category = await createCategory(request, unique('JSON Flags'), [{ name: 'Signed', type: 'boolean' }, { name: 'Boxed', type: 'boolean' }]);
  const [signedId, boxedId] = await fieldIds(request, category);
  const item = await createItem(request, { name: unique('Flagged'), category_id: category.id, description: 'Before', field_values: { [boxedId]: '0' } });
  const stored = async () => Object.fromEntries((await itemOf(request, item.id)).fields.map(field => [field.name, field.value]));
  expect(await stored()).toEqual({ Signed: null, Boxed: '0' });

  const dialog = await openFromForm(page, item);
  // The form shows the unset field as Not set, and the export as null, never as No and false.
  await expect(page.locator(`#field-${signedId}`)).toHaveValue('');
  await expect(page.locator(`#field-${signedId} option:checked`)).toHaveText('Not set');
  await expect(page.locator(`#field-${boxedId}`)).toHaveValue('0');
  expect((await documentIn(dialog)).item.customFields).toEqual({ Signed: null, Boxed: false });

  // Format JSON and Preview read a repeated property strictly and keep the text as it is.
  const original = await editor(dialog).inputValue();
  const repeated = original.replace('"name":', '"name": "First",\n    "name":');
  await editor(dialog).fill(repeated);
  await dialog.getByRole('button', { name: 'Format JSON' }).click();
  await expect(dialog.getByRole('alert')).toContainText('"item.name" is written more than once');
  await expect(editor(dialog)).toHaveValue(repeated);
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog.getByRole('alert')).toContainText('"item.name" is written more than once');

  await revise(dialog, document => { document.item = { description: 'Only this' }; });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await dialog.getByRole('button', { name: 'Apply 1 change' }).click();
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page).toHaveURL(`/items/${item.id}`);
  expect(await stored()).toEqual({ Signed: null, Boxed: '0' });
  expect((await itemOf(request, item.id)).description).toBe('Only this');

  // Clearing a set yes/no field is a clearing like any other: offered, never preselected.
  await page.goto(`/items/${item.id}/edit?edit=json`);
  const again = page.getByRole('dialog', { name: 'Edit item as JSON' });
  await expect(editor(again)).not.toHaveValue('');
  await revise(again, document => { document.item = { customFields: { Boxed: null, Signed: true } }; });
  await again.getByRole('button', { name: 'Preview changes' }).click();
  await expect(again.getByText('1 added · 0 modified · 1 cleared')).toBeVisible();
  await expect(applyRow(again, 'Boxed')).not.toBeChecked();
  await expect(applyRow(again, 'Signed')).toBeChecked();
  await applyRow(again, 'Boxed').check();
  await again.getByRole('button', { name: 'Apply 2 changes' }).click();
  // The cleared field shows Not set, not a blank select.
  await expect(page.locator(`#field-${boxedId}`)).toHaveValue('');
  await expect(page.locator(`#field-${boxedId} option:checked`)).toHaveText('Not set');
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page).toHaveURL(`/items/${item.id}`);
  expect(await stored()).toEqual({ Signed: '1', Boxed: null });
});

test('an invalid value that reads as the current one is shown as a change with its error, never as no change', async ({ page, request }) => {
  const { item } = await setup(request);
  const dialog = await openFromForm(page, item);
  await revise(dialog, document => { document.item = { purchasePrice: { amount: '00000000000000000012.5', currency: 'EUR' } }; });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog.getByText('0 added · 1 modified · 0 cleared')).toBeVisible();
  await expect(dialog.getByText('This JSON changes nothing in the form.')).toHaveCount(0);
  await expect(dialog.getByText('Purchase price amount must be a non-negative decimal', { exact: false })).toBeVisible();
  await expect(applyRow(dialog, 'Purchase Price')).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Apply 0 changes' })).toBeDisabled();
});

test('when the item is saved but its photos are not, Save item retries the photos without a false conflict or a second upload', async ({ page, request }) => {
  const { item } = await setup(request);
  // A saved photo, so a new one placed before it needs an order after the upload.
  expect((await request.post(`/api/items/${item.id}/photos`, {
    multipart: { photos: { name: 'existing.png', mimeType: 'image/png', buffer: samplePhoto } }
  })).ok()).toBeTruthy();
  const sent = [];
  page.on('request', call => { if (call.url().includes('/api/items/') && call.method() !== 'GET') sent.push(`${call.method()} ${new URL(call.url()).pathname}`); });
  const dialog = await openFromForm(page, item);
  await revise(dialog, document => { document.item = { description: 'Saved before the photos' }; });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await dialog.getByRole('button', { name: 'Apply 1 change' }).click();
  await page.getByLabel('Add photos').setInputFiles({ name: 'front.png', mimeType: 'image/png', buffer: samplePhoto });
  await page.getByRole('button', { name: 'Move photo front.png left' }).click();

  // The upload fails once: the item itself is saved, and the form says so and keeps its photos.
  await page.route(`**/api/items/${item.id}/photos`, route => route.abort(), { times: 1 });
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByText('The item was saved, but its photos were not', { exact: false })).toBeVisible();
  await expect(page).toHaveURL(`/items/${item.id}/edit`);
  expect((await itemOf(request, item.id)).description).toBe('Saved before the photos');

  // The upload works, then the order fails once: the uploaded photos are kept as saved photos.
  await page.route(`**/api/items/${item.id}/photos/order`, route => route.abort(), { times: 1 });
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByText('The item was saved, but its photos were not', { exact: false })).toBeVisible();
  expect((await itemOf(request, item.id)).photos).toHaveLength(2);

  // The last Save is neither refused by the user's own save nor uploads the photos again.
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page).toHaveURL(`/items/${item.id}`);
  const saved = await itemOf(request, item.id);
  expect(saved.photos.map(photo => photo.filename)).toEqual(['front.png', 'existing.png']);
  expect(sent).toEqual([
    `PUT /api/items/${item.id}`, `POST /api/items/${item.id}/photos`,
    `PUT /api/items/${item.id}`, `POST /api/items/${item.id}/photos`, `PUT /api/items/${item.id}/photos/order`,
    `PUT /api/items/${item.id}`, `PUT /api/items/${item.id}/photos/order`
  ]);
});

/*
  The upload reaches the server and is stored, but its answer never reaches the browser. The next Save
  reads the item's photos back and recognizes the stored file by its bytes instead of sending it again;
  when photos changed elsewhere meanwhile, nothing is sent until the user removes the queued file.
*/
test('an upload whose answer was lost is recognized on the next Save, never uploaded twice', async ({ page, request }) => {
  const { item } = await setup(request);
  const sent = [];
  page.on('request', call => { if (call.url().includes('/api/items/') && call.method() !== 'GET') sent.push(`${call.method()} ${new URL(call.url()).pathname}`); });
  await page.goto(`/items/${item.id}/edit`);
  await page.getByLabel('Add photos').setInputFiles({ name: 'front.png', mimeType: 'image/png', buffer: samplePhoto });
  await page.route(`**/api/items/${item.id}/photos`, async route => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByText('The item was saved, but its photos were not', { exact: false })).toBeVisible();
  expect((await itemOf(request, item.id)).photos).toHaveLength(1);

  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page).toHaveURL(`/items/${item.id}`);
  expect((await itemOf(request, item.id)).photos.map(photo => photo.filename)).toEqual(['front.png']);
  expect(sent).toEqual([`PUT /api/items/${item.id}`, `POST /api/items/${item.id}/photos`, `PUT /api/items/${item.id}`]);
});

test('a lost upload answer is never guessed when photos changed elsewhere, and the queued file stays until removed', async ({ page, request }) => {
  const { item } = await setup(request);
  const posts = [];
  page.on('request', call => { if (call.method() === 'POST' && call.url().includes('/photos')) posts.push(call.url()); });
  await page.goto(`/items/${item.id}/edit`);
  await page.getByLabel('Add photos').setInputFiles({ name: 'front.png', mimeType: 'image/png', buffer: samplePhoto });
  await page.route(`**/api/items/${item.id}/photos`, async route => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByText('The item was saved, but its photos were not', { exact: false })).toBeVisible();
  // Someone else adds a photo with the same name before the retry.
  expect((await request.post(`/api/items/${item.id}/photos`, {
    multipart: { photos: { name: 'front.png', mimeType: 'image/png', buffer: samplePhoto } }
  })).ok()).toBeTruthy();

  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByText('The last photo upload may already be stored', { exact: false })).toBeVisible();
  await expect(page).toHaveURL(`/items/${item.id}/edit`);
  await expect(page.getByRole('button', { name: 'Delete photo front.png' })).toBeVisible();
  expect(posts).toHaveLength(1);
  expect((await itemOf(request, item.id)).photos).toHaveLength(2);

  // Removing the queued file is the user's decision: the next Save sends nothing of it.
  await page.getByRole('button', { name: 'Delete photo front.png' }).click();
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page).toHaveURL(`/items/${item.id}`);
  expect(posts).toHaveLength(1);
  expect((await itemOf(request, item.id)).photos).toHaveLength(2);
});

// A save by someone else between the failed photos and the retry is still refused.
test('after a partial save, a newer save by someone else still refuses the retry', async ({ page, request }) => {
  const { item } = await setup(request);
  const dialog = await openFromForm(page, item);
  await revise(dialog, document => { document.item = { description: 'Mine' }; });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await dialog.getByRole('button', { name: 'Apply 1 change' }).click();
  await page.getByLabel('Add photos').setInputFiles({ name: 'front.png', mimeType: 'image/png', buffer: samplePhoto });
  await page.route(`**/api/items/${item.id}/photos`, route => route.abort(), { times: 1 });
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByText('The item was saved, but its photos were not', { exact: false })).toBeVisible();

  const current = await itemOf(request, item.id);
  await request.put(`/api/items/${item.id}`, { data: { ...current, field_values: {}, serial_number: 'Someone else' } });
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The item changed elsewhere after you opened it, so nothing was saved.' })).toBeVisible();
  expect((await itemOf(request, item.id)).serial_number).toBe('Someone else');
  expect((await itemOf(request, item.id)).photos).toHaveLength(0);
});

test('in the public demo the item is edited as JSON without any server', async ({ page }) => {
  const uuid = demoItemUuid('cordless-drill');
  await page.goto(`${demoURL}#/items/${uuid}/edit?edit=json`);
  await page.mouse.move(600, 400);
  const dialog = page.getByRole('dialog', { name: 'Edit item as JSON' });
  await expect(editor(dialog)).not.toHaveValue('');
  await revise(dialog, document => { document.item = { description: 'Edited in the demo' }; });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await dialog.getByRole('button', { name: 'Apply 1 change' }).click();
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByText('Edited in the demo')).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('in Ukrainian the dialog fills the screen, fits the width, and works from the keyboard', async ({ page, request }) => {
    const { item } = await setup(request);
    await page.addInitScript(() => {
      localStorage.setItem('inventory-atlas.locale', 'uk');
      localStorage.setItem('inventory-atlas-theme', 'dark');
    });
    await page.goto(`/items/${item.id}/edit?edit=json`);
    const dialog = page.getByRole('dialog', { name: 'Редагування предмета як JSON' });
    await expect(dialog.getByRole('heading', { name: 'Редагування предмета як JSON' })).toBeFocused();
    const text = dialog.getByLabel('JSON предмета');
    const edit = JSON.parse(await text.inputValue());
    edit.item = { location: 'Полиця B' };
    await text.fill(JSON.stringify(edit));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await dialog.getByRole('button', { name: 'Переглянути зміни' }).tap();
    const location = dialog.getByRole('checkbox', { name: 'Застосувати Місце' });
    await expect(location).not.toBeChecked();
    await location.focus();
    await page.keyboard.press('Space');
    await expect(location).toBeChecked();
    expect(await dialog.locator('.modal-body').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
    await expect(dialog.getByRole('button', { name: 'Застосувати 1 зміну' })).toBeInViewport();
    await dialog.getByRole('button', { name: 'Застосувати 1 зміну' }).tap();
    await expect(page.locator('#item-location')).toHaveValue('Полиця B');
    await expect(page.locator('html')).toHaveAttribute('data-bs-theme', 'dark');
  });
});
