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

const build = (db = new Database(':memory:')) => {
  db.pragma('foreign_keys = ON');
  applySchema(db);
  const categoryRepository = new CategoryRepository(db);
  const itemRepository = new ItemRepository(db);
  const itemRelationRepository = new ItemRelationRepository(db);
  const categoryService = new CategoryService(categoryRepository);
  const itemHistoryService = new ItemHistoryService({ itemHistoryRepository: new ItemHistoryRepository(db) });
  const itemService = new ItemService({
    itemRepository, customFieldRepository: new CustomFieldRepository(db), itemPhotoRepository: new ItemPhotoRepository(db), categoryRepository,
    itemHistoryService, itemRelationRepository
  });
  const relations = new ItemRelationService({ itemRelationRepository, itemRepository });
  const lifecycle = new ItemLifecycleService({ itemRepository, itemService, itemHistoryService });
  const cameras = categoryService.create({ name: 'Cameras' });
  const lighting = categoryService.create({ name: 'Lighting' });
  return {
    db,
    itemService,
    relations,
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
  assert.equal(SCHEMA_VERSION, 15);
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
  // A version 14 database: everything but the relations, as the previous release left it.
  const current = new Database(':memory:');
  current.pragma('foreign_keys = ON');
  applySchema(current);
  current.exec('DROP TABLE item_relations');
  current.pragma('user_version = 14');
  applySchema(current);
  assert.equal(Number(current.pragma('user_version', { simple: true })), 15);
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

test('summaries carry the category, the effective location, the lifecycle, and a thumbnail id', () => {
  const { relations, add } = build();
  const bag = add('Bag', { location: 'Closet', location_detail: 'Top shelf' });
  const camera = add('Camera', { parent_item_id: bag.id });
  const flash = add('Flash', { location: 'Desk' });
  relations.add(flash.id, { item_ids: [camera.id] });
  const [row] = relations.list(flash.id).items;
  assert.equal(row.uuid, camera.uuid);
  assert.equal(row.category_name, 'Cameras');
  assert.equal(row.effective_location, 'Closet');
  assert.equal(row.effective_location_detail, 'Top shelf');
  assert.deepEqual(row.effective_location_source, { id: bag.id, uuid: bag.uuid, name: 'Bag' });
  assert.equal(row.lifecycle_status, 'active');
  assert.equal(row.thumbnail_id, null);
  const [back] = relations.list(camera.id).items;
  assert.equal(back.effective_location, 'Desk');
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

    assert.deepEqual((await call(`/api/items/${camera.id}/relations/${flash.uuid}`, 'DELETE')).body, { removed: true, total: 0 });
    assert.deepEqual((await call(`/api/items/${camera.id}/relations/${flash.uuid}`, 'DELETE')).body, { removed: false, total: 0 });
  } finally {
    await stopServer(child);
  }
});

test('JSON documents never add, copy, or clear relations, and saving an item keeps them', async () => {
  const { itemEditDocument, itemEditValues, readItemEditDocument } = await import('../shared/itemEdit.js');
  const { itemImportTemplate, readItemImportDocument } = await import('../shared/itemImport.js');
  const { relations, add, names, itemService, cameras } = build();
  const camera = add('Camera', { location: 'Desk' });
  const flash = add('Flash');
  relations.add(camera.id, { item_ids: [flash.id] });

  // Edit as JSON (version 1) carries no relations: a document naming them is refused, not applied.
  const item = itemService.get(camera.id);
  const identity = { uuid: item.uuid, revision: item.edit_revision, schema: item.edit_schema, categoryName: item.category_name };
  const current = itemEditValues({ name: item.name, location: item.location, purchase_price: { amount: '', currency: 'UAH' }, field_values: {} }, []);
  const document = itemEditDocument(identity, current, []);
  assert.ok(!JSON.stringify(document).includes(flash.uuid));
  assert.throws(() => readItemEditDocument({ ...document, item: { ...document.item, relatedItems: [flash.uuid] } }, { expected: identity, current, fields: [] }),
    error => error.code === 'ITEM_EDIT_ITEM_UNSUPPORTED_PROPERTY');
  // Batch Add refuses a relation property too; it never links by name or reference.
  const template = itemImportTemplate({ name: 'Cameras' }, []);
  assert.throws(() => readItemImportDocument({ ...template, items: [{ ...template.items[0], name: 'Body', relatedItems: [flash.uuid] }] },
    { categoryName: 'Cameras', fields: [] }), error => error.code === 'IMPORT_ITEM_UNSUPPORTED_PROPERTY');

  // A regular save, such as Save item after Edit as JSON, keeps the relations; a duplicate gets none.
  itemService.update(camera.id, { name: 'Camera body', category_id: cameras.id, location: 'Shelf', expected_revision: item.edit_revision });
  assert.deepEqual(names(camera), ['Flash']);
  const duplicate = add('Camera body (copy)', { location: 'Shelf' });
  assert.deepEqual(names(duplicate), []);
  assert.deepEqual(names(flash), ['Camera body']);
});
