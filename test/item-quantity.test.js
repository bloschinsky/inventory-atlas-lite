import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import initSqlJs from 'sql.js';
import { provisionUser, signIn, startServer, stopServer } from './serverProcess.js';

// The Quantity of an item (#134): schema and migration, validation, containment, sorting, history,
// the Dashboard, templates, JSON documents, checklists, reports, the demo, and the HTTP contract.
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), 'inventory-quantity-test-'));

const { applySchema, CURRENT_SCHEMA, SCHEMA_VERSION } = await import('../server/src/db.js');
const { validateStagedDatabase } = await import('../server/src/restore/databaseFile.js');
const { CategoryRepository } = await import('../server/src/repositories/categoryRepository.js');
const { ChecklistRepository } = await import('../server/src/repositories/checklistRepository.js');
const { ChecklistRunRepository } = await import('../server/src/repositories/checklistRunRepository.js');
const { CustomFieldRepository } = await import('../server/src/repositories/customFieldRepository.js');
const { DashboardRepository } = await import('../server/src/repositories/dashboardRepository.js');
const { ItemHistoryRepository } = await import('../server/src/repositories/itemHistoryRepository.js');
const { ItemPhotoRepository } = await import('../server/src/repositories/itemPhotoRepository.js');
const { ItemRepository } = await import('../server/src/repositories/itemRepository.js');
const { ItemTemplateRepository } = await import('../server/src/repositories/itemTemplateRepository.js');
const { CategoryService } = await import('../server/src/services/categoryService.js');
const { ChecklistRunService } = await import('../server/src/services/checklistRunService.js');
const { ChecklistService } = await import('../server/src/services/checklistService.js');
const { DashboardService } = await import('../server/src/services/dashboardService.js');
const { ItemHistoryService } = await import('../server/src/services/itemHistoryService.js');
const { ItemLifecycleService } = await import('../server/src/services/itemLifecycleService.js');
const { ItemService } = await import('../server/src/services/itemService.js');
const { ItemTemplateService } = await import('../server/src/services/itemTemplateService.js');
const { ReportService } = await import('../server/src/services/reportService.js');
const { buildItemColumns } = await import('../server/src/services/itemColumns.js');
const { itemImportRequestBody, itemImportTemplate, readItemImportDocument, reviewItemDraft } = await import('../shared/itemImport.js');
const { inventorySchemaExport } = await import('../shared/inventorySchemaExport.js');
const { applyItemEdit, itemEditDocument, itemEditRowError, itemEditRows, itemEditValues, readItemEditDocument } = await import('../shared/itemEdit.js');
const { MAX_ITEM_QUANTITY, isItemQuantity } = await import('../shared/itemQuantity.js');
const { createDemoServices } = await import('../client/src/demo/services.js');
const { photoFiles } = await import('../client/src/demo/fixture.js');
const { seedDemoInventory } = await import('../client/src/demo/seed.js');

const build = (db = new Database(':memory:')) => {
  db.pragma('foreign_keys = ON');
  applySchema(db);
  const categoryRepository = new CategoryRepository(db);
  const customFieldRepository = new CustomFieldRepository(db);
  const itemRepository = new ItemRepository(db);
  const checklistRepository = new ChecklistRepository(db);
  const checklistRunRepository = new ChecklistRunRepository(db);
  const itemHistoryRepository = new ItemHistoryRepository(db);
  const itemHistoryService = new ItemHistoryService({ itemHistoryRepository });
  const itemService = new ItemService({
    itemRepository, customFieldRepository, itemPhotoRepository: new ItemPhotoRepository(db), categoryRepository, itemHistoryService
  });
  const lifecycle = new ItemLifecycleService({ itemRepository, itemService, itemHistoryService });
  const categories = new CategoryService(categoryRepository);
  const category = categories.list().find(entry => entry.name === 'Gear') ?? categories.create({ name: 'Gear' });
  return {
    db, categories, category, itemHistoryRepository, itemService,
    checklists: new ChecklistService({ checklistRepository, checklistRunRepository, itemRepository }),
    runs: new ChecklistRunService({ checklistRepository, checklistRunRepository, itemRepository }),
    dashboard: new DashboardService({ dashboardRepository: new DashboardRepository(db), categoryRepository }),
    reports: new ReportService({ itemRepository, customFieldRepository, categoryRepository, itemService }),
    templates: new ItemTemplateService({ itemTemplateRepository: new ItemTemplateRepository(db), categoryRepository, customFieldRepository }),
    add: (name, attributes = {}) => itemService.create({ name, category_id: category.id, ...attributes }),
    // Saves the item as the form does, with only the given values changed.
    edit: (item, changes) => itemService.update(item.id, { ...itemService.get(item.id), field_values: {}, ...changes }),
    retire: item => lifecycle.change(item.id, { status: 'retired', reason: 'sold' }),
    restore: (item, body = {}) => lifecycle.change(item.id, { status: 'active', ...body }),
    events: (item, query = {}) => itemService.activity(item.id, query).events,
    quantity: item => db.prepare('SELECT quantity FROM items WHERE id = ?').get(item.id).quantity
  };
};

