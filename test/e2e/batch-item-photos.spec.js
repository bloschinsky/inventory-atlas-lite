import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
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

const draft = (dialog, n) => dialog.getByRole('region', { name: `Proposed item ${n}`, exact: true });
const trayImages = dialog => dialog.getByRole('list', { name: 'Unassigned photos' }).getByRole('img');
const photoNames = (dialog, n) => draft(dialog, n).getByRole('list', { name: `Photos of proposed item ${n}`, exact: true }).getByRole('img');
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

  // Removing the middle draft never shifts its photos to the next one: they wait as unassigned photos.
  await dialog.getByRole('button', { name: 'Remove proposed item 2 from the batch' }).click();
  await expectPhotos(dialog, 2, ['smena.png']);
  await expect(draft(dialog, 2).getByText(smena)).toBeVisible();
  await expect(trayImages(dialog)).toHaveCount(1);
  await expect(trayImages(dialog).first()).toHaveAttribute('alt', 'kiev.png');

  // Editing the JSON and previewing the same names again keeps every photo, the unassigned one too.
  await dialog.getByRole('button', { name: 'Edit JSON' }).click();
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await expectPhotos(dialog, 1, ['zenit-back.png', 'zenit-lens.png']);
  await expectPhotos(dialog, 2, []);
  await expectPhotos(dialog, 3, ['smena.png']);
  await expect(trayImages(dialog)).toHaveCount(1);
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

  // The unassigned photo is never sent: Create waits until it is assigned or explicitly discarded.
  const createTwo = dialog.getByRole('button', { name: 'Create 2 Items' });
  await expect(createTwo).toBeDisabled();
  await expect(dialog.getByText('Assign or discard 1 unassigned photo first.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Discard 1 unassigned photo' }).click();
  await expect(trayImages(dialog)).toHaveCount(0);

  const requests = [];
  page.on('request', sent => { if (sent.url().endsWith('/api/items/batch')) requests.push(sent); });
  await createTwo.click();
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

// Batch Photo Assignment: the tray of unassigned photos and its proposals.
const assignPanel = dialog => dialog.getByRole('region', { name: 'Batch photo assignment' });
const proposal = dialog => dialog.getByRole('region', { name: 'Proposed assignment' });
async function assignFromTray(dialog, photo, itemLabel) {
  await dialog.getByLabel(`Assign ${photo} to`).selectOption({ label: itemLabel });
  await dialog.getByRole('button', { name: `Assign ${photo}`, exact: true }).click();
}

