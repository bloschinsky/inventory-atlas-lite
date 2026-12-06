import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { signIn, startServer, stopServer } from './serverProcess.js';

// Photos of Batch Add from JSON: the shared manifest rules, the browser's draft assignments, the
// atomic service, and the multipart HTTP contract, without the working database in data/.
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), 'inventory-batch-photos-test-'));

const {
  MAX_BATCH_PHOTOS, MAX_BATCH_PHOTO_PIXELS, MAX_BATCH_PHOTO_TOTAL_BYTES, MAX_PHOTOS_PER_BATCH_ITEM, detectImageType, readBatchPhotos,
  verifyBatchPhotos
} = await import('../shared/batchPhotos.js');
const {
  batchCreateOptions, byFileName, carryPhotos, draftMatchKey, draftSignature, itemNameKey, photoAdditionError, photoNameKey, proposeByName,
  proposeByOrder, sameFileBytes, trayAdditionError, withoutDuplicateFiles
} = await import('../client/src/batchPhotoAssignments.js');
const { applySchema } = await import('../server/src/db.js');
const { CategoryRepository } = await import('../server/src/repositories/categoryRepository.js');
const { CustomFieldRepository } = await import('../server/src/repositories/customFieldRepository.js');
const { ItemPhotoRepository } = await import('../server/src/repositories/itemPhotoRepository.js');
const { ItemHistoryRepository } = await import('../server/src/repositories/itemHistoryRepository.js');
const { ItemRepository } = await import('../server/src/repositories/itemRepository.js');
const { ItemHistoryService } = await import('../server/src/services/itemHistoryService.js');
const { CategoryService } = await import('../server/src/services/categoryService.js');
const { ItemService } = await import('../server/src/services/itemService.js');
const { verifyImage } = await import('../server/src/integrations/imageVerifier.js');
const { DatabaseMaintenance } = await import('../server/src/restore/databaseMaintenance.js');

const JPEG = readFileSync('test/fixtures/sound-blaster-audigy-ls-on-bubble-wrap.jpg');
// Small, complete images of the other three types; every one of them really decodes.
const image = format => sharp({ create: { width: 8, height: 6, channels: 3, background: '#c33' } })[format]().toBuffer();
const [PNG, GIF, WEBP] = await Promise.all(['png', 'gif', 'webp'].map(image));
// A PNG of 12,000 x 9,000 pixels: small on disk, but over the 100-megapixel decoding limit.
const HUGE_PNG = await sharp({ create: { width: 12000, height: 9000, channels: 3, background: '#000' } }).png({ compressionLevel: 9 }).toBuffer();

// multer's shape of one uploaded file.
const upload = (fieldname, originalname = `${fieldname}.png`, buffer = PNG, mimetype = 'image/png') =>
  ({ fieldname, originalname, mimetype, size: buffer.length, buffer });

const refusal = (work, code, params) => assert.throws(work, error => {
  assert.equal(error.status, 400, `expected 400, received ${error.status}: ${error.message}`);
  assert.equal(error.code, code);
  if (params) assert.deepEqual(error.params, params);
  return true;
});
const asyncRefusal = (work, code, params) => assert.rejects(work, error => {
  assert.equal(error.status, 400, `expected 400, received ${error.status}: ${error.message}`);
  assert.equal(error.code, code);
  if (params) assert.deepEqual(error.params, params);
  return true;
});

test('a signature only identifies the claimed format, not a valid image', () => {
  assert.equal(detectImageType(JPEG), 'image/jpeg');
  assert.equal(detectImageType(PNG), 'image/png');
  assert.equal(detectImageType(GIF), 'image/gif');
  assert.equal(detectImageType(WEBP), 'image/webp');
  // A bare signature is identified as well, which is why every photo is also decoded.
  assert.equal(detectImageType(Buffer.from([0xff, 0xd8, 0xff])), 'image/jpeg');
  for (const bytes of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('RIFF0000WAVE'), Buffer.alloc(0), Buffer.from('GIF8')]) {
    assert.equal(detectImageType(bytes), null);
  }
});

