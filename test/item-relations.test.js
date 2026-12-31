import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { provisionUser, signIn, startServer, stopServer } from './serverProcess.js';

// Related Items at the schema, service, and HTTP level, never against data/.
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), 'inventory-relations-test-'));

const { applySchema, CURRENT_SCHEMA, SCHEMA_VERSION, TRACKED_TABLES } = await import('../server/src/db.js');
const { validateStagedDatabase } = await import('../server/src/restore/databaseFile.js');
const { CategoryRepository } = await import('../server/src/repositories/categoryRepository.js');
const { CustomFieldRepository } = await import('../server/src/repositories/customFieldRepository.js');
const { ItemHistoryRepository } = await import('../server/src/repositories/itemHistoryRepository.js');
const { ItemPhotoRepository } = await import('../server/src/repositories/itemPhotoRepository.js');
const { ItemRelationRepository } = await import('../server/src/repositories/itemRelationRepository.js');
const { ItemRepository } = await import('../server/src/repositories/itemRepository.js');
const { CategoryService } = await import('../server/src/services/categoryService.js');
const { ItemHistoryService } = await import('../server/src/services/itemHistoryService.js');
const { ItemLifecycleService } = await import('../server/src/services/itemLifecycleService.js');
const { ItemRelationService, MAX_RELATIONS_PER_REQUEST } = await import('../server/src/services/itemRelationService.js');
const { ItemService } = await import('../server/src/services/itemService.js');
const { ReportService, REPORT_BATCH_SIZE } = await import('../server/src/services/reportService.js');
const { REPORT_CORE_FIELDS } = await import('../shared/reportOptions.js');

const build = (db = new Database(':memory:')) => {
  db.pragma('foreign_keys = ON');
  applySchema(db);
  const categoryRepository = new CategoryRepository(db);
  const itemRepository = new ItemRepository(db);
  const itemRelationRepository = new ItemRelationRepository(db);
  const categoryService = new CategoryService(categoryRepository);
  const itemHistoryService = new ItemHistoryService({ itemHistoryRepository: new ItemHistoryRepository(db) });
  const customFieldRepository = new CustomFieldRepository(db);
  const itemService = new ItemService({
    itemRepository, customFieldRepository, itemPhotoRepository: new ItemPhotoRepository(db), categoryRepository,
    itemHistoryService, itemRelationRepository
  });
  const reports = new ReportService({ itemRepository, customFieldRepository, categoryRepository, itemService, itemRelationRepository });
  const relations = new ItemRelationService({ itemRelationRepository, itemRepository });
  const lifecycle = new ItemLifecycleService({ itemRepository, itemService, itemHistoryService });
  const cameras = categoryService.create({ name: 'Cameras' });
  const lighting = categoryService.create({ name: 'Lighting' });
  return {
    db,
    itemService,
    itemRepository,
    relations,
    reports,
    lifecycle,
    cameras,
    lighting,
    add: (name, attributes = {}) => itemService.create({ name, category_id: cameras.id, ...attributes }),
    names: (item, query) => relations.list(item.id, query).items.map(row => row.name),
    rows: () => db.prepare('SELECT item_a_id, item_b_id FROM item_relations ORDER BY item_a_id, item_b_id').all()
  };
};

const failure = (work, status, code, params) => assert.throws(work, error => {
  assert.equal(error.status, status, `expected status ${status}, received ${error.status}: ${error.message}`);
  assert.equal(error.code, code);
  if (params) assert.deepEqual(error.params, params);
  return true;
});

// Everything a relation must never change: the items' own rows, their events, and their loans.
const untouched = db => ({
  items: db.prepare('SELECT * FROM items ORDER BY id').all(),
  events: db.prepare('SELECT COUNT(*) AS count FROM item_events').get().count,
  operations: db.prepare('SELECT COUNT(*) AS count FROM item_operations').get().count,
  transfers: db.prepare('SELECT COUNT(*) AS count FROM item_transfers').get().count
});