const failure = (work, status, code, params) => assert.throws(work, error => {
  assert.equal(error.code, code, error.message);
  assert.equal(error.status, status);
  if (params) assert.deepEqual(error.params, params);
  return true;
});

// A version 15 database: the current schema without anything version 16 added.
const version15Database = db => {
  const { add, checklists, edit, runs } = build(db);
  const lamp = add('Old lamp', { location: 'Attic' });
  edit(lamp, { location: 'Garage' });
  const checklist = checklists.create({ name: 'Old kit', mode: 'verification', items: [{ item_id: lamp.id }] });
  runs.start(checklist.id);
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'item_events'").get();
  const older = sql.replace(/,\s*'quantity_changed'/, '');
  assert.notEqual(older, sql);
  db.exec(`
    ALTER TABLE items DROP COLUMN quantity;
    ALTER TABLE item_templates DROP COLUMN quantity;
    ALTER TABLE checklist_run_items DROP COLUMN quantity_snapshot;
    CREATE TEMP TABLE kept_events AS SELECT * FROM item_events;
    DROP TABLE item_events;
    ${older};
    INSERT INTO item_events SELECT * FROM kept_events;
    DROP TABLE kept_events;
  `);
  db.pragma('user_version = 15');
  return db;
};

test('version 16 gives every existing item quantity 1, is repeatable, and makes up no history', async () => {
  assert.equal(SCHEMA_VERSION, 16);
  assert.ok(CURRENT_SCHEMA.items.includes('quantity') && CURRENT_SCHEMA.item_templates.includes('quantity'));
  const db = version15Database(new Database(':memory:'));
  const eventsBefore = db.prepare('SELECT * FROM item_events').all();
  assert.deepEqual(eventsBefore.map(event => [event.event_type, event.from_value, event.to_value]), [['location_changed', 'Attic', 'Garage']]);
  applySchema(db);
  applySchema(db);
  assert.equal(Number(db.pragma('user_version', { simple: true })), 16);
  assert.deepEqual(db.prepare('SELECT name, quantity FROM items').all(), [{ name: 'Old lamp', quantity: 1 }]);
  assert.deepEqual(db.prepare('SELECT * FROM item_events').all(), eventsBefore, 'the rebuild keeps every event with its id and values, and adds none');
  // What an older run expected was never recorded, so it stays unknown.
  assert.equal(db.prepare('SELECT quantity_snapshot FROM checklist_run_items').get().quantity_snapshot, null);

  // The migrated database records the new event, and refuses an invalid value on its own.
  const { edit, events } = build(db);
  edit({ id: 1 }, { quantity: 3 });
  assert.equal(events({ id: 1 })[0].type, 'quantity_changed');
  for (const value of [0, -1, 1.5, "'many'", 'NULL', MAX_ITEM_QUANTITY + 1]) {
    assert.throws(() => db.exec(`UPDATE items SET quantity = ${value}`), /constraint/i, String(value));
  }

  const dir = await mkdtemp(path.join(os.tmpdir(), 'inventory-quantity-restore-'));
  const file = path.join(dir, 'backup.sqlite');
  version15Database(new Database(file)).close();
  const summary = validateStagedDatabase(file);
  assert.deepEqual([summary.migratedFrom, summary.schemaVersion], [15, 16]);
  const restored = new Database(file, { readonly: true });
  assert.equal(restored.prepare('SELECT quantity FROM items').get().quantity, 1);
  assert.equal(restored.prepare('SELECT COUNT(*) AS count FROM item_events').get().count, 1);
  restored.close();
  await rm(dir, { recursive: true, force: true });
});