test('the server decodes a photo completely before it accepts it', async () => {
  for (const [bytes, type] of [[JPEG, 'image/jpeg'], [PNG, 'image/png'], [GIF, 'image/gif'], [WEBP, 'image/webp']]) {
    assert.equal(await verifyImage(bytes, type), 'ok', type);
  }
  // Truncated data, a valid signature followed by junk, a bare signature, and a type the bytes are not.
  assert.equal(await verifyImage(JPEG.subarray(0, JPEG.length / 2), 'image/jpeg'), 'invalid');
  assert.equal(await verifyImage(PNG.subarray(0, PNG.length - 20), 'image/png'), 'invalid');
  assert.equal(await verifyImage(Buffer.concat([PNG.subarray(0, 8), Buffer.from('not the rest of a PNG')]), 'image/png'), 'invalid');
  assert.equal(await verifyImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'), 'invalid');
  assert.equal(await verifyImage(JPEG, 'image/png'), 'invalid');
  // The size is read from the header, so an oversized image is refused without decoding its pixels.
  assert.equal(await verifyImage(HUGE_PNG, 'image/png'), 'dimensions');
});

test('every photo of a batch is verified, and the first refusal names its item and file', async () => {
  const seen = [];
  const verify = async (buffer, type) => { seen.push(type); return buffer === GIF ? 'invalid' : buffer === WEBP ? 'dimensions' : 'ok'; };
  await verifyBatchPhotos([[upload('a')], [], [upload('b', 'b.jpg', JPEG, 'image/jpeg')]], verify);
  assert.deepEqual(seen.sort(), ['image/jpeg', 'image/png']);
  await asyncRefusal(() => verifyBatchPhotos([[upload('a')], [upload('b', 'scan.gif', GIF, 'image/gif')]], verify), 'BATCH_PHOTO_NOT_IMAGE',
    { index: 2, name: 'scan.gif' });
  await asyncRefusal(() => verifyBatchPhotos([[upload('w', 'pano.webp', WEBP, 'image/webp')]], verify), 'BATCH_PHOTO_DIMENSIONS_TOO_LARGE',
    { index: 1, name: 'pano.webp', max: MAX_BATCH_PHOTO_PIXELS / 1000000 });
});

test('the photo manifest maps every file to exactly one item in its submitted order', () => {
  const files = [upload('k2'), upload('k1'), upload('k3', 'photo.jpg', JPEG, 'image/jpeg')];
  const photos = readBatchPhotos([{ item: 3, files: ['k3'] }, { item: 1, files: ['k2', 'k1'] }], files, 3);
  assert.deepEqual(photos.map(list => list.map(file => file.fieldname)), [['k2', 'k1'], [], ['k3']]);
  // The stored type is the one the bytes show, whatever the browser declared.
  assert.equal(readBatchPhotos([{ item: 1, files: ['a'] }], [upload('a', 'a.png', JPEG, 'image/png')], 1)[0][0].mimetype, 'image/jpeg');
  // No manifest and no files is the batch without photos.
  assert.deepEqual(readBatchPhotos(undefined, [], 2), [[], []]);
  assert.deepEqual(readBatchPhotos([], [], 1), [[]]);
});

test('a missing, extra, duplicate, or conflicting photo mapping refuses the whole batch', () => {
  const two = [upload('a'), upload('b')];
  refusal(() => readBatchPhotos(undefined, [upload('a')], 1), 'BATCH_PHOTO_UNREFERENCED', { key: 'a' });
  refusal(() => readBatchPhotos({ item: 1, files: ['a'] }, two, 1), 'BATCH_PHOTOS_MANIFEST_INVALID');
  for (const entry of [null, { item: 1 }, { item: 1, files: [] }, { item: 1, files: 'a' }, { item: 1, files: ['a b'] },
    { item: 1, files: ['a'], cover: 'a' }, { item: 1, files: [7] }]) {
    refusal(() => readBatchPhotos([entry], [upload('a')], 1), 'BATCH_PHOTOS_MANIFEST_INVALID');
  }
  refusal(() => readBatchPhotos([{ item: 0, files: ['a'] }], [upload('a')], 1), 'BATCH_PHOTOS_ITEM_INVALID', { item: '0' });
  refusal(() => readBatchPhotos([{ item: 2, files: ['a'] }], [upload('a')], 1), 'BATCH_PHOTOS_ITEM_INVALID', { item: '2' });
  refusal(() => readBatchPhotos([{ item: '1', files: ['a'] }], [upload('a')], 1), 'BATCH_PHOTOS_ITEM_INVALID');
  refusal(() => readBatchPhotos([{ item: 1, files: ['a'] }, { item: 1, files: ['b'] }], two, 1), 'BATCH_PHOTOS_ITEM_DUPLICATE', { index: 1 });
  // One file can never belong to two items, or twice to one.
  refusal(() => readBatchPhotos([{ item: 1, files: ['a'] }, { item: 2, files: ['a'] }], [upload('a')], 2), 'BATCH_PHOTO_KEY_DUPLICATE', { key: 'a' });
  refusal(() => readBatchPhotos([{ item: 1, files: ['a', 'a'] }], [upload('a')], 1), 'BATCH_PHOTO_KEY_DUPLICATE', { key: 'a' });
  refusal(() => readBatchPhotos([{ item: 1, files: ['a'] }], [upload('a'), upload('a')], 1), 'BATCH_PHOTO_KEY_DUPLICATE', { key: 'a' });
  refusal(() => readBatchPhotos([{ item: 1, files: ['a', 'c'] }], two, 1), 'BATCH_PHOTO_MISSING', { key: 'c' });
  refusal(() => readBatchPhotos([{ item: 1, files: ['a'] }], two, 1), 'BATCH_PHOTO_UNREFERENCED', { key: 'b' });
});

test('photo limits and image signatures are enforced per item, per file, and per batch', () => {
  const keys = count => Array.from({ length: count }, (_value, index) => `k${index}`);
  const eleven = keys(MAX_PHOTOS_PER_BATCH_ITEM + 1);
  refusal(() => readBatchPhotos([{ item: 1, files: eleven }], eleven.map(key => upload(key)), 1), 'BATCH_PHOTOS_TOO_MANY_FOR_ITEM',
    { index: 1, max: MAX_PHOTOS_PER_BATCH_ITEM });
  const many = keys(MAX_BATCH_PHOTOS + 1);
  const manifest = Array.from({ length: 11 }, (_value, index) => ({ item: index + 1, files: many.slice(index * 10, index * 10 + 10) }));
  refusal(() => readBatchPhotos(manifest, many.map(key => upload(key)), 11), 'BATCH_PHOTOS_TOO_MANY', { max: MAX_BATCH_PHOTOS });
  // Sizes are read from the upload, so the totals are checked without allocating the bytes.
  const large = keys(11).map(key => ({ ...upload(key), size: 14 * 1024 * 1024 }));
  refusal(() => readBatchPhotos(large.map((file, index) => ({ item: index + 1, files: [file.fieldname] })), large, 11), 'BATCH_PHOTOS_TOO_LARGE',
    { max: MAX_BATCH_PHOTO_TOTAL_BYTES / 1024 / 1024 });
  refusal(() => readBatchPhotos([{ item: 1, files: ['a'] }], [{ ...upload('a'), size: 16 * 1024 * 1024 }], 1), 'UPLOAD_FILE_TOO_LARGE');
  refusal(() => readBatchPhotos([{ item: 1, files: ['a'] }, { item: 2, files: ['b'] }],
    [upload('a'), upload('b', 'notes.png', Buffer.from('not an image'))], 2), 'BATCH_PHOTO_NOT_IMAGE', { index: 2, name: 'notes.png' });
});

test('a new preview moves photos on its own only to an unchanged, unique draft of the same category', () => {
  // As the dialog builds entries: the identity comes from the parsed document.
  const entry = (draft, photos = [], categoryId = 1) => ({
    categoryId, signature: draftSignature({ customFields: {}, ...draft }), matchKey: draftMatchKey(draft.name), photos
  });
  const withoutFrom = ({ from: _from, ...result }) => result;
  const zenit1 = { name: 'Zenit ET', serialNumber: '001' };
  const zenit2 = { name: 'Zenit ET', serialNumber: '002' };
  // Two items with one name, swapped in the JSON: each photo follows its own serial number, not its position.
  const swapped = carryPhotos([entry(zenit1, ['one']), entry(zenit2, ['two'])], [entry(zenit2), entry(zenit1)]);
  assert.deepEqual(withoutFrom(swapped), { assigned: [['two'], ['one']], byName: [], lost: [] });
  // A reordered or shortened document keeps unchanged items with their photos.
  const lamp = entry({ name: 'Lamp' }, ['a']);
  const moved = carryPhotos([lamp, entry({ name: 'Desk' }), entry({ name: 'Chair' }, ['c'])], [entry({ name: 'Chair' }), entry({ name: 'Lamp' })]);
  assert.deepEqual(withoutFrom(moved), { assigned: [['c'], ['a']], byName: [], lost: [] });
  // Identical duplicates cannot be told apart: their photos are reported, never handed out by position.
  const twin = entry({ name: 'Lamp' }, ['t']);
  const twins = carryPhotos([twin, entry({ name: 'Lamp' })], [entry({ name: 'Lamp' }), entry({ name: 'Lamp' })]);
  assert.deepEqual(withoutFrom(twins), { assigned: [[], []], byName: [], lost: [twin] });
  // The same names in another category never inherit photos.
  const other = carryPhotos([lamp], [entry({ name: 'Lamp' }, [], 2)]);
  assert.deepEqual(withoutFrom(other), { assigned: [[]], byName: [], lost: [lamp] });
  // A changed item with a unique name is only a candidate the user has to confirm.
  const changed = carryPhotos([lamp], [entry({ name: 'Desk' }), entry({ name: 'Lamp', location: 'Shelf' })]);
  assert.deepEqual(withoutFrom(changed), { assigned: [[], []], byName: [{ index: 1, entry: lamp }], lost: [] });
  // A renamed, removed, unnamed, or no longer unique item is lost.
  const renamed = carryPhotos([lamp, entry({ name: '' }, ['n'])], [entry({ name: 'Floor lamp' }), entry({ name: '', location: 'x' })]);
  assert.equal(renamed.lost.length, 2);
  const duplicated = carryPhotos([entry({ name: 'Desk' }, ['d'])], [entry({ name: 'Desk', location: 'a' }), entry({ name: 'Desk', location: 'b' })]);
  assert.equal(duplicated.lost.length, 1);
  assert.deepEqual(withoutFrom(carryPhotos([entry({ name: 'Lamp' })], [entry({ name: 'Desk' })])), { assigned: [[]], byName: [], lost: [] });
});

test('the browser checks a photo before it is added to a draft', () => {
  const file = (type = 'image/png', size = 10) => ({ type, size });
  const context = { current: [], batch: [], position: 2 };
  assert.equal(photoAdditionError([file(), file('image/webp')], context), null);
  assert.equal(photoAdditionError([file('image/svg+xml')], context).code, 'UNSUPPORTED_IMAGE_TYPE');
  assert.equal(photoAdditionError([file('image/png', 16 * 1024 * 1024)], context).code, 'UPLOAD_FILE_TOO_LARGE');
  const full = Array.from({ length: 10 }, () => file());
  assert.deepEqual(photoAdditionError([file()], { ...context, current: full }).params, { index: 2, max: 10 });
  assert.equal(photoAdditionError([file()], { ...context, batch: Array.from({ length: 100 }, () => file()) }).code, 'BATCH_PHOTOS_TOO_MANY');
});

// Batch Photo Assignment: tray photos and drafts as the dialog holds them.
const trayPhoto = name => ({ key: name, file: { name } });
const assignEntry = (name, photos = []) => ({ draft: { name }, photos });
const names = list => list.map(pair => [pair.photo.file.name, pair.entry.draft.name]);

test('order assignment gives the shown photos one each to the drafts without photos and never replaces a cover', () => {
  const drafts = Array.from({ length: 10 }, (_value, index) => assignEntry(`Item ${index + 1}`));
  const photos = Array.from({ length: 10 }, (_value, index) => trayPhoto(`IMG_${index + 1}.jpg`));
  const all = proposeByOrder(photos, drafts);
  assert.deepEqual(names(all.pairs), photos.map((photo, index) => [photo.file.name, `Item ${index + 1}`]));
  assert.deepEqual([all.unmatched, all.itemsLeft], [[], []]);

  // Drafts that already have photos are skipped; extra photos stay; missing photos leave drafts without one.
  const mixed = [assignEntry('A', [trayPhoto('a.jpg')]), assignEntry('B'), assignEntry('C')];
  const more = proposeByOrder([trayPhoto('1.jpg'), trayPhoto('2.jpg'), trayPhoto('3.jpg')], mixed);
  assert.deepEqual(names(more.pairs), [['1.jpg', 'B'], ['2.jpg', 'C']]);
  assert.deepEqual(more.unmatched.map(row => [row.photo.file.name, row.reason]), [['3.jpg', 'noItemLeft']]);
  const fewer = proposeByOrder([trayPhoto('1.jpg')], mixed);
  assert.deepEqual(names(fewer.pairs), [['1.jpg', 'B']]);
  assert.deepEqual(fewer.itemsLeft.map(entry => entry.draft.name), ['C']);
  // Proposing changes nothing.
  assert.equal(mixed[1].photos.length, 0);
});

test('file name assignment takes only exact, unambiguous normalized matches and never guesses', () => {
  assert.equal(photoNameKey('Zenit_ET.JPG'), 'zenit et');
  assert.equal(photoNameKey('zenit-et .png'), 'zenit et');
  assert.equal(itemNameKey('  Zenit   ET '), 'zenit et');
  assert.equal(photoNameKey('Київ-88.jpeg'), itemNameKey('КИЇВ 88'));
  assert.equal(photoNameKey('archive.tar.gz'), 'archive tar');

  const full = assignEntry('Full', Array.from({ length: 10 }, (_value, index) => trayPhoto(`f${index}.jpg`)));
  const drafts = [assignEntry('Zenit ET', [trayPhoto('old.jpg')]), assignEntry('Lamp'), assignEntry('Lamp'), assignEntry('Kiev 88'), full, assignEntry('Smena')];
  const photos = ['zenit_et.jpg', 'lamp.jpg', 'kiev-88.png', 'Kiev 88.jpg', 'full.png', 'unknown.gif', 'Smena 8M.jpg'].map(trayPhoto);
  const result = proposeByName(photos, drafts);
  // A match is added after the existing photos, so the cover of Zenit ET stays.
  assert.deepEqual(names(result.pairs), [['zenit_et.jpg', 'Zenit ET']]);
  assert.deepEqual(result.unmatched.map(row => [row.photo.file.name, row.reason]), [
    ['lamp.jpg', 'duplicateItems'],
    ['kiev-88.png', 'duplicateFiles'],
    ['Kiev 88.jpg', 'duplicateFiles'],
    ['full.png', 'itemFull'],
    ['unknown.gif', 'noMatch'],
    ['Smena 8M.jpg', 'noMatch']
  ]);
  assert.deepEqual(result.itemsLeft.map(entry => entry.draft.name), ['Lamp', 'Lamp', 'Kiev 88', 'Smena']);
  // An unnamed draft never matches a file whose name normalizes to nothing.
  assert.deepEqual(proposeByName([trayPhoto('.jpg')], [assignEntry('')]).unmatched.map(row => row.reason), ['noMatch']);
});

test('the tray refuses unsupported files, keeps the batch limits, skips files it already holds, and sorts naturally', async () => {
  const file = (name, size = 10, type = 'image/png', lastModified = 1) => ({ name, size, type, lastModified });
  // Eleven photos fit the tray: the per-item limit applies only when one is assigned.
  assert.equal(trayAdditionError(Array.from({ length: 11 }, (_value, index) => file(`${index}.png`)), []), null);
  assert.equal(trayAdditionError([file('a.svg', 10, 'image/svg+xml')], []).code, 'UNSUPPORTED_IMAGE_TYPE');
  assert.equal(trayAdditionError([file('a.png', 16 * 1024 * 1024)], []).code, 'UPLOAD_FILE_TOO_LARGE');
  assert.equal(trayAdditionError([file('a.png')], Array.from({ length: MAX_BATCH_PHOTOS }, () => file('x.png'))).code, 'BATCH_PHOTOS_TOO_MANY');

  // Only equal bytes make a duplicate: the name and the size are not a file's identity.
  const bytes = (fill, length = 10) => new Uint8Array(length).fill(fill);
  const real = (name, content, lastModified = 1) => new File([content], name, { type: 'image/png', lastModified });
  const held = [real('a.png', bytes(1))];
  const again = real('a.png', bytes(1), 2);
  const otherBytes = real('a.png', bytes(2));
  const longer = real('a.png', bytes(1, 11));
  const [b, bAgain, bOther] = [real('b.png', bytes(3)), real('b.png', bytes(3)), real('b.png', bytes(4))];
  const { fresh, duplicates } = await withoutDuplicateFiles([again, otherBytes, longer, b, bAgain, bOther, held[0]], held);
  // A different image with the same name and size, within one selection or against a held file, stays.
  assert.deepEqual(fresh, [otherBytes, longer, b, bOther]);
  assert.deepEqual(duplicates, [again, bAgain, held[0]]);
  // Bytes are read only for a file with the same name and size as another.
  let reads = 0;
  const counted = async (left, right) => { reads += 1; return sameFileBytes(left, right); };
  await withoutDuplicateFiles([real('c.png', bytes(5)), real('a.png', bytes(1, 12))], held, { sameBytes: counted });
  assert.equal(reads, 0);
  // Stopped (the dialog was closed): nothing more is read, and nothing is decided.
  let open = true;
  const closing = async (left, right) => { reads += 1; open = false; return sameFileBytes(left, right); };
  assert.equal(await withoutDuplicateFiles([real('a.png', bytes(9)), real('b.png', bytes(3))], [...held, b], { sameBytes: closing, stopped: () => !open }), null);
  assert.equal(reads, 1);
  // The selection alone is checked before any read: oversized or too many files never reach a comparison.
  const oversized = { name: 'big.png', size: 16 * 1024 * 1024, type: 'image/png' };
  assert.equal(trayAdditionError([oversized, { ...oversized }], []).code, 'UPLOAD_FILE_TOO_LARGE');
  assert.equal(trayAdditionError(Array.from({ length: MAX_BATCH_PHOTOS + 1 }, () => file('x.png')), []).code, 'BATCH_PHOTOS_TOO_MANY');
  // A file that cannot be read is kept rather than dropped.
  const unreadable = { name: 'a.png', size: 10, type: 'image/png', arrayBuffer: () => Promise.reject(new Error('gone')) };
  assert.deepEqual((await withoutDuplicateFiles([unreadable], held)).fresh, [unreadable]);
  // Both same-named survivors stay ambiguous for the file name proposal and wait for a manual choice.
  const twins = [otherBytes, again].map((photoFile, index) => ({ key: `t${index}`, file: photoFile }));
  assert.deepEqual(proposeByName(twins, [assignEntry('A')]).unmatched.map(row => row.reason), ['duplicateFiles', 'duplicateFiles']);

  const sorted = ['IMG_10.jpg', 'img_2.jpg', 'IMG_1.jpg'].map(trayPhoto).sort(byFileName).map(photo => photo.file.name);
  assert.deepEqual(sorted, ['IMG_1.jpg', 'img_2.jpg', 'IMG_10.jpg']);
});

test('the create request stays JSON without photos and becomes one multipart request with them', async () => {
  const document = { version: 1, category: 'Tools', items: [{ name: 'Drill' }, { name: 'Saw' }] };
  const plain = batchCreateOptions({ categoryId: 4, document, entries: [{ photos: [] }, { photos: [] }] });
  assert.equal(plain.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(plain.body), { categoryId: 4, document });

  const photo = (key, name) => ({ key, file: new File([PNG], name, { type: 'image/png' }) });
  const multipart = batchCreateOptions({ categoryId: 4, document, entries: [{ photos: [] }, { photos: [photo('p7', 'b.png'), photo('p3', 'a.png')] }] });
  assert.equal(multipart.headers, undefined);
  assert.deepEqual(JSON.parse(multipart.body.get('request')), { categoryId: 4, document, photos: [{ item: 2, files: ['p7', 'p3'] }] });
  assert.deepEqual([...multipart.body.keys()], ['request', 'p7', 'p3']);
  assert.equal(multipart.body.get('p3').name, 'a.png');
});

const buildService = () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applySchema(db);
  const categoryRepository = new CategoryRepository(db);
  const itemRepository = new ItemRepository(db);
  const itemPhotoRepository = new ItemPhotoRepository(db);
  const category = new CategoryService(categoryRepository).create({ name: 'Tools' });
  const itemService = new ItemService({
    itemHistoryService: new ItemHistoryService({ itemHistoryRepository: new ItemHistoryRepository(db) }),
    itemRepository, categoryRepository, customFieldRepository: new CustomFieldRepository(db), itemPhotoRepository, imageVerifier: verifyImage
  });
  return { db, category, itemService, itemRepository, itemPhotoRepository };
};
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
const counts = db => [count(db, 'items'), count(db, 'item_photos'), count(db, 'item_field_values')];
const document = names => ({ version: 1, category: 'Tools', items: names.map(name => ({ name })) });