test('ten photos selected at once are assigned by their shown order after a review, and every item gets its cover', async ({ page, request }) => {
  const categoryName = unique('Lens Caps');
  const category = await createCategory(request, categoryName);
  const names = Array.from({ length: 10 }, (_value, index) => unique(`Cap ${index + 1}`));
  const dialog = await openBatch(page, categoryName, names);
  await dialog.getByRole('button', { name: 'Assign photos' }).click();
  await expect(assignPanel(dialog)).toContainText('0 unassigned photos. Items with photos: 0; without photos: 10.');

  // One selection of ten files, in a shuffled picker order, sorted naturally on request.
  const files = [10, 3, 1, 7, 2, 9, 5, 4, 8, 6].map(n => image(`IMG_${n}.png`));
  await dialog.getByLabel('Select photos for the batch').setInputFiles(files);
  await expect(trayImages(dialog)).toHaveCount(10);
  await dialog.getByRole('button', { name: 'Sort by file name' }).click();
  await expect(trayImages(dialog).first()).toHaveAttribute('alt', 'IMG_1.png');
  await expect(trayImages(dialog).last()).toHaveAttribute('alt', 'IMG_10.png');
  // Choosing the same files again adds nothing twice.
  await dialog.getByLabel('Select photos for the batch').setInputFiles(files.slice(0, 2));
  await expect(assignPanel(dialog).getByRole('status').first()).toHaveText('2 files are already in this batch and were skipped.');
  await expect(trayImages(dialog)).toHaveCount(10);

  // The proposal is reviewable and changes nothing until it is applied; Cancel leaves everything as it was.
  await dialog.getByRole('button', { name: 'By photo order' }).click();
  await expect(proposal(dialog)).toContainText('10 photos will be assigned. 0 unassigned photos will stay. 0 items will have no photo.');
  await expect(proposal(dialog).getByRole('listitem').nth(9)).toHaveText(`IMG_10.png → Item 10: ${names[9]} (0 photos)`);
  await proposal(dialog).getByRole('button', { name: 'Cancel' }).click();
  await expect(proposal(dialog)).toHaveCount(0);
  await expect(trayImages(dialog)).toHaveCount(10);
  await expectPhotos(dialog, 1, []);

  // Apply, then Undo returns every photo to the tray, and apply again.
  await dialog.getByRole('button', { name: 'By photo order' }).click();
  await dialog.getByRole('button', { name: 'Assign 10 photos' }).click();
  await expect(trayImages(dialog)).toHaveCount(0);
  await expect(dialog.getByText('10 of 10 with photos, 10 photos.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Undo' }).click();
  await expect(trayImages(dialog)).toHaveCount(10);
  await expect(trayImages(dialog).first()).toHaveAttribute('alt', 'IMG_1.png');
  await expectPhotos(dialog, 3, []);
  await dialog.getByRole('button', { name: 'By photo order' }).click();
  await dialog.getByRole('button', { name: 'Assign 10 photos' }).click();

  // The compact item list shows every cover without opening a card.
  const items = assignPanel(dialog).getByRole('list', { name: 'Items in this batch' });
  await expect(items.getByRole('img', { name: 'Cover of item 7: IMG_7.png' })).toBeVisible();
  // Folding, editing fields, and hiding the panel keep the assignment.
  await dialog.getByRole('button', { name: 'Expand all' }).click();
  await draft(dialog, 4).getByLabel('Location', { exact: true }).fill('Box 4');
  await dialog.getByRole('button', { name: 'Collapse all' }).click();
  await assignPanel(dialog).getByRole('button', { name: 'Hide' }).click();
  await expect(assignPanel(dialog)).toHaveCount(0);
  for (const n of [1, 4, 10]) await expectPhotos(dialog, n, [`IMG_${n}.png`]);

  await dialog.getByRole('button', { name: 'Create 10 Items' }).click();
  await expect(dialog).toBeHidden();
  const listed = (await (await request.get(`/api/items?categoryId=${category.id}&pageSize=20`)).json()).items;
  expect(listed).toHaveLength(10);
  for (const [index, name] of names.entries()) {
    const item = listed.find(candidate => candidate.name === name);
    const details = await (await request.get(`/api/items/${item.uuid}`)).json();
    expect(details.photos.map(photo => photo.filename)).toEqual([`IMG_${index + 1}.png`]);
    expect(item.thumbnail_id).toBe(details.photos[0].id);
  }
});

