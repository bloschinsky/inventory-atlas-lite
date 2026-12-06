import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { signIn, startServer, stopServer } from './serverProcess.js';

/*
  Image sources of Batch Add from JSON: the optional `photos` of an import document, Base64 decoding,
  the browser's source slots, and the server's image resolver with its network protections. Nothing
  here reaches the internet: host names point at a local test server through the fetcher's injectable
  resolver, only that server's loopback address is allowed, and every other address is refused before
  any connection.
*/
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), 'inventory-batch-photo-sources-test-'));

const {
  MAX_PHOTO_BASE64_LENGTH, MAX_PHOTO_BASE64_TOTAL_LENGTH, decodeBase64Photo, photoSourceUrlError, safePhotoFileName,
  urlPhotoFileName, withSourceKeys
} = await import('../shared/importPhotoSources.js');
const { imageDimensions } = await import('../shared/batchPhotos.js');
const { verifyImageInBrowser } = await import('../client/src/demo/imageVerifier.js');
const { carryPhotos, draftMatchKey, draftSignature } = await import('../client/src/batchPhotoAssignments.js');
const { parseItemImportDocument, parseItemImportDocumentWithPhotos, readItemImportDocument, readItemImportDocumentWithPhotos } =
  await import('../shared/itemImport.js');
const { canLoad, decodeSlot, decoderBusy, detachedPhoto, downloadSlot, reconcileSources, sourceHost, sourceSlots, useDecoder } = await import('../client/src/batchPhotoSources.js');
const { PublicWebClient } = await import('../server/src/integrations/publicWebClient.js');
const { readPublicUrl } = await import('../server/src/integrations/publicAddress.js');
const { verifyImage } = await import('../server/src/integrations/imageVerifier.js');
const { BatchPhotoSourceService } = await import('../server/src/services/batchPhotoSourceService.js');

const JPEG = readFileSync('test/fixtures/sound-blaster-audigy-ls-on-bubble-wrap.jpg');
const PNG = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#3c3' } }).png().toBuffer();
// Small on disk, but over the 100-megapixel decoding limit.
const HUGE_PNG = await sharp({ create: { width: 12000, height: 9000, channels: 3, background: '#000' } }).png({ compressionLevel: 9 }).toBuffer();
const base64 = bytes => Buffer.from(bytes).toString('base64');

const context = { categoryName: 'Cameras', fields: [{ id: 1, name: 'Mount', type: 'text' }] };
const doc = items => ({ version: 1, category: 'Cameras', items });
const refusal = (work, code, params) => assert.throws(work, error => {
  assert.equal(error.code, code, `expected ${code}, received ${error.code}: ${error.message}`);
  if (params) assert.deepEqual(error.params, params);
  return true;
});
const asyncRefusal = (work, status, code, params) => assert.rejects(work, error => {
  assert.equal(error.code, code, `expected ${code}, received ${error.code}: ${error.message}`);
  if (status) assert.equal(error.status, status);
  if (params) assert.deepEqual(error.params, params);
  return true;
});

// ---------------------------------------------------------------------------------------------
// The document format
// ---------------------------------------------------------------------------------------------

test('version 1 documents without photos read exactly as before, and an empty or null photos list names nothing', () => {
  const plain = doc([{ name: 'Zenit', customFields: { Mount: 'M42' } }]);
  const { drafts, photoSources } = readItemImportDocumentWithPhotos(plain, context);
  assert.deepEqual(drafts, readItemImportDocument(plain, context));
  assert.deepEqual(photoSources, [[]]);
  assert.equal(drafts[0].customFields.Mount, 'M42');
  // `photos` is never part of a draft, so the document the browser sends back cannot carry sources.
  for (const photos of [null, []]) {
    const read = readItemImportDocumentWithPhotos(doc([{ name: 'Kiev', photos }]), context);
    assert.deepEqual(read.photoSources, [[]]);
    assert.equal('photos' in read.drafts[0], false);
    assert.equal(readItemImportDocument(doc([{ name: 'Kiev', photos }]), context).length, 1);
  }
});

test('mixed sources are read in their order for each item, and items without photos stay valid', () => {
  const text = JSON.stringify(doc([
    { name: 'Zenit', photos: [{ url: ' https://cdn.example.com/zenit/front.jpg ' }, { base64: base64(PNG), mimeType: 'image/png', filename: 'back.png' }] },
    { name: 'Kiev' },
    { name: 'Smena', photos: [{ base64: base64(PNG), mimeType: 'image/png' }] }
  ]));
  const { drafts, photoSources } = parseItemImportDocumentWithPhotos(text, context);
  assert.deepEqual(drafts.map(draft => draft.name), ['Zenit', 'Kiev', 'Smena']);
  assert.deepEqual(photoSources.map(list => list.map(source => source.kind)), [['url', 'base64'], [], ['base64']]);
  assert.equal(photoSources[0][0].url, 'https://cdn.example.com/zenit/front.jpg');
  assert.equal(photoSources[0][1].filename, 'back.png');
  assert.equal(photoSources[2][0].filename, null);
  // A Base64 key is completed with the SHA-256 of its text (withSourceKeys); an address is its own key.
  assert.equal(photoSources[0][1].key, null);
  assert.equal(photoSources[0][0].key, 'url:https://cdn.example.com/zenit/front.jpg');
  // The batch API never resolves sources: such a document is refused, naming the first item that has any.
  refusal(() => parseItemImportDocument(text, context), 'IMPORT_PHOTO_SOURCES_UNRESOLVED', { index: 1 });
  refusal(() => readItemImportDocument(doc([{ name: 'A' }, { name: 'B', photos: [{ url: 'https://example.com/b.jpg' }] }]), context),
    'IMPORT_PHOTO_SOURCES_UNRESOLVED', { index: 2 });
});

