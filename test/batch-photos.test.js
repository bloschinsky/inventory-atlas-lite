import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { signIn, startServer, stopServer } from './serverProcess.js';

// Photos of Batch Add from JSON: the shared manifest rules, the browser's draft assignments, the
// atomic service, and the multipart HTTP contract, without the working database in data/.
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), 'inventory-batch-photos-test-'));

const {
  MAX_BATCH_PHOTOS, MAX_BATCH_PHOTO_TOTAL_BYTES, MAX_PHOTOS_PER_BATCH_ITEM, detectImageType, readBatchPhotos
} = await import('../shared/batchPhotos.js');
const { batchCreateOptions, carryPhotos, draftMatchKey, photoAdditionError } = await import('../client/src/batchPhotoAssignments.js');
const { applySchema } = await import('../server/src/db.js');
const { CategoryRepository } = await import('../server/src/repositories/categoryRepository.js');
const { CustomFieldRepository } = await import('../server/src/repositories/customFieldRepository.js');
const { ItemPhotoRepository } = await import('../server/src/repositories/itemPhotoRepository.js');
const { ItemHistoryRepository } = await import('../server/src/repositories/itemHistoryRepository.js');
const { ItemRepository } = await import('../server/src/repositories/itemRepository.js');
const { ItemHistoryService } = await import('../server/src/services/itemHistoryService.js');
const { CategoryService } = await import('../server/src/services/categoryService.js');
const { ItemService } = await import('../server/src/services/itemService.js');

const JPEG = readFileSync('test/fixtures/sound-blaster-audigy-ls-on-bubble-wrap.jpg');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);

// multer's shape of one uploaded file.
const upload = (fieldname, originalname = `${fieldname}.png`, buffer = PNG, mimetype = 'image/png') =>
  ({ fieldname, originalname, mimetype, size: buffer.length, buffer });

const refusal = (work, code, params) => assert.throws(work, error => {
  assert.equal(error.status, 400, `expected 400, received ${error.status}: ${error.message}`);
  assert.equal(error.code, code);
  if (params) assert.deepEqual(error.params, params);
  return true;
});

test('image content is recognized by its signature, not by its declared type', () => {
  assert.equal(detectImageType(JPEG), 'image/jpeg');
  assert.equal(detectImageType(PNG), 'image/png');
  assert.equal(detectImageType(GIF), 'image/gif');
  assert.equal(detectImageType(WEBP), 'image/webp');
  for (const bytes of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('RIFF0000WAVE'), Buffer.alloc(0), Buffer.from('GIF8')]) {
    assert.equal(detectImageType(bytes), null);
  }
});