test('file names are matched only when unambiguous, and manual assignment resolves the rest without losing a photo', async ({ page, request }) => {
  const categoryName = unique('Cameras by Name');
  await createCategory(request, categoryName);
  const tag = unique('x').split(' ')[1];
  const [zenit, lamp, kiev, smena] = ['Zenit ET', 'Lamp', 'Kiev 88', 'Smena'].map(name => `${name} ${tag}`);
  const file = name => image(`${name.replace(/ /g, '_')}.png`);
  const dialog = await openBatch(page, categoryName, [zenit, lamp, lamp, kiev, smena]);
  await draft(dialog, 1).getByLabel('Add photos to proposed item 1').setInputFiles(image('zenit-old.png'));
  await dialog.getByRole('button', { name: 'Assign photos' }).click();
  await dialog.getByLabel('Select photos for the batch').setInputFiles([
    file(zenit), file(lamp), image(`${kiev.toLowerCase().replace(/ /g, '-')}.png`), image(`${kiev}.png`), image('unknown.png')
  ]);
  const kievDashed = `${kiev.toLowerCase().replace(/ /g, '-')}.png`;

  await dialog.getByRole('button', { name: 'By file name', exact: true }).click();
  await expect(proposal(dialog)).toContainText('1 photo will be assigned. 4 unassigned photos will stay. 4 items will have no photo.');
  await expect(proposal(dialog)).toContainText(`${zenit.replace(/ /g, '_')}.png → Item 1: ${zenit} (1 photo)`);
  await expect(proposal(dialog)).toContainText(`${lamp.replace(/ /g, '_')}.png — stays unassigned: several items have this name`);
  await expect(proposal(dialog)).toContainText(`${kievDashed} — stays unassigned: several photos have this file name`);
  await expect(proposal(dialog)).toContainText('unknown.png — stays unassigned: no item has this name');
  await dialog.getByRole('button', { name: 'Assign 1 photo' }).click();
  // A match is added after the existing photo: the cover stays.
  await expectPhotos(dialog, 1, ['zenit-old.png', `${zenit.replace(/ /g, '_')}.png`]);

  // Manual assignment with the keyboard: choose the item, then press Assign.
  await dialog.getByLabel(`Assign ${kievDashed} to`).selectOption({ label: `Item 4: ${kiev} (0 photos)` });
  await dialog.getByRole('button', { name: `Assign ${kievDashed}`, exact: true }).press('Enter');
  await expectPhotos(dialog, 4, [kievDashed]);
  await assignFromTray(dialog, `${lamp.replace(/ /g, '_')}.png`, `Item 2: ${lamp} (0 photos)`);
  await assignFromTray(dialog, `${kiev}.png`, `Item 4: ${kiev} (1 photo)`);
  await expectPhotos(dialog, 4, [kievDashed, `${kiev}.png`]);
  // Move: back to the tray, then to another item, where it becomes the cover.
  await draft(dialog, 1).getByRole('button', { name: `Move ${zenit.replace(/ /g, '_')}.png to unassigned photos` }).click();
  await expectPhotos(dialog, 1, ['zenit-old.png']);
  await assignFromTray(dialog, `${zenit.replace(/ /g, '_')}.png`, `Item 5: ${smena} (0 photos)`);
  await expectPhotos(dialog, 5, [`${zenit.replace(/ /g, '_')}.png`]);
  await assignPanel(dialog).getByRole('button', { name: 'Remove photo unknown.png' }).click();
  await expect(trayImages(dialog)).toHaveCount(0);
  await expect(assignPanel(dialog)).toContainText('0 unassigned photos. Items with photos: 4; without photos: 1.');

  // Photos that a new JSON cannot match can be kept as unassigned photos instead of being discarded.
  await dialog.getByRole('button', { name: 'Edit JSON' }).click();
  const editor = dialog.getByLabel('Item import JSON');
  await editor.fill((await editor.inputValue()).replace(smena, `${smena} 8M`));
  await previewButton(dialog).click();
  // The renamed item, and one of the two identical Lamp drafts, cannot be told apart in the new JSON.
  await expect(dialog.getByRole('alert')).toContainText('2 photos of 2 previewed items cannot be matched to the new JSON');
  await dialog.getByRole('button', { name: 'Keep them as unassigned photos and preview' }).click();
  await expectPhotos(dialog, 1, ['zenit-old.png']);
  await expectPhotos(dialog, 4, [kievDashed, `${kiev}.png`]);
  await expectPhotos(dialog, 5, []);
  await expect(trayImages(dialog)).toHaveCount(2);
  await expect(dialog.getByRole('button', { name: 'Create 5 Items' })).toBeDisabled();
  await assignFromTray(dialog, `${zenit.replace(/ /g, '_')}.png`, `Item 5: ${smena} 8M (0 photos)`);
  await assignFromTray(dialog, `${lamp.replace(/ /g, '_')}.png`, `Item 2: ${lamp} (0 photos)`);

  await dialog.getByRole('button', { name: 'Create 5 Items' }).click();
  await expect(dialog).toBeHidden();
  const created = (await (await request.get(`/api/items?search=${encodeURIComponent(`${kiev}`)}`)).json()).items;
  expect((await (await request.get(`/api/items/${created[0].uuid}`)).json()).photos.map(photo => photo.filename)).toEqual([kievDashed, `${kiev}.png`]);
});