test('every malformed source shape is refused with its item and photo position', () => {
  const read = photos => readItemImportDocumentWithPhotos(doc([{ name: 'A' }, { name: 'B', photos }]), context);
  const at = { index: 2, photo: 2 };
  const ok = { url: 'https://example.com/a.jpg' };
  refusal(() => read('https://example.com/a.jpg'), 'IMPORT_PHOTOS_NOT_ARRAY', { index: 2 });
  refusal(() => read({ url: 'x' }), 'IMPORT_PHOTOS_NOT_ARRAY', { index: 2 });
  refusal(() => read(Array.from({ length: 11 }, () => ok)), 'IMPORT_PHOTOS_TOO_MANY_FOR_ITEM', { index: 2, max: 10 });
  refusal(() => read([ok, 'https://example.com/b.jpg']), 'IMPORT_PHOTO_NOT_OBJECT', at);
  refusal(() => read([ok, null]), 'IMPORT_PHOTO_NOT_OBJECT', at);
  refusal(() => read([ok, { url: 'https://example.com/b.jpg', base64: 'AAAA', mimeType: 'image/png' }]), 'IMPORT_PHOTO_SOURCE_CONFLICT', at);
  refusal(() => read([ok, { filename: 'b.png', mimeType: 'image/png' }]), 'IMPORT_PHOTO_SOURCE_MISSING', at);
  refusal(() => read([ok, {}]), 'IMPORT_PHOTO_SOURCE_MISSING', at);
  refusal(() => read([ok, { url: 'https://example.com/b.jpg', filename: 'b.jpg' }]), 'IMPORT_PHOTO_UNSUPPORTED_PROPERTY',
    { ...at, property: 'filename', supported: 'url' });
  refusal(() => read([ok, { base64: 'AAAA', mimeType: 'image/png', size: 3 }]), 'IMPORT_PHOTO_UNSUPPORTED_PROPERTY',
    { ...at, property: 'size', supported: 'base64, mimeType, filename' });
  refusal(() => read([ok, { url: '' }]), 'IMPORT_PHOTO_TEXT_EXPECTED', { ...at, property: 'url' });
  refusal(() => read([ok, { url: null }]), 'IMPORT_PHOTO_TEXT_EXPECTED', { ...at, property: 'url' });
  refusal(() => read([ok, { url: 42 }]), 'IMPORT_PHOTO_TEXT_EXPECTED', { ...at, property: 'url' });
  refusal(() => read([ok, { base64: 'AAAA' }]), 'IMPORT_PHOTO_TEXT_EXPECTED', { ...at, property: 'mimeType' });
  refusal(() => read([ok, { base64: ['AAAA'], mimeType: 'image/png' }]), 'IMPORT_PHOTO_TEXT_EXPECTED', { ...at, property: 'base64' });
  refusal(() => read([ok, { base64: 'AAAA', mimeType: 'image/png', filename: 7 }]), 'IMPORT_PHOTO_TEXT_EXPECTED', { ...at, property: 'filename' });
  refusal(() => read([ok, { base64: 'AAAA', mimeType: 'image/svg+xml' }]), 'IMPORT_PHOTO_MIME_UNSUPPORTED',
    { ...at, supported: 'image/jpeg, image/png, image/webp, image/gif' });
  refusal(() => read([ok, { base64: 'AAAA', mimeType: 'image/png', filename: 'x'.repeat(256) }]), 'IMPORT_PHOTO_FILENAME_TOO_LONG', { ...at, max: 255 });
  // A blank or null file name is no file name.
  assert.equal(read([ok, { base64: 'AAAA', mimeType: 'image/png', filename: '' }]).photoSources[1][1].filename, null);
  // The item's own Source URL is a product page, never a photo, and stays a separate property.
  const separate = readItemImportDocumentWithPhotos(doc([{ name: 'A', sourceUrl: 'https://shop.example.com/a', photos: [ok] }]), context);
  assert.equal(separate.drafts[0].sourceUrl, 'https://shop.example.com/a');
  assert.equal(separate.photoSources[0][0].url, ok.url);
});

test('the whole document is bounded: at most 100 photos, and a bounded amount of Base64 text', () => {
  const ten = Array.from({ length: 10 }, (_, index) => ({ url: `https://example.com/${index}.jpg` }));
  const items = Array.from({ length: 11 }, (_, index) => ({ name: `Item ${index}`, photos: ten }));
  refusal(() => readItemImportDocumentWithPhotos(doc(items), context), 'IMPORT_PHOTOS_TOO_MANY', { max: 100 });
  assert.equal(readItemImportDocumentWithPhotos(doc(items.slice(0, 10)), context).photoSources.flat().length, 100);
  // One shared string keeps the test's memory small; the limit counts every source that names it.
  const half = 'A'.repeat(MAX_PHOTO_BASE64_TOTAL_LENGTH / 2 + 4);
  const large = { base64: half, mimeType: 'image/png' };
  refusal(() => readItemImportDocumentWithPhotos(doc([{ name: 'A', photos: [large] }, { name: 'B', photos: [large] }]), context),
    'IMPORT_PHOTOS_BASE64_TOTAL_TOO_LARGE', { max: 150 });
});

// ---------------------------------------------------------------------------------------------
// Base64 and names
// ---------------------------------------------------------------------------------------------

test('valid Base64 images decode to their bytes, with a safe file name and the extension of their real type', () => {
  const png = decodeBase64Photo({ base64: base64(PNG), mimeType: 'image/png', filename: '../../etc/back.jpg' }, 'fallback');
  assert.deepEqual(Buffer.from(png.bytes), PNG);
  assert.equal(png.type, 'image/png');
  assert.equal(png.name, 'back.png');
  const jpeg = decodeBase64Photo({ base64: base64(JPEG), mimeType: 'image/jpeg', filename: null }, 'item-1-photo-2');
  assert.equal(jpeg.name, 'item-1-photo-2.jpg');
  assert.equal(safePhotoFileName('C:\\photos\\front\u0000.jpg'), 'front.jpg');
  assert.equal(safePhotoFileName(' / '), null);
});