test('the schema stores one canonical row per unordered pair and refuses self and reversed pairs', () => {
  const { db, add } = build();
  assert.equal(SCHEMA_VERSION, 17);
  assert.deepEqual(CURRENT_SCHEMA.item_relations, ['id', 'item_a_id', 'item_b_id', 'created_at']);
  assert.ok(TRACKED_TABLES.includes('item_relations'));
  const a = add('A');
  const b = add('B');
  db.prepare('INSERT INTO item_relations (item_a_id, item_b_id) VALUES (?, ?)').run(a.id, b.id);
  assert.throws(() => db.prepare('INSERT INTO item_relations (item_a_id, item_b_id) VALUES (?, ?)').run(a.id, b.id), /UNIQUE/);
  assert.throws(() => db.prepare('INSERT INTO item_relations (item_a_id, item_b_id) VALUES (?, ?)').run(b.id, a.id), /CHECK/);
  assert.throws(() => db.prepare('INSERT INTO item_relations (item_a_id, item_b_id) VALUES (?, ?)').run(a.id, a.id), /CHECK/);
  assert.throws(() => db.prepare('INSERT INTO item_relations (item_a_id, item_b_id) VALUES (?, ?)').run(a.id, 999), /FOREIGN KEY/);
});

test('an older database and an old backup gain the empty table without any change to their records', async () => {
  const legacy = (db = new Database(':memory:')) => {
    db.exec(`
      CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT, description TEXT, condition TEXT, location TEXT,
        parent_item_id INTEGER REFERENCES items(id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE custom_fields (id INTEGER PRIMARY KEY AUTOINCREMENT, category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
        name TEXT NOT NULL COLLATE NOCASE, type TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(category_id, name));
      CREATE TABLE item_field_values (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        field_id INTEGER NOT NULL REFERENCES custom_fields(id) ON DELETE CASCADE, value TEXT, UNIQUE(item_id, field_id));
      CREATE TABLE item_photos (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        filename TEXT NOT NULL, mime_type TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
      INSERT INTO categories (name) VALUES ('Old cameras');
      INSERT INTO items (uuid, name, category_id, location, parent_item_id) VALUES
        ('11111111-1111-4111-8111-111111111111', 'Bag', 1, 'Closet', NULL),
        ('22222222-2222-4222-8222-222222222222', 'Zenit E', 1, NULL, 1);
    `);
    db.pragma('user_version = 5');
    return db;
  };
  // A version 16 database: everything but the relations, as the previous release left it.
  const current = new Database(':memory:');
  current.pragma('foreign_keys = ON');
  applySchema(current);
  current.exec('DROP TABLE item_relations');
  current.pragma('user_version = 16');
  applySchema(current);
  assert.equal(Number(current.pragma('user_version', { simple: true })), 17);
  assert.equal(current.prepare('SELECT COUNT(*) AS count FROM item_relations').get().count, 0);

  const db = legacy();
  const before = db.prepare('SELECT id, uuid, name, parent_item_id, location FROM items ORDER BY id').all();
  applySchema(db);
  applySchema(db);
  assert.deepEqual(db.prepare('SELECT id, uuid, name, parent_item_id, location FROM items ORDER BY id').all(), before);
  const { relations, rows } = build(db);
  assert.equal(relations.add(1, { item_ids: [2] }).added_count, 1);
  assert.deepEqual(rows(), [{ item_a_id: 1, item_b_id: 2 }]);

  const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'inventory-relations-restore-')), 'backup.sqlite');
  legacy(new Database(file)).close();
  const summary = validateStagedDatabase(file);
  assert.equal(summary.schemaVersion, SCHEMA_VERSION);
  const migrated = new Database(file, { readonly: true });
  try {
    assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM item_relations').get().count, 0);
    assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM items').get().count, 2);
  } finally { migrated.close(); }
});

test('a relation is symmetric, stored once, idempotent in both directions, and may form cycles across categories', () => {
  const { relations, add, names, rows, lighting, itemService } = build();
  const camera = add('Nikon D750');
  const body = add('Nikon Z6');
  const flash = add('Yongnuo flash', { category_id: lighting.id });
  const result = relations.add(flash.id, { item_ids: [camera.id, body.uuid] });
  assert.deepEqual(result, { added_count: 2, already_related_count: 0, total: 2 });
  assert.deepEqual(names(flash), ['Nikon D750', 'Nikon Z6']);
  assert.deepEqual(names(camera), ['Yongnuo flash']);
  assert.deepEqual(names(body), ['Yongnuo flash']);
  // The reverse direction, a repeat, and a duplicate within one request add nothing.
  assert.deepEqual(relations.add(camera.id, { item_ids: [flash.id] }), { added_count: 0, already_related_count: 1, total: 1 });
  assert.deepEqual(relations.add(flash.uuid, { item_ids: [camera.uuid, camera.id] }).added_count, 0);
  assert.equal(rows().length, 2);
  // A ↔ B ↔ C ↔ A: every item shows only its direct relations, never a transitive one.
  relations.add(camera.id, { item_ids: [body.id] });
  assert.deepEqual(names(camera), ['Nikon Z6', 'Yongnuo flash']);
  assert.deepEqual(names(body), ['Nikon D750', 'Yongnuo flash']);
  assert.equal(itemService.get(flash.id).related_count, 2);
  const lens = add('Lens');
  relations.add(lens.id, { item_ids: [camera.id] });
  assert.deepEqual(names(flash), ['Nikon D750', 'Nikon Z6']);
});