test('a batch with photos stores each item with its ordered photos and cover in one transaction', async () => {
  const { db, category, itemService } = buildService();
  const created = await itemService.createBatchWithPhotos({
    categoryId: category.id,
    document: document(['Drill', 'Saw', 'Hammer']),
    photos: [{ item: 3, files: ['h'] }, { item: 1, files: ['d2', 'd1'] }]
  }, [upload('d1', 'drill-side.png'), upload('h', 'hammer.jpg', JPEG, 'image/jpeg'), upload('d2', 'drill-front.webp', WEBP, 'image/webp')]);

  assert.deepEqual(created.map(item => [item.name, item.photos.map(photo => [photo.filename, photo.sort_order])]), [
    ['Drill', [['drill-front.webp', 0], ['drill-side.png', 1]]], ['Saw', []], ['Hammer', [['hammer.jpg', 0]]]
  ]);
  // The first photo is the cover in the list, exactly as for an item saved through its form.
  const listed = new Map(itemService.list({ categoryId: category.id }).items.map(item => [item.name, item.thumbnail_id]));
  assert.equal(listed.get('Drill'), created[0].photos[0].id);
  assert.equal(listed.get('Saw'), null);
  assert.equal(listed.get('Hammer'), created[2].photos[0].id);
  assert.deepEqual(db.prepare('SELECT mime_type, length(data) AS bytes FROM item_photos WHERE filename = ?').get('hammer.jpg'),
    { mime_type: 'image/jpeg', bytes: JPEG.length });
});