test('bad encoding, a MIME mismatch, non-images, and oversized data are refused without decoding too much', () => {
  const source = text => ({ base64: text, mimeType: 'image/png' });
  for (const bad of [`data:image/png;base64,${base64(PNG)}`, `${base64(PNG).slice(0, 20)}\n${base64(PNG).slice(20)}`, 'AAA', 'AA=A', '****', '-_-_']) {
    refusal(() => decodeBase64Photo(source(bad), 'x'), 'BATCH_PHOTO_SOURCE_BASE64_INVALID');
  }
  refusal(() => decodeBase64Photo({ base64: base64(JPEG), mimeType: 'image/png' }, 'x'), 'BATCH_PHOTO_SOURCE_MIME_MISMATCH',
    { declared: 'image/png', detected: 'image/jpeg' });
  refusal(() => decodeBase64Photo(source(base64(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))), 'x'), 'BATCH_PHOTO_SOURCE_NOT_IMAGE');
  refusal(() => decodeBase64Photo(source(''), 'x'), 'BATCH_PHOTO_SOURCE_NOT_IMAGE');
  // The encoded length is checked first: 20 MB of text is refused without being decoded.
  refusal(() => decodeBase64Photo(source('A'.repeat(MAX_PHOTO_BASE64_LENGTH + 4)), 'x'), 'BATCH_PHOTO_SOURCE_TOO_LARGE', { max: 15 });
});

test('image addresses get a first check in the browser and a file name from their last segment', () => {
  assert.equal(photoSourceUrlError('https://cdn.example.com/a.jpg'), null);
  assert.equal(photoSourceUrlError('not a url').code, 'BATCH_PHOTO_SOURCE_INVALID_URL');
  assert.equal(photoSourceUrlError(`https://example.com/${'a'.repeat(2050)}`).code, 'BATCH_PHOTO_SOURCE_INVALID_URL');
  assert.equal(photoSourceUrlError('file:///etc/passwd').code, 'BATCH_PHOTO_SOURCE_UNSUPPORTED_PROTOCOL');
  assert.equal(photoSourceUrlError('javascript:alert(1)').code, 'BATCH_PHOTO_SOURCE_UNSUPPORTED_PROTOCOL');
  assert.equal(photoSourceUrlError('https://user:secret@example.com/a.jpg').code, 'BATCH_PHOTO_SOURCE_URL_CREDENTIALS');
  assert.equal(urlPhotoFileName('https://cdn.example.com/p/Zenit%20ET.jpeg?w=800', 'image/webp', 'x'), 'Zenit ET.webp');
  assert.equal(urlPhotoFileName('https://cdn.example.com/', 'image/png', 'item-2-photo-1'), 'item-2-photo-1.png');
});

// ---------------------------------------------------------------------------------------------
// Source slots in the browser
// ---------------------------------------------------------------------------------------------

test('source keys are the exact content, and every listing of a source in an item is its own occurrence', async () => {
  const png = { base64: base64(PNG), mimeType: 'image/png' };
  const { photoSources } = readItemImportDocumentWithPhotos(doc([
    { name: 'A', photos: [{ ...png, filename: 'a.png' }, { ...png, filename: 'b.png' }, { ...png, filename: 'a.png' }, { url: 'https://cdn.example.com/x.jpg' }] },
    { name: 'B', photos: [{ ...png, filename: 'a.png' }] }
  ]), context);
  const [a, b] = await withSourceKeys(photoSources);
  // Same bytes under another name is another source; the key holds the full SHA-256, not a short hash.
  assert.match(a[0].key, /^base64:image\/png:"a\.png":[0-9a-f]{64}$/);
  assert.notEqual(a[0].key, a[1].key);
  assert.equal(a[0].key, a[2].key);
  assert.deepEqual(a.map(source => source.occurrence.slice(-2)), ['#0', '#0', '#1', '#0']);
  assert.equal(a[3].occurrence, 'url:https://cdn.example.com/x.jpg#0');
  // Occurrences are counted per item; the input is not changed.
  assert.equal(b[0].occurrence, a[0].occurrence);
  assert.equal(photoSources[0][0].key, null);
  // One differing character of the text changes the key.
  const [[other]] = await withSourceKeys([[{ kind: 'base64', ...png, base64: `${png.base64.slice(0, -4)}AAA=`, filename: 'a.png' }]]);
  assert.notEqual(other.key, a[0].key);
});

test('source slots keep their order and refuse bad or demo-only addresses', async () => {
  let key = 0;
  const nextKey = () => `p${key++}`;
  const [sources] = await withSourceKeys(readItemImportDocumentWithPhotos(doc([{ name: 'A', photos: [
    { url: 'https://cdn.example.com/a/front.jpg' }, { base64: base64(PNG), mimeType: 'image/png', filename: 'back.png' }, { url: 'ftp://example.com/x.jpg' }
  ] }]), context).photoSources);
  const photoSources = [sources];
  const slots = sourceSlots(photoSources[0], { position: 1, nextKey });
  assert.deepEqual(slots.map(slot => [slot.key, slot.name, slot.status, slot.error?.code ?? null]), [
    ['p0', 'front.jpg', 'pending', null], ['p1', 'back.png', 'pending', null], ['p2', 'x.jpg', 'error', 'BATCH_PHOTO_SOURCE_UNSUPPORTED_PROTOCOL']
  ]);
  assert.equal(sourceHost(slots[0]), 'cdn.example.com');
  assert.deepEqual(slots.map(canLoad), [true, false, false]);
  // The public demo has no server to download through: a web address is unavailable there, Base64 is not.
  const demo = sourceSlots(photoSources[0], { position: 1, nextKey, demo: true });
  assert.deepEqual(demo.map(slot => slot.error?.code ?? null), ['BATCH_PHOTO_SOURCE_DEMO_UNAVAILABLE', null, 'BATCH_PHOTO_SOURCE_UNSUPPORTED_PROTOCOL']);
  assert.equal(canLoad(demo[0]), false);
  assert.equal(slots[1].occurrence, sources[1].occurrence);
});

