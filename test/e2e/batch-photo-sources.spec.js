import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures.js';
import { createCategory, unique } from './helpers.js';

/*
  Image sources in Batch Add from JSON: Base64 photos decoded in the preview, web addresses loaded only
  after the user asks, per-source status with retry, replace, and remove, the order and cover kept,
  Create blocked until every source is settled, and one batch request with local files. The resolver
  is intercepted, so nothing leaves the test machine; its network rules are tested in Node.
*/
const png = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/sample-photo.png'));
const pngBase64 = png.toString('base64');
const image = name => ({ name, mimeType: 'image/png', buffer: png });
const RESOLVER = '**/api/items/batch/photo-source';

async function openBatch(page, categoryName, items) {
  await page.goto('/items');
  // A fresh headless page keeps the pointer at (0, 0), which expands the folded sidebar.
  await page.mouse.move(600, 400);
  await page.getByLabel('Category').selectOption({ label: categoryName });
  await page.getByRole('button', { name: 'More ways to add an item' }).click();
  await page.getByRole('button', { name: 'Batch Add from JSON' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Item import JSON').fill(JSON.stringify({ version: 1, category: categoryName, items }));
  await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
  return dialog;
}
const draft = (dialog, n) => dialog.getByRole('region', { name: `Proposed item ${n}`, exact: true });
const photoList = (dialog, n) => draft(dialog, n).getByRole('list', { name: `Photos of proposed item ${n}`, exact: true });
const photoImages = (dialog, n) => photoList(dialog, n).getByRole('img');

/*
  The resolver answers by address: `images` are served as the sample PNG, `failures` with their code
  and status, and `held` waits until the test releases it. Every request body is recorded.
*/
async function interceptResolver(page, { images = [], failures = {}, held = [] } = {}) {
  const requests = [];
  const releases = new Map();
  await page.route(RESOLVER, async route => {
    const { url } = route.request().postDataJSON();
    requests.push(url);
    if (held.includes(url)) await new Promise(resolve => releases.set(url, resolve));
    const failure = failures[url] ?? { status: 502, code: 'BATCH_PHOTO_SOURCE_CONNECTION_FAILED', params: {} };
    try {
      if (images.includes(url)) await route.fulfill({ status: 200, contentType: 'image/png', body: png });
      else await route.fulfill({ status: failure.status, contentType: 'application/json', body: JSON.stringify({ error: { code: failure.code, params: failure.params ?? {} } }) });
    } catch {
      // The browser cancelled this request while it was held; there is no one left to answer.
    }
  });
  return { requests, release: url => releases.get(url)?.() };
}

test('URL and Base64 photo sources are loaded only on request, settled one by one, and created as local photos', async ({ page, request }) => {
  const categoryName = unique('Source Cameras');
  const category = await createCategory(request, categoryName);
  const [zenit, kiev, smena] = [unique('Zenit'), unique('Kiev'), unique('Smena')];
  const front = 'https://cdn.example.com/zenit/front.jpg';
  const missing = 'https://images.example.org/smena/side.jpg';
  const top = 'https://images.example.org/smena/top.jpg';
  const resolver = await interceptResolver(page, {
    images: [front, top],
    failures: { [missing]: { status: 502, code: 'BATCH_PHOTO_SOURCE_UNAVAILABLE', params: { status: 404 } } }
  });
  const dialog = await openBatch(page, categoryName, [
    { name: zenit, photos: [{ url: front }, { base64: pngBase64, mimeType: 'image/png', filename: 'back.png' }] },
    { name: kiev },
    { name: smena, photos: [{ url: missing }, { url: top }] }
  ]);

  // Base64 is decoded at once in the browser; web addresses wait, and the hosts are named before consent.
  await expect(photoImages(dialog, 1)).toHaveCount(1);
  await expect(photoImages(dialog, 1)).toHaveAttribute('alt', 'back.png');
  const consent = dialog.getByRole('region', { name: 'Images from web addresses' });
  await expect(consent).toContainText('This document names 3 images on the web.');
  await expect(consent).toContainText('from: cdn.example.com, images.example.org');
  await expect(draft(dialog, 1)).toContainText('Not loaded yet. It will be downloaded from cdn.example.com.');
  await expect(dialog.getByText('Load, replace, or remove 3 images from the document first.')).toBeVisible();
  const create = dialog.getByRole('button', { name: 'Create 3 Items' });
  await expect(create).toBeDisabled();
  expect(resolver.requests).toEqual([]);
  // The order of the document is kept: the waiting web address is still the cover.
  await expect(photoList(dialog, 1).getByRole('listitem').first()).toContainText('front.jpg');
  await expect(photoList(dialog, 1).getByRole('listitem').first()).toContainText('Cover');

  await consent.getByRole('button', { name: 'Load 3 images' }).click();
  await expect(photoImages(dialog, 1)).toHaveCount(2);
  await expect(photoImages(dialog, 1).first()).toHaveAttribute('alt', 'front.png');
  await expect(photoImages(dialog, 3)).toHaveCount(1);
  await expect(draft(dialog, 3)).toContainText('The image could not be downloaded (HTTP 404).');
  expect(resolver.requests.toSorted()).toEqual([front, missing, top].toSorted());

  // A failed source never disappears on its own: it can be tried again, replaced, or removed.
  await draft(dialog, 3).getByRole('button', { name: 'Try loading image side.jpg again' }).click();
  await expect.poll(() => resolver.requests.filter(url => url === missing).length).toBe(2);
  await expect(draft(dialog, 3)).toContainText('The image could not be downloaded (HTTP 404).');
  await expect(create).toBeDisabled();
  await expect(dialog.getByText('Load, replace, or remove 1 image from the document first.')).toBeVisible();
  await draft(dialog, 3).getByLabel('Replace photo side.jpg').setInputFiles(image('smena-side-local.png'));
  await expect(photoImages(dialog, 3)).toHaveCount(2);
  await draft(dialog, 3).getByRole('button', { name: 'Make top.png the cover photo' }).click();
  await expect(photoImages(dialog, 3).first()).toHaveAttribute('alt', 'top.png');
  await expect(consent).toBeHidden();

  // One batch request carries every photo as a local file, in the reviewed order.
  const batch = page.waitForRequest(candidate => candidate.url().endsWith('/api/items/batch') && candidate.method() === 'POST');
  await expect(create).toBeEnabled();
  await create.click();
  expect((await batch).headers()['content-type']).toMatch(/^multipart\/form-data/);
  await expect(page.getByText(`Created 3 items in ${categoryName}.`)).toBeVisible();
  const listed = (await (await request.get(`/api/items?categoryId=${category.id}&pageSize=10`)).json()).items;
  const photosOf = async name => (await (await request.get(`/api/items/${listed.find(item => item.name === name).uuid}`)).json()).photos;
  expect((await photosOf(zenit)).map(photo => photo.filename)).toEqual(['front.png', 'back.png']);
  expect(await photosOf(kiev)).toEqual([]);
  const smenaPhotos = await photosOf(smena);
  expect(smenaPhotos.map(photo => photo.filename)).toEqual(['top.png', 'smena-side-local.png']);
  // The stored photo is local: it is served by Atlas, not by the address it came from.
  const stored = await request.get(`/api/photos/${smenaPhotos[0].id}`);
  expect(stored.headers()['content-type']).toBe('image/png');
  expect(Buffer.from(await stored.body())).toEqual(png);
});

test('bad Base64, a type mismatch, and an invalid document are reported, and removed sources free Create', async ({ page, request }) => {
  const categoryName = unique('Source Errors');
  await createCategory(request, categoryName);
  const name = unique('Lens');
  const resolver = await interceptResolver(page);
  const dialog = await openBatch(page, categoryName, [{ name, photos: [{ url: 'https://cdn.example.com/a.png', base64: pngBase64, mimeType: 'image/png' }] }]);
  await expect(dialog.getByRole('alert')).toHaveText('Item 1, photo 1: use either "url" or "base64", not both.');

  await dialog.getByLabel('Item import JSON').fill(JSON.stringify({ version: 1, category: categoryName, items: [{ name, photos: [
    { base64: `data:image/png;base64,${pngBase64}`, mimeType: 'image/png', filename: 'prefixed.png' },
    { base64: pngBase64, mimeType: 'image/jpeg', filename: 'mismatch.jpg' },
    { base64: pngBase64, mimeType: 'image/png', filename: 'good.png' },
    { url: 'ftp://files.example.com/a.png' }
  ] }] }));
  await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(draft(dialog, 1)).toContainText('The Base64 data is malformed.');
  await expect(draft(dialog, 1)).toContainText('The data is an image of type image/png, but "mimeType" says image/jpeg.');
  await expect(draft(dialog, 1)).toContainText('Only http:// and https:// images can be loaded.');
  await expect(photoImages(dialog, 1)).toHaveCount(1);
  // Nothing here can be downloaded, so no consent is asked and no request is made.
  await expect(dialog.getByRole('region', { name: 'Images from web addresses' })).toBeHidden();
  const create = dialog.getByRole('button', { name: 'Create 1 Item' });
  await expect(create).toBeDisabled();
  for (const file of ['prefixed.png', 'mismatch.jpg', 'a.png']) await draft(dialog, 1).getByRole('button', { name: `Remove photo ${file}` }).click();
  await expect(photoImages(dialog, 1)).toHaveAttribute('alt', 'good.png');
  await expect(create).toBeEnabled();
  expect(resolver.requests).toEqual([]);
});

test('a running download stops when its source is removed or the JSON is edited, and a new preview keeps loaded sources', async ({ page, request }) => {
  const categoryName = unique('Source Cancel');
  await createCategory(request, categoryName);
  const name = unique('Flash');
  const slow = 'https://cdn.example.com/slow.png';
  const kept = 'https://cdn.example.com/kept.png';
  const resolver = await interceptResolver(page, { images: [slow, kept], held: [slow] });
  const items = [{ name, photos: [{ url: kept }, { url: slow }] }];
  const dialog = await openBatch(page, categoryName, items);
  await dialog.getByRole('button', { name: 'Load image kept' }).click();
  await expect(photoImages(dialog, 1)).toHaveAttribute('alt', 'kept.png');
  await dialog.getByRole('button', { name: 'Load image slow' }).click();
  await expect(draft(dialog, 1)).toContainText('Downloading…');

  // Edit JSON stops the download; the next preview of the same document keeps the loaded photo and the waiting source.
  await dialog.getByRole('button', { name: 'Edit JSON' }).click();
  resolver.release(slow);
  await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(photoImages(dialog, 1)).toHaveCount(1);
  await expect(draft(dialog, 1)).toContainText('Not loaded yet. It will be downloaded from cdn.example.com.');
  expect(resolver.requests).toEqual([kept, slow]);

  // Removing a source while it downloads drops the late answer.
  await dialog.getByRole('button', { name: 'Load image slow' }).click();
  await expect(draft(dialog, 1)).toContainText('Downloading…');
  await draft(dialog, 1).getByRole('button', { name: 'Remove photo slow' }).click();
  resolver.release(slow);
  await expect(photoImages(dialog, 1)).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: 'Create 1 Item' })).toBeEnabled();
  expect(resolver.requests).toEqual([kept, slow, slow]);
});

