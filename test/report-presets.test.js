import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import initSqlJs from 'sql.js';

// Presets are tested against in-memory databases (and real servers in temporary directories), never data/.
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), 'inventory-report-presets-test-'));

const { applySchema } = await import('../server/src/db.js');
const { SCHEMA_VERSION } = await import('../server/src/schema.js');
const { ItemRepository } = await import('../server/src/repositories/itemRepository.js');
const { ItemPhotoRepository } = await import('../server/src/repositories/itemPhotoRepository.js');
const { ItemService } = await import('../server/src/services/itemService.js');
const { ReportService } = await import('../server/src/services/reportService.js');
const { JsonFileStore } = await import('../server/src/cloudBackup/jsonFileStore.js');
const { CategoryRepository } = await import('../server/src/repositories/categoryRepository.js');
const { CustomFieldRepository } = await import('../server/src/repositories/customFieldRepository.js');
const { ReportPresetService, emptyReportPresets } = await import('../server/src/services/reportPresetService.js');
const { createDemoServices } = await import('../client/src/demo/services.js');
const { REPORT_PRESET_DEFAULTS, REPORT_PRESET_LIMITS, samePresetSettings } = await import('../shared/reportPresets.js');
const { provisionUser, signIn, startServer, stopServer } = await import('./serverProcess.js');

const tempDir = name => mkdtemp(path.join(os.tmpdir(), `inventory-presets-${name}-`));
const removeDir = dir => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// One open inventory database; `connect(store)` is the installation's preset service while it is open.
function openInventory(snapshot = ':memory:') {
  const db = new Database(snapshot);
  db.pragma('foreign_keys = ON');
  applySchema(db);
  const customFieldRepository = new CustomFieldRepository(db);
  const categoryRepository = new CategoryRepository(db);
  const category = name => db.prepare('INSERT INTO categories (name) VALUES (?)').run(name).lastInsertRowid;
  return {
    db,
    category,
    field: (categoryId, name, type = 'text') => customFieldRepository.insert(categoryId, name, type),
    rename: (id, name) => customFieldRepository.updateName(id, name),
    remove: id => customFieldRepository.deleteById(id),
    report: fields => {
      const itemRepository = new ItemRepository(db);
      const itemService = new ItemService({ itemRepository, customFieldRepository, itemPhotoRepository: new ItemPhotoRepository(db), categoryRepository });
      return new ReportService({ itemRepository, customFieldRepository, categoryRepository, itemService }).generate({ fields }).content;
    },
    connect: store => new ReportPresetService({
      store, customFieldRepository, categoryRepository, clock: () => new Date('2026-12-22T10:00:00Z')
    })
  };
}
const memoryStore = () => {
  let document = emptyReportPresets();
  return { read: () => document, write: value => { document = value; } };
};
const refuses = (work, status, code) => assert.throws(work, error => {
  assert.equal(error.code, code, error.message);
  assert.equal(error.status, status);
  return true;
});
const refOf = (service, name) => service.list().customFields.find(field => field.name === name).ref;

test('a new installation has no presets, and a saved one keeps its order and every option', () => {
  const inventory = openInventory();
  const service = inventory.connect(memoryStore());
  assert.deepEqual(service.list(), { presets: [], customFields: [] });
  const cameras = inventory.category('Cameras');
  inventory.field(cameras, 'Brand');
  const settings = {
    title: 'For the insurer', format: 'md', layout: 'records', width: 132, header: false, footer: false,
    includeFilters: true, numbering: true, hideEmpty: true, groupByCategory: true
  };
  const saved = service.create({ name: '  Insurance  ', fields: ['core:serialNumber', refOf(service, 'Brand'), 'core:name'], ...settings });
  assert.equal(saved.name, 'Insurance');
  assert.equal(saved.revision, 1);
  assert.deepEqual(saved.fields.map(field => field.name ?? field.ref), ['core:serialNumber', 'Brand', 'core:name']);
  assert.deepEqual(service.list().presets, [saved]);
  assert.ok(samePresetSettings(saved, { ...settings, fields: saved.fields.map(field => field.ref) }));
  // Omitted options get the documented defaults.
  const plain = service.create({ name: 'Plain', fields: ['core:name'] });
  for (const [key, value] of Object.entries(REPORT_PRESET_DEFAULTS)) assert.equal(plain[key], value, key);
});