test('a refused or failing batch with photos writes no item and no photo', async () => {
  const { db, category, itemService, itemRepository, itemPhotoRepository } = buildService();
  const body = { categoryId: category.id, document: document(['Drill', 'Saw', 'Hammer']), photos: [{ item: 1, files: ['a'] }, { item: 3, files: ['b'] }] };
  // Every check runs before the transaction: an invalid, truncated, spoofed, or oversized image, or an invalid item, writes nothing.
  await asyncRefusal(() => itemService.createBatchWithPhotos(body, [upload('a'), upload('b', 'b.png', Buffer.from('text'))]), 'BATCH_PHOTO_NOT_IMAGE');
  await asyncRefusal(() => itemService.createBatchWithPhotos(body, [upload('a'), upload('b', 'cut.jpg', JPEG.subarray(0, 4000), 'image/jpeg')]),
    'BATCH_PHOTO_NOT_IMAGE', { index: 3, name: 'cut.jpg' });
  await asyncRefusal(() => itemService.createBatchWithPhotos(body, [upload('a'), upload('b', 'fake.png', Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(64)]))]),
    'BATCH_PHOTO_NOT_IMAGE', { index: 3, name: 'fake.png' });
  await asyncRefusal(() => itemService.createBatchWithPhotos(body, [upload('a'), upload('b', 'huge.png', HUGE_PNG)]), 'BATCH_PHOTO_DIMENSIONS_TOO_LARGE',
    { index: 3, name: 'huge.png', max: 100 });
  await asyncRefusal(() => itemService.createBatchWithPhotos({ ...body, document: document(['Drill', '', 'Hammer']) }, [upload('a'), upload('b')]),
    'BATCH_ITEM_INVALID');
  await asyncRefusal(() => itemService.createBatchWithPhotos({ ...body, photos: undefined }, [upload('a')]), 'BATCH_PHOTO_UNREFERENCED');
  assert.deepEqual(counts(db), [0, 0, 0]);

  // A photo insert that fails after two items and a photo were written rolls back all of them.
  const insertMany = itemPhotoRepository.insertMany.bind(itemPhotoRepository);
  let calls = 0;
  itemPhotoRepository.insertMany = (itemId, files) => {
    if (++calls === 2) throw new Error('Disk full.');
    return insertMany(itemId, files);
  };
  await assert.rejects(() => itemService.createBatchWithPhotos(body, [upload('a'), upload('b')]), /Disk full/);
  assert.equal(calls, 2);
  assert.deepEqual(counts(db), [0, 0, 0]);
  itemPhotoRepository.insertMany = insertMany;

  // Building the answer is part of the transaction: a failure after every write still leaves nothing,
  // so an error answer never stands for a batch that was created.
  const findRoot = itemRepository.findRoot.bind(itemRepository);
  itemRepository.findRoot = id => { if (id) throw new Error('Read failed.'); return findRoot(id); };
  await assert.rejects(() => itemService.createBatchWithPhotos(body, [upload('a'), upload('b')]), /Read failed/);
  assert.throws(() => itemService.createBatch({ ...body, photos: undefined }), /Read failed/);
  assert.deepEqual(counts(db), [0, 0, 0]);
});