test('summaries carry the category, the effective location, the quantity, the lifecycle, and a thumbnail id', () => {
  const { relations, add } = build();
  const bag = add('Bag', { location: 'Closet', location_detail: 'Top shelf' });
  const camera = add('Camera', { parent_item_id: bag.id });
  const flash = add('Flash', { location: 'Desk', quantity: 3 });
  relations.add(flash.id, { item_ids: [camera.id] });
  const [row] = relations.list(flash.id).items;
  assert.equal(row.quantity, 1);
  assert.equal(row.uuid, camera.uuid);
  assert.equal(row.category_name, 'Cameras');
  assert.equal(row.effective_location, 'Closet');
  assert.equal(row.effective_location_detail, 'Top shelf');
  assert.deepEqual(row.effective_location_source, { id: bag.id, uuid: bag.uuid, name: 'Bag' });
  assert.equal(row.lifecycle_status, 'active');
  assert.equal(row.thumbnail_id, null);
  const [back] = relations.list(camera.id).items;
  assert.equal(back.effective_location, 'Desk');
  assert.equal(back.quantity, 3, 'the summary shows how many units the item stands for');
  assert.equal(back.effective_location_source, null);
});

test('invalid, self, unknown, and oversized selections are refused as a whole', () => {
  const { relations, add, rows } = build();
  const a = add('A');
  const b = add('B');
  failure(() => relations.add(999, { item_ids: [a.id] }), 404, 'ITEM_NOT_FOUND');
  failure(() => relations.add(a.id, {}), 400, 'ITEM_RELATION_NO_ITEMS');
  failure(() => relations.add(a.id, { item_ids: [] }), 400, 'ITEM_RELATION_NO_ITEMS');
  failure(() => relations.add(a.id, { item_ids: [b.id, { id: 1 }] }), 400, 'ITEM_RELATION_INVALID_ITEMS');
  failure(() => relations.add(a.id, { item_ids: ['Camera'] }), 400, 'ITEM_RELATION_INVALID_ITEMS');
  failure(() => relations.add(a.id, { item_ids: [b.id, a.uuid] }), 400, 'ITEM_RELATION_SELF');
  failure(() => relations.add(a.id, { item_ids: [b.id, 998, '00000000-0000-4000-8000-000000000000'] }), 404, 'ITEM_RELATION_ITEMS_NOT_FOUND', { count: 2 });
  const many = Array.from({ length: MAX_RELATIONS_PER_REQUEST + 1 }, (_, index) => index + 100);
  failure(() => relations.add(a.id, { item_ids: many }), 400, 'ITEM_RELATION_TOO_MANY', { max: MAX_RELATIONS_PER_REQUEST, count: many.length });
  // Nothing of a refused selection was linked, not even its valid part.
  assert.deepEqual(rows(), []);
});

test('a failure while linking a selection leaves no relation behind', () => {
  const { db, relations, add, rows } = build();
  const a = add('A');
  const b = add('B');
  const c = add('C');
  db.exec(`CREATE TRIGGER refuse_c BEFORE INSERT ON item_relations WHEN NEW.item_b_id = ${c.id} BEGIN SELECT RAISE(ABORT, 'refused'); END`);
  assert.throws(() => relations.add(a.id, { item_ids: [b.id, c.id] }), /refused/);
  assert.deepEqual(rows(), []);
});