test('writes are validated strictly, and nothing refused is stored', () => {
  const inventory = openInventory();
  const store = memoryStore();
  const service = inventory.connect(store);
  const valid = { name: 'Valid', fields: ['core:name'] };
  service.create(valid);
  const before = JSON.stringify(store.read());
  for (const body of [null, [], 'text']) refuses(() => service.create(body), 400, 'REPORT_OPTION_INVALID');
  for (const [key, value] of Object.entries({ format: 'pdf', layout: 'grid', width: 100, header: 'yes', title: 'x'.repeat(121), query: {}, scope: 'all', search: 'secret', id: 'x', preset: 'quick' })) {
    refuses(() => service.create({ ...valid, name: 'Other', [key]: value }), 400, 'REPORT_OPTION_INVALID');
  }
  for (const name of [undefined, 5, '', ' \n ', 'x'.repeat(REPORT_PRESET_LIMITS.maxNameLength + 1)]) {
    refuses(() => service.create({ ...valid, name }), 400, 'REPORT_PRESET_NAME_INVALID');
  }
  for (const fields of [undefined, 'core:name', [], ['core:category'], ['core:name', 'core:name'], ['core:name', 5], ['core:name', ...Array(40).fill(0).map((_, i) => `x${i}`)]]) {
    refuses(() => service.create({ ...valid, name: 'Other', fields }), 400, 'REPORT_FIELDS_INVALID');
  }
  // A bare number is no durable reference, and neither is one nobody has seen.
  for (const field of ['field:1', 'core:photo', 'field:1@2020-01-01 00:00:00@nowhere']) {
    refuses(() => service.create({ ...valid, name: 'Other', fields: ['core:name', field] }), 400, 'REPORT_FIELD_NOT_FOUND');
  }
  refuses(() => service.create({ ...valid, name: 'vALID' }), 409, 'REPORT_PRESET_NAME_TAKEN');
  assert.equal(JSON.stringify(store.read()), before);
  for (let n = 1; n < REPORT_PRESET_LIMITS.maxPresets; n++) service.create({ ...valid, name: `Preset ${n}` });
  refuses(() => service.create({ ...valid, name: 'One too many' }), 409, 'REPORT_PRESET_LIMIT');
});

test('edits and deletes made from an outdated version are refused', () => {
  const service = openInventory().connect(memoryStore());
  const first = service.create({ name: 'Shared', fields: ['core:name'] });
  const second = service.update(first.id, { revision: 1, name: 'shared', fields: ['core:name', 'core:category'] });
  assert.equal(second.revision, 2);
  assert.equal(second.id, first.id);
  assert.equal(second.name, 'shared');
  refuses(() => service.update(first.id, { revision: 1, name: 'Stale', fields: ['core:name'] }), 409, 'REPORT_PRESET_CHANGED');
  refuses(() => service.update(first.id, { name: 'No revision', fields: ['core:name'] }), 409, 'REPORT_PRESET_CHANGED');
  refuses(() => service.remove(first.id, 1), 409, 'REPORT_PRESET_CHANGED');
  assert.deepEqual(service.list().presets, [second]);
  service.remove(first.id, 2);
  refuses(() => service.remove(first.id, 2), 404, 'REPORT_PRESET_NOT_FOUND');
  refuses(() => service.update(first.id, { revision: 2, name: 'Gone', fields: ['core:name'] }), 404, 'REPORT_PRESET_NOT_FOUND');
});