test('different photos with the same file name and size are kept, and Undo returns only what is still assigned', async ({ page, request }) => {
  const categoryName = unique('Same Names');
  await createCategory(request, categoryName);
  // Three different images of exactly the same byte length, as fixed-size exports from different devices.
  const [red, green, blue] = await Promise.all(['#c33', '#3c3', '#33c'].map(background =>
    sharp({ create: { width: 8, height: 6, channels: 3, background } }).png().toBuffer()));
  expect(new Set([red.length, green.length, blue.length]).size).toBe(1);
  const named = buffer => ({ name: 'IMG_0001.png', mimeType: 'image/png', buffer });
  const names = [unique('First'), unique('Second'), unique('Third')];
  const dialog = await openBatch(page, categoryName, names);
  await draft(dialog, 1).getByLabel('Add photos to proposed item 1').setInputFiles(named(red));
  await dialog.getByRole('button', { name: 'Assign photos' }).click();

  // Within one selection and against the card's photo: only the same bytes are skipped.
  await dialog.getByLabel('Select photos for the batch').setInputFiles([named(green), named(red), named(blue)]);
  await expect(trayImages(dialog)).toHaveCount(2);
  await expect(assignPanel(dialog).getByRole('status').first()).toHaveText('1 file is already in this batch and was skipped.');
  // The same name stays ambiguous for file name matching; nothing is guessed.
  await dialog.getByRole('button', { name: 'By file name', exact: true }).click();
  await expect(proposal(dialog)).toContainText('0 photos will be assigned. 2 unassigned photos will stay.');
  await proposal(dialog).getByRole('button', { name: 'Cancel' }).click();

  // Apply by order, then remove one assigned photo: Undo offers only the photo still assigned.
  await dialog.getByRole('button', { name: 'By photo order' }).click();
  await dialog.getByRole('button', { name: 'Assign 2 photos' }).click();
  await expectPhotos(dialog, 2, ['IMG_0001.png']);
  await expectPhotos(dialog, 3, ['IMG_0001.png']);
  await draft(dialog, 2).getByRole('button', { name: 'Remove photo IMG_0001.png' }).click();
  await expect(assignPanel(dialog)).toContainText('Assigned 2 photos. 1 of them can still be undone.');
  await dialog.getByRole('button', { name: 'Undo' }).click();
  await expectPhotos(dialog, 3, []);
  await expect(trayImages(dialog)).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: 'Undo' })).toHaveCount(0);

  // Apply again, then remove that draft and discard its photo: nothing is left to undo.
  await dialog.getByRole('button', { name: 'By photo order' }).click();
  await dialog.getByRole('button', { name: 'Assign 1 photo' }).click();
  await expectPhotos(dialog, 2, ['IMG_0001.png']);
  await expect(dialog.getByRole('button', { name: 'Undo' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Remove proposed item 2 from the batch' }).click();
  await dialog.getByRole('button', { name: 'Discard 1 unassigned photo' }).click();
  await expect(dialog.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  // Later additions are counted against what the batch still holds.
  await dialog.getByLabel('Select photos for the batch').setInputFiles(named(green));
  await expect(trayImages(dialog)).toHaveCount(1);
  await assignFromTray(dialog, 'IMG_0001.png', `Item 2: ${names[2]} (0 photos)`);

  await dialog.getByRole('button', { name: 'Create 2 Items' }).click();
  await expect(dialog).toBeHidden();
  for (const name of [names[0], names[2]]) {
    const [item] = (await (await request.get(`/api/items?search=${encodeURIComponent(name)}`)).json()).items;
    expect((await (await request.get(`/api/items/${item.uuid}`)).json()).photos.map(photo => photo.filename)).toEqual(['IMG_0001.png']);
  }
});

/*
  The byte comparison of the tray, held on request: every File read waits until the test releases it,
  and every read is counted. Nothing depends on timing.
*/
const holdReads = page => page.addInitScript(() => {
  const read = Blob.prototype.arrayBuffer;
  Object.assign(window, { batchReads: 0, holdBatchReads: false, heldBatchReads: [] });
  Blob.prototype.arrayBuffer = function arrayBuffer() {
    window.batchReads += 1;
    if (!window.holdBatchReads) return read.call(this);
    return new Promise(resolve => window.heldBatchReads.push(() => resolve(read.call(this))));
  };
  window.releaseBatchReads = () => {
    window.holdBatchReads = false;
    window.heldBatchReads.splice(0).forEach(release => release());
  };
});

test('the tray reads no refused file, locks the batch while it compares a selection, and Cancel stops the comparison', async ({ page, request }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error));
  await holdReads(page);
  const categoryName = unique('Tray Checks');
  await createCategory(request, categoryName);
  const dialog = await openBatch(page, categoryName, [unique('First'), unique('Second')]);
  await draft(dialog, 1).getByLabel('Add photos to proposed item 1').setInputFiles(image('a.png'));
  await dialog.getByRole('button', { name: 'Assign photos' }).click();
  const select = dialog.getByLabel('Select photos for the batch');

  // Two oversized files with the same name and size are refused before a single byte is read.
  const big = { name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(16 * 1024 * 1024) };
  await page.evaluate(() => { window.batchReads = 0; });
  await select.setInputFiles([big, big]);
  await expect(assignPanel(dialog).getByRole('alert')).toHaveText('A file is larger than the 15 MB upload limit.');
  expect(await page.evaluate(() => window.batchReads)).toBe(0);
  await expect(trayImages(dialog)).toHaveCount(0);

  // While the same a.png is compared with the card's photo, nothing that changes the batch can be used.
  await page.evaluate(() => { window.holdBatchReads = true; });
  await select.setInputFiles(image('a.png'));
  await expect(assignPanel(dialog).getByRole('status').first()).toHaveText('Checking the chosen photos...');
  for (const control of [
    draft(dialog, 1).getByRole('button', { name: 'Remove photo a.png' }),
    draft(dialog, 1).getByLabel('Replace photo a.png'),
    draft(dialog, 1).getByRole('button', { name: 'Move a.png to unassigned photos' }),
    dialog.getByRole('button', { name: 'Remove proposed item 1 from the batch' }),
    dialog.getByRole('button', { name: 'Edit JSON' }),
    dialog.getByRole('button', { name: 'By photo order' }),
    dialog.getByRole('button', { name: 'Create 2 Items' }),
    select
  ]) await expect(control).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  await page.evaluate(() => window.releaseBatchReads());
  await expect(assignPanel(dialog).getByRole('status').first()).toHaveText('1 file is already in this batch and was skipped.');
  await expect(trayImages(dialog)).toHaveCount(0);
  await expect(draft(dialog, 1).getByRole('button', { name: 'Remove photo a.png' })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Edit JSON' })).toBeEnabled();

  // A different image with the same name and size is compared too; Cancel closes the dialog and stops it.
  // It never joins the tray, so one changed byte is enough to make it a different file of the same size.
  const other = Buffer.from(png);
  other[other.length - 20] ^= 0xff;
  await page.evaluate(() => { window.holdBatchReads = true; window.batchReads = 0; });
  await select.setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: other });
  await expect(assignPanel(dialog).getByRole('status').first()).toHaveText('Checking the chosen photos...');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  const readsAtClose = await page.evaluate(() => window.batchReads);
  await page.evaluate(() => window.releaseBatchReads());
  await page.getByRole('button', { name: 'More ways to add an item' }).click();
  await page.getByRole('button', { name: 'Batch Add from JSON' }).click();
  await expect(page.getByRole('dialog').getByLabel('Item import JSON')).toBeVisible();
  expect(await page.evaluate(() => window.batchReads)).toBe(readsAtClose);
  expect(errors).toEqual([]);
});