test('a restore, reset, or schema change while photos are decoded refuses the batch instead of writing past it', async () => {
  const { db, category, itemService } = buildService();
  let generation = 1;
  const maintenance = new DatabaseMaintenance({ db, database: { generation: () => generation }, dataDir: os.tmpdir() });
  // The verifier holds every decode until the test releases it: the steps below happen exactly
  // between the checks before decoding and the write after it, with no timing involved.
  let started, release;
  itemService.imageVerifier = () => new Promise(resolve => { release = () => resolve('ok'); started(); });
  itemService.writeGate = maintenance;
  const fieldId = db.prepare("INSERT INTO custom_fields (category_id, name, type) VALUES (?, 'Mount', 'text')").run(category.id).lastInsertRowid;
  const body = {
    categoryId: category.id,
    document: { version: 1, category: 'Tools', items: [{ name: 'Drill', customFields: { Mount: 'M42' } }, { name: 'Saw' }] },
    photos: [{ item: 1, files: ['a'] }]
  };
  const during = async change => {
    const decoded = new Promise(resolve => { started = resolve; });
    const result = itemService.createBatchWithPhotos(body, [upload('a')]);
    await decoded;
    change();
    release();
    return result;
  };

  // A replacement that is still running may already have taken its safety backup.
  await assert.rejects(during(() => maintenance.acquire('restore')), { status: 503, code: 'DATABASE_MAINTENANCE' });
  // One that finished swapped the database: the category and field IDs may now mean something else.
  maintenance.release();
  await assert.rejects(during(() => { maintenance.acquire('reset'); generation += 1; maintenance.release(); }),
    { status: 503, code: 'DATABASE_REPLACED' });
  // A batch that starts while one runs is refused before anything is decoded.
  maintenance.acquire('restore');
  await assert.rejects(itemService.createBatchWithPhotos(body, [upload('a')]), { status: 503, code: 'DATABASE_MAINTENANCE' });
  maintenance.release();

  // The document is read again against the category and fields as they are when it is written.
  const rename = (table, id, name) => () => db.prepare(`UPDATE ${table} SET name = ? WHERE id = ?`).run(name, id);
  await asyncRefusal(() => during(rename('categories', category.id, 'Hand tools')), 'IMPORT_CATEGORY_MISMATCH');
  rename('categories', category.id, 'Tools')();
  await asyncRefusal(() => during(rename('custom_fields', fieldId, 'Lens mount')), 'IMPORT_UNKNOWN_CUSTOM_FIELD');
  rename('custom_fields', fieldId, 'Mount')();
  // A field whose type changed no longer accepts the value it was checked with.
  await asyncRefusal(() => during(() => db.prepare("UPDATE custom_fields SET type = 'number' WHERE id = ?").run(fieldId)),
    'BATCH_ITEM_INVALID');
  assert.deepEqual(counts(db), [0, 0, 0]);

  // Without a change, the same batch is created with its photo and field value.
  db.prepare("UPDATE custom_fields SET type = 'text' WHERE id = ?").run(fieldId);
  const created = await during(() => {});
  assert.deepEqual(created.map(item => [item.name, item.photos.length]), [['Drill', 1], ['Saw', 0]]);
  assert.deepEqual(counts(db).slice(0, 2), [2, 1]);
});