/*
  A new preview of an item whose photos were reviewed: the sources as the dialog builds them (keys,
  occurrences, slots), and the photos the user had, as reconcileSources reconciles them.
*/
const urlSource = name => ({ url: `https://cdn.example.com/${name}.jpg` });
async function previewSources(photos) {
  let key = 0;
  const [sources] = await withSourceKeys(readItemImportDocumentWithPhotos(doc([{ name: 'A', photos }]), context).photoSources);
  return sourceSlots(sources, { position: 1, nextKey: () => `new${key++}` });
}
const loaded = (slot, name = slot.name) => ({ key: slot.key, file: { name }, url: `blob:${name}`, occurrence: slot.occurrence });
const names = photos => photos.map(photo => photo.file?.name ?? `(${photo.name})`);

test('an unchanged source list keeps every decision: order, cover, replacements, and removals', async () => {
  const first = await previewSources([urlSource('a'), urlSource('b'), urlSource('c')]);
  const initial = reconcileSources({ slots: first });
  assert.deepEqual(initial.dismissed, []);
  // The user loaded A, replaced C with a local file, made it the cover, removed B, and added a photo by hand.
  const carried = [loaded(first[2], 'mine-c.jpg'), loaded(first[0]), { key: 'm', file: { name: 'hand.jpg' }, url: 'blob:hand' }];
  const previous = { sourceList: initial.sourceList, dismissed: [first[1].occurrence] };
  const again = reconcileSources({ carried, previous, slots: await previewSources([urlSource('a'), urlSource('b'), urlSource('c')]) });
  assert.equal(again.photos, carried);
  assert.deepEqual(names(again.photos), ['mine-c.jpg', 'a.jpg', 'hand.jpg']);
  assert.deepEqual(again.dismissed, previous.dismissed);
  assert.deepEqual([again.stale, again.dropped], [[], []]);
});

test('a changed source list follows the document: removed, replaced, reordered, and added sources', async () => {
  const first = await previewSources([urlSource('a'), urlSource('b')]);
  const previous = { sourceList: first.map(slot => slot.occurrence), dismissed: [] };
  const hand = { key: 'm', file: { name: 'hand.jpg' }, url: 'blob:hand' };
  // A and B loaded, then the array becomes [C]: neither stays, A is no longer the cover, C is new.
  const replaced = reconcileSources({ carried: [loaded(first[0]), loaded(first[1]), hand], previous, slots: await previewSources([urlSource('c')]) });
  assert.deepEqual(names(replaced.photos), ['(c.jpg)', 'hand.jpg']);
  assert.deepEqual(names(replaced.stale), ['a.jpg', 'b.jpg']);
  assert.deepEqual(replaced.dropped, []);
  // An empty array: nothing of the sources stays, and a waiting source is dropped rather than offered.
  const emptied = reconcileSources({ carried: [loaded(first[0]), first[1]], previous, slots: [] });
  assert.deepEqual([names(emptied.photos), names(emptied.stale), names(emptied.dropped)], [[], ['a.jpg'], ['(b.jpg)']]);
  // A reordered list takes the document's order, and so its cover; each loaded photo is reused.
  const reordered = reconcileSources({ carried: [loaded(first[0]), loaded(first[1])], previous,
    slots: await previewSources([urlSource('b'), urlSource('new'), urlSource('a')]) });
  assert.deepEqual(names(reordered.photos), ['b.jpg', '(new.jpg)', 'a.jpg']);
  assert.deepEqual(reordered.stale, []);
  // A source the user removed stays removed while the document lists it, and is forgotten once it does not.
  const removed = { ...previous, dismissed: [first[1].occurrence] };
  const kept = reconcileSources({ carried: [loaded(first[0])], previous: removed, slots: await previewSources([urlSource('b'), urlSource('a'), urlSource('d')]) });
  assert.deepEqual(names(kept.photos), ['a.jpg', '(d.jpg)']);
  assert.deepEqual(kept.dismissed, [first[1].occurrence]);
  assert.deepEqual(reconcileSources({ carried: [loaded(first[0])], previous: removed, slots: await previewSources([urlSource('a')]) }).dismissed, []);
});

test('a source listed twice is two photos, and a source moved to another item is never attached twice', async () => {
  const png = { base64: base64(PNG), mimeType: 'image/png', filename: 'p.png' };
  const once = await previewSources([png]);
  const previous = { sourceList: once.map(slot => slot.occurrence), dismissed: [] };
  const twice = reconcileSources({ carried: [loaded(once[0])], previous, slots: await previewSources([png, png]) });
  assert.deepEqual(names(twice.photos), ['p.png', '(p.png)']);
  // The same bytes under another file name are another source.
  const renamed = reconcileSources({ carried: [loaded(once[0])], previous, slots: await previewSources([{ ...png, filename: 'q.png' }]) });
  assert.deepEqual([names(renamed.photos), names(renamed.stale)], [['(q.png)'], ['p.png']]);
  // Moved from item A to item B: A reports its loaded photo as stale, B gets a new slot of its own.
  const fromA = reconcileSources({ carried: [loaded(once[0])], previous, slots: [] });
  const toB = reconcileSources({ slots: await previewSources([png]) });
  assert.deepEqual([names(fromA.photos), names(fromA.stale), names(toB.photos)], [[], ['p.png'], ['(p.png)']]);
  // A photo that leaves its item no longer stands for that item's source.
  assert.equal('occurrence' in detachedPhoto(loaded(once[0])), false);
});

test('a preview follows a draft that has only removed sources, and reports where carried photos came from', () => {
  const entry = (name, photos = [], sourceList = []) => ({ categoryId: 1, signature: draftSignature({ name }), matchKey: draftMatchKey(name), photos, sourceList });
  const onlyRemoved = entry('Lamp', [], ['url:https://cdn.example.com/a.jpg#0']);
  const withPhoto = entry('Desk', ['d']);
  const result = carryPhotos([onlyRemoved, withPhoto, entry('Gone', [], ['x#0'])], [entry('Desk'), entry('Lamp')]);
  assert.deepEqual(result.assigned, [['d'], []]);
  assert.deepEqual(result.from, [withPhoto, onlyRemoved]);
  // A draft that holds nothing is never something to ask about.
  assert.deepEqual([result.byName, result.lost], [[], []]);
});