test.describe('on a phone in portrait', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

  test('the photo tray assigns by touch and fits the screen', async ({ page, request }) => {
    const categoryName = unique('Phone Tray');
    await createCategory(request, categoryName);
    const dialog = await openBatch(page, categoryName, [unique('First'), unique('Second'), unique('Third')]);
    await dialog.getByRole('button', { name: 'Assign photos' }).tap();
    await dialog.getByLabel('Select photos for the batch').setInputFiles([image('a-long-gallery-file-name-from-the-phone.png'), image('b.png')]);
    await dialog.getByRole('button', { name: 'By photo order' }).tap();
    await expect(proposal(dialog)).toContainText('2 photos will be assigned. 0 unassigned photos will stay. 1 item will have no photo.');
    await dialog.getByRole('button', { name: 'Assign 2 photos' }).tap();
    await expectPhotos(dialog, 2, ['b.png']);
    await draft(dialog, 2).getByRole('button', { name: 'Move b.png to unassigned photos' }).tap();
    await dialog.getByLabel('Assign b.png to').selectOption({ index: 3 });
    const assign = dialog.getByRole('button', { name: 'Assign b.png', exact: true });
    const box = await assign.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(await dialog.locator('.modal-body').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
    await assign.tap();
    await expectPhotos(dialog, 3, ['b.png']);
    await expect(dialog.getByText('2 of 3 with photos, 2 photos.')).toBeVisible();
  });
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