test('the photo manifest maps every file to exactly one item in its submitted order', () => {
  const files = [upload('k2'), upload('k1'), upload('k3', 'photo.jpg', JPEG, 'image/jpeg')];
  const photos = readBatchPhotos([{ item: 3, files: ['k3'] }, { item: 1, files: ['k2', 'k1'] }], files, 3);
  assert.deepEqual(photos.map(list => list.map(file => file.fieldname)), [['k2', 'k1'], [], ['k3']]);
  // The stored type is the one the bytes prove, whatever the browser declared.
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

test('photo limits and real image content are enforced per item, per file, and per batch', () => {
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

test('a new preview keeps photos only on unambiguously the same draft', () => {
  const entry = (name, ...photos) => ({ matchKey: draftMatchKey(name), photos });
  // The same names in the same order keep every assignment, duplicates included.
  assert.deepEqual(carryPhotos([entry('Lamp', 'a'), entry('Lamp', 'b')], [entry('Lamp'), entry('lamp ')]), { assigned: [['a'], ['b']], lost: [] });
  // A reordered or shortened document follows unique names.
  const moved = carryPhotos([entry('Lamp', 'a'), entry('Desk'), entry('Chair', 'c')], [entry('Chair'), entry('Lamp')]);
  assert.deepEqual(moved, { assigned: [['c'], ['a']], lost: [] });
  // A renamed, removed, or no longer unique draft is reported and never handed to another draft.
  const renamed = entry('Lamp', 'a');
  const duplicate = entry('Desk', 'd');
  const result = carryPhotos([renamed, duplicate, entry('Chair', 'c')], [entry('Floor lamp'), entry('Desk'), entry('Desk'), entry('Chair')]);
  assert.deepEqual(result.assigned, [[], [], [], ['c']]);
  assert.deepEqual(result.lost, [renamed, duplicate]);
  assert.deepEqual(carryPhotos([entry('', 'a'), entry('Desk')], [entry(''), entry('Chair')]).lost.length, 1);
  assert.deepEqual(carryPhotos([entry('Lamp')], [entry('Desk')]), { assigned: [[]], lost: [] });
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
    itemRepository, categoryRepository, customFieldRepository: new CustomFieldRepository(db), itemPhotoRepository
  });
  return { db, category, itemService, itemPhotoRepository };
};
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
const document = names => ({ version: 1, category: 'Tools', items: names.map(name => ({ name })) });

test('a batch with photos stores each item with its ordered photos and cover in one transaction', () => {
  const { db, category, itemService } = buildService();
  const created = itemService.createBatch({
    categoryId: category.id,
    document: document(['Drill', 'Saw', 'Hammer']),
    photos: [{ item: 3, files: ['h'] }, { item: 1, files: ['d2', 'd1'] }]
  }, [upload('d1', 'drill-side.png'), upload('h', 'hammer.jpg', JPEG, 'image/jpeg'), upload('d2', 'drill-front.png')]);

  assert.deepEqual(created.map(item => [item.name, item.photos.map(photo => [photo.filename, photo.sort_order])]), [
    ['Drill', [['drill-front.png', 0], ['drill-side.png', 1]]], ['Saw', []], ['Hammer', [['hammer.jpg', 0]]]
  ]);
  // The first photo is the cover in the list, exactly as for an item saved through its form.
  const listed = new Map(itemService.list({ categoryId: category.id }).items.map(item => [item.name, item.thumbnail_id]));
  assert.equal(listed.get('Drill'), created[0].photos[0].id);
  assert.equal(listed.get('Saw'), null);
  assert.equal(listed.get('Hammer'), created[2].photos[0].id);
  assert.deepEqual(db.prepare('SELECT mime_type, length(data) AS bytes FROM item_photos WHERE filename = ?').get('hammer.jpg'),
    { mime_type: 'image/jpeg', bytes: JPEG.length });
});

test('a refused or failing batch with photos writes no item and no photo', () => {
  const { db, category, itemService, itemPhotoRepository } = buildService();
  const body = { categoryId: category.id, document: document(['Drill', 'Saw', 'Hammer']), photos: [{ item: 1, files: ['a'] }, { item: 3, files: ['b'] }] };
  // Every check runs before the transaction: an invalid image or item leaves the database untouched.
  refusal(() => itemService.createBatch(body, [upload('a'), upload('b', 'b.png', Buffer.from('text'))]), 'BATCH_PHOTO_NOT_IMAGE');
  refusal(() => itemService.createBatch({ ...body, document: document(['Drill', '', 'Hammer']) }, [upload('a'), upload('b')]), 'BATCH_ITEM_INVALID');
  refusal(() => itemService.createBatch({ ...body, photos: undefined }, [upload('a')]), 'BATCH_PHOTO_UNREFERENCED');

  // A photo insert that fails after two items and a photo were written rolls back all of them.
  const insertMany = itemPhotoRepository.insertMany.bind(itemPhotoRepository);
  let calls = 0;
  itemPhotoRepository.insertMany = (itemId, files) => {
    if (++calls === 2) throw new Error('Disk full.');
    return insertMany(itemId, files);
  };
  assert.throws(() => itemService.createBatch(body, [upload('a'), upload('b')]), /Disk full/);
  assert.equal(calls, 2);
  assert.deepEqual([count(db, 'items'), count(db, 'item_photos'), count(db, 'item_field_values')], [0, 0, 0]);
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
    response = await batch(['Zenit'], [{ item: 1, files: ['a'] }], [['a', PNG, 'a.svg', 'image/svg+xml']]);
    assert.deepEqual(await error(response), { code: 'UNSUPPORTED_IMAGE_TYPE', params: {} });
    response = await batch(['Zenit'], [{ item: 2, files: ['a'] }], [['a', PNG, 'a.png']]);
    assert.deepEqual(await error(response), { code: 'BATCH_PHOTOS_ITEM_INVALID', params: { item: '2' } });
    response = await batch(['Zenit', ''], [{ item: 1, files: ['a'] }], [['a', PNG, 'a.png']]);
    assert.equal((await error(response)).code, 'BATCH_ITEM_INVALID');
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