test('pages are bounded, stable, and complete; candidates exclude self and related items', () => {
  const { relations, add } = build();
  const hub = add('Hub');
  const others = Array.from({ length: 23 }, (_, index) => add(`Item ${String(index).padStart(2, '0')}`));
  relations.add(hub.id, { item_ids: others.slice(0, 21).map(item => item.id) });
  const first = relations.list(hub.id, { limit: 10 });
  assert.equal(first.total, 21);
  assert.equal(first.items.length, 10);
  assert.equal(first.has_more, true);
  const rest = [relations.list(hub.id, { limit: 10, offset: 10 }), relations.list(hub.id, { limit: 10, offset: 20 })];
  assert.equal(rest[1].has_more, false);
  const seen = [first, ...rest].flatMap(page => page.items.map(row => row.name));
  assert.deepEqual(seen, others.slice(0, 21).map(item => item.name));
  assert.equal(relations.list(hub.id, { limit: 500 }).limit, 50);
  assert.equal(relations.list(hub.id, { limit: 'x', offset: -4 }).offset, 0);

  const candidates = relations.candidates(hub.id, {});
  assert.deepEqual(candidates.items.map(row => row.name), ['Item 21', 'Item 22']);
  assert.equal(candidates.has_more, false);
  const fromOther = relations.candidates(others[22].id, { limit: 5 });
  assert.equal(fromOther.items.length, 5);
  assert.equal(fromOther.has_more, true);
  assert.ok(!fromOther.items.some(row => row.id === others[22].id));
  assert.deepEqual(relations.candidates(others[22].id, { search: 'item 0' }).items.map(row => row.name).slice(0, 2), ['Item 00', 'Item 01']);
  assert.deepEqual(relations.candidates(others[22].id, { search: hub.uuid.slice(0, 8).toUpperCase() }).items.map(row => row.name), ['Hub']);
  assert.deepEqual(relations.candidates(others[22].id, { search: '%' }).items, []);
});

test('same-name candidates stay apart by category, location, serial number, and UUID', () => {
  const { relations, add, lighting } = build();
  const hub = add('Hub');
  add('Battery', { location: 'Desk', serial_number: 'SN-1' });
  add('Battery', { category_id: lighting.id, location: 'Garage' });
  const [one, two] = relations.candidates(hub.id, { search: 'battery' }).items;
  assert.notEqual(one.uuid, two.uuid);
  assert.deepEqual([one.category_name, one.effective_location, one.serial_number], ['Cameras', 'Desk', 'SN-1']);
  assert.deepEqual([two.category_name, two.effective_location, two.serial_number], ['Lighting', 'Garage', null]);
});

test('relations never change the items, their placement, lifecycle, loans, or history', () => {
  const { db, relations, add } = build();
  const bag = add('Bag', { location: 'Closet' });
  const camera = add('Camera', { parent_item_id: bag.id });
  const flash = add('Flash', { location: 'Desk' });
  const before = untouched(db);
  relations.add(flash.id, { item_ids: [camera.id, bag.id] });
  relations.remove(flash.id, bag.id);
  assert.deepEqual(untouched(db), before);
});

test('unlinking removes only the association, idempotently, and deleting an item removes only its relations', () => {
  const { relations, add, names, itemService, rows } = build();
  const a = add('A');
  const b = add('B');
  const c = add('C');
  relations.add(a.id, { item_ids: [b.id, c.id] });
  relations.add(b.id, { item_ids: [c.id] });
  assert.deepEqual(relations.remove(b.uuid, a.uuid), { removed: true, total: 1 });
  assert.deepEqual(relations.remove(a.id, b.id), { removed: false, total: 1 });
  assert.deepEqual(relations.remove(a.id, a.id), { removed: false, total: 1 });
  assert.ok(itemService.get(a.id) && itemService.get(b.id));
  failure(() => relations.remove(a.id, 999), 404, 'RELATED_ITEM_NOT_FOUND');
  failure(() => relations.remove(999, a.id), 404, 'ITEM_NOT_FOUND');

  itemService.remove(c.id);
  assert.deepEqual(rows(), []);
  assert.deepEqual(names(a), []);
  assert.equal(itemService.get(b.id).name, 'B');
});

test('retiring and restoring keep relations, and the retired item stays visible with its status', () => {
  const { relations, lifecycle, add, itemService } = build();
  const camera = add('Camera');
  const flash = add('Flash');
  relations.add(camera.id, { item_ids: [flash.id] });
  lifecycle.change(flash.id, { status: 'retired', reason: 'sold' });
  assert.deepEqual(relations.list(camera.id).items.map(row => [row.name, row.lifecycle_status]), [['Flash', 'retired']]);
  assert.equal(itemService.get(camera.id).lifecycle_status, 'active');
  // A retired item can be related too, without restoring it.
  const old = add('Old body');
  lifecycle.change(old.id, { status: 'retired', reason: 'lost' });
  assert.ok(relations.candidates(camera.id, {}).items.some(row => row.name === 'Old body' && row.lifecycle_status === 'retired'));
  relations.add(old.id, { item_ids: [camera.id] });
  assert.equal(itemService.get(old.id).lifecycle_status, 'retired');
  lifecycle.change(flash.id, { status: 'active' });
  assert.deepEqual(relations.list(camera.id).items.map(row => [row.name, row.lifecycle_status]), [['Flash', 'active'], ['Old body', 'retired']]);
});