test('a quantity is a whole number from 1 to the bound; omitted means 1 on create and unchanged on update', () => {
  const { add, category, edit, itemService, quantity } = build();
  assert.equal(add('One').quantity, 1);
  assert.equal(add('Most', { quantity: MAX_ITEM_QUANTITY }).quantity, MAX_ITEM_QUANTITY);
  const cables = add('Cables', { quantity: 12, purchase_price: { amount: '60', currency: 'EUR' } });
  for (const value of [0, -1, 1.5, '5', '', null, true, [], {}, NaN, Infinity, MAX_ITEM_QUANTITY + 1]) {
    assert.equal(isItemQuantity(value), false);
    failure(() => add('Bad', { quantity: value }), 400, 'INVALID_QUANTITY', { max: MAX_ITEM_QUANTITY });
    failure(() => edit(cables, { quantity: value }), 400, 'INVALID_QUANTITY');
  }
  itemService.update(cables.id, { name: 'USB-C cables', category_id: category.id, purchase_price: { amount: '60', currency: 'EUR' } });
  assert.equal(quantity(cables), 12, 'a client that predates the field never resets it');

  // The price is the total of the record: no quantity change recalculates it.
  const fewer = edit(cables, { quantity: 10 });
  assert.deepEqual([fewer.quantity, fewer.purchase_price.amount], [10, '60']);
});

test('a group cannot contain anything and a filled container cannot become a group, on every path', () => {
  const { add, edit, itemService, quantity, restore, retire } = build();
  const group = add('Boxes', { quantity: 4 });
  const box = add('Box');
  const inside = add('Inside', { parent_item_id: box.id });
  const loose = add('Loose');
  const refused = { name: 'Boxes', quantity: 4 };

  failure(() => add('New', { parent_item_id: group.id }), 409, 'ITEM_GROUP_CANNOT_CONTAIN', refused);
  failure(() => edit(loose, { parent_item_id: group.id }), 409, 'ITEM_GROUP_CANNOT_CONTAIN', refused);
  failure(() => itemService.bulkMove({ item_ids: [loose.id, inside.id], parent_item_id: group.id }), 409, 'ITEM_GROUP_CANNOT_CONTAIN', refused);
  assert.equal(itemService.get(inside.id).parent_item_id, box.id, 'nothing of a refused bulk move is saved');
  failure(() => edit(box, { quantity: 2, name: 'Renamed' }), 409, 'ITEM_CONTAINER_QUANTITY', { count: 1 });
  assert.equal(itemService.get(box.id).name, 'Box', 'nothing of a refused edit is saved');

  // A group itself can be stored in a container.
  assert.equal(edit(group, { parent_item_id: box.id }).parent_item_id, box.id);
  edit(group, { parent_item_id: null });
  // Once emptied, the container may become a group.
  edit(inside, { parent_item_id: null });
  edit(box, { quantity: 2 });
  assert.equal(quantity(box), 2);

  // Restoring into something that became a group is refused as well, and the item stays retired.
  const crate = add('Crate');
  const tool = add('Tool', { parent_item_id: crate.id, quantity: 3 });
  retire(tool);
  assert.equal(quantity(tool), 3, 'a retired record keeps its quantity');
  edit(crate, { quantity: 5 });
  failure(() => restore(tool, { parent_item_id: crate.id }), 409, 'ITEM_GROUP_CANNOT_CONTAIN');
  assert.equal(itemService.get(tool.id).lifecycle_status, 'retired');
  restore(tool, { parent_item_id: null });
  assert.equal(quantity(tool), 3);
});

test('the list sorts by quantity as a number, stably across pages', () => {
  const { add, db, itemService } = build();
  [9, 10, 100, 2, 2, 1].forEach((quantity, index) => add(`Item ${index}`, { quantity }));
  const pages = direction => [1, 2, 3].flatMap(page => itemService.list({ sort: 'quantity', direction, page, pageSize: 2 }).items);
  assert.deepEqual(pages('asc').map(item => item.quantity), [1, 2, 2, 9, 10, 100]);
  assert.deepEqual(pages('desc').map(item => item.quantity), [100, 10, 9, 2, 2, 1]);
  assert.equal(new Set(pages('asc').map(item => item.id)).size, 6);
  const column = buildItemColumns([]).find(entry => entry.key === 'quantity');
  assert.deepEqual([column.sortable, column.visibleByDefault], [true, false]);
  db.close();
});

