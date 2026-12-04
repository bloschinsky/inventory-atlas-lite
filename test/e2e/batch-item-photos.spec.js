import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures.js';
import { createCategory, unique } from './helpers.js';

// Photos of Batch Add from JSON: chosen, dropped, and pasted per proposed item, reordered, replaced,
// and removed, kept through edits, failures, and a new preview, and created with the batch in one request.
const png = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/sample-photo.png'));
const image = name => ({ name, mimeType: 'image/png', buffer: png });

// `names` are item names, or whole items of the import document.
async function openBatch(page, categoryName, names) {
  await page.goto('/items');
  // A fresh headless page keeps the pointer at (0, 0), which expands the folded sidebar.
  await page.mouse.move(600, 400);
  await page.getByLabel('Category').selectOption({ label: categoryName });
  await page.getByRole('button', { name: 'More ways to add an item' }).click();
  await page.getByRole('button', { name: 'Batch Add from JSON' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Item import JSON').fill(JSON.stringify({ version: 1, category: categoryName, items: names.map(name => (typeof name === 'string' ? { name } : name)) }));
  await previewButton(dialog).click();
  return dialog;
}
const previewButton = dialog => dialog.getByRole('button', { name: 'Preview', exact: true });

const draft = (dialog, n) => dialog.getByRole('region', { name: `Proposed item ${n}` });
const photoNames = (dialog, n) => draft(dialog, n).getByRole('list', { name: `Photos of proposed item ${n}` }).getByRole('img');
async function expectPhotos(dialog, n, names) {
  const images = photoNames(dialog, n);
  await expect(images).toHaveCount(names.length);
  for (const [index, name] of names.entries()) await expect(images.nth(index)).toHaveAttribute('alt', name);
}

// A File in a DataTransfer, as a drag from the desktop or a copied image carries it; optionally with text too.
const transfer = (page, name, text) => page.evaluateHandle(({ bytes, name, text }) => {
  const data = new DataTransfer();
  data.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
  if (text) data.setData('text/plain', text);
  return data;
}, { bytes: [...png], name, text });
const paste = (locator, data) => locator.evaluate((element, clipboardData) => {
  element.focus();
  element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
}, data);

test('batch add attaches chosen, dropped, and pasted photos to the intended items and creates them with their covers', async ({ page, request }) => {
  const categoryName = unique('Film Cameras');
  const category = await createCategory(request, categoryName, [{ name: 'Mount', type: 'text' }]);
  const [zenit, kiev, smena] = [unique('Zenit'), unique('Kiev'), unique('Smena')];
  const dialog = await openBatch(page, categoryName, [zenit, kiev, smena]);

  // Valid drafts start folded: their fields stay one click away, their photos are always shown.
  await expect(dialog.getByText('3 items in this batch. 0 of 3 with photos, 0 photos.')).toBeVisible();
  const details = draft(dialog, 1).getByRole('button', { name: 'Details of proposed item 1' });
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  await expect(draft(dialog, 1).getByLabel('Name *')).toBeHidden();
  await details.click();
  await expect(draft(dialog, 1).getByLabel('Name *')).toBeVisible();

  // Chosen files, a desktop drop, and a pasted image each reach only their own card.
  await draft(dialog, 1).getByLabel('Add photos to proposed item 1').setInputFiles([image('zenit-front.png'), image('zenit-back.png')]);
  await draft(dialog, 2).dispatchEvent('drop', { dataTransfer: await transfer(page, 'kiev.png') });
  await paste(draft(dialog, 3).getByRole('group', { name: 'Photos of proposed item 3' }), await transfer(page, 'smena.png'));
  await expectPhotos(dialog, 1, ['zenit-front.png', 'zenit-back.png']);
  await expectPhotos(dialog, 2, ['kiev.png']);
  await expectPhotos(dialog, 3, ['smena.png']);
  await expect(dialog.getByText('3 of 3 with photos, 4 photos.')).toBeVisible();

  // Pasting text with an image into a text field stays a text paste.
  await paste(draft(dialog, 1).getByLabel('Mount'), await transfer(page, 'clipboard.png', 'M42'));
  await expectPhotos(dialog, 1, ['zenit-front.png', 'zenit-back.png']);

  // Order, cover, and replacement.
  await draft(dialog, 1).getByRole('button', { name: 'Make zenit-back.png the cover photo' }).click();
  await expectPhotos(dialog, 1, ['zenit-back.png', 'zenit-front.png']);
  await expect(draft(dialog, 1).getByText('Cover', { exact: true })).toHaveCount(1);
  await draft(dialog, 1).getByLabel('Replace photo zenit-front.png').setInputFiles(image('zenit-lens.png'));
  await expectPhotos(dialog, 1, ['zenit-back.png', 'zenit-lens.png']);

  // Removing the middle draft never shifts its photos to the next one.
  await dialog.getByRole('button', { name: 'Remove proposed item 2 from the batch' }).click();
  await expectPhotos(dialog, 2, ['smena.png']);
  await expect(draft(dialog, 2).getByText(smena)).toBeVisible();

  // Editing the JSON and previewing the same names again keeps every photo.
  await dialog.getByRole('button', { name: 'Edit JSON' }).click();
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await expectPhotos(dialog, 1, ['zenit-back.png', 'zenit-lens.png']);
  await expectPhotos(dialog, 2, []);
  await expectPhotos(dialog, 3, ['smena.png']);
  await dialog.getByRole('button', { name: 'Remove proposed item 2 from the batch' }).click();

  // A renamed item cannot be matched: the preview asks before its photos are discarded.
  await dialog.getByRole('button', { name: 'Edit JSON' }).click();
  const editor = dialog.getByLabel('Item import JSON');
  const original = await editor.inputValue();
  await editor.fill(original.replace(zenit, `${zenit} E`));
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await expect(dialog.getByRole('alert')).toContainText('2 photos of 1 previewed item cannot be matched to the new JSON');
  await dialog.getByRole('button', { name: 'Keep editing' }).click();
  await editor.fill(original);
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await expectPhotos(dialog, 1, ['zenit-back.png', 'zenit-lens.png']);
  await dialog.getByRole('button', { name: 'Remove proposed item 2 from the batch' }).click();

  const requests = [];
  page.on('request', sent => { if (sent.url().endsWith('/api/items/batch')) requests.push(sent); });
  await dialog.getByRole('button', { name: 'Create 2 Items' }).click();
  await expect(dialog).toBeHidden();
  expect(requests).toHaveLength(1);
  await expect(page.getByRole('status')).toHaveText(`Created 2 items in ${categoryName}.`);

  // The list shows each cover at once, and the details keep the reviewed order.
  const listed = await (await request.get(`/api/items?categoryId=${category.id}&pageSize=10`)).json();
  expect(listed.items.map(item => item.name).sort()).toEqual([smena, zenit].sort());
  await expect(page.getByRole('link', { name: zenit, exact: true })).toBeVisible();
  const created = listed.items.find(item => item.name === zenit);
  const details2 = await (await request.get(`/api/items/${created.uuid}`)).json();
  expect(details2.photos.map(photo => photo.filename)).toEqual(['zenit-back.png', 'zenit-lens.png']);
  expect(created.thumbnail_id).toBe(details2.photos[0].id);
});

test('a failed or interrupted batch keeps its drafts and photos and never submits twice blindly', async ({ page, request }) => {
  const categoryName = unique('Lenses');
  await createCategory(request, categoryName);
  const [helios, jupiter] = [unique('Helios'), unique('Jupiter')];
  const dialog = await openBatch(page, categoryName, [helios, jupiter]);
  await draft(dialog, 2).getByLabel('Add photos to proposed item 2').setInputFiles(image('jupiter.png'));

  // An answer from the application is definite: the reason is shown and the batch can be sent again.
  await page.route('**/api/items/batch', route => route.fulfill({
    status: 400, contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'BATCH_PHOTO_NOT_IMAGE', params: { index: 2, name: 'jupiter.png' } } })
  }), { times: 1 });
  const create = dialog.getByRole('button', { name: 'Create 2 Items' });
  await create.click();
  await expect(dialog.getByRole('alert')).toHaveText('Item 2: "jupiter.png" is not a JPEG, PNG, WebP, or GIF image.');
  await expectPhotos(dialog, 2, ['jupiter.png']);
  await expect(create).toBeEnabled();

  // No answer at all: the batch may exist, so another try waits until the list has been checked.
  await page.route('**/api/items/batch', route => route.abort('connectionreset'), { times: 1 });
  await create.click();
  await expect(dialog.getByRole('heading', { name: 'The batch may have been created' })).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Open the Items list in a new tab' })).toHaveAttribute('target', '_blank');
  await expect(create).toBeDisabled();
  await expectPhotos(dialog, 2, ['jupiter.png']);
  await dialog.getByLabel('I checked the Items list: this batch was not created').check();

  // While the request runs, nothing can be sent twice, closed, or discarded.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let sent = 0;
  await page.route('**/api/items/batch', async route => {
    sent++;
    await held;
    await route.continue();
  });
  await create.click();
  await expect(dialog.getByRole('button', { name: 'Creating…' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Edit JSON' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Remove proposed item 1 from the batch' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog).toBeHidden();
  expect(sent).toBe(1);
  const created = (await (await request.get(`/api/items?search=${encodeURIComponent(jupiter)}`)).json()).items;
  expect(created).toHaveLength(1);
  expect(created[0].thumbnail_id).not.toBeNull();
});

test('a new preview never hands photos to another physical item, and an open question follows the current JSON', async ({ page, request }) => {
  const categoryName = unique('Rangefinders');
  const otherCategory = unique('Spare Bodies');
  await createCategory(request, categoryName);
  await createCategory(request, otherCategory);
  const name = unique('Zenit ET');
  const fed = unique('FED 5');
  const items = [{ name, serialNumber: '001' }, { name, serialNumber: '002' }, { name: fed }];
  const dialog = await openBatch(page, categoryName, items);
  await draft(dialog, 1).getByLabel('Add photos to proposed item 1').setInputFiles(image('serial-001.png'));
  await draft(dialog, 2).getByLabel('Add photos to proposed item 2').setInputFiles(image('serial-002.png'));
  await draft(dialog, 3).getByLabel('Add photos to proposed item 3').setInputFiles(image('fed.png'));
  const editor = dialog.getByLabel('Item import JSON');
  const json = list => JSON.stringify({ version: 1, category: categoryName, items: list });

  // Two items with one name swap places: each photo stays with its own serial number.
  await dialog.getByRole('button', { name: 'Edit JSON' }).click();
  await editor.fill(json([items[1], items[0], items[2]]));
  await previewButton(dialog).click();
  await expect(draft(dialog, 1).getByLabel('Serial Number')).toHaveValue('002');
  await expectPhotos(dialog, 1, ['serial-002.png']);
  await expectPhotos(dialog, 2, ['serial-001.png']);
  await expectPhotos(dialog, 3, ['fed.png']);

  // A changed item with a unique name keeps its photo only when the user says it is the same item.
  await dialog.getByRole('button', { name: 'Edit JSON' }).click();
  await editor.fill(json([items[1], items[0], { name: fed, location: 'Drawer 2' }]));
  await previewButton(dialog).click();
  const question = dialog.getByRole('alert');
  await expect(question).toContainText('1 photo of 1 previewed item belong to an item whose details changed');

  // The question belongs to the JSON it was asked about: editing the JSON or the category withdraws it.
  await editor.fill(json([items[1], items[0], { name: fed, location: 'Drawer 3' }]));
  await expect(question).toBeHidden();
  await previewButton(dialog).click();
  await expect(question).toBeVisible();
  await dialog.getByLabel('Category').selectOption({ label: otherCategory });
  await expect(question).toBeHidden();
  await dialog.getByLabel('Category').selectOption({ label: categoryName });
  await previewButton(dialog).click();
  await dialog.getByRole('button', { name: 'Keep photos with the same-name items and preview' }).click();
  await expect(draft(dialog, 3).getByLabel('Location', { exact: true })).toHaveValue('Drawer 3');
  await expectPhotos(dialog, 3, ['fed.png']);
  await expectPhotos(dialog, 1, ['serial-002.png']);

  // The same names in another category are other items: their photos are only ever discarded.
  await dialog.getByRole('button', { name: 'Edit JSON' }).click();
  await dialog.getByLabel('Category').selectOption({ label: otherCategory });
  await editor.fill(JSON.stringify({ version: 1, category: otherCategory, items: [items[1], items[0], { name: fed, location: 'Drawer 3' }] }));
  await previewButton(dialog).click();
  await expect(question).toContainText('3 photos of 3 previewed items cannot be matched to the new JSON');
  await expect(dialog.getByRole('button', { name: 'Keep photos with the same-name items and preview' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Discard these photos and preview' }).click();
  for (const n of [1, 2, 3]) await expectPhotos(dialog, n, []);
});

test('an unexpected server failure is treated as an uncertain outcome', async ({ page, request }) => {
  const categoryName = unique('Flashes');
  await createCategory(request, categoryName);
  const dialog = await openBatch(page, categoryName, [unique('Metz 45')]);
  await draft(dialog, 1).getByLabel('Add photos to proposed item 1').setInputFiles(image('metz.png'));
  await page.route('**/api/items/batch', route => route.fulfill({
    status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNEXPECTED_ERROR', params: {} } })
  }), { times: 1 });
  const create = dialog.getByRole('button', { name: 'Create 1 Item' });
  await create.click();
  await expect(dialog.getByRole('heading', { name: 'The batch may have been created' })).toBeVisible();
  await expect(create).toBeDisabled();
  await expectPhotos(dialog, 1, ['metz.png']);
  // Going back to the JSON does not forget the open question either.
  await dialog.getByRole('button', { name: 'Edit JSON' }).click();
  await previewButton(dialog).click();
  await expect(dialog.getByRole('heading', { name: 'The batch may have been created' })).toBeVisible();
  await expect(create).toBeDisabled();
});

test('a photo the batch cannot take is refused on its card without changing the others', async ({ page, request }) => {
  const categoryName = unique('Tripods');
  await createCategory(request, categoryName);
  const dialog = await openBatch(page, categoryName, [unique('Manfrotto')]);
  await draft(dialog, 1).getByLabel('Add photos to proposed item 1').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await expect(draft(dialog, 1).getByRole('alert')).toHaveText('Only JPEG, PNG, WebP, and GIF images are allowed.');
  await expectPhotos(dialog, 1, []);
  const eleven = Array.from({ length: 11 }, (_value, index) => image(`photo-${index}.png`));
  await draft(dialog, 1).getByLabel('Add photos to proposed item 1').setInputFiles(eleven);
  await expect(draft(dialog, 1).getByRole('alert')).toHaveText('Item 1 can have at most 10 photos.');
  await expectPhotos(dialog, 1, []);
  // Items without photos stay valid.
  await expect(dialog.getByRole('button', { name: 'Create 1 Item' })).toBeEnabled();
});

test.describe('on a phone in portrait', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

  test('photos and folded drafts fit the screen without sideways scrolling', async ({ page, request }) => {
    const categoryName = unique('Phone Batch');
    await createCategory(request, categoryName);
    const name = unique('Very long proposed item name that has to wrap on a narrow phone screen');
    const dialog = await openBatch(page, categoryName, [name, unique('Second')]);
    await draft(dialog, 1).getByLabel('Add photos to proposed item 1').setInputFiles([image('a-photo-with-a-rather-long-file-name.png'), image('b.png')]);
    await expectPhotos(dialog, 1, ['a-photo-with-a-rather-long-file-name.png', 'b.png']);
    await expect(draft(dialog, 1).getByLabel('Take a photo for proposed item 1')).toHaveAttribute('capture', 'environment');
    await dialog.getByRole('button', { name: 'Expand all' }).click();
    await expect(draft(dialog, 2).getByLabel('Name *')).toBeVisible();

    const [layoutWidth, scrollWidth] = await page.evaluate(() => [window.innerWidth, document.documentElement.scrollWidth]);
    expect(layoutWidth).toBe(390);
    expect(scrollWidth).toBeLessThanOrEqual(390);
    expect(await dialog.locator('.modal-body').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
    // Every photo control is a 44px touch target (the file inputs themselves are hidden inside their buttons).
    const row = draft(dialog, 1).getByRole('listitem').first();
    for (const control of [...await row.locator('button').all(), ...await row.locator('label.btn').all()]) {
      const box = await control.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
    }
  });
});