test('a Base64 slot becomes a checked local file, and a web address is downloaded only through the resolver', async () => {
  const [slot] = sourceSlots([{ kind: 'base64', base64: base64(PNG), mimeType: 'image/png', filename: 'back.png', key: 'k', occurrence: 'k#0' }], { position: 1, nextKey: () => 'p0' });
  const file = await decodeSlot(slot, async () => 'ok');
  assert.equal(file.name, 'back.png');
  assert.equal(file.type, 'image/png');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), PNG);
  await assert.rejects(decodeSlot(slot, async () => 'invalid'), { code: 'BATCH_PHOTO_SOURCE_NOT_IMAGE' });
  await assert.rejects(decodeSlot(slot, async () => 'dimensions'), { code: 'BATCH_PHOTO_SOURCE_DIMENSIONS_TOO_LARGE' });

  const [web] = sourceSlots([{ kind: 'url', url: 'https://cdn.example.com/a/front.jpg?x=1', key: 'u', occurrence: 'u#0' }], { position: 1, nextKey: () => 'p1' });
  const calls = [];
  const signal = new AbortController().signal;
  const downloaded = await downloadSlot(web, async (url, options) => {
    calls.push({ url, options });
    return new Blob([PNG], { type: 'image/png' });
  }, signal);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/items/batch/photo-source');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.signal, signal);
  assert.deepEqual(JSON.parse(calls[0].options.body), { url: 'https://cdn.example.com/a/front.jpg?x=1' });
  // The file is named after the address but typed by what the server proved the bytes to be.
  assert.equal(downloaded.name, 'front.png');
  assert.equal(downloaded.type, 'image/png');
});

// ---------------------------------------------------------------------------------------------
// The server's resolver
// ---------------------------------------------------------------------------------------------

test('the resolver may use only the default web ports, on the first address and on every redirect', () => {
  const strict = url => readPublicUrl(url, undefined, { defaultPortOnly: true });
  assert.equal(strict('https://cdn.example.com/a.jpg').href, 'https://cdn.example.com/a.jpg');
  assert.equal(strict('https://cdn.example.com:443/a.jpg').href, 'https://cdn.example.com/a.jpg');
  assert.equal(strict('http://cdn.example.com:80/a.jpg').href, 'http://cdn.example.com/a.jpg');
  for (const url of ['https://cdn.example.com:8443/a.jpg', 'http://cdn.example.com:443/a.jpg', 'https://cdn.example.com:22/', 'http://cdn.example.com:6379/']) {
    refusal(() => strict(url), 'URL_IMPORT_BLOCKED_PORT');
  }
  // The page import keeps its own rule.
  assert.equal(readPublicUrl('https://cdn.example.com:8443/a.jpg').port, '8443');
});

const received = [];
const site = http.createServer((req, res) => {
  received.push({ url: req.url, headers: req.headers });
  const send = (type, body) => {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length });
    res.end(body);
  };
  switch (req.url) {
    case '/front.png': return send('image/png', PNG);
    case '/photo.jpg': return send('image/jpeg', JPEG);
    case '/spoofed.png': return send('image/png', Buffer.from('<html><script>alert(1)</script></html>'));
    case '/truncated.jpg': return send('image/jpeg', JPEG.subarray(0, Math.floor(JPEG.length / 2)));
    case '/mismatch.png': return send('image/png', JPEG);
    case '/page.html': return send('text/html', Buffer.from('<html></html>'));
    case '/vector.svg': return send('image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    case '/huge.png': return send('image/png', HUGE_PNG);
    case '/big.jpg': {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      const chunk = Buffer.alloc(1024 * 1024, 0xff);
      for (let index = 0; index < 16; index += 1) res.write(chunk);
      return res.end();
    }
    case '/redirect-ok': res.writeHead(302, { Location: '/front.png' }); return res.end();
    case '/redirect-private': res.writeHead(302, { Location: 'http://10.0.0.8/front.png' }); return res.end();
    case '/redirect-metadata': res.writeHead(307, { Location: 'http://169.254.169.254/latest/meta-data/' }); return res.end();
    case '/redirect-local-name': res.writeHead(301, { Location: 'http://nas.local/front.png' }); return res.end();
    case '/redirect-ipv6': res.writeHead(302, { Location: 'http://[::ffff:127.0.0.1]/front.png' }); return res.end();
    case '/loop': res.writeHead(302, { Location: '/loop' }); return res.end();
    case '/forbidden': res.writeHead(403); return res.end();
    case '/hang': return undefined;
    default: res.writeHead(404); return res.end();
  }
});
await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
const port = site.address().port;
test.after(() => {
  site.closeAllConnections();
  site.close();
});

const HOSTS = {
  'img.test': ['127.0.0.1'], 'private.test': ['192.168.1.20'], 'mixed.test': ['127.0.0.1', '10.0.0.7'], 'ula.test': ['fd00::1'],
  'linklocal.test': ['fe80::1'], 'mapped.test': ['::ffff:10.0.0.1'], 'metadata.test': ['169.254.169.254']
};
const testLookup = (hostname, _options, callback) => {
  const addresses = HOSTS[hostname];
  if (!addresses) return callback(Object.assign(new Error('Not found'), { code: 'ENOTFOUND' }));
  return callback(null, addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 })));
};
// Only the local test server's loopback address stands in for the public internet; the test server's
// random port needs the port rule off here, which the unit test above covers on its own.
const resolver = (options = {}, service = {}) => new BatchPhotoSourceService({
  webClient: new PublicWebClient({ lookup: testLookup, isAllowedAddress: address => address === '127.0.0.1', ...options }),
  imageVerifier: verifyImage,
  ...service
});
const image = route => `http://img.test:${port}${route}`;
const requestsTo = route => received.filter(entry => entry.url === route).length;