test('a saved change is one event with old, new, and signed delta; nothing else records one', () => {
  const { add, db, edit, events, itemHistoryRepository, quantity } = build();
  const cables = add('Cables', { quantity: 12 });
  assert.deepEqual(events(cables), []);
  edit(cables, { description: 'USB-C', quantity: 12 });
  assert.deepEqual(events(cables), [], 'saving the same quantity records nothing');
  edit(cables, { quantity: 10 });
  edit(cables, { quantity: 15, condition_grade: 'good' });
  const changes = events(cables, { type: 'quantity' });
  assert.deepEqual(changes.map(({ type, from, to, delta }) => [type, from, to, delta]),
    [['quantity_changed', '10', '15', 5], ['quantity_changed', '12', '10', -2]]);
  assert.equal(events(cables).length, 3);
  assert.ok(events(cables, { type: 'condition_usage' }).every(event => !('delta' in event)));

  // The event and the change are one transaction.
  db.exec("CREATE TRIGGER refuse_events BEFORE INSERT ON item_events BEGIN SELECT RAISE(ABORT, 'refused'); END");
  assert.throws(() => edit(cables, { quantity: 1 }), /refused/);
  assert.equal(quantity(cables), 15);
  assert.ok(itemHistoryRepository);
});

test('the Dashboard adds up the units of active records in scope next to the record count', () => {
  const { add, categories, dashboard, retire } = build();
  assert.deepEqual([dashboard.overview({}).totalItems, dashboard.overview({}).physicalUnits], [0, 0]);
  const other = categories.create({ name: 'Other gear' });
  add('Cables', { quantity: 12 });
  add('Lamp');
  add('Chairs', { quantity: 4, category_id: other.id });
  retire(add('Sold', { quantity: 50 }));
  const figures = query => { const { totalItems, physicalUnits } = dashboard.overview(query); return [totalItems, physicalUnits]; };
  assert.deepEqual(figures({}), [3, 17]);
  assert.deepEqual(figures({ categoryId: String(other.id) }), [1, 4]);
});

test('a template may set a quantity; without one its items start at 1', () => {
  const { category, itemService, templates } = build();
  const template = body => ({ name: 'Cable', category_id: category.id, ...body });
  const plain = templates.create(template());
  const pack = templates.create(template({ name: 'Pack', quantity: 6 }));
  assert.deepEqual([plain.quantity, pack.quantity], [null, 6]);
  for (const [saved, expected] of [[plain, 1], [pack, 6]]) {
    const { baseFields, categoryId } = templates.itemDraft(saved.id);
    assert.equal(itemService.create({ ...baseFields, name: 'Made', category_id: categoryId }).quantity, expected);
  }
  assert.equal(templates.update(pack.id, template({ name: 'Renamed' })).quantity, 6, 'omitted keeps the saved value');
  assert.equal(templates.update(pack.id, template({ quantity: null })).quantity, null);
  for (const quantity of [0, 1.5, '6', MAX_ITEM_QUANTITY + 1]) failure(() => templates.create(template({ quantity })), 400, 'INVALID_QUANTITY');
});

test('Batch Add JSON and the schema export carry the quantity', () => {
  const { category, itemService } = build();
  const context = { categoryName: category.name, fields: [] };
  const document = item => ({ version: 1, category: category.name, items: [{ name: 'Cables', ...item }] });
  const read = item => readItemImportDocument(document(item), context)[0];

  assert.equal(read({}).quantity, 1);
  assert.equal(itemImportTemplate(category, []).items[0].quantity, 1);
  const draft = read({ quantity: 12 });
  assert.deepEqual(reviewItemDraft(draft, []), {});
  assert.equal(itemService.create(itemImportRequestBody(draft, category.id, [])).quantity, 12);
  for (const quantity of ['12', null, true]) {
    failure(() => read({ quantity }), 400, 'IMPORT_ITEM_NUMBER_EXPECTED', { index: 1, property: 'quantity' });
  }
  for (const quantity of [0, -2, 1.5, MAX_ITEM_QUANTITY + 1]) {
    assert.equal(reviewItemDraft(read({ quantity }), []).quantity.code, 'INVALID_QUANTITY');
  }

  const { importRules, categories: [entry] } = inventorySchemaExport([{ name: category.name, fields: [] }]);
  const { type, minimum, maximum } = importRules.baseAttributes.quantity;
  assert.deepEqual([type, minimum, maximum, entry.template.items[0].quantity], ['integer', 1, MAX_ITEM_QUANTITY, 1]);
});