test('the HTTP API lists, searches, adds, and removes relations; a viewer can only read them', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-relations-http-'));
  const viewer = { username: 'relations-viewer', password: 'relations-viewer-password', role: 'viewer' };
  await provisionUser(dataDir, viewer);
  const { child, base, fetch } = await startServer(dataDir);
  const send = client => async (url, method = 'GET', body) => {
    const response = await client(`${base}${url}`, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined
    });
    return { status: response.status, body: await response.json() };
  };
  const call = send(fetch);
  try {
    const category = (await call('/api/categories', 'POST', { name: 'Gear' })).body;
    const camera = (await call('/api/items', 'POST', { name: 'Camera', category_id: category.id, location: 'Shelf' })).body;
    const flash = (await call('/api/items', 'POST', { name: 'Flash', category_id: category.id })).body;

    assert.deepEqual((await call(`/api/items/${camera.uuid}/relation-candidates?search=fla`)).body.items.map(row => row.name), ['Flash']);
    const added = await call(`/api/items/${camera.id}/relations`, 'POST', { item_ids: [flash.uuid] });
    assert.deepEqual(added, { status: 200, body: { added_count: 1, already_related_count: 0, total: 1 } });
    const listed = (await call(`/api/items/${flash.uuid}/relations?limit=5`)).body;
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].effective_location, 'Shelf');
    assert.equal((await call(`/api/items/${flash.id}`)).body.related_count, 1);
    assert.deepEqual(await call(`/api/items/${flash.id}/relations`, 'POST', { item_ids: [flash.id] }),
      { status: 400, body: { error: { code: 'ITEM_RELATION_SELF', params: {} } } });
    assert.equal((await call('/api/items/999/relations')).body.error.code, 'ITEM_NOT_FOUND');

    const reader = send(await signIn(base, viewer));
    assert.equal((await reader(`/api/items/${camera.id}/relations`)).body.total, 1);
    assert.equal((await reader(`/api/items/${camera.id}/relation-candidates`)).status, 200);
    assert.equal((await reader(`/api/items/${camera.id}/relations`, 'POST', { item_ids: [flash.id] })).status, 403);
    assert.equal((await reader(`/api/items/${camera.id}/relations/${flash.id}`, 'DELETE')).status, 403);
    // Edit as JSON: a viewer may read the set, but only a writer looks up the items a document names
    // and saves relation changes with the item.
    assert.deepEqual((await reader(`/api/items/${camera.id}/relation-set`)).body.items.map(row => row.name), ['Flash']);
    assert.equal((await reader(`/api/items/${camera.id}/relation-set/lookup`, 'POST', { uuids: [flash.uuid] })).status, 403);
    assert.deepEqual((await call(`/api/items/${camera.id}/relation-set/lookup`, 'POST', { uuids: [flash.uuid] })).body.items.map(row => row.name), ['Flash']);
    const details = (await call(`/api/items/${camera.id}`)).body;
    const saved = await call(`/api/items/${camera.id}`, 'PUT', {
      name: 'Camera', category_id: category.id, location: 'Shelf', expected_revision: details.edit_revision, related_items: { remove: [flash.uuid] }
    });
    assert.equal(saved.status, 200);
    assert.equal((await call(`/api/items/${flash.id}`)).body.related_count, 0);
    assert.equal((await call(`/api/items/${camera.id}`, 'PUT', {
      name: 'Camera', category_id: category.id, location: 'Shelf', expected_revision: details.edit_revision, related_items: { add: [flash.uuid] }
    })).status, 409, 'the old revision no longer matches the set');
    assert.equal((await call(`/api/items/${camera.id}/relations`, 'POST', { item_ids: [flash.uuid] })).status, 200);

    assert.deepEqual((await call(`/api/items/${camera.id}/relations/${flash.uuid}`, 'DELETE')).body, { removed: true, total: 0 });
    assert.deepEqual((await call(`/api/items/${camera.id}/relations/${flash.uuid}`, 'DELETE')).body, { removed: false, total: 0 });
  } finally {
    await stopServer(child);
  }
});

