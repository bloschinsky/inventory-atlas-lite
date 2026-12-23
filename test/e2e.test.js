import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { startServer as startServerProcess, stopServer } from './serverProcess.js';

// The address of the most recently started server; every start gets a fresh free port.
let base;
// Signed in as the test administrator of the most recently started server.
let fetch = globalThis.fetch;

async function startServer(dataDir, environment = {}) {
  const server = await startServerProcess(dataDir, { environment, args: ['--production'] });
  base = server.base;
  fetch = server.fetch;
  return server.child;
}

async function request(url, options) {
  const response = await fetch(`${base}${url}`, options);
  assert.ok(response.ok, `${options?.method || 'GET'} ${url} returned ${response.status}`);
  return response.status === 204 ? null : response.json();
}

const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function failedStatus(url, options) {
  const response = await fetch(`${base}${url}`, options);
  assert.ok(!response.ok, `${options?.method || 'GET'} ${url} unexpectedly succeeded`);
  return response.status;
}

const saveItem = (item, changes) => json('PUT', { name: item.name, category_id: item.category_id, ...changes });

test('inventory acceptance path persists and produces a valid backup', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-test-'));
  let server;
  try {
    server = await startServer(dataDir);
    const category = await request('/api/categories', json('POST', { name: 'Cameras' }));
    const brand = await request(`/api/categories/${category.id}/fields`, json('POST', { name: 'Brand', type: 'text' }));
    const year = await request(`/api/categories/${category.id}/fields`, json('POST', { name: 'Year', type: 'number' }));
    const item = await request('/api/items', json('POST', {
      name: 'Olympus Pen F', category_id: category.id, description: 'Half-frame camera',
      is_new: true, condition_grade: 'good', condition_notes: 'Light brassing', location: 'Cabinet A',
      field_values: { [brand.id]: 'Olympus', [year.id]: '1963' }
    }));
    // New is a real boolean in every response; the Condition grade and its notes are separate values.
    assert.deepEqual([item.is_new, item.condition_grade, item.condition_notes], [true, 'good', 'Light brassing']);
    assert.equal((await request(`/api/items/${item.uuid}`)).is_new, true);

    const photoData = new FormData();
    photoData.append('photos', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'camera.png');
    const photos = await request(`/api/items/${item.id}/photos`, { method: 'POST', body: photoData });
    assert.equal(photos.length, 1);

    const list = await request(`/api/items?search=Olympus&categoryId=${category.id}`);
    assert.equal(list.pagination.total, 1);
    assert.ok(list.items[0].thumbnail_id);
    assert.equal(list.items[0].is_new, true);
    assert.equal((await request('/api/items?sort=isNew&direction=desc')).items[0].is_new, true);
    assert.equal((await request('/api/items?condition=good')).pagination.total, 1);
    assert.equal((await request('/api/items?condition=unset')).pagination.total, 0);
    // An arbitrary string is refused rather than stored as a grade.
    const refusedGrade = await fetch(`${base}/api/items`, json('POST', { name: 'X', category_id: category.id, condition_grade: 'Good' }));
    assert.equal(refusedGrade.status, 400);
    assert.deepEqual(await refusedGrade.json(), { error: { code: 'INVALID_CONDITION_GRADE', params: {} } });

    // The Items view asks for the column catalog, then for exactly the custom values it shows.
    const { fields: columns } = await request('/api/items/columns');
    const brandColumn = columns.find(column => column.label === 'Brand');
    assert.deepEqual(brandColumn, {
      key: 'custom:text:brand', label: 'Brand', type: 'text', sortable: true, searchable: true, core: false, fieldIds: [brand.id]
    });
    assert.ok(columns.some(column => column.key === 'purchasePrice' && column.core && column.sortable));
    const withBrand = await request(`/api/items?sort=${encodeURIComponent(brandColumn.key)}&direction=desc&fields=${encodeURIComponent(brandColumn.key)}`);
    assert.deepEqual(withBrand.items[0].custom_values, { 'custom:text:brand': 'Olympus' });
    assert.equal((await request(`/api/items?sort=${encodeURIComponent("name'--")}`)).pagination.total, 1);

    const dashboard = await request(`/api/dashboard?categoryId=${category.id}`);
    assert.equal(dashboard.totalItems, 1);
    assert.deepEqual(dashboard.photoCoverage, { withPhotos: 1, withoutPhotos: 0, percentage: 100 });
    assert.equal(dashboard.placement.directLocation, 1);
    assert.deepEqual(dashboard.conditionDistribution, [{ key: 'good', count: 1 }]);

    const backupResponse = await fetch(`${base}/api/backup`);
    assert.ok(backupResponse.ok);
    const backupPath = path.join(dataDir, 'checked-backup.sqlite');
    await writeFile(backupPath, Buffer.from(await backupResponse.arrayBuffer()));
    const backup = new Database(backupPath, { readonly: true });
    assert.equal(backup.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(backup.prepare('SELECT COUNT(*) AS count FROM items').get().count, 1);
    backup.close();

    await stopServer(server);
    server = await startServer(dataDir);
    const persisted = await request(`/api/items/${item.id}`);
    assert.equal(persisted.name, 'Olympus Pen F');
    assert.equal(persisted.photos.length, 1);
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('existing databases migrate and purchase and serial fields round-trip safely', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-purchase-fields-test-'));
  const databasePath = path.join(dataDir, 'inventory.sqlite');
  const legacy = new Database(databasePath);
  legacy.exec(`
    CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at TEXT, updated_at TEXT);
    CREATE TABLE items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      category_id INTEGER NOT NULL REFERENCES categories(id), description TEXT, condition TEXT,
      location TEXT, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE custom_fields (
      id INTEGER PRIMARY KEY AUTOINCREMENT, category_id INTEGER NOT NULL REFERENCES categories(id),
      name TEXT NOT NULL, type TEXT NOT NULL, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE item_field_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES items(id),
      field_id INTEGER NOT NULL REFERENCES custom_fields(id), value TEXT, UNIQUE(item_id, field_id)
    );
    CREATE TABLE item_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES items(id),
      filename TEXT NOT NULL, mime_type TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT
    );
    INSERT INTO categories (id, name) VALUES (1, 'Legacy');
    INSERT INTO items (id, uuid, name, category_id, description) VALUES (7, 'legacy-uuid', 'Existing camera', 1, 'Kept intact');
    INSERT INTO custom_fields (id, category_id, name, type) VALUES (3, 1, 'Brand', 'text');
    INSERT INTO item_field_values (item_id, field_id, value) VALUES (7, 3, 'Olympus');
    INSERT INTO item_photos (item_id, filename, mime_type, data) VALUES (7, 'legacy.png', 'image/png', X'8950');
  `);
  legacy.close();

  let server;
  try {
    server = await startServer(dataDir);

    const migrated = await request('/api/items/7');
    assert.equal(migrated.id, 7);
    assert.equal(migrated.description, 'Kept intact');
    assert.equal(migrated.purchase_date, null);
    assert.equal(migrated.purchase_price, null);
    assert.equal(migrated.serial_number, null);
    assert.equal(migrated.transferred_to, null);
    assert.equal(migrated.fields[0].value, 'Olympus');
    assert.equal(migrated.photos[0].filename, 'legacy.png');

    const migratedDatabase = new Database(databasePath, { readonly: true });
    const columns = new Map(migratedDatabase.pragma('table_info(items)').map(column => [column.name, column]));
    for (const name of ['purchase_date', 'purchase_price_amount', 'purchase_price_currency', 'serial_number', 'transferred_to']) {
      assert.equal(columns.get(name).notnull, 0);
    }
    migratedDatabase.close();

    const createWithPrice = (name, amount, currency, extra = {}) => request('/api/items', json('POST', {
      name, category_id: 1, purchase_price: { amount, currency }, ...extra
    }));
    const item = await createWithPrice('Purchased camera', '49.99', 'USD', {
      purchase_date: '2024-11-18', serial_number: '  000123ABC-09  '
    });
    await createWithPrice('Local purchase', '1000', 'UAH');
    await createWithPrice('European purchase', '39.50', 'EUR');
    const zeroPrice = await createWithPrice('Free purchase', '0', 'GBP');

    assert.equal(item.purchase_date, '2024-11-18');
    assert.deepEqual(item.purchase_price, { amount: '49.99', currency: 'USD' });
    assert.equal(item.serial_number, '000123ABC-09');
    assert.deepEqual(zeroPrice.purchase_price, { amount: '0', currency: 'GBP' });
    assert.equal((await request('/api/items?search=000123ABC-09')).items[0].id, item.id);

    const updated = await request(`/api/items/${item.id}`, json('PUT', {
      name: item.name, category_id: item.category_id, purchase_date: '2025-02-28',
      purchase_price: { amount: '39.50', currency: 'EUR' }, serial_number: '12A/9382-B'
    }));
    assert.equal(updated.purchase_date, '2025-02-28');
    assert.deepEqual(updated.purchase_price, { amount: '39.50', currency: 'EUR' });
    assert.equal(updated.serial_number, '12A/9382-B');

    const cleared = await request(`/api/items/${item.id}`, json('PUT', {
      name: item.name, category_id: item.category_id, purchase_date: '',
      purchase_price: { amount: '', currency: 'GBP' }, serial_number: ''
    }));
    assert.equal(cleared.purchase_date, null);
    assert.equal(cleared.purchase_price, null);
    assert.equal(cleared.serial_number, null);

    assert.equal(await failedStatus('/api/items', json('POST', { name: 'Bad date', category_id: 1, purchase_date: '2025-02-30' })), 400);
    assert.equal(await failedStatus('/api/items', json('POST', { name: 'Bad amount', category_id: 1, purchase_price: { amount: '50 dollars', currency: 'USD' } })), 400);
    assert.equal(await failedStatus('/api/items', json('POST', { name: 'Negative amount', category_id: 1, purchase_price: { amount: '-1', currency: 'USD' } })), 400);
    assert.equal(await failedStatus('/api/items', json('POST', { name: 'Bad currency', category_id: 1, purchase_price: { amount: '50', currency: 'XXX' } })), 400);

    const backupResponse = await fetch(`${base}/api/backup`);
    assert.ok(backupResponse.ok);
    const backupPath = path.join(dataDir, 'purchase-fields-backup.sqlite');
    await writeFile(backupPath, Buffer.from(await backupResponse.arrayBuffer()));
    const backup = new Database(backupPath, { readonly: true });
    assert.deepEqual(
      backup.prepare('SELECT purchase_price_amount, purchase_price_currency FROM items WHERE name = ?').get('European purchase'),
      { purchase_price_amount: '39.50', purchase_price_currency: 'EUR' }
    );
    backup.close();
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Transferred To is saved, cleared, searched, suggested, backed up, and kept over a restart', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-transferred-to-test-'));
  let server;
  try {
    server = await startServer(dataDir);
    const category = await request('/api/categories', json('POST', { name: 'Tools' }));
    const drill = await request('/api/items', json('POST', { name: 'Drill', category_id: category.id, location: 'Garage' }));
    assert.equal(drill.transferred_to, null);
    const saw = await request('/api/items', json('POST', { name: 'Saw', category_id: category.id, transferred_to: ' Vasyl ' }));
    assert.equal(saw.transferred_to, 'Vasyl');

    const lent = await request(`/api/items/${drill.id}`, saveItem(drill, { location: 'Garage', transferred_to: 'Father' }));
    assert.equal(lent.transferred_to, 'Father');
    assert.equal(lent.location, 'Garage');
    assert.equal((await request(`/api/items/${drill.id}`, saveItem(drill, { location: 'Garage', transferred_to: 'Vasyl' }))).transferred_to, 'Vasyl');

    const found = await request('/api/items?search=vasyl');
    assert.deepEqual(found.items.map(item => item.name), ['Drill', 'Saw']);
    assert.equal(found.items[0].transferred_to, 'Vasyl');
    assert.deepEqual(await request('/api/items/transferred-to-suggestions?search=va'), [{ value: 'Vasyl', usage_count: 2 }]);
    assert.ok((await request('/api/items/location-suggestions?search=gar&limit=x')).some(suggestion => suggestion.value === 'Garage'));
    assert.deepEqual(await request(`/api/items/location-suggestions?search=${encodeURIComponent("%' OR 1=1 --")}`), []);
    assert.equal(await failedStatus('/api/items', json('POST', { name: 'Too long', category_id: category.id, transferred_to: 'x'.repeat(256) })), 400);

    // Clearing stores NULL rather than an empty string.
    const cleared = await request(`/api/items/${saw.id}`, saveItem(saw, { transferred_to: '  ' }));
    assert.equal(cleared.transferred_to, null);

    const backupResponse = await fetch(`${base}/api/backup`);
    assert.ok(backupResponse.ok);
    const backupPath = path.join(dataDir, 'transferred-to-backup.sqlite');
    await writeFile(backupPath, Buffer.from(await backupResponse.arrayBuffer()));
    const backup = new Database(backupPath, { readonly: true });
    assert.deepEqual(
      backup.prepare('SELECT name, location, transferred_to FROM items ORDER BY name').all(),
      [{ name: 'Drill', location: 'Garage', transferred_to: 'Vasyl' }, { name: 'Saw', location: null, transferred_to: null }]
    );
    backup.close();

    await stopServer(server);
    server = await startServer(dataDir);
    assert.equal((await request(`/api/items/${drill.id}`)).transferred_to, 'Vasyl');
    assert.equal((await request(`/api/items/${saw.id}`)).transferred_to, null);
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('item nesting keeps a valid hierarchy and survives restart and backup', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-nesting-test-'));
  let server;
  try {
    server = await startServer(dataDir);
    const category = await request('/api/categories', json('POST', { name: 'Storage' }));
    const create = name => request('/api/items', json('POST', { name, category_id: category.id }));
    const boxA = await create('Box A');
    const boxB = await create('Box B');
    const lens = await create('Helios 44-2');

    // Assign a parent, then read it back from both sides of the relationship.
    await request(`/api/items/${lens.id}`, saveItem(lens, { parent_item_id: boxA.id }));
    const nested = await request(`/api/items/${lens.id}`);
    assert.equal(nested.parent_item_id, boxA.id);
    assert.equal(nested.parent.name, 'Box A');
    // The items list carries the direct parent so it can be shown as a column.
    const listed = await request(`/api/items?search=Helios`);
    assert.equal(listed.items[0].parent_id, boxA.id);
    assert.equal(listed.items[0].parent_name, 'Box A');
    const containerA = await request(`/api/items/${boxA.id}`);
    assert.deepEqual(containerA.children.map(child => child.name), ['Helios 44-2']);
    assert.equal(containerA.children[0].category_name, 'Storage');

    // Move to another container and then back to the top level.
    await request(`/api/items/${lens.id}`, saveItem(lens, { parent_item_id: boxB.id }));
    assert.equal((await request(`/api/items/${boxB.id}`)).children.length, 1);
    assert.equal((await request(`/api/items/${boxA.id}`)).children.length, 0);
    await request(`/api/items/${lens.id}`, saveItem(lens, { parent_item_id: null }));
    assert.equal((await request(`/api/items/${lens.id}`)).parent_item_id, null);

    // Parent candidates exclude the edited item and its descendants.
    await request(`/api/items/${boxB.id}`, saveItem(boxB, { parent_item_id: boxA.id }));
    const candidates = await request(`/api/items/parent-candidates?excludeId=${boxA.id}`);
    assert.deepEqual(candidates.map(candidate => candidate.name).sort(), ['Helios 44-2']);

    // Cycles are rejected: self-parenting, a direct cycle, and an indirect one.
    assert.equal(await failedStatus(`/api/items/${boxA.id}`, saveItem(boxA, { parent_item_id: boxA.id })), 400);
    assert.equal(await failedStatus(`/api/items/${boxA.id}`, saveItem(boxA, { parent_item_id: boxB.id })), 400);
    await request(`/api/items/${lens.id}`, saveItem(lens, { parent_item_id: boxB.id }));
    assert.equal(await failedStatus(`/api/items/${boxA.id}`, saveItem(boxA, { parent_item_id: lens.id })), 400);
    assert.equal(await failedStatus(`/api/items/${lens.id}`, saveItem(lens, { parent_item_id: 999999 })), 400);

    // A container with contents cannot be deleted until the contents are moved away.
    assert.equal(await failedStatus(`/api/items/${boxB.id}`, { method: 'DELETE' }), 409);
    await request(`/api/items/${lens.id}`, saveItem(lens, { parent_item_id: null }));
    await request(`/api/items/${boxB.id}`, { method: 'DELETE' });
    assert.equal((await request(`/api/items/${boxA.id}`)).children.length, 0);

    // The remaining hierarchy survives a backup and a restart.
    await request(`/api/items/${lens.id}`, saveItem(lens, { parent_item_id: boxA.id }));
    const backupResponse = await fetch(`${base}/api/backup`);
    assert.ok(backupResponse.ok);
    const backupPath = path.join(dataDir, 'nesting-backup.sqlite');
    await writeFile(backupPath, Buffer.from(await backupResponse.arrayBuffer()));
    const backup = new Database(backupPath, { readonly: true });
    assert.equal(backup.prepare('SELECT parent_item_id FROM items WHERE id = ?').get(lens.id).parent_item_id, boxA.id);
    backup.close();

    await stopServer(server);
    server = await startServer(dataDir);
    assert.equal((await request(`/api/items/${lens.id}`)).parent.name, 'Box A');

    // The Hierarchy page reads the same relationship as flat nodes from its own endpoint.
    const { items: nodes } = await request('/api/items/hierarchy');
    assert.deepEqual(nodes.map(item => [item.name, item.parent_id, item.children_count]),
      [['Box A', null, 1], ['Helios 44-2', boxA.id, 0]]);
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('bulk move previews and moves selection roots through the API as one operation', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-bulk-move-test-'));
  let server;
  try {
    server = await startServer(dataDir);
    const category = await request('/api/categories', json('POST', { name: 'Storage' }));
    const create = (name, parent) => request('/api/items', json('POST', { name, category_id: category.id, parent_item_id: parent?.id }));
    const boxA = await create('Box A');
    const camera = await create('Camera', boxA);
    const boxB = await create('Box B');

    const preview = await request('/api/items/bulk-parent/preview', json('POST', { item_ids: [boxA.uuid, camera.uuid] }));
    assert.deepEqual([preview.selected_count, preview.root_count], [2, 1]);
    assert.deepEqual(preview.candidates.map(item => item.name), ['Box B']);

    // A rejected move names a stable code and changes nothing.
    const refused = await fetch(`${base}/api/items/bulk-parent`, json('PATCH', { item_ids: [boxA.uuid, camera.uuid], parent_item_id: camera.id }));
    assert.equal(refused.status, 400);
    assert.deepEqual(await refused.json(), { error: { code: 'ITEM_PARENT_CYCLE', params: {} } });
    assert.equal((await request(`/api/items/${boxA.id}`)).parent_item_id, null);

    const moved = await request('/api/items/bulk-parent', json('PATCH', { item_ids: [boxA.uuid, camera.uuid], parent_item_id: boxB.id }));
    assert.deepEqual(moved, {
      selected_count: 2, root_count: 1, moved_count: 1, unchanged_count: 0,
      parent: { id: boxB.id, uuid: boxB.uuid, name: 'Box B', lifecycle_status: 'active', quantity: 1 }, moved_root_ids: [boxA.id]
    });
    assert.equal((await request(`/api/items/${boxA.id}`)).parent.name, 'Box B');
    assert.equal((await request(`/api/items/${camera.id}`)).parent.name, 'Box A');
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('text field suggestions reuse existing values of the same field only', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-suggestions-test-'));
  let server;
  try {
    server = await startServer(dataDir);
    const cameras = await request('/api/categories', json('POST', { name: 'Cameras' }));
    const brand = await request(`/api/categories/${cameras.id}/fields`, json('POST', { name: 'Brand', type: 'text' }));
    const year = await request(`/api/categories/${cameras.id}/fields`, json('POST', { name: 'Year', type: 'number' }));
    const lenses = await request('/api/categories', json('POST', { name: 'Lenses' }));
    const lensBrand = await request(`/api/categories/${lenses.id}/fields`, json('POST', { name: 'Brand', type: 'text' }));

    const addCamera = value => request('/api/items', json('POST', { name: `Camera ${value}`, category_id: cameras.id, field_values: { [brand.id]: value } }));
    for (const value of ['Pentax', 'Pentax', 'Pentax', '  pentax ', 'Olympus', 'Olympus', 'Canon', '   ', '']) await addCamera(value);
    await request('/api/items', json('POST', { name: 'Summicron', category_id: lenses.id, field_values: { [lensBrand.id]: 'Leica' } }));

    // Values are grouped case-insensitively, ordered by usage and then alphabetically.
    const all = await request(`/api/fields/${brand.id}/suggestions`);
    assert.deepEqual(all, [
      { value: 'Pentax', usage_count: 4 },
      { value: 'Olympus', usage_count: 2 },
      { value: 'Canon', usage_count: 1 }
    ]);

    // A field with the same name in another category keeps a separate set of suggestions.
    assert.deepEqual(await request(`/api/fields/${lensBrand.id}/suggestions`), [{ value: 'Leica', usage_count: 1 }]);

    // Prefix matching is case-insensitive, and user wildcards are matched literally.
    assert.deepEqual((await request(`/api/fields/${brand.id}/suggestions?search=pe`)).map(s => s.value), ['Pentax']);
    assert.deepEqual((await request(`/api/fields/${brand.id}/suggestions?search=%20PE%20`)).map(s => s.value), ['Pentax']);
    assert.deepEqual(await request(`/api/fields/${brand.id}/suggestions?search=ta`), []);
    assert.deepEqual(await request(`/api/fields/${brand.id}/suggestions?search=%25`), []);

    // A newly saved value becomes available without any extra administration.
    await addCamera('Zenit');
    assert.deepEqual(await request(`/api/fields/${brand.id}/suggestions?search=ze`), [{ value: 'Zenit', usage_count: 1 }]);

    // The default limit is 10 and the maximum is 20, whatever the client asks for.
    const tagCategory = await request('/api/categories', json('POST', { name: 'Bulk' }));
    const tag = await request(`/api/categories/${tagCategory.id}/fields`, json('POST', { name: 'Tag', type: 'text' }));
    for (let index = 0; index < 22; index++) {
      await request('/api/items', json('POST', { name: `Bulk ${index}`, category_id: tagCategory.id, field_values: { [tag.id]: `Tag ${String(index).padStart(2, '0')}` } }));
    }
    assert.equal((await request(`/api/fields/${tag.id}/suggestions`)).length, 10);
    assert.equal((await request(`/api/fields/${tag.id}/suggestions?limit=5`)).length, 5);
    assert.equal((await request(`/api/fields/${tag.id}/suggestions?limit=50`)).length, 20);

    // Suggestions exist only for existing text fields.
    assert.equal(await failedStatus('/api/fields/999999/suggestions'), 404);
    assert.equal(await failedStatus(`/api/fields/${year.id}/suggestions`), 400);
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('batch item import creates the whole batch atomically and keeps it over a restart', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-batch-items-test-'));
  let server;
  try {
    server = await startServer(dataDir);
    const category = await request('/api/categories', json('POST', { name: 'Computer Equipment' }));
    await request(`/api/categories/${category.id}/fields/batch`, json('POST', {
      version: 1,
      fields: [{ name: 'Brand', type: 'text' }, { name: 'Ports', type: 'number' }, { name: 'Released', type: 'date' }, { name: 'Working', type: 'boolean' }]
    }));
    const batch = items => json('POST', { categoryId: category.id, document: { version: 1, category: 'Computer Equipment', items } });

    const response = await fetch(`${base}/api/items/batch`, batch([
      {
        name: 'Router', conditionGrade: 'good', conditionNotes: 'Scuffed case', location: 'Rack', purchaseDate: '2023-11-02',
        purchasePrice: { amount: '1999.99', currency: 'UAH' }, serialNumber: 'RT-1',
        customFields: { Brand: 'MikroTik', Ports: 5, Released: '2021-01-15', Working: true }
      },
      { name: 'Switch', customFields: { Working: false } }
    ]));
    assert.equal(response.status, 201);
    const created = await response.json();
    assert.deepEqual(created.map(item => item.name), ['Router', 'Switch']);
    assert.deepEqual([created[0].condition_grade, created[0].condition_notes], ['good', 'Scuffed case']);
    assert.ok(created.every(item => /^[0-9a-f-]{36}$/.test(item.uuid)));

    // One invalid item refuses the whole batch with a positioned, structured reason and writes nothing.
    const rejected = await fetch(`${base}/api/items/batch`, batch([{ name: 'Modem' }, { name: 'Hub', customFields: { Ports: 'four' } }]));
    assert.equal(rejected.status, 400);
    assert.deepEqual((await rejected.json()).error, {
      code: 'BATCH_ITEM_INVALID',
      params: { index: 2, reason: { code: 'INVALID_CUSTOM_FIELD_NUMBER', params: { field: 'Ports' } } }
    });
    const unknown = await fetch(`${base}/api/items/batch`, batch([{ name: 'Modem', customFields: { Colour: 'Black' } }]));
    assert.deepEqual((await unknown.json()).error, {
      code: 'IMPORT_UNKNOWN_CUSTOM_FIELD', params: { index: 1, field: 'Colour', known: 'Brand, Ports, Released, Working' }
    });
    const invalidJson = await fetch(`${base}/api/items/batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"categoryId":' });
    assert.equal(invalidJson.status, 400);
    assert.deepEqual(await invalidJson.json(), { error: { code: 'INVALID_JSON_BODY', params: {} } });
    assert.equal((await request('/api/items')).pagination.total, 2);

    await stopServer(server);
    server = await startServer(dataDir);
    const router = await request(`/api/items/${created[0].uuid}`);
    assert.equal(router.serial_number, 'RT-1');
    assert.equal(router.location, 'Rack');
    assert.deepEqual(router.purchase_price, { amount: '1999.99', currency: 'UAH' });
    assert.deepEqual(router.fields.map(field => [field.name, field.value]), [['Brand', 'MikroTik'], ['Ports', '5'], ['Released', '2021-01-15'], ['Working', '1']]);
    assert.equal((await request('/api/items')).pagination.total, 2);
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('batch field creation validates the whole document and commits it atomically', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-batch-fields-test-'));
  let server;
  const batch = (categoryId, fields, version = 1) => fetch(`${base}/api/categories/${categoryId}/fields/batch`, json('POST', { version, fields }));
  const rejected = async (categoryId, fields, version) => {
    const response = await batch(categoryId, fields, version);
    assert.equal(response.status, 400);
    return (await response.json()).error.code;
  };
  try {
    server = await startServer(dataDir);
    const category = await request('/api/categories', json('POST', { name: 'Cameras' }));
    await request(`/api/categories/${category.id}/fields`, json('POST', { name: 'Brand', type: 'text' }));

    const created = await request(`/api/categories/${category.id}/fields/batch`, json('POST', {
      version: 1,
      fields: [
        { name: 'Model', type: 'text', required: false },
        { name: ' Release Year ', type: 'number' },
        { name: 'Working', type: 'boolean' }
      ]
    }));
    assert.deepEqual(created.map(field => [field.name, field.type]), [['Model', 'text'], ['Release Year', 'number'], ['Working', 'boolean']]);
    assert.equal((await request(`/api/categories/${category.id}/fields`)).length, 4);

    // Every blocking rule is reported, and a rejected batch leaves the category untouched.
    assert.equal(await rejected(category.id, [{ name: 'Weight', type: 'number' }, { name: 'brand', type: 'text' }]), 'FIELD_ALREADY_EXISTS');
    assert.equal(await rejected(category.id, [{ name: 'Weight', type: 'number' }, { name: 'weight', type: 'text' }]), 'FIELD_DUPLICATE_IN_BATCH');
    assert.equal(await rejected(category.id, [{ name: 'Colour', type: 'select' }]), 'UNSUPPORTED_FIELD_TYPE');
    assert.equal(await rejected(category.id, [{ name: '   ', type: 'text' }]), 'FIELD_NAME_REQUIRED');
    assert.equal(await rejected(category.id, [{ name: 'Location', type: 'text' }]), 'FIELD_NAME_RESERVED');
    assert.equal(await rejected(category.id, [{ name: 'Weight', type: 'number', required: true }]), 'REQUIRED_FIELD_UNSUPPORTED');
    assert.equal(await rejected(category.id, [{ name: 'Colour', type: 'select', options: ['Red'] }]), 'FIELD_DEFINITION_UNSUPPORTED_PROPERTY');
    assert.equal(await rejected(category.id, [{ name: 'Weight', type: 'number' }], 2), 'UNSUPPORTED_DOCUMENT_VERSION');
    assert.equal(await rejected(category.id, 'nope'), 'FIELDS_MISSING');
    assert.equal(await rejected(category.id, []), 'FIELDS_NONE');
    assert.equal(await rejected(category.id, Array.from({ length: 51 }, (_value, index) => ({ name: `Spec ${index}`, type: 'text' }))), 'FIELDS_TOO_MANY');
    assert.equal((await request(`/api/categories/${category.id}/fields`)).length, 4);

    assert.equal((await batch(999999, [{ name: 'Weight', type: 'number' }])).status, 404);
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('the health endpoint reports the running version while SQLite is usable', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-test-'));
  let server;
  try {
    server = await startServer(dataDir);
    const response = await fetch(`${base}/api/health`);
    assert.equal(response.status, 200);
    const health = await response.json();
    const expected = JSON.parse(await readFile('package.json', 'utf8')).version;
    assert.deepEqual(health, { status: 'ok', database: 'ok', version: expected, ready: true, restoring: false, resetting: false, critical: false });

    // Deployment scripts poll this endpoint, so it must not leak paths or other diagnostics.
    assert.deepEqual(Object.keys(health).sort(), ['critical', 'database', 'ready', 'resetting', 'restoring', 'status', 'version']);
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a deployment without a privileged updater refuses to update itself', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-test-'));
  let server;
  try {
    // The update check itself needs GitHub, so only the parts that must work offline are asserted.
    server = await startServer(dataDir, { DEPLOYMENT_TYPE: 'development' });
    assert.deepEqual(await request('/api/update/status'),
      {
        state: 'idle', step: null, reason: null, requiredBytes: null, availableBytes: null, fromVersion: null, toVersion: null,
        startedAt: null, message: null, reportedAt: null
      });

    const refused = await fetch(`${base}/api/update/apply`, { method: 'POST' });
    assert.equal(refused.status, 501);
    assert.deepEqual(await refused.json(), { error: { code: 'UPDATE_UNSUPPORTED', params: {} } });

    const crossSite = await fetch(`${base}/api/update/apply`, { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(crossSite.status, 403);

    // Nothing may be created in the data directory by a refused update.
    assert.equal(existsSync(path.join(dataDir, 'update-requested')), false);
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('AI settings stay server-side and image analysis returns a validated inventory draft', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-ai-test-'));
  let appServer;
  let providerRequest;
  let modelsRequest;
  const providerServer = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/models') {
      modelsRequest = { authorization: req.headers.authorization };
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [
        { id: 'gpt-5.6-sol' }, { id: 'gpt-5.6-luna' }, { id: 'gpt-4o-mini' }
      ] }));
      return;
    }
    let rawBody = '';
    for await (const chunk of req) rawBody += chunk.toString();
    providerRequest = {
      authorization: req.headers.authorization,
      body: JSON.parse(rawBody)
    };
    const prompt = JSON.parse(providerRequest.body.input[0].content[0].text);
    const audioCards = prompt.inventorySchema.categories.find(category => category.name === 'Audio Cards');
    const tradeName = audioCards.fields.find(field => field.name === 'Trade Name');
    const modelNumber = audioCards.fields.find(field => field.name === 'Model Number');
    // The description and the visible marking disagree, which the model reports as a warning.
    const conflicting = (prompt.description || '').includes('Audigy 2');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      output_text: JSON.stringify({
        observedMarkings: ['Sound Blaster Audigy LS', 'MODEL: SB0310'],
        categoryId: audioCards.id,
        confidence: 0.96,
        needsDetailedImageAnalysis: true,
        baseFields: {
          name: 'Creative Sound Blaster Audigy LS',
          description: 'Creative Sound Blaster Audigy LS PCI audio card.', condition_notes: null,
          location: null, purchase_date: null, purchase_price_amount: null,
          purchase_price_currency: null, serial_number: 'C6SB0312418000742R'
        },
        dynamicFields: [
          { fieldId: tradeName.id, value: 'Creative Labs' },
          { fieldId: modelNumber.id, value: 'SB0310' },
          { fieldId: 999999, value: 'discard me' }
        ],
        warnings: conflicting
          ? ['The supplied description says Audigy 2, while the visible product marking appears to identify the item as Audigy LS.']
          : []
      }),
      usage: { input_tokens: 100, output_tokens: 50 }
    }));
  });
  await new Promise(resolve => providerServer.listen(0, '127.0.0.1', resolve));
  // The OpenAI preset keeps its adapter; only its base URL points at the local stub.
  const baseUrl = `http://127.0.0.1:${providerServer.address().port}`;
  const imageData = () => {
    const data = new FormData();
    data.append('image', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'sound-card.png');
    data.append('hint', 'Audio card. Soundblaster. Trade Name: Creative Labs. Model Number: SB0310. Serial No: C6SB0312418000742R');
    return data;
  };
  try {
    appServer = await startServer(dataDir);
    assert.equal(await failedStatus('/api/ai/items/analyze', { method: 'POST', body: imageData() }), 409);

    // A fresh installation has no settings file, so AI starts disabled and unconfigured.
    const emptySettings = await request('/api/settings/ai');
    assert.deepEqual(emptySettings, {
      enabled: false, provider: 'openai', displayName: '', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.6-luna',
      imageInput: 'auto', hasApiKey: false, apiKeyMasked: ''
    });
    assert.equal(await failedStatus('/api/ai/models'), 409);
    // The UI reads its feature visibility from here, so it must follow the saved setting exactly.
    assert.deepEqual(await request('/api/capabilities'), { ai: { enabled: false, imageInput: true }, urlImport: true, instanceLabel: null });

    // Enabling without a saved key cannot take effect: it is stored, and reported back, as disabled.
    const withoutKey = await request('/api/settings/ai', json('PUT', { enabled: true, provider: 'openai', baseUrl, model: 'gpt-4o-mini' }));
    assert.equal(withoutKey.enabled, false);
    assert.equal(withoutKey.hasApiKey, false);
    assert.deepEqual(await request('/api/capabilities'), { ai: { enabled: false, imageInput: true }, urlImport: true, instanceLabel: null });
    assert.equal(await failedStatus('/api/ai/items/analyze', { method: 'POST', body: imageData() }), 409);

    const configured = await request('/api/settings/ai', json('PUT', {
      enabled: true, provider: 'openai', baseUrl, model: 'gpt-4o-mini', apiKey: 'sk-test-not-a-real-secret'
    }));
    assert.equal(configured.hasApiKey, true);
    assert.equal(configured.apiKeyMasked, '••••••••cret');
    assert.equal(configured.enabled, true);
    assert.ok(!JSON.stringify(configured).includes('sk-test'));
    assert.deepEqual(await request('/api/capabilities'), { ai: { enabled: true, imageInput: true }, urlImport: true, instanceLabel: null });
    assert.ok(!JSON.stringify(await request('/api/capabilities')).includes('sk-test'));

    const listed = await request('/api/ai/models');
    assert.deepEqual(listed.models.map(model => [model.id, model.group, model.verified]), [
      ['gpt-5.6-luna', 'recommended', true], ['gpt-5.6-sol', 'recommended', true], ['gpt-4o-mini', 'previous', false]
    ]);
    assert.equal(listed.providerCount, 3);
    assert.ok(!JSON.stringify(listed).includes('sk-test'));
    assert.equal(modelsRequest.authorization, 'Bearer sk-test-not-a-real-secret');

    const audioCards = await request('/api/categories', json('POST', { name: 'Audio Cards' }));
    const tradeName = await request(`/api/categories/${audioCards.id}/fields`, json('POST', { name: 'Trade Name', type: 'text' }));
    const modelNumber = await request(`/api/categories/${audioCards.id}/fields`, json('POST', { name: 'Model Number', type: 'text' }));
    await request('/api/items', json('POST', { name: 'Existing private inventory item', category_id: audioCards.id }));
    const draft = await request('/api/ai/items/analyze', { method: 'POST', body: imageData() });
    assert.equal(draft.categoryId, audioCards.id);
    assert.equal(draft.baseFields.name, 'Creative Sound Blaster Audigy LS');
    assert.equal(draft.baseFields.description, 'Creative Sound Blaster Audigy LS PCI audio card.');
    assert.equal(draft.baseFields.serial_number, 'C6SB0312418000742R');
    assert.equal(draft.dynamicFields[tradeName.id], 'Creative Labs');
    assert.equal(draft.dynamicFields[modelNumber.id], 'SB0310');
    assert.equal(draft.dynamicFields['999999'], undefined);
    assert.equal(draft.observedMarkings, undefined);
    assert.equal(draft.needsDetailedImageAnalysis, true);
    assert.deepEqual(draft.warnings, []);

    assert.equal(providerRequest.authorization, 'Bearer sk-test-not-a-real-secret');
    assert.equal(providerRequest.body.model, 'gpt-4o-mini');
    assert.equal(providerRequest.body.store, false);
    assert.equal(providerRequest.body.input[0].content[1].detail, 'original');
    assert.equal(providerRequest.body.text.format.type, 'json_schema');
    assert.equal(providerRequest.body.text.format.strict, true);
    assert.ok(providerRequest.body.text.format.schema.required.includes('observedMarkings'));
    assert.match(providerRequest.body.instructions, /most specific commercial product name/);
    assert.match(providerRequest.body.instructions, /Visible printed text is direct evidence/);
    assert.match(providerRequest.body.instructions, /Do not replace a specific visible product name with a generic item type/);
    assert.ok(!JSON.stringify(providerRequest.body).includes('Existing private inventory item'));
    assert.equal(providerRequest.body.input[0].content[1].type, 'input_image');

    // A description alone is enough, and such a request must not contain an image at all.
    const descriptionOnly = new FormData();
    descriptionOnly.append('description', 'Creative Sound Blaster Audigy LS PCI audio card, model SB0310.');
    const promptDraft = await request('/api/ai/items/analyze', { method: 'POST', body: descriptionOnly });
    assert.equal(promptDraft.categoryId, audioCards.id);
    assert.equal(promptDraft.baseFields.name, 'Creative Sound Blaster Audigy LS');
    assert.equal(promptDraft.dynamicFields[tradeName.id], 'Creative Labs');
    assert.equal(promptDraft.observedMarkings, undefined);
    // Nothing can be inspected more closely without an image, whatever the model answered.
    assert.equal(promptDraft.needsDetailedImageAnalysis, false);
    assert.equal(providerRequest.body.input[0].content.length, 1);
    assert.equal(providerRequest.body.input[0].content[0].type, 'input_text');
    assert.equal(JSON.parse(providerRequest.body.input[0].content[0].text).description,
      'Creative Sound Blaster Audigy LS PCI audio card, model SB0310.');
    assert.ok(!JSON.stringify(providerRequest.body).includes('input_image'));
    assert.ok(providerRequest.body.text.format.schema.required.includes('observedMarkings'));

    // A photo alone is still enough, and the inventory schema travels with every mode.
    const imageOnly = new FormData();
    imageOnly.append('image', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'sound-card.png');
    const photoDraft = await request('/api/ai/items/analyze', { method: 'POST', body: imageOnly });
    assert.equal(photoDraft.categoryId, audioCards.id);
    assert.equal(providerRequest.body.input[0].content.length, 2);
    assert.equal(providerRequest.body.input[0].content[1].detail, 'original');
    assert.equal(JSON.parse(providerRequest.body.input[0].content[0].text).description, null);
    const photoPrompt = JSON.parse(providerRequest.body.input[0].content[0].text);
    assert.ok(photoPrompt.inventorySchema.categories.some(category => category.name === 'Audio Cards'));
    assert.ok(!JSON.stringify(providerRequest.body).includes('Existing private inventory item'));

    // Both sources together: a disagreement reaches the user through the reviewed warnings.
    const bothSources = new FormData();
    bothSources.append('image', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'sound-card.png');
    bothSources.append('description', 'Sound Blaster Audigy 2 card I bought years ago.');
    const combinedDraft = await request('/api/ai/items/analyze', { method: 'POST', body: bothSources });
    assert.equal(providerRequest.body.input[0].content.length, 2);
    assert.deepEqual(combinedDraft.warnings,
      ['The supplied description says Audigy 2, while the visible product marking appears to identify the item as Audigy LS.']);

    // Neither a photo nor a description leaves nothing to work from.
    assert.equal(await failedStatus('/api/ai/items/analyze', { method: 'POST', body: new FormData() }), 400);
    const blankDescription = new FormData();
    blankDescription.append('description', '   ');
    assert.equal(await failedStatus('/api/ai/items/analyze', { method: 'POST', body: blankDescription }), 400);
    const longDescription = new FormData();
    longDescription.append('description', 'x'.repeat(2001));
    assert.equal(await failedStatus('/api/ai/items/analyze', { method: 'POST', body: longDescription }), 400);

    const invalidImage = new FormData();
    invalidImage.append('image', new Blob(['not an image'], { type: 'image/png' }), 'fake.png');
    assert.equal(await failedStatus('/api/ai/items/analyze', { method: 'POST', body: invalidImage }), 400);
    const unsupportedImage = new FormData();
    unsupportedImage.append('image', new Blob(['plain text'], { type: 'text/plain' }), 'fake.txt');
    assert.equal(await failedStatus('/api/ai/items/analyze', { method: 'POST', body: unsupportedImage }), 400);

    // Removing the key turns AI off with it, so nothing keeps offering an operation that cannot run.
    const cleared = await request('/api/settings/ai', json('PUT', {
      enabled: true, provider: 'openai', baseUrl, model: 'gpt-4o-mini', clearApiKey: true
    }));
    assert.equal(cleared.enabled, false);
    assert.equal(cleared.hasApiKey, false);
    assert.deepEqual(await request('/api/capabilities'), { ai: { enabled: false, imageInput: true }, urlImport: true, instanceLabel: null });
    assert.equal(await failedStatus('/api/ai/items/analyze', { method: 'POST', body: imageData() }), 409);
  } finally {
    if (appServer) await stopServer(appServer);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('AI field generation returns a reviewable draft and never writes to the category', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-ai-fields-test-'));
  let appServer;
  let providerRequest;
  let providerReply = null;
  const providerServer = createServer(async (req, res) => {
    let rawBody = '';
    for await (const chunk of req) rawBody += chunk.toString();
    providerRequest = { authorization: req.headers.authorization, body: JSON.parse(rawBody) };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ output_text: JSON.stringify(providerReply), usage: { input_tokens: 40, output_tokens: 30 } }));
  });
  await new Promise(resolve => providerServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${providerServer.address().port}`;
  const generate = (categoryId, description = 'Vintage computer expansion cards.') =>
    fetch(`${base}/api/categories/${categoryId}/fields/ai`, json('POST', { description }));

  try {
    appServer = await startServer(dataDir);
    const category = await request('/api/categories', json('POST', { name: 'Expansion Cards' }));
    await request(`/api/categories/${category.id}/fields`, json('POST', { name: 'Brand', type: 'text' }));

    // AI must be configured first, and an unknown category is rejected before any provider call.
    assert.equal((await generate(category.id)).status, 409);
    await request('/api/settings/ai', json('PUT', { enabled: true, provider: 'openai', baseUrl, model: 'gpt-4o-mini' }));
    assert.equal((await generate(category.id)).status, 409);
    await request('/api/settings/ai', json('PUT', {
      enabled: true, provider: 'openai', baseUrl, model: 'gpt-4o-mini', apiKey: 'sk-test-not-a-real-secret'
    }));
    assert.equal((await generate(999999)).status, 404);
    assert.equal((await generate(category.id, '   ')).status, 400);
    assert.equal((await generate(category.id, 'x'.repeat(2001))).status, 400);
    assert.equal(providerRequest, undefined);

    providerReply = {
      version: 1,
      fields: [
        { name: 'Bus', type: 'text', required: false },
        { name: 'Release Year', type: 'number', required: false },
        { name: 'brand', type: 'text', required: false }
      ]
    };
    const draft = await request(`/api/categories/${category.id}/fields/ai`, json('POST', { description: 'Vintage computer expansion cards.' }));
    assert.deepEqual(draft, providerReply);

    // The request carries the schema context the model needs and the key never leaves the server.
    assert.equal(providerRequest.authorization, 'Bearer sk-test-not-a-real-secret');
    assert.equal(providerRequest.body.model, 'gpt-4o-mini');
    assert.equal(providerRequest.body.store, false);
    assert.equal(providerRequest.body.text.format.type, 'json_schema');
    assert.equal(providerRequest.body.text.format.strict, true);
    assert.deepEqual(providerRequest.body.text.format.schema.properties.fields.items.properties.type.enum, ['text', 'number', 'date', 'boolean', 'color']);
    const prompt = JSON.parse(providerRequest.body.input[0].content[0].text);
    assert.equal(prompt.description, 'Vintage computer expansion cards.');
    assert.equal(prompt.categoryName, 'Expansion Cards');
    assert.deepEqual(prompt.existingFields, ['Brand']);
    assert.ok(prompt.builtInFields.includes('Purchase Date'));
    assert.deepEqual(prompt.supportedTypes, ['text', 'number', 'date', 'boolean', 'color']);

    // Generation alone changes nothing; the existing batch endpoint stays the only create path.
    assert.equal((await request(`/api/categories/${category.id}/fields`)).length, 1);
    assert.equal((await (await fetch(`${base}/api/categories/${category.id}/fields/batch`, json('POST', draft))).json()).error.code, 'FIELD_ALREADY_EXISTS');
    const created = await request(`/api/categories/${category.id}/fields/batch`, json('POST', {
      version: 1, fields: draft.fields.filter(field => field.name !== 'brand')
    }));
    assert.deepEqual(created.map(field => field.name), ['Bus', 'Release Year']);

    // Untrusted answers: a malformed document and an empty batch are reported, not stored.
    providerReply = { version: 1, fields: [{ name: 'Colour', type: 'select', options: ['Red'] }] };
    assert.equal((await generate(category.id)).status, 502);
    providerReply = { version: 1, fields: [] };
    assert.equal((await generate(category.id)).status, 422);
    providerReply = { nope: true };
    assert.equal((await generate(category.id)).status, 502);
    assert.equal((await request(`/api/categories/${category.id}/fields`)).length, 3);
  } finally {
    if (appServer) await stopServer(appServer);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('the API returns the inherited effective location without rewriting saved locations', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-location-test-'));
  let server;
  try {
    server = await startServer(dataDir);
    const category = await request('/api/categories', json('POST', { name: 'Containers' }));
    const create = (name, location, parent) => request('/api/items', json('POST', {
      name, category_id: category.id, location, parent_item_id: parent ? parent.id : null
    }));
    const box = await create('Box', 'Home');
    const bag = await create('Camera Bag', 'Office', box);
    const camera = await create('Camera', 'Garage', bag);

    // Every level of the chain is displayed at the location of the top-most container.
    const nested = await request(`/api/items/${camera.id}`);
    assert.equal(nested.location, 'Garage');
    assert.equal(nested.effective_location, 'Home');
    assert.equal(nested.effective_location_source.name, 'Box');
    assert.equal((await request(`/api/items/${bag.id}`)).effective_location, 'Home');
    assert.equal((await request(`/api/items/${box.id}`)).effective_location_source, null);
    const listed = await request('/api/items?sort=name');
    assert.deepEqual(listed.items.map(item => [item.name, item.location, item.effective_location]),
      [['Box', 'Home', 'Home'], ['Camera', 'Garage', 'Home'], ['Camera Bag', 'Office', 'Home']]);

    // Moving the container moves its contents; the stored rows of the contents never change.
    await request(`/api/items/${box.id}`, saveItem(box, { location: 'Storage unit' }));
    assert.equal((await request(`/api/items/${camera.id}`)).effective_location, 'Storage unit');
    const database = new Database(path.join(dataDir, 'inventory.sqlite'), { readonly: true });
    assert.equal(database.prepare('SELECT location FROM items WHERE id = ?').get(camera.id).location, 'Garage');
    database.close();

    // Leaving the container restores the item's own location, and an empty chain stays empty.
    await request(`/api/items/${camera.id}`, saveItem(camera, { location: 'Garage', parent_item_id: null }));
    assert.equal((await request(`/api/items/${camera.id}`)).effective_location, 'Garage');
    await request(`/api/items/${box.id}`, saveItem(box, { location: '' }));
    assert.equal((await request(`/api/items/${bag.id}`)).effective_location, null);
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('item templates are managed through their own API and kept over a restart and in backups', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-templates-test-'));
  let server;
  try {
    server = await startServer(dataDir);
    const category = await request('/api/categories', json('POST', { name: 'Storage' }));
    const size = await request(`/api/categories/${category.id}/fields`, json('POST', { name: 'Size', type: 'text' }));
    const template = await request('/api/item-templates', json('POST', {
      name: 'Plastic storage box', category_id: category.id, item_name: 'Storage box', location: 'Shelf 2',
      field_values: { [size.id]: '60 L' }
    }));
    assert.equal(template.category_name, 'Storage');
    assert.deepEqual(template.field_values, { [size.id]: '60 L' });

    const listed = await request('/api/item-templates');
    assert.deepEqual(listed.map(entry => [entry.name, entry.category_name, entry.item_name]), [['Plastic storage box', 'Storage', 'Storage box']]);
    // Templates never appear among items.
    assert.equal((await request('/api/items')).pagination.total, 0);

    const draft = await request(`/api/item-templates/${template.id}/item-draft`);
    assert.equal(draft.categoryId, category.id);
    assert.equal(draft.baseFields.location, 'Shelf 2');
    assert.deepEqual(draft.dynamicFields, { [size.id]: '60 L' });

    const updated = await request(`/api/item-templates/${template.id}`, json('PUT', {
      name: 'Storage box 60 L', category_id: category.id, item_name: 'Storage box', field_values: { [size.id]: '60 L' }
    }));
    assert.equal(updated.location, null);
    assert.equal(await failedStatus('/api/item-templates', json('POST', { name: '', category_id: category.id })), 400);
    assert.equal(await failedStatus(`/api/item-templates/${template.id}`, json('PUT', { name: 'Box', category_id: 999 })), 400);
    assert.equal(await failedStatus('/api/item-templates/999'), 404);

    const backupResponse = await fetch(`${base}/api/backup`);
    assert.ok(backupResponse.ok);
    const backupPath = path.join(dataDir, 'templates-backup.sqlite');
    await writeFile(backupPath, Buffer.from(await backupResponse.arrayBuffer()));
    const backup = new Database(backupPath, { readonly: true });
    assert.deepEqual(backup.prepare('SELECT name, item_name FROM item_templates').all(), [{ name: 'Storage box 60 L', item_name: 'Storage box' }]);
    assert.deepEqual(backup.prepare('SELECT field_id, value FROM item_template_field_values').all(), [{ field_id: size.id, value: '60 L' }]);
    backup.close();

    await stopServer(server);
    server = await startServer(dataDir);
    assert.equal((await request(`/api/item-templates/${template.id}`)).name, 'Storage box 60 L');

    // Deleting the category keeps the template, which then refuses to be used until it is repaired.
    await request(`/api/categories/${category.id}`, { method: 'DELETE' });
    assert.equal((await request('/api/item-templates'))[0].category_name, null);
    assert.equal(await failedStatus(`/api/item-templates/${template.id}/item-draft`), 409);

    await request(`/api/item-templates/${template.id}`, { method: 'DELETE' });
    assert.deepEqual(await request('/api/item-templates'), []);
    assert.equal(await failedStatus(`/api/item-templates/${template.id}`, { method: 'DELETE' }), 404);
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('checklists and their runs are served by their own API and kept over a restart and in backups', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-checklists-test-'));
  let server;
  try {
    server = await startServer(dataDir);
    const category = await request('/api/categories', json('POST', { name: 'Film gear' }));
    const camera = await request('/api/items', json('POST', { name: 'Nikon F100', category_id: category.id }));
    const meter = await request('/api/items', json('POST', { name: 'Light meter', category_id: category.id }));
    const checklist = await request('/api/checklists', json('POST', {
      name: 'Film Trip Kit', mode: 'packing', items: [{ item_id: meter.id }, { item_id: camera.id }]
    }));
    assert.deepEqual(checklist.items.map(entry => entry.name), ['Light meter', 'Nikon F100']);
    assert.equal(await failedStatus('/api/checklists', json('POST', { name: 'Kit', mode: 'packing', items: [{ item_id: camera.id }, { item_id: camera.id }] })), 400);
    assert.equal(await failedStatus('/api/checklists/999'), 404);

    const run = await request(`/api/checklists/${checklist.id}/runs`, { method: 'POST' });
    assert.deepEqual(run.counts, { total: 2, confirmed: 0, missing: 0, pending: 2, checked: 0 });
    await request(`/api/checklist-runs/${run.id}/items/${run.items[0].id}`, json('PATCH', { status: 'confirmed' }));
    const completed = await request(`/api/checklist-runs/${run.id}/complete`, { method: 'POST' });
    assert.equal(completed.status, 'completed');
    assert.equal(await failedStatus(`/api/checklist-runs/${run.id}/items/${run.items[1].id}`, json('PATCH', { status: 'missing' })), 409);

    // Checklists never appear among items, and deleting a checklisted item is not blocked.
    assert.equal((await request('/api/items')).pagination.total, 2);
    await request(`/api/items/${meter.id}`, { method: 'DELETE' });

    const backupResponse = await fetch(`${base}/api/backup`);
    assert.ok(backupResponse.ok);
    const backupPath = path.join(dataDir, 'checklists-backup.sqlite');
    await writeFile(backupPath, Buffer.from(await backupResponse.arrayBuffer()));
    const backup = new Database(backupPath, { readonly: true });
    assert.deepEqual(backup.prepare('SELECT name, mode FROM checklists').all(), [{ name: 'Film Trip Kit', mode: 'packing' }]);
    assert.deepEqual(backup.prepare('SELECT item_id, item_name_snapshot FROM checklist_items ORDER BY sort_order').all(),
      [{ item_id: null, item_name_snapshot: 'Light meter' }, { item_id: camera.id, item_name_snapshot: 'Nikon F100' }]);
    assert.deepEqual(backup.prepare('SELECT item_name_snapshot, status FROM checklist_run_items ORDER BY position').all(),
      [{ item_name_snapshot: 'Light meter', status: 'confirmed' }, { item_name_snapshot: 'Nikon F100', status: 'pending' }]);
    backup.close();

    await stopServer(server);
    server = await startServer(dataDir);
    const listed = await request('/api/checklists');
    assert.deepEqual(listed.map(entry => [entry.name, entry.item_count, entry.last_run.status]), [['Film Trip Kit', 2, 'completed']]);
    assert.deepEqual((await request(`/api/checklists/${checklist.id}`)).items.map(entry => [entry.name, entry.deleted]),
      [['Light meter', true], ['Nikon F100', false]]);
    assert.deepEqual((await request(`/api/checklist-runs/${run.id}`)).items.map(item => [item.name, item.status]),
      [['Light meter', 'confirmed'], ['Nikon F100', 'pending']]);

    await request(`/api/checklists/${checklist.id}`, { method: 'DELETE' });
    assert.deepEqual(await request('/api/checklists'), []);
    assert.deepEqual((await request('/api/checklist-runs')).map(entry => [entry.id, entry.checklist_id, entry.checklist_name]),
      [[run.id, null, 'Film Trip Kit']]);

    // Audit contents: a verification run of a container that records Last verified when it completes.
    const box = await request('/api/items', json('POST', { name: 'Box B4', category_id: category.id }));
    await request(`/api/items/${camera.id}`, json('PUT', { name: 'Nikon F100', category_id: category.id, parent_item_id: box.id }));
    assert.equal((await request(`/api/items/${box.id}`)).descendant_count, 1);
    assert.equal(await failedStatus(`/api/items/${box.id}/audits`, json('POST', { scope: 'all' })), 400);
    assert.equal(await failedStatus(`/api/items/${camera.id}/audits`, json('POST', {})), 409);
    const audit = await request(`/api/items/${box.uuid}/audits`, json('POST', { scope: 'nested' }));
    assert.deepEqual([audit.source, audit.container_name, audit.audit_scope, audit.items.map(item => item.name)],
      ['container_audit', 'Box B4', 'nested', ['Nikon F100']]);
    await request(`/api/checklist-runs/${audit.id}/inventory-items/${camera.uuid}`, json('PATCH', { status: 'confirmed' }));
    assert.equal((await request(`/api/items/${camera.id}`)).last_verified_at, null);
    await request(`/api/checklist-runs/${audit.id}/complete`, { method: 'POST' });
    const verifiedAt = (await request(`/api/items/${camera.id}`)).last_verified_at;
    assert.match(verifiedAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.deepEqual((await request(`/api/items/${box.id}/audits`)).map(entry => [entry.id, entry.counts.confirmed]), [[audit.id, 1]]);
    assert.deepEqual(await request('/api/checklists'), []);

    await stopServer(server);
    server = await startServer(dataDir);
    assert.equal((await request(`/api/items/${camera.id}`)).last_verified_at, verifiedAt);
    assert.equal((await request(`/api/checklist-runs/${audit.id}`)).container_name, 'Box B4');
  } finally {
    if (server) await stopServer(server);
    await rm(dataDir, { recursive: true, force: true });
  }
});