test('a public image is downloaded and verified, with no cookies or credentials sent', async () => {
  const png = await resolver().resolve({ url: image('/front.png') });
  assert.equal(png.type, 'image/png');
  assert.deepEqual(png.data, PNG);
  const jpeg = await resolver().resolve({ url: image('/photo.jpg') });
  assert.equal(jpeg.type, 'image/jpeg');
  assert.deepEqual(jpeg.data, JPEG);
  assert.deepEqual((await resolver().resolve({ url: image('/redirect-ok') })).data, PNG);
  const headers = received.find(entry => entry.url === '/front.png').headers;
  for (const header of ['cookie', 'authorization', 'proxy-authorization', 'x-forwarded-for', 'x-csrf-token']) assert.equal(headers[header], undefined, header);
  assert.match(headers['user-agent'], /InventoryAtlasLite/);
});

test('loopback, private, link-local, mapped, and metadata destinations are refused before any connection', async () => {
  const before = received.length;
  // The real address policy: literals in every spelling, and names that only mean the local network.
  const real = new BatchPhotoSourceService({ webClient: new PublicWebClient({ lookup: testLookup, defaultPortOnly: true }), imageVerifier: verifyImage });
  for (const url of ['http://127.0.0.1/a.png', 'http://2130706433/a.png', 'http://0x7f.1/a.png', 'http://[::1]/a.png', 'http://[::ffff:127.0.0.1]/a.png',
    'http://[fe80::1]/a.png', 'http://169.254.169.254/latest/meta-data/', 'http://10.1.2.3/a.png', 'http://192.168.0.10/a.png', 'http://localhost/a.png',
    'http://nas.local/a.png', 'http://router.home.arpa/a.png']) {
    await asyncRefusal(real.resolve({ url }), 400, 'BATCH_PHOTO_SOURCE_BLOCKED_HOST');
  }
  // Names whose DNS answers are private, mixed, ULA, link-local, IPv4-mapped, or the metadata address.
  for (const host of ['private.test', 'mixed.test', 'ula.test', 'linklocal.test', 'mapped.test', 'metadata.test']) {
    await asyncRefusal(real.resolve({ url: `http://${host}/a.png` }), 400, 'BATCH_PHOTO_SOURCE_BLOCKED_HOST');
    await asyncRefusal(resolver().resolve({ url: `http://${host}:${port}/front.png` }), 400, 'BATCH_PHOTO_SOURCE_BLOCKED_HOST');
  }
  // Redirects to private, metadata, local, and mapped addresses are refused before they are followed.
  for (const route of ['/redirect-private', '/redirect-metadata', '/redirect-local-name', '/redirect-ipv6']) {
    await asyncRefusal(resolver().resolve({ url: image(route) }), 400, 'BATCH_PHOTO_SOURCE_BLOCKED_HOST');
  }
  // Only the redirecting responses themselves reached the test server: no refused destination was connected to.
  assert.deepEqual(received.slice(before).map(entry => entry.url), ['/redirect-private', '/redirect-metadata', '/redirect-local-name', '/redirect-ipv6']);
  await asyncRefusal(real.resolve({ url: 'https://cdn.example.com:8443/a.png' }), 400, 'BATCH_PHOTO_SOURCE_BLOCKED_PORT');
  await asyncRefusal(real.resolve({ url: 'ftp://cdn.example.com/a.png' }), 400, 'BATCH_PHOTO_SOURCE_UNSUPPORTED_PROTOCOL');
  await asyncRefusal(real.resolve({ url: 'https://me:pw@cdn.example.com/a.png' }), 400, 'BATCH_PHOTO_SOURCE_URL_CREDENTIALS');
  for (const url of [undefined, '', '   ', 42, 'x'.repeat(2049)]) await asyncRefusal(real.resolve({ url }), 400, 'BATCH_PHOTO_SOURCE_INVALID_URL');
  await asyncRefusal(real.resolve({ url: 'not an address' }), 400, 'BATCH_PHOTO_SOURCE_INVALID_URL');
});

test('a name that rebinds to a private address after the first answer is refused on the next connection', async () => {
  let lookups = 0;
  const rebinding = (_hostname, _options, callback) => {
    lookups += 1;
    callback(null, [{ address: lookups === 1 ? '127.0.0.1' : '10.1.2.3', family: 4 }]);
  };
  const before = requestsTo('/front.png');
  await asyncRefusal(resolver({ lookup: rebinding }).resolve({ url: `http://rebind.test:${port}/redirect-ok` }), 400, 'BATCH_PHOTO_SOURCE_BLOCKED_HOST');
  assert.equal(lookups, 2);
  assert.equal(requestsTo('/front.png'), before);
});

test('non-images, spoofed and truncated images, oversized files and pixels, timeouts, and failures are refused by code', async () => {
  await asyncRefusal(resolver().resolve({ url: image('/spoofed.png') }), 422, 'BATCH_PHOTO_SOURCE_NOT_IMAGE');
  await asyncRefusal(resolver().resolve({ url: image('/truncated.jpg') }), 422, 'BATCH_PHOTO_SOURCE_NOT_IMAGE');
  await asyncRefusal(resolver().resolve({ url: image('/page.html') }), 422, 'BATCH_PHOTO_SOURCE_NOT_IMAGE');
  await asyncRefusal(resolver().resolve({ url: image('/vector.svg') }), 422, 'BATCH_PHOTO_SOURCE_NOT_IMAGE');
  // The served type is not trusted: the stored type is the one the bytes prove.
  assert.equal((await resolver().resolve({ url: image('/mismatch.png') })).type, 'image/jpeg');
  await asyncRefusal(resolver().resolve({ url: image('/huge.png') }), 422, 'BATCH_PHOTO_SOURCE_DIMENSIONS_TOO_LARGE', { max: 100 });
  await asyncRefusal(resolver().resolve({ url: image('/big.jpg') }), 422, 'BATCH_PHOTO_SOURCE_TOO_LARGE', { max: 15 });
  await asyncRefusal(resolver().resolve({ url: image('/loop') }), 502, 'BATCH_PHOTO_SOURCE_TOO_MANY_REDIRECTS');
  await asyncRefusal(resolver().resolve({ url: image('/forbidden') }), 502, 'BATCH_PHOTO_SOURCE_REFUSED', { status: 403 });
  await asyncRefusal(resolver().resolve({ url: image('/missing.png') }), 502, 'BATCH_PHOTO_SOURCE_UNAVAILABLE', { status: 404 });
  await asyncRefusal(resolver().resolve({ url: `http://unknown.test:${port}/a.png` }), 502, 'BATCH_PHOTO_SOURCE_HOST_NOT_FOUND');
  const started = Date.now();
  await asyncRefusal(resolver({ timeoutMs: 300 }).resolve({ url: image('/hang') }), 504, 'BATCH_PHOTO_SOURCE_TIMEOUT');
  assert.ok(Date.now() - started < 3000);
});