test('a renamed field keeps its place under its new name; a deleted one stays, marked, and is never replaced', () => {
  const inventory = openInventory();
  const service = inventory.connect(memoryStore());
  const cameras = inventory.category('Cameras');
  const books = inventory.category('Books');
  const year = inventory.field(cameras, 'Year', 'text');
  const bookYear = inventory.field(books, 'Year', 'number');
  const byCategory = name => service.list().customFields.find(field => field.categoryName === name).ref;
  const refs = ['core:name', byCategory('Cameras'), 'core:category', byCategory('Books')];
  assert.notEqual(refs[1], refs[3]);
  const preset = service.create({ name: 'Years', fields: refs });
  inventory.rename(year.id, 'Made in');
  assert.equal(service.list().presets[0].fields[1].name, 'Made in');
  inventory.remove(bookYear.id);
  // The same name and type again in the same category: another field, which the preset does not adopt.
  inventory.field(books, 'Year', 'number');
  const missing = service.list().presets[0].fields[3];
  assert.deepEqual(missing, { ref: refs[3], available: false, name: 'Year', type: 'number', categoryName: 'Books' });
  // An unrelated edit and a duplicate keep the missing field and the order.
  const edited = service.update(preset.id, { revision: 1, name: 'Years', title: 'New', fields: refs });
  assert.deepEqual(edited.fields.map(field => field.ref), refs);
  const copy = service.create({ name: 'Years (copy)', fields: refs });
  assert.deepEqual(copy.fields[3], missing);
});

test('fields of another database with the same number, name, and type are never taken for the saved ones', () => {
  const store = memoryStore();
  const first = openInventory();
  const brand = first.field(first.category('Cameras'), 'Brand');
  const service = first.connect(store);
  const ref = refOf(service, 'Brand');
  service.create({ name: 'Brands', fields: ['core:name', ref] });

  const other = openInventory();
  assert.equal(other.field(other.category('Cameras'), 'Brand').id, brand.id);
  const elsewhere = other.connect(store);
  assert.notEqual(refOf(elsewhere, 'Brand'), ref);
  assert.equal(elsewhere.list().presets[0].fields[1].available, false);
  assert.equal(service.list().presets[0].fields[1].available, true, 'back in the first database the field is found again');

  // An older backup of the same database was restored and its next field reused the number.
  first.remove(brand.id);
  first.db.prepare("INSERT INTO custom_fields (id, category_id, name, type, created_at) VALUES (?, 1, 'Brand', 'text', ?)").run(brand.id, brand.created_at);
  assert.equal(service.list().presets[0].fields[1].available, false);
});

test('two fields made in the same second in copies of one database are told apart, in presets and in reports', () => {
  const baseline = openInventory();
  const books = baseline.category('Books');
  const snapshot = baseline.db.serialize();
  const copy = (name, value) => {
    const inventory = openInventory(snapshot);
    const { id } = inventory.field(books, name);
    inventory.db.prepare("UPDATE custom_fields SET created_at = '2026-12-22 18:22:04' WHERE id = ?").run(id);
    const item = inventory.db.prepare("INSERT INTO items (uuid, name, category_id) VALUES ('00000000-0000-4000-8000-000000000001', 'Book', ?)").run(books).lastInsertRowid;
    inventory.db.prepare('INSERT INTO item_field_values (item_id, field_id, value) VALUES (?, ?, ?)').run(item, id, value);
    return inventory;
  };
  const author = copy('Author', 'Lem');
  const secret = copy('Confidential account number', 'SECRET-42');
  // Everything the reference could have been built from is the same.
  const shared = ({ db }) => db.prepare('SELECT f.id, f.created_at, m.database_uuid FROM custom_fields f, database_metadata m').all();
  assert.deepEqual(shared(author), shared(secret));

  const store = memoryStore();
  const ref = refOf(author.connect(store), 'Author');
  author.connect(store).create({ name: 'Authors', fields: ['core:name', ref] });
  assert.deepEqual(secret.connect(store).list().presets[0].fields[1], { ref, available: false, name: 'Author', type: 'text', categoryName: 'Books' });
  assert.match(author.report(['core:name', ref]), /Lem/);
  assert.match(secret.report(['core:name', refOf(secret.connect(store), 'Confidential account number')]), /SECRET-42/);
  refuses(() => secret.report(['core:name', ref]), 400, 'REPORT_FIELD_NOT_FOUND');
  // Restoring a backup of the first copy finds the field again.
  assert.equal(openInventory(author.db.serialize()).connect(store).list().presets[0].fields[1].available, true);
});