test('Edit as JSON changes the quantity only after review and never clears it', () => {
  const { add, itemService } = build();
  const saved = itemService.get(add('Cables', { quantity: 12 }).id);
  const identity = { uuid: saved.uuid, revision: saved.edit_revision, schema: saved.edit_schema, categoryName: saved.category_name };
  const form = { ...saved, purchase_price: { amount: '', currency: 'UAH' }, field_values: {} };
  const current = itemEditValues(form, []);
  const document = itemEditDocument(identity, current, []);
  assert.equal(document.item.quantity, 12);
  const rows = quantity => itemEditRows(readItemEditDocument({ ...document, item: { quantity } }, { expected: identity, current, fields: [] }), current, []);

  const [row] = rows(10);
  assert.deepEqual([row.key, row.proposed, row.selected], ['quantity', '10', false], 'the user has to select it');
  assert.equal(itemEditRowError(row, row.proposed), null);
  applyItemEdit(form, [{ ...row, value: row.proposed }]);
  assert.equal(form.quantity, 10);
  for (const quantity of [0, -1, 1.5, MAX_ITEM_QUANTITY + 1]) assert.equal(itemEditRowError(rows(quantity)[0], rows(quantity)[0].proposed).code, 'INVALID_QUANTITY');
  for (const quantity of ['10', null, true]) failure(() => rows(quantity), 400, 'ITEM_EDIT_NUMBER_EXPECTED', { property: 'quantity' });
});

test('a checklist counts records, shows the current quantity, and a run keeps the one it started with', () => {
  const { add, checklists, edit, runs } = build();
  const cables = add('Cables', { quantity: 12 });
  const checklist = checklists.create({ name: 'Kit', mode: 'verification', items: [{ item_id: cables.id }] });
  assert.equal(checklists.get(checklist.id).items[0].quantity, 12);
  const run = runs.start(checklist.id);
  assert.deepEqual(run.items.map(item => item.quantity), [12]);
  edit(cables, { quantity: 10 });
  assert.equal(runs.get(run.id).items[0].quantity, 12);
  assert.equal(checklists.get(checklist.id).items[0].quantity, 10);
});

test('the Report Generator offers Quantity as an optional field, and the demo shows a group', async () => {
  const { add, reports } = build();
  add('Cables', { quantity: 1200 });
  const report = reports.generate({ fields: ['core:name', 'core:quantity'], format: 'txt' });
  assert.match(report.content, /Quantity/);
  assert.match(report.content, /1,?200/);

  const demo = createDemoServices(await initSqlJs());
  const photosDir = new URL('../client/src/demo/photos/', import.meta.url);
  seedDemoInventory(demo, new Map(await Promise.all(photoFiles.map(async name => [name, new Uint8Array(await readFile(new URL(name, photosDir)))]))), 'en');
  const { totalItems, physicalUnits } = demo.dashboardService.overview({});
  assert.equal(physicalUnits, totalItems + 4, 'one record of five film rolls');
});

test('HTTP: the quantity round-trips with stable errors, and a viewer cannot change it', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-quantity-http-'));
  const account = { username: 'quantity-viewer', password: 'quantity-viewer-password' };
  await provisionUser(dataDir, { ...account, role: 'viewer' });
  const server = await startServer(dataDir);
  try {
    const call = async (client, url, method = 'GET', body = undefined) => {
      const response = await client(`${server.base}${url}`, body === undefined ? { method }
        : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const { body: category } = await call(server.fetch, '/api/categories', 'POST', { name: 'Gear' });
    const created = await call(server.fetch, '/api/items', 'POST', { name: 'Cables', category_id: category.id, quantity: 12 });
    assert.deepEqual([created.status, created.body.quantity], [201, 12]);
    const url = `/api/items/${created.body.id}`;
    const change = quantity => ({ name: 'Cables', category_id: category.id, quantity });
    assert.deepEqual(await call(server.fetch, url, 'PUT', change('10')),
      { status: 400, body: { error: { code: 'INVALID_QUANTITY', params: { max: MAX_ITEM_QUANTITY } } } });
    assert.equal((await call(server.fetch, url, 'PUT', change(10))).body.quantity, 10);
    const child = await call(server.fetch, '/api/items', 'POST', { name: 'In', category_id: category.id, parent_item_id: created.body.id });
    assert.deepEqual([child.status, child.body.error.code], [409, 'ITEM_GROUP_CANNOT_CONTAIN']);
    assert.equal((await call(server.fetch, '/api/items?sort=quantity&direction=desc')).body.items[0].quantity, 10);

    const viewer = await signIn(server.base, account);
    assert.equal((await call(viewer, url)).body.quantity, 10);
    assert.equal((await call(viewer, url, 'PUT', change(1))).status, 403);
    assert.equal((await call(viewer, '/api/dashboard')).body.physicalUnits, 10);
  } finally {
    await stopServer(server.child);
    await rm(dataDir, { recursive: true, force: true });
  }
});