test('parallel downloads and downloads per window are bounded', async () => {
  const limited = resolver({ maxConcurrent: 1, timeoutMs: 400 });
  const first = limited.resolve({ url: image('/hang') });
  await asyncRefusal(limited.resolve({ url: image('/front.png') }), 429, 'BATCH_PHOTO_SOURCE_BUSY');
  await asyncRefusal(first, 504, 'BATCH_PHOTO_SOURCE_TIMEOUT');

  let now = 1_000_000;
  const counted = resolver({}, { now: () => now });
  const stub = { get: async () => ({ url: 'https://cdn.example.com/a.png', body: PNG }) };
  counted.web = stub;
  for (let index = 0; index < 300; index += 1) await counted.resolve({ url: 'https://cdn.example.com/a.png' });
  await asyncRefusal(counted.resolve({ url: 'https://cdn.example.com/a.png' }), 429, 'BATCH_PHOTO_SOURCE_RATE_LIMITED');
  now += 10 * 60 * 1000;
  assert.equal((await counted.resolve({ url: 'https://cdn.example.com/a.png' })).type, 'image/png');
});

test('a resolution holds its place until its image is decoded, and a client that leaves stops it', async () => {
  // The verifier is held: the downloaded bytes wait for decoding, and that still counts as a running resolution.
  const releases = [];
  let decoded = 0;
  const held = new BatchPhotoSourceService({
    webClient: { get: async () => ({ url: 'https://cdn.example.com/a.png', body: PNG }) },
    imageVerifier: async () => {
      decoded += 1;
      return new Promise(resolve => releases.push(resolve));
    },
    maxActive: 2
  });
  const waiting = [held.resolve({ url: 'https://cdn.example.com/a.png' }), held.resolve({ url: 'https://cdn.example.com/b.png' })];
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(decoded, 2);
  await asyncRefusal(held.resolve({ url: 'https://cdn.example.com/c.png' }), 429, 'BATCH_PHOTO_SOURCE_BUSY');
  assert.equal(decoded, 2);
  releases[0]('ok');
  releases[1]('invalid');
  assert.equal((await waiting[0]).type, 'image/png');
  await asyncRefusal(waiting[1], 422, 'BATCH_PHOTO_SOURCE_NOT_IMAGE');
  // A refusal frees its place too.
  const next = held.resolve({ url: 'https://cdn.example.com/d.png' });
  await new Promise(resolve => setImmediate(resolve));
  releases[2]('ok');
  assert.equal((await next).type, 'image/png');

  // A client that goes away ends a running download at once, and nothing is decoded.
  let verified = 0;
  const service = resolver({ timeoutMs: 5000 }, { imageVerifier: async () => { verified += 1; return 'ok'; } });
  const controller = new AbortController();
  const started = Date.now();
  const hanging = service.resolve({ url: image('/hang') }, { signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await asyncRefusal(hanging, 499, 'BATCH_PHOTO_SOURCE_CANCELLED');
  assert.ok(Date.now() - started < 2000);
  // One that went away before the download ended is not decoded either.
  const late = new AbortController();
  const quick = new BatchPhotoSourceService({
    webClient: { get: async () => { late.abort(); return { url: 'https://cdn.example.com/a.png', body: PNG }; } },
    imageVerifier: async () => { verified += 1; return 'ok'; }
  });
  await asyncRefusal(quick.resolve({ url: 'https://cdn.example.com/a.png' }, { signal: late.signal }), 499, 'BATCH_PHOTO_SOURCE_CANCELLED');
  assert.equal(verified, 0);
  assert.equal(service.active + quick.active + held.active, 0);
});

test('the browser reads the declared size from the header and never decodes an image over the pixel budget', async () => {
  const formats = [['png', 'image/png', {}], ['gif', 'image/gif', {}], ['webp', 'image/webp', { lossless: true }], ['webp', 'image/webp', {}],
    ['jpeg', 'image/jpeg', {}], ['jpeg', 'image/jpeg', { progressive: true }]];
  for (const [format, type, options] of formats) {
    const bytes = await sharp({ create: { width: 37, height: 21, channels: 4, background: '#c33' } })[format](options).toBuffer();
    assert.deepEqual(imageDimensions(bytes, type), { width: 37, height: 21 }, `${format} ${JSON.stringify(options)}`);
  }
  // A WebP with an alpha channel has an extended (VP8X) header.
  const alpha = await sharp({ create: { width: 37, height: 21, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.5 } } }).webp().toBuffer();
  assert.deepEqual(imageDimensions(alpha, 'image/webp'), { width: 37, height: 21 });
  assert.deepEqual(imageDimensions(JPEG, 'image/jpeg'), { width: 5712, height: 4284 });
  assert.deepEqual(imageDimensions(HUGE_PNG, 'image/png'), { width: 12000, height: 9000 });
  for (const [bytes, type] of [[JPEG.subarray(0, 5), 'image/jpeg'], [PNG.subarray(0, 20), 'image/png'], [Buffer.from('GIF89a'), 'image/gif'], [PNG, 'image/jpeg']]) {
    assert.equal(imageDimensions(bytes, type), null);
  }

  // A tiny file whose header claims 60000 × 60000 pixels never reaches the browser's decoder.
  const claims = Buffer.from(PNG);
  claims.writeUInt32BE(60000, 16);
  claims.writeUInt32BE(60000, 20);
  const decodes = [];
  const original = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async blob => {
    decodes.push(blob.size);
    return { width: 8, height: 6, close() {} };
  };
  try {
    assert.equal(await verifyImageInBrowser(claims, 'image/png'), 'dimensions');
    assert.equal(await verifyImageInBrowser(PNG.subarray(0, 20), 'image/png'), 'invalid');
    assert.equal(decodes.length, 0);
    assert.equal(await verifyImageInBrowser(PNG, 'image/png'), 'ok');
    assert.equal(decodes.length, 1);
  } finally {
    globalThis.createImageBitmap = original;
  }
});

// ---------------------------------------------------------------------------------------------
// The HTTP contract
// ---------------------------------------------------------------------------------------------

test('over HTTP: the resolver refuses unsafe addresses, needs items:write, and the batch API never takes unresolved sources', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-batch-photo-sources-http-'));
  let server;
  try {
    server = await startServer(dataDir);
    const call = (url, options) => server.fetch(`${server.base}${url}`, options);
    const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const expectError = async (response, status, code) => {
      assert.equal(response.status, status);
      assert.equal((await response.json()).error.code, code);
    };

    // Every refusal here happens before a connection: literal addresses, ports, schemes, and shapes.
    await expectError(await call('/api/items/batch/photo-source', json({ url: `http://127.0.0.1:${server.base.split(':').pop()}/api/health` })), 400,
      'BATCH_PHOTO_SOURCE_BLOCKED_PORT');
    await expectError(await call('/api/items/batch/photo-source', json({ url: 'http://127.0.0.1/api/health' })), 400, 'BATCH_PHOTO_SOURCE_BLOCKED_HOST');
    await expectError(await call('/api/items/batch/photo-source', json({ url: 'http://[::ffff:7f00:1]/' })), 400, 'BATCH_PHOTO_SOURCE_BLOCKED_HOST');
    await expectError(await call('/api/items/batch/photo-source', json({ url: 'http://169.254.169.254/latest/meta-data/' })), 400, 'BATCH_PHOTO_SOURCE_BLOCKED_HOST');
    await expectError(await call('/api/items/batch/photo-source', json({ url: 'https://cdn.example.com:8443/a.png' })), 400, 'BATCH_PHOTO_SOURCE_BLOCKED_PORT');
    await expectError(await call('/api/items/batch/photo-source', json({ url: 'file:///etc/passwd' })), 400, 'BATCH_PHOTO_SOURCE_UNSUPPORTED_PROTOCOL');
    await expectError(await call('/api/items/batch/photo-source', json({})), 400, 'BATCH_PHOTO_SOURCE_INVALID_URL');

    // A viewer may not add photos, and an anonymous request never reaches the resolver.
    const viewerAccount = { username: 'source-viewer', password: 'source-viewer-password' };
    assert.equal((await call('/api/security/users', json({ ...viewerAccount, role: 'viewer' }))).status, 201);
    const viewer = await signIn(server.base, viewerAccount);
    assert.equal((await viewer(`${server.base}/api/items/batch/photo-source`, json({ url: 'https://cdn.example.com/a.png' }))).status, 403);
    assert.equal((await fetch(`${server.base}/api/items/batch/photo-source`, json({ url: 'https://cdn.example.com/a.png' }))).status, 401);

    // The batch API refuses a document that still names sources, as JSON and as multipart, and writes nothing.
    const category = await (await call('/api/categories', json({ name: 'Cameras' }))).json();
    const withSources = doc([{ name: 'Zenit', photos: [{ url: 'https://cdn.example.com/zenit.jpg' }] }]);
    await expectError(await call('/api/items/batch', json({ categoryId: category.id, document: withSources })), 400, 'IMPORT_PHOTO_SOURCES_UNRESOLVED');
    const multipart = new FormData();
    multipart.append('request', JSON.stringify({ categoryId: category.id, document: withSources, photos: [{ item: 1, files: ['f'] }] }));
    multipart.append('f', new Blob([PNG], { type: 'image/png' }), 'zenit.png');
    await expectError(await call('/api/items/batch', { method: 'POST', body: multipart }), 400, 'IMPORT_PHOTO_SOURCES_UNRESOLVED');
    const listed = await (await call(`/api/items?categoryId=${category.id}`)).json();
    assert.equal(listed.total ?? listed.items?.length ?? listed.length, 0);

    // A resolved source is an ordinary file of the multipart batch: its bytes are local and outlive its address.
    const resolved = await resolver().resolve({ url: image('/front.png') });
    const body = new FormData();
    body.append('request', JSON.stringify({ categoryId: category.id, document: doc([{ name: 'Zenit', photos: [] }]), photos: [{ item: 1, files: ['p0'] }] }));
    body.append('p0', new Blob([resolved.data], { type: resolved.type }), 'front.png');
    const created = await call('/api/items/batch', { method: 'POST', body });
    assert.equal(created.status, 201);
    const [item] = await created.json();
    await stopServer(server.child);
    server = await startServer(dataDir);
    const restarted = await server.fetch(`${server.base}/api/photos/${item.photos[0].id}`);
    assert.equal(restarted.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await restarted.arrayBuffer()), PNG);
  } finally {
    if (server) await stopServer(server.child);
  }
});

test('the browser decoder is admitted one decode at a time for the whole page, until the decode really ends', async () => {
  assert.equal(decoderBusy(), null);
  let finish;
  const first = useDecoder(() => new Promise(resolve => { finish = resolve; }));
  // Whoever asks next, from any preview or dialog, waits for the running decode; admitting two is refused.
  const busy = decoderBusy();
  assert.ok(busy);
  assert.throws(() => useDecoder(() => Promise.resolve()), /busy/);
  finish('file');
  assert.equal(await first, 'file');
  await busy;
  assert.equal(decoderBusy(), null);
  // A failed decode frees the decoder too, and its failure reaches the caller.
  await assert.rejects(useDecoder(() => Promise.reject(new Error('bad'))), /bad/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(decoderBusy(), null);
});