test('schema version 15 gives every existing field its own UUID once, without touching the inventory', () => {
  const inventory = openInventory();
  const { db } = inventory;
  const cameras = inventory.category('Cameras');
  inventory.field(cameras, 'Brand');
  inventory.field(cameras, 'Mount');
  // A version 14 database had neither the column nor what depends on it.
  db.exec('DROP TRIGGER custom_fields_insert_sets_uuid; DROP INDEX idx_custom_fields_uuid; ALTER TABLE custom_fields DROP COLUMN uuid');
  db.pragma('user_version = 14');
  const state = () => ({
    fields: db.prepare('SELECT id, category_id, name, type, created_at, updated_at FROM custom_fields ORDER BY id').all(),
    updated: db.prepare('SELECT last_updated_at FROM database_metadata').get()
  });
  const uuids = () => db.prepare('SELECT uuid FROM custom_fields ORDER BY id').pluck().all();
  const before = state();
  applySchema(db);
  assert.equal(Number(db.pragma('user_version', { simple: true })), SCHEMA_VERSION);
  assert.deepEqual(state(), before);
  const given = uuids();
  assert.equal(new Set(given).size, 2);
  for (const uuid of given) assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  applySchema(db);
  assert.deepEqual(uuids(), given, 'a later start keeps them');
  // Fields added afterwards get theirs, a rename keeps it, and an edit still counts as one.
  const added = inventory.field(cameras, 'Year');
  assert.match(added.uuid, /^[0-9a-f-]{36}$/);
  inventory.rename(added.id, 'Made in');
  assert.equal(uuids()[2], added.uuid);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'custom_fields'").get().count, 4);
});

test('a damaged or newer preset file is reported and never written over; unknown values read as defaults', async () => {
  const dir = await tempDir('file');
  try {
    const file = path.join(dir, 'report-presets.json');
    const service = openInventory().connect(new JsonFileStore({ file, defaults: emptyReportPresets, strict: true }));
    assert.deepEqual(service.list().presets, []);
    assert.equal(fs.existsSync(file), false, 'reading creates nothing');
    for (const content of ['{ broken', '[]', '{"version":2,"presets":[]}', '{"version":1,"presets":{}}', '{"version":1,"presets":[{"id":"a"}]}']) {
      fs.writeFileSync(file, content);
      refuses(() => service.list(), 500, 'REPORT_PRESETS_UNREADABLE');
      refuses(() => service.create({ name: 'New', fields: ['core:name'] }), 500, 'REPORT_PRESETS_UNREADABLE');
      assert.equal(fs.readFileSync(file, 'utf8'), content);
    }
    fs.writeFileSync(file, JSON.stringify({ version: 1, presets: [{ id: 'a', name: 'Old', revision: 3, width: 999, numbering: true, fields: [{ ref: 'core:name' }, { ref: 'core:gone' }] }] }));
    const [old] = service.list().presets;
    assert.equal(old.width, 80);
    assert.equal(old.numbering, true);
    assert.equal(old.header, true);
    assert.deepEqual(old.fields.map(field => field.available), [true, false]);
  } finally {
    await removeDir(dir);
  }
});

test('a report accepts the durable reference of a field and refuses one of another database', async () => {
  const services = createDemoServices(await initSqlJs());
  const category = services.categoryService.create({ name: 'Cameras' });
  const brand = services.customFieldService.create(category.id, { name: 'Brand', type: 'text' });
  services.itemService.create({ name: 'Zenit', category_id: category.id, field_values: { [brand.id]: 'KMZ' } });
  const [{ key, ref }] = services.reportService.fieldsFor({}).customFields;
  assert.equal(ref, services.reportPresetService.list().customFields[0].ref);
  const report = services.reportService.generate({ fields: ['core:name', ref] });
  assert.match(report.content, /KMZ/);
  assert.equal(report.columns[1].key, key);
  refuses(() => services.reportService.generate({ fields: ['core:name', key, ref] }), 400, 'REPORT_FIELDS_INVALID');
  refuses(() => services.reportService.generate({ fields: ['core:name', `${ref}0`] }), 400, 'REPORT_FIELD_NOT_FOUND');
  // The demo keeps presets only as long as its database.
  services.reportPresetService.create({ name: 'Demo', fields: ['core:name', ref] });
  assert.equal(services.reportPresetService.list().presets.length, 1);
  assert.equal(createDemoServices(await initSqlJs()).reportPresetService.list().presets.length, 0);
});