test('Edit as JSON carries the relation set by UUID, refuses malformed or unknown references, and never links by name', async () => {
  const { itemEditDocument, itemEditRelationDiff, itemEditRelationRows, itemEditValues, readItemEditDocument, MAX_ITEM_EDIT_RELATIONS } = await import('../shared/itemEdit.js');
  const { itemImportTemplate, readItemImportDocument } = await import('../shared/itemImport.js');
  const { relations, add, itemService } = build();
  const camera = add('Camera', { location: 'Desk' });
  const flash = add('Flash');
  const lens = add('Lens');
  const tripod = add('Tripod');
  relations.add(camera.id, { item_ids: [flash.id, lens.id] });

  // The relation set the form exports: complete, by name, as summaries.
  const set = relations.set(camera.id);
  assert.deepEqual([set.total, set.max, set.complete, set.items.map(entry => entry.name)], [2, MAX_ITEM_EDIT_RELATIONS, true, ['Flash', 'Lens']]);
  const item = itemService.get(camera.id);
  const identity = { uuid: item.uuid, revision: item.edit_revision, schema: item.edit_schema, categoryName: item.category_name };
  const form = { name: item.name, quantity: 1, location: item.location, purchase_price: { amount: '', currency: 'UAH' }, field_values: {} };
  const current = itemEditValues(form, [], set.items.map(entry => entry.uuid));
  const document = itemEditDocument(identity, current, []);
  assert.deepEqual(document.item.relatedItems, [flash.uuid, lens.uuid]);
  const read = (relatedItems, values = current) => readItemEditDocument({ ...document, item: { ...document.item, relatedItems } }, { expected: identity, current: values, fields: [] });

  // Omitted: nothing changes. The whole set: new UUIDs add, left-out ones remove, in any case and order.
  const omitted = readItemEditDocument({ ...document, item: { name: 'Camera' } }, { expected: identity, current, fields: [] });
  assert.deepEqual(itemEditRelationDiff(omitted, current), { add: [], remove: [] });
  const proposals = read([tripod.uuid.toUpperCase(), ` ${lens.uuid} `]);
  const diff = itemEditRelationDiff(proposals, current);
  assert.deepEqual(diff, { add: [tripod.uuid], remove: [flash.uuid] });
  const rows = itemEditRelationRows(diff, new Map([[tripod.uuid, { name: 'Tripod' }], [flash.uuid, { name: 'Flash' }]]));
  assert.deepEqual(rows.map(row => [row.change, row.item.name, row.selected]), [['added', 'Tripod', true], ['cleared', 'Flash', false]]);
  assert.deepEqual(itemEditRelationDiff(read([]), current), { add: [], remove: [flash.uuid, lens.uuid] });

  // Malformed references are refused as a whole; a name is never a reference.
  const refused = (value, code, values) => assert.throws(() => read(value, values), error => error.code === code, code);
  refused(flash.uuid, 'ITEM_EDIT_RELATED_ITEMS_NOT_ARRAY');
  refused(['Flash'], 'ITEM_EDIT_RELATED_ITEM_INVALID');
  refused([flash.uuid, 7], 'ITEM_EDIT_RELATED_ITEM_INVALID');
  refused([camera.uuid], 'ITEM_EDIT_RELATED_ITEM_SELF');
  refused([flash.uuid, flash.uuid.toUpperCase()], 'ITEM_EDIT_RELATED_ITEM_DUPLICATE');
  refused(Array.from({ length: MAX_ITEM_EDIT_RELATIONS + 1 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`), 'ITEM_EDIT_RELATED_ITEMS_TOO_MANY');
  // Without the complete set (an item with too many relations) the document neither has nor accepts them.
  const partial = itemEditValues(form, []);
  assert.equal(Object.hasOwn(itemEditDocument(identity, partial, []).item, 'relatedItems'), false);
  refused([flash.uuid], 'ITEM_EDIT_RELATED_ITEMS_UNAVAILABLE', partial);

  // The review looks the proposed items up; an unknown UUID is reported, nothing is linked.
  const unknown = '00000000-0000-4000-8000-000000000000';
  const found = relations.lookup(camera.id, { uuids: [tripod.uuid.toUpperCase(), unknown] });
  assert.deepEqual([found.items.map(entry => entry.name), found.missing], [['Tripod'], [unknown]]);
  assert.throws(() => relations.lookup(camera.id, { uuids: ['Tripod'] }), error => error.code === 'ITEM_RELATION_INVALID_ITEMS');

  // Batch Add still refuses a relation property; it never links by name or reference.
  const template = itemImportTemplate({ name: 'Cameras' }, []);
  assert.throws(() => readItemImportDocument({ ...template, items: [{ ...template.items[0], name: 'Body', relatedItems: [flash.uuid] }] },
    { categoryName: 'Cameras', fields: [] }), error => error.code === 'IMPORT_ITEM_UNSUPPORTED_PROPERTY');

  // An item with more relations than a document carries exports none and says so.
  const hub = add('Hub');
  const others = Array.from({ length: MAX_ITEM_EDIT_RELATIONS + 1 }, (_, index) => add(`Other ${index}`));
  for (let index = 0; index < others.length; index += 50) relations.add(hub.id, { item_ids: others.slice(index, index + 50).map(other => other.id) });
  assert.deepEqual(relations.set(hub.id), { total: MAX_ITEM_EDIT_RELATIONS + 1, max: MAX_ITEM_EDIT_RELATIONS, complete: false, items: [] });
});

test('the revision covers the relation set, and Save item applies reviewed relation changes atomically and conditionally', () => {
  const { db, relations, add, names, itemService, cameras, rows } = build();
  const camera = add('Camera', { location: 'Desk' });
  const flash = add('Flash');
  const lens = add('Lens');
  const tripod = add('Tripod');
  relations.add(camera.id, { item_ids: [flash.id] });
  const revision = () => itemService.get(camera.id).edit_revision;
  const events = () => db.prepare('SELECT COUNT(*) AS count FROM item_events').get().count;

  // Any change of the set, from either side, changes the revision, and the same set has the same one;
  // another item's relations do not count.
  const first = revision();
  relations.add(lens.id, { item_ids: [camera.id] });
  const second = revision();
  assert.notEqual(second, first);
  relations.remove(lens.id, camera.id);
  assert.equal(revision(), first, 'back to the same set');
  relations.remove(camera.id, flash.id);
  relations.add(camera.id, { item_ids: [flash.id] });
  assert.notEqual(revision(), first, 'the same pair related again is a newer set');
  const third = revision();
  relations.add(flash.id, { item_ids: [tripod.id] });
  assert.equal(revision(), third);

  const body = (changes, extra = {}) => ({ name: 'Camera', category_id: cameras.id, location: 'Desk', expected_revision: revision(), related_items: changes, ...extra });
  const failure = (work, status, code) => assert.throws(work, error => error.status === status && error.code === code, code);
  const before = rows();
  // Refused as a whole: nothing of the item or its relations changes.
  failure(() => itemService.update(camera.id, { ...body({ add: [tripod.uuid] }), expected_revision: second }), 409, 'ITEM_EDIT_CONFLICT');
  failure(() => itemService.update(camera.id, { name: 'Camera', category_id: cameras.id, related_items: { add: [tripod.uuid] } }), 400, 'ITEM_EDIT_METADATA_INVALID');
  failure(() => itemService.update(camera.id, body({ add: ['00000000-0000-4000-8000-000000000000'] }, { name: 'Renamed' })), 404, 'ITEM_RELATION_ITEMS_NOT_FOUND');
  failure(() => itemService.update(camera.id, body({ add: [camera.uuid] })), 400, 'ITEM_RELATION_SELF');
  failure(() => itemService.update(camera.id, body({ add: [tripod.uuid], remove: [tripod.uuid] })), 400, 'ITEM_RELATION_CHANGES_INVALID');
  failure(() => itemService.update(camera.id, body({ add: 'x' })), 400, 'ITEM_RELATION_CHANGES_INVALID');
  failure(() => itemService.update(camera.id, body({ link: [] })), 400, 'ITEM_RELATION_CHANGES_INVALID');
  assert.deepEqual(rows(), before);
  assert.equal(itemService.get(camera.id).name, 'Camera');

  // Applied together with the item, idempotently, without history; the answer has the committed revision.
  const eventsBefore = events();
  const saved = itemService.update(camera.id, body({ add: [tripod.uuid.toUpperCase(), lens.uuid], remove: [flash.uuid] }, { name: 'Camera body' }));
  assert.deepEqual(names(camera), ['Lens', 'Tripod']);
  assert.deepEqual(names(flash), ['Tripod'], 'the flash keeps its own other relation');
  assert.equal(saved.edit_revision, revision());
  assert.equal(events(), eventsBefore, 'a rename of the same value set records no relation event');
  assert.equal(itemService.get(tripod.id).related_count, 2);
  // Repeating the same changes changes nothing; an empty change set is no change.
  itemService.update(camera.id, body({ add: [lens.uuid], remove: [flash.uuid] }, { name: 'Camera body' }));
  itemService.update(camera.id, body({ add: [], remove: [] }, { name: 'Camera body' }));
  assert.deepEqual(names(camera), ['Lens', 'Tripod']);
  // An ordinary save without changes keeps the relations; a duplicate gets none.
  itemService.update(camera.id, { name: 'Camera body', category_id: cameras.id, location: 'Shelf' });
  assert.deepEqual(names(camera), ['Lens', 'Tripod']);
  assert.deepEqual(names(add('Camera body (copy)')), []);
});

test('reports can show the direct Related Items of every record, labeled when retired, in one statement per batch', () => {
  const { db, add, relations, lifecycle, reports, itemRepository, lighting } = build();
  const field = REPORT_CORE_FIELDS.find(entry => entry.key === 'core:relatedItems');
  assert.deepEqual([field.type, field.sensitive, field.required ?? false], ['text', false, false]);
  const camera = add('Nikon D750');
  const flash = add('Speedlight', { category_id: lighting.id });
  const old = add('Zenit-E');
  add('Tripod');
  relations.add(camera.id, { item_ids: [flash.uuid, old.uuid] });
  lifecycle.change(old.id, { status: 'retired', reason: 'sold' });
  const before = db.prepare('SELECT * FROM items ORDER BY id').all();

  const cells = report => report.content.split('\n').filter(line => line.startsWith('| ')).slice(2)
    .map(line => line.slice(2, -2).split(' | '));
  const options = { format: 'md', layout: 'table', header: false, footer: false, fields: ['core:name', 'core:relatedItems'] };
  const all = reports.generate({ ...options, query: { lifecycle: 'all', sort: 'name' } });
  assert.deepEqual(all.columns.map(column => column.label), ['Name', 'Related items']);
  assert.deepEqual(cells(all), [
    ['Nikon D750', 'Speedlight; Zenit-E (Retired)'],
    ['Speedlight', 'Nikon D750'],
    ['Tripod', '—'],
    ['Zenit-E', 'Nikon D750']
  ]);
  // The active view still names a retired related item, labeled, as the card does.
  assert.deepEqual(cells(reports.generate({ ...options, query: { sort: 'name' } }))[0], ['Nikon D750', 'Speedlight; Zenit-E (Retired)']);
  const ukrainian = reports.generate({ ...options, locale: 'uk', query: { sort: 'name' } });
  assert.deepEqual(ukrainian.columns.map(column => column.label), ['Назва', 'Пов’язані предмети']);
  assert.equal(cells(ukrainian)[0][1], 'Speedlight; Zenit-E (Списаний)');
  // Standard and Quick never add it, and a report writes nothing.
  assert.equal(reports.generate({}).columns.some(column => column.key === 'core:relatedItems'), false);
  assert.deepEqual(db.prepare('SELECT * FROM items ORDER BY id').all(), before);

  // Measured before reading: the names, a separator each, and room for the retired label.
  const criteria = attributes => ({ ...reports.itemService.listCriteria({ lifecycle: 'all' }), limit: 10, offset: 0, attributes, fieldIds: [] });
  const extra = itemRepository.measureReportText(criteria(['name', 'relatedItems'])).printed
    - itemRepository.measureReportText(criteria(['name'])).printed;
  const bytes = text => Buffer.byteLength(text);
  assert.equal(extra, (bytes('Speedlight') + 2) + (bytes('Zenit-E') + 2 + 32) + 2 * (bytes('Nikon D750') + 2));
  assert.ok(32 >= bytes(' (Retired)') && 32 >= bytes(' (Списаний)'), 'the retired allowance covers every locale');

  // A whole batch of related names is one statement, whatever the number of records.
  const many = build();
  const hub = many.add('Hub');
  many.db.transaction(() => {
    const insert = many.db.prepare("INSERT INTO items (uuid, name, category_id) VALUES (lower(hex(randomblob(16))), ?, ?)");
    for (let index = 0; index < 1200; index += 1) insert.run(`Item ${String(index).padStart(4, '0')}`, many.cameras.id);
    many.db.prepare('INSERT INTO item_relations (item_a_id, item_b_id) SELECT ?, id FROM items WHERE id != ?').run(hub.id, hub.id);
  })();
  const prepare = many.db.prepare.bind(many.db);
  const statements = [];
  many.db.prepare = sql => { statements.push(sql); return prepare(sql); };
  const big = many.reports.generate({ format: 'txt', layout: 'records', header: false, footer: false, fields: ['core:name', 'core:relatedItems'] });
  many.db.prepare = prepare;
  const batches = Math.ceil(1201 / REPORT_BATCH_SIZE);
  assert.equal(statements.filter(sql => sql.includes('json_each(@ids)')).length, batches);
  assert.equal(big.count, 1201);
  assert.match(big.content, /Item 0000; Item 0001; /);
});