test.describe('on a phone in portrait', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

  test('the source consent and the source rows fit the screen with touch-sized controls', async ({ page, request }) => {
    const categoryName = unique('Phone Sources');
    await createCategory(request, categoryName);
    const url = 'https://images.example-with-a-rather-long-host-name.org/catalogue/2026/a-photo-with-a-very-long-file-name.jpg';
    await interceptResolver(page, { images: [url] });
    const dialog = await openBatch(page, categoryName, [{ name: unique('Phone item'), photos: [{ url }] }]);
    const consent = dialog.getByRole('region', { name: 'Images from web addresses' });
    await expect(consent).toBeVisible();
    // The heading, the explanation, and the button stack inside the box; the button fits on screen.
    const [box, heading, text, button] = await Promise.all([consent, consent.getByRole('heading'), consent.locator('p'),
      consent.getByRole('button', { name: 'Load 1 image' })].map(locator => locator.boundingBox()));
    expect(heading.y + heading.height).toBeLessThanOrEqual(text.y);
    expect(text.y + text.height).toBeLessThanOrEqual(button.y);
    expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width);
    const [layoutWidth, scrollWidth] = await page.evaluate(() => [window.innerWidth, document.documentElement.scrollWidth]);
    expect(layoutWidth).toBe(390);
    expect(scrollWidth).toBeLessThanOrEqual(390);
    expect(await dialog.locator('.modal-body').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
    const row = photoList(dialog, 1).getByRole('listitem').first();
    for (const control of [...await row.locator('button').all(), ...await row.locator('label.btn').all()]) {
      const box = await control.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
    }
    await dialog.getByRole('button', { name: 'Load 1 image' }).tap();
    await expect(photoImages(dialog, 1)).toHaveAttribute('alt', 'a-photo-with-a-very-long-file-name.png');
    await expect(dialog.getByRole('button', { name: 'Create 1 Item' })).toBeEnabled();
  });
});