test('HTTP: presets are shared by accounts and survive a restart, a restore, and a reset; only settings:manage changes them', async () => {
  const dataDir = await tempDir('http');
  const viewerAccount = { username: 'preset-viewer', password: 'preset-viewer-password' };
  await provisionUser(dataDir, { ...viewerAccount, role: 'viewer' });
  let server = await startServer(dataDir);
  try {
    const call = async (client, url, options, status = 200) => {
      const response = await client(`${server.base}${url}`, options);
      const text = await response.text();
      assert.equal(response.status, status, `${options?.method ?? 'GET'} ${url}: ${text}`);
      return text ? JSON.parse(text) : null;
    };
    const admin = (url, options, status) => call(server.fetch, url, options, status);
    const backup = Buffer.from(await (await server.fetch(`${server.base}/api/backup`)).arrayBuffer());
    const category = await admin('/api/categories', json('POST', { name: 'Cameras' }), 201);
    await admin(`/api/categories/${category.id}/fields`, json('POST', { name: 'Brand', type: 'text' }), 201);
    const { ref } = (await admin('/api/report-presets')).customFields[0];
    const created = await admin('/api/report-presets', json('POST', { name: 'Shared', format: 'md', fields: [ref, 'core:name'] }), 201);

    // Another account reads the same preset and is refused every change.
    let viewer = await signIn(server.base, viewerAccount);
    assert.deepEqual((await call(viewer, '/api/report-presets')).presets, [created]);
    const change = json('PUT', { revision: 1, name: 'Mine', fields: ['core:name'] });
    await call(viewer, '/api/report-presets', json('POST', { name: 'Mine', fields: ['core:name'] }), 403);
    await call(viewer, `/api/report-presets/${created.id}`, change, 403);
    await call(viewer, `/api/report-presets/${created.id}?revision=1`, { method: 'DELETE' }, 403);
    // Neither do anonymous requests, sessions without the anti-CSRF header, or any API token.
    await call(fetch, '/api/report-presets', undefined, 401);
    await call(fetch, `/api/report-presets/${created.id}`, { ...change, headers: { 'Content-Type': 'application/json', cookie: server.fetch.session.cookie } }, 403);
    const { token } = await admin('/api/security/tokens', json('POST', { name: 'writer', scopes: ['items:write'] }), 201);
    const bearer = (url, options = {}) => fetch(url, { ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` } });
    assert.equal((await call(bearer, '/api/report-presets')).presets.length, 1);
    await call(bearer, `/api/report-presets/${created.id}`, change, 403);

    await stopServer(server.child);
    server = await startServer(dataDir);
    viewer = await signIn(server.base, viewerAccount);
    assert.deepEqual((await call(viewer, '/api/report-presets')).presets, [created]);

    // An older inventory-only backup: the preset stays, and says that its field is not there.
    const form = new FormData();
    form.append('backup', new Blob([backup]), 'older.sqlite');
    const staged = await admin('/api/restore/validate', { method: 'POST', body: form });
    await admin('/api/restore/apply', json('POST', { restore_token: staged.restore_token, confirmation: 'RESTORE' }));
    let [preset] = (await admin('/api/report-presets')).presets;
    assert.deepEqual(preset.fields.map(field => field.available), [false, true]);
    assert.equal(preset.fields[0].name, 'Brand');

    const { resetToken } = await admin('/api/database/reset/prepare', json('POST', {}));
    await admin('/api/database/reset/apply', json('POST', { resetToken, confirmation: 'RESET INVENTORY' }));
    [preset] = (await admin('/api/report-presets')).presets;
    assert.deepEqual(preset.fields.map(field => field.ref), [ref, 'core:name']);
    await admin(`/api/report-presets/${created.id}?revision=1`, { method: 'DELETE' }, 204);
    // Only configuration is on disk, and nothing about the inventory's items or a query.
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'report-presets.json'), 'utf8')), { version: 1, presets: [] });
  } finally {
    await stopServer(server.child);
    await removeDir(dataDir);
  }
});