test('a JSON batch refuses a photo manifest it cannot honor instead of ignoring it', () => {
  const { db, category, itemService } = buildService();
  const body = photos => ({ categoryId: category.id, document: document(['Drill']), photos });
  refusal(() => itemService.createBatch(body([{ item: 1, files: ['p0'] }])), 'BATCH_PHOTO_MISSING', { key: 'p0' });
  refusal(() => itemService.createBatch(body({ item: 1 })), 'BATCH_PHOTOS_MANIFEST_INVALID');
  assert.equal(count(db, 'items'), 0);
  assert.equal(itemService.createBatch(body([])).length, 1);
  assert.equal(itemService.createBatch(body(undefined)).length, 1);
});

test('the batch endpoint takes multipart photos, keeps JSON batches, and keeps the photos over a restart and in a backup', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-batch-photos-http-'));
  let server;
  try {
    server = await startServer(dataDir);
    const call = (url, options) => server.fetch(`${server.base}${url}`, options);
    const category = await (await call('/api/categories', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Cameras' })
    })).json();
    const batch = (names, photos, parts) => {
      const body = new FormData();
      body.append('request', JSON.stringify({ categoryId: category.id, document: { version: 1, category: 'Cameras', items: names.map(name => ({ name })) }, photos }));
      for (const [key, bytes, name, type = 'image/png'] of parts) body.append(key, new Blob([bytes], { type }), name);
      return call('/api/items/batch', { method: 'POST', body });
    };
    const error = async response => (await response.json()).error;

    // Refusals are definite and write nothing.
    let response = await batch(['Zenit'], [{ item: 1, files: ['a'] }], [['a', Buffer.from('plain text'), 'a.png']]);
    assert.equal(response.status, 400);
    assert.deepEqual(await error(response), { code: 'BATCH_PHOTO_NOT_IMAGE', params: { index: 1, name: 'a.png' } });
    response = await batch(['Zenit'], [{ item: 1, files: ['a'] }], [['a', JPEG.subarray(0, 5000), 'cut.jpg', 'image/jpeg']]);
    assert.deepEqual(await error(response), { code: 'BATCH_PHOTO_NOT_IMAGE', params: { index: 1, name: 'cut.jpg' } });
    response = await batch(['Zenit'], [{ item: 1, files: ['a'] }], [['a', PNG, 'a.svg', 'image/svg+xml']]);
    assert.deepEqual(await error(response), { code: 'UNSUPPORTED_IMAGE_TYPE', params: {} });
    response = await batch(['Zenit'], [{ item: 2, files: ['a'] }], [['a', PNG, 'a.png']]);
    assert.deepEqual(await error(response), { code: 'BATCH_PHOTOS_ITEM_INVALID', params: { item: '2' } });
    response = await batch(['Zenit', ''], [{ item: 1, files: ['a'] }], [['a', PNG, 'a.png']]);
    assert.equal((await error(response)).code, 'BATCH_ITEM_INVALID');
    // A JSON request carries no files, so a manifest that lists one is refused, not ignored.
    response = await call('/api/items/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categoryId: category.id, document: { version: 1, category: 'Cameras', items: [{ name: 'Zenit' }] }, photos: [{ item: 1, files: ['p0'] }] })
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await error(response), { code: 'BATCH_PHOTO_MISSING', params: { key: 'p0' } });
    const unreadable = new FormData();
    unreadable.append('request', '{"categoryId":');
    assert.deepEqual(await error(await call('/api/items/batch', { method: 'POST', body: unreadable })), { code: 'BATCH_REQUEST_INVALID', params: {} });
    assert.equal((await (await call('/api/items')).json()).pagination.total, 0);

    // A mixed batch: several photos, none, and one.
    response = await batch(['Zenit', 'Kiev', 'Smena'], [{ item: 1, files: ['z2', 'z1'] }, { item: 3, files: ['s'] }],
      [['z1', PNG, 'zenit-back.png'], ['s', JPEG, 'smena.jpg', 'image/jpeg'], ['z2', JPEG, 'zenit-front.jpg', 'image/jpeg']]);
    assert.equal(response.status, 201);
    const created = await response.json();
    assert.deepEqual(created.map(item => [item.name, item.photos.map(photo => photo.filename)]),
      [['Zenit', ['zenit-front.jpg', 'zenit-back.png']], ['Kiev', []], ['Smena', ['smena.jpg']]]);
    const cover = await call(`/api/photos/${created[0].photos[0].id}`);
    assert.equal(cover.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await cover.arrayBuffer()), JPEG);

    // A viewer cannot create a batch, with photos or without.
    const viewerAccount = { username: 'batch-viewer', password: 'batch-viewer-password' };
    assert.equal((await call('/api/security/users', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...viewerAccount, role: 'viewer' })
    })).status, 201);
    const viewer = await signIn(server.base, viewerAccount);
    const viewerBody = new FormData();
    viewerBody.append('request', JSON.stringify({ categoryId: category.id, document: { version: 1, category: 'Cameras', items: [{ name: 'Fed' }] },
      photos: [{ item: 1, files: ['f'] }] }));
    viewerBody.append('f', new Blob([PNG], { type: 'image/png' }), 'fed.png');
    const refused = await viewer(`${server.base}/api/items/batch`, { method: 'POST', body: viewerBody });
    assert.equal(refused.status, 403);

    // A JSON batch without photos answers exactly as before, now with an empty photo list per item.
    response = await call('/api/items/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categoryId: category.id, document: { version: 1, category: 'Cameras', items: [{ name: 'Lomo' }] } })
    });
    assert.equal(response.status, 201);
    assert.deepEqual((await response.json()).map(item => [item.name, item.photos]), [['Lomo', []]]);

    const backup = path.join(dataDir, 'checked-backup.sqlite');
    await writeFile(backup, Buffer.from(await (await call('/api/backup')).arrayBuffer()));
    const copy = new Database(backup, { readonly: true });
    assert.deepEqual(copy.prepare('SELECT filename, sort_order FROM item_photos ORDER BY item_id, sort_order').all().map(row => [row.filename, row.sort_order]),
      [['zenit-front.jpg', 0], ['zenit-back.png', 1], ['smena.jpg', 0]]);
    copy.close();

    await stopServer(server.child);
    server = await startServer(dataDir);
    const listed = await (await server.fetch(`${server.base}/api/items?categoryId=${category.id}&pageSize=10`)).json();
    const thumbnails = new Map(listed.items.map(item => [item.name, item.thumbnail_id]));
    assert.equal(thumbnails.get('Zenit'), created[0].photos[0].id);
    assert.equal(thumbnails.get('Kiev'), null);
    const zenit = await (await server.fetch(`${server.base}/api/items/${created[0].uuid}`)).json();
    assert.deepEqual(zenit.photos.map(photo => photo.filename), ['zenit-front.jpg', 'zenit-back.png']);
  } finally {
    if (server) await stopServer(server.child);
    await rm(dataDir, { recursive: true, force: true });
  }
});
