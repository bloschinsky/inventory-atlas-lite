import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { startServer, stopServer } from './serverProcess.js';

// Edit as JSON (#116): the shared document, its strict reader and review, and the conditional save.
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), 'item-edit-test-'));

const {
  ITEM_EDIT_FORMAT, ITEM_EDIT_VERSION, MAX_ITEM_EDIT_JSON_LENGTH, applyItemEdit, itemEditAiPrompt, itemEditChange, itemEditDocument,
  itemEditFileName, itemEditRowError, itemEditRows, itemEditValues, parseItemEditDocument, readItemEditDocument, serializeItemEdit
} = await import('../shared/itemEdit.js');
const { applySchema } = await import('../server/src/db.js');
const { CategoryRepository } = await import('../server/src/repositories/categoryRepository.js');
const { CustomFieldRepository } = await import('../server/src/repositories/customFieldRepository.js');
const { ItemHistoryRepository } = await import('../server/src/repositories/itemHistoryRepository.js');
const { ItemPhotoRepository } = await import('../server/src/repositories/itemPhotoRepository.js');
const { ItemRepository } = await import('../server/src/repositories/itemRepository.js');
const { CategoryService } = await import('../server/src/services/categoryService.js');
const { CustomFieldService } = await import('../server/src/services/customFieldService.js');
const { ItemHistoryService } = await import('../server/src/services/itemHistoryService.js');
const { ItemService } = await import('../server/src/services/itemService.js');

const FIELDS = [
  { name: 'Author', type: 'text' }, { name: 'Pages', type: 'number' }, { name: 'Published', type: 'date' },
  { name: 'Signed', type: 'boolean' }, { name: 'Cover', type: 'color' }
];

const build = () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applySchema(db);
  const categoryRepository = new CategoryRepository(db);
  const customFieldRepository = new CustomFieldRepository(db);
  const categories = new CategoryService(categoryRepository);
  const customFields = new CustomFieldService(customFieldRepository, categories);
  const itemHistoryService = new ItemHistoryService({ itemHistoryRepository: new ItemHistoryRepository(db) });
  const items = new ItemService({
    itemRepository: new ItemRepository(db), customFieldRepository, itemPhotoRepository: new ItemPhotoRepository(db), categoryRepository, itemHistoryService
  });
  const books = categories.create({ name: 'Books & Publications' });
  const fields = FIELDS.map(field => customFields.create(books.id, field));
  const count = table => db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
  return { db, categories, customFields, items, books, fields, count };
};

const [author, pages, published, signed, cover] = [0, 1, 2, 3, 4];

const create = ({ items, books, fields }, changes = {}) => items.create({
  name: 'Кобзар', category_id: books.id, is_new: false, condition_grade: 'good', condition_notes: '', location: 'Shelf A',
  location_detail: '', description: 'Перше видання 🙂', transferred_to: '', purchase_date: '2026-12-10',
  purchase_price: { amount: '12.50', currency: 'EUR' }, serial_number: '', source_url: '',
  field_values: {
    [fields[author].id]: 'Шевченко', [fields[pages].id]: '0', [fields[published].id]: '1840-04-30', [fields[signed].id]: '0',
    [fields[cover].id]: '{"key":"brown","hex":"#795548"}'
  },
  ...changes
});

// The item form as the browser fills it from the item details (useItemDraftForm and draftFromItem).
const formOf = item => ({
  name: item.name, category_id: item.category_id, description: item.description || '', is_new: item.is_new,
  condition_grade: item.condition_grade || null, condition_notes: item.condition_notes || '', location: item.location || '',
  location_detail: item.location_detail || '', purchase_date: item.purchase_date || '',
  purchase_price: item.purchase_price ? { ...item.purchase_price } : { amount: '', currency: 'UAH' }, serial_number: item.serial_number || '',
  transferred_to: item.transferred_to || '', source_url: item.source_url || '', parent_item_id: item.parent_item_id,
  field_values: Object.fromEntries(item.fields.map(field => [field.id, field.value ?? (field.type === 'boolean' ? '0' : '')]))
});
const identityOf = item => ({ uuid: item.uuid, revision: item.edit_revision, schema: item.edit_schema, categoryName: item.category_name });

// Opens the editor over an item: its form, the exported document, and a reader of revised documents.
const open = (service, id) => {
  const item = service.get(id);
  const form = formOf(item);
  const fields = item.fields.map(({ id: fieldId, name, type }) => ({ id: fieldId, name, type }));
  const current = itemEditValues(form, fields);
  const document = itemEditDocument(identityOf(item), current, fields);
  const read = revised => readItemEditDocument(revised, { expected: identityOf(service.get(id)), current, fields });
  return { item, form, fields, current, document, read, rows: revised => itemEditRows(read(revised), current, fields) };
};

const refused = (work, code) => assert.throws(work, error => {
  assert.equal(error.code, code, `expected ${code}, received ${error.code} ${JSON.stringify(error.params)}`);
  return true;
});
const revise = (document, changes) => ({ ...structuredClone(document), item: { ...structuredClone(document.item), ...changes } });

test('the export carries the identity and every value with its type, and a round trip changes nothing', () => {
  const setup = build();
  const created = create(setup);
  const { item, document, rows } = open(setup.items, created.id);

  assert.equal(document.format, ITEM_EDIT_FORMAT);
  assert.equal(document.version, ITEM_EDIT_VERSION);
  assert.equal(document.itemUuid, item.uuid);
  assert.match(document.revision, /^[0-9a-f]{64}$/);
  assert.match(document.schema, /^[0-9a-f]{64}$/);
  assert.equal(document.category, 'Books & Publications');
  assert.deepEqual(document.item, {
    name: 'Кобзар', new: false, conditionGrade: 'good', conditionNotes: '', location: 'Shelf A', locationDetail: '',
    description: 'Перше видання 🙂', transferredTo: '', purchaseDate: '2026-12-10',
    // 12.50 is kept as written: as a number it would read back as 12.5.
    purchasePrice: { amount: '12.50', currency: 'EUR' }, serialNumber: '', sourceUrl: '',
    customFields: { Author: 'Шевченко', Pages: 0, Published: '1840-04-30', Signed: false, Cover: { key: 'brown', hex: '#795548' } }
  });
  // Nothing internal or binary is exported.
  for (const hidden of ['id', 'photos', 'parent', 'children', 'lifecycle_status', 'created_at', 'updated_at']) {
    assert.ok(!(hidden in document.item), hidden);
  }

  const json = serializeItemEdit(document);
  assert.ok(json.endsWith('\n'));
  assert.equal(itemEditFileName(item.uuid), `item-${item.uuid}-edit.json`);
  const all = rows(JSON.parse(json));
  assert.equal(all.length, 12 + FIELDS.length);
  assert.ok(all.every(row => itemEditChange(row, row.proposed) === 'unchanged' && !row.selected), 'a round trip proposes no change');
  // Unset values export as their empty value and read back unchanged too.
  const blank = create(setup, { name: 'Blank', condition_grade: null, purchase_date: '', purchase_price: null, field_values: {} });
  const second = open(setup.items, blank.id);
  assert.deepEqual(second.document.item.customFields, { Author: '', Pages: null, Published: null, Signed: false, Cover: null });
  assert.equal(second.document.item.purchaseDate, null);
  assert.deepEqual(second.document.item.purchasePrice, { amount: null, currency: 'UAH' });
  assert.ok(second.rows(JSON.parse(serializeItemEdit(second.document))).every(row => itemEditChange(row, row.proposed) === 'unchanged'));
});

test('omitted values stay, explicit empty values clear, and false and zero are values, not empty', () => {
  const setup = build();
  const { document, read, rows } = open(setup.items, create(setup).id);
  const partial = { ...structuredClone(document), item: { name: 'Кобзар (1840)', purchasePrice: { amount: 99 }, customFields: { author: '' } } };

  // Only the named properties become proposals; a custom name matches regardless of case.
  const proposals = read(partial);
  assert.deepEqual(Object.keys(proposals), ['name', 'purchasePrice', `field:${setup.fields[author].id}`]);
  // An omitted price member keeps its current part.
  assert.deepEqual(proposals.purchasePrice, { amount: '99', currency: 'EUR' });

  const byKey = Object.fromEntries(rows(partial).map(row => [row.key, row]));
  assert.equal(itemEditChange(byKey.name, byKey.name.proposed), 'modified');
  assert.equal(byKey.name.selected, true);
  assert.equal(itemEditChange(byKey.purchasePrice, byKey.purchasePrice.proposed), 'modified');
  assert.equal(byKey.purchasePrice.selected, false, 'a price change is never selected by default');
  const authorRow = byKey[`field:${setup.fields[author].id}`];
  assert.equal(itemEditChange(authorRow, authorRow.proposed), 'cleared');
  assert.equal(authorRow.selected, false, 'clearing is never selected by default');

  // null clears the whole price, and dates and the grade clear with null too.
  const cleared = Object.fromEntries(rows(revise(document, { purchasePrice: null, purchaseDate: null, conditionGrade: null }))
    .map(row => [row.key, itemEditChange(row, row.proposed)]).filter(([, change]) => change !== 'unchanged'));
  assert.deepEqual(cleared, { conditionGrade: 'cleared', purchaseDate: 'cleared', purchasePrice: 'cleared' });

  // 0 → 5 and false → true are changes of a value, never of an empty one.
  const numbers = rows(revise(document, { new: true, customFields: { Pages: 5, Signed: true } }));
  assert.deepEqual(numbers.map(row => [row.key, itemEditChange(row, row.proposed)]).filter(([, change]) => change !== 'unchanged'),
    [['new', 'modified'], [`field:${setup.fields[pages].id}`, 'modified'], [`field:${setup.fields[signed].id}`, 'modified']]);
  // A different spelling of the same number or address is not a change.
  const same = rows(revise(document, { purchasePrice: { amount: 12.5, currency: 'eur' }, customFields: { Pages: '0.0' } }));
  assert.ok(same.every(row => itemEditChange(row, row.proposed) === 'unchanged'));
});

test('the review selects only ordinary valid changes and reports invalid values with their canonical errors', () => {
  const setup = build();
  const { document, rows } = open(setup.items, create(setup).id);
  const all = rows(revise(document, {
    description: 'Друге видання', location: 'Shelf B', serialNumber: 'SN-1', transferredTo: 'Olena', conditionGrade: 'mint',
    purchaseDate: '2026-02-30', name: '  ', sourceUrl: 'ftp://example.com',
    customFields: { Published: 'yesterday', Cover: { key: 'brown', hex: '#000000' }, Signed: null }
  }));
  const byKey = Object.fromEntries(all.map(row => [row.key, row]));
  const selected = all.filter(row => row.selected).map(row => row.key);
  assert.deepEqual(selected, ['description']);
  for (const sensitive of ['location', 'serialNumber', 'transferredTo']) assert.equal(byKey[sensitive].sensitive, true);
  const errors = Object.fromEntries(all.map(row => [row.key, itemEditRowError(row, row.proposed)?.code ?? null]).filter(([, code]) => code));
  assert.deepEqual(errors, {
    name: 'ITEM_NAME_REQUIRED', conditionGrade: 'INVALID_CONDITION_GRADE', purchaseDate: 'INVALID_PURCHASE_DATE', sourceUrl: 'INVALID_SOURCE_URL',
    [`field:${setup.fields[published].id}`]: 'INVALID_CUSTOM_FIELD_DATE',
    [`field:${setup.fields[signed].id}`]: 'ITEM_EDIT_BOOLEAN_NOT_CLEARABLE',
    [`field:${setup.fields[cover].id}`]: 'INVALID_CUSTOM_FIELD_COLOR'
  });
  // A proposal corrected in the review becomes valid; one edited back to the current value is no change.
  const date = byKey.purchaseDate;
  date.proposed = '2026-02-28';
  assert.equal(itemEditRowError(date, date.proposed), null);
  assert.equal(itemEditChange(date, date.proposed), 'modified');
  date.proposed = '2026-12-10';
  assert.equal(itemEditChange(date, date.proposed), 'unchanged');
});

test('applying writes only the chosen values into the form', () => {
  const setup = build();
  const { form, document, rows } = open(setup.items, create(setup).id);
  const before = structuredClone(form);
  const all = rows(revise(document, { description: 'New text', purchasePrice: { amount: '20', currency: 'USD' }, customFields: { Pages: 320 } }));
  applyItemEdit(form, all.filter(row => row.key !== 'description').map(row => ({ key: row.key, value: row.proposed })));
  assert.deepEqual(form, {
    ...before, purchase_price: { amount: '20', currency: 'USD' }, field_values: { ...before.field_values, [setup.fields[pages].id]: '320' }
  });
});

test('structure, identity, revision, schema, and category problems refuse the whole document', () => {
  const setup = build();
  const first = create(setup);
  const other = create(setup, { name: 'Other' });
  const { document, read, current, fields } = open(setup.items, first.id);
  const context = { expected: identityOf(setup.items.get(first.id)), current, fields };
  const parse = text => parseItemEditDocument(text, context);

  refused(() => parse('{"format":'), 'INVALID_JSON');
  refused(() => parse(' '.repeat(MAX_ITEM_EDIT_JSON_LENGTH + 1)), 'ITEM_EDIT_TOO_LARGE');
  refused(() => read([]), 'ITEM_EDIT_NOT_OBJECT');
  refused(() => read({ ...document, extra: 1 }), 'ITEM_EDIT_UNSUPPORTED_PROPERTY');
  refused(() => read({ ...document, format: 'inventory-atlas-schema' }), 'ITEM_EDIT_FORMAT_INVALID');
  refused(() => read({ ...document, version: undefined }), 'DOCUMENT_VERSION_MISSING');
  refused(() => read({ ...document, version: 2 }), 'UNSUPPORTED_DOCUMENT_VERSION');
  for (const property of ['itemUuid', 'revision', 'schema', 'category']) {
    refused(() => read({ ...document, [property]: undefined }), 'ITEM_EDIT_METADATA_INVALID');
    refused(() => read({ ...document, [property]: 42 }), 'ITEM_EDIT_METADATA_INVALID');
  }
  // The document only confirms the item that is open; it can never name another one.
  refused(() => read({ ...document, itemUuid: setup.items.get(other.id).uuid }), 'ITEM_EDIT_WRONG_ITEM');
  refused(() => read({ ...document, category: 'Cameras' }), 'ITEM_EDIT_CATEGORY_MISMATCH');
  refused(() => read({ ...document, schema: 'a'.repeat(64) }), 'ITEM_EDIT_SCHEMA_CHANGED');
  refused(() => read({ ...document, revision: 'b'.repeat(64) }), 'ITEM_EDIT_STALE');
  refused(() => read({ ...document, item: null }), 'ITEM_EDIT_ITEM_NOT_OBJECT');

  // Protected and unknown properties, wrong types, and bad custom field keys.
  for (const property of ['photos', 'parentItemId', 'category', 'lifecycleStatus', 'id', 'uuid', 'createdAt', 'condition']) {
    refused(() => read(revise(document, { [property]: 'x' })), 'ITEM_EDIT_ITEM_UNSUPPORTED_PROPERTY');
  }
  refused(() => parse(serializeItemEdit(document).replace('"name":', '"__proto__": {"polluted": true}, "name":')), 'ITEM_EDIT_ITEM_UNSUPPORTED_PROPERTY');
  assert.equal({}.polluted, undefined);
  refused(() => read(revise(document, { new: null })), 'ITEM_EDIT_BOOLEAN_EXPECTED');
  refused(() => read(revise(document, { new: 'yes' })), 'ITEM_EDIT_BOOLEAN_EXPECTED');
  refused(() => read(revise(document, { description: 5 })), 'ITEM_EDIT_TEXT_EXPECTED');
  refused(() => read(revise(document, { conditionGrade: 3 })), 'ITEM_EDIT_TEXT_EXPECTED');
  refused(() => read(revise(document, { purchasePrice: 12 })), 'ITEM_EDIT_PRICE_NOT_OBJECT');
  refused(() => read(revise(document, { purchasePrice: { amount: 1, tax: 0 } })), 'ITEM_EDIT_PRICE_UNSUPPORTED_PROPERTY');
  refused(() => read(revise(document, { purchasePrice: { amount: true } })), 'ITEM_EDIT_PRICE_AMOUNT_TYPE');
  refused(() => read(revise(document, { purchasePrice: { currency: 840 } })), 'ITEM_EDIT_PRICE_CURRENCY_TYPE');
  refused(() => read(revise(document, { customFields: [] })), 'ITEM_EDIT_CUSTOM_FIELDS_NOT_OBJECT');
  refused(() => read(revise(document, { customFields: { Publisher: 'x' } })), 'ITEM_EDIT_UNKNOWN_CUSTOM_FIELD');
  refused(() => read(revise(document, { customFields: { Author: 'a', author: 'b' } })), 'ITEM_EDIT_DUPLICATE_CUSTOM_FIELD');
  refused(() => read(revise(document, { customFields: { Pages: [1] } })), 'ITEM_EDIT_CUSTOM_FIELD_VALUE_TYPE');
  refused(() => read(revise(document, { customFields: { Author: { key: 'red' } } })), 'ITEM_EDIT_CUSTOM_FIELD_VALUE_TYPE');
  // Two fields whose names differ only in case can only be named exactly.
  const ambiguous = [...fields, { id: 999, name: 'AUTHOR', type: 'text' }];
  assert.deepEqual(Object.keys(readItemEditDocument({ ...document, item: { customFields: { AUTHOR: 'x' } } }, { ...context, fields: ambiguous })), ['field:999']);
  refused(() => readItemEditDocument({ ...document, item: { customFields: { author: 'x' } } }, { ...context, fields: ambiguous }), 'ITEM_EDIT_AMBIGUOUS_CUSTOM_FIELD');
});

test('the revision follows every stored value, the container, the lifecycle, and the field schema', () => {
  const setup = build();
  const item = create(setup);
  const revision = () => setup.items.get(item.id).edit_revision;
  const schema = () => setup.items.get(item.id).edit_schema;
  const first = revision();
  assert.equal(revision(), first, 'reading twice gives the same revision');
  create(setup, { name: 'Unrelated' });
  assert.equal(revision(), first, 'another item does not change it');

  const form = formOf(setup.items.get(item.id));
  setup.items.update(item.id, { ...form, field_values: form.field_values });
  assert.equal(revision(), first, 'saving unchanged values keeps it');
  setup.items.update(item.id, { ...form, field_values: { [setup.fields[pages].id]: '1' } });
  const afterValue = revision();
  assert.notEqual(afterValue, first);

  const firstSchema = schema();
  setup.customFields.rename(setup.fields[author].id, { name: 'Writer' });
  assert.notEqual(schema(), firstSchema, 'a renamed field changes the schema');
  assert.notEqual(revision(), afterValue, 'and with it the revision');
  const renamed = schema();
  setup.customFields.create(setup.books.id, { name: 'Edition', type: 'text' });
  assert.notEqual(schema(), renamed, 'a new field changes the schema');
  const added = schema();
  setup.categories.rename(setup.books.id, { name: 'Books' });
  assert.notEqual(schema(), added, 'a renamed category changes the schema');
});

test('a conditional save writes through the ordinary update and refuses a changed item as a whole', () => {
  const setup = build();
  const item = create(setup, { location: 'Shelf A' });
  const opened = open(setup.items, item.id);
  const proposals = opened.read(revise(opened.document, { location: 'Shelf B', description: 'Updated' }));
  applyItemEdit(opened.form, itemEditRows(proposals, opened.current, opened.fields).map(row => ({ key: row.key, value: row.proposed })));
  const body = { ...opened.form, expected_revision: opened.item.edit_revision };

  // Another save lands first: the reviewed save is refused and nothing of it is written.
  const other = formOf(setup.items.get(item.id));
  setup.items.update(item.id, { ...other, serial_number: 'SN-9' });
  const events = setup.count('item_events');
  const before = setup.db.prepare('SELECT * FROM items WHERE id = ?').get(item.id);
  refused(() => setup.items.update(item.id, body), 'ITEM_EDIT_CONFLICT');
  assert.deepEqual(setup.db.prepare('SELECT * FROM items WHERE id = ?').get(item.id), before);
  assert.equal(setup.count('item_events'), events);
  refused(() => setup.items.update(item.id, { ...body, expected_revision: 5 }), 'ITEM_EDIT_METADATA_INVALID');

  // Against the current revision it saves exactly like the form, with the same location history.
  const fresh = setup.items.get(item.id);
  const saved = setup.items.update(item.id, { ...body, serial_number: 'SN-9', expected_revision: fresh.edit_revision });
  assert.equal(saved.location, 'Shelf B');
  assert.equal(saved.description, 'Updated');
  assert.equal(saved.serial_number, 'SN-9');
  const history = setup.items.activity(item.id, { limit: 50 }).events.map(event => [event.type, event.from ?? null, event.to ?? null]);
  assert.deepEqual(history[0], ['location_changed', 'Shelf A', 'Shelf B']);
  // A save without a revision is unchanged ordinary editing.
  assert.equal(setup.items.update(item.id, { ...formOf(setup.items.get(item.id)), name: 'Plain' }).name, 'Plain');
});

test('the AI prompt carries the rules, this category\'s fields only, and the document', () => {
  const setup = build();
  setup.customFields.create(setup.categories.create({ name: 'Cameras' }).id, { name: 'Mount', type: 'text' });
  const { document, fields } = open(setup.items, create(setup).id);
  const json = serializeItemEdit(document);
  const prompt = itemEditAiPrompt(json, fields);
  assert.ok(prompt.endsWith(json.trimEnd()));
  assert.match(prompt, /Copy "format", "version", "itemUuid", "revision", "schema", and "category" exactly/);
  assert.match(prompt, /Never invent facts/);
  assert.match(prompt, /omitted value stays as it is/);
  assert.match(prompt, /- "Cover": object/);
  assert.ok(!prompt.includes('Mount'));
});

test('over HTTP the item carries its revision, and a stale conditional save answers 409 without writing', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'item-edit-http-'));
  const { child, base, fetch } = await startServer(dataDir);
  try {
    const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const request = async (url, options) => {
      const response = await fetch(`${base}${url}`, options);
      assert.ok(response.ok, `${url} answered ${response.status}`);
      return response.json();
    };
    const category = await request('/api/categories', json('POST', { name: 'Tools' }));
    const created = await request('/api/items', json('POST', { name: 'Drill', category_id: category.id, location: 'Garage' }));
    const item = await request(`/api/items/${created.id}`);
    assert.match(item.edit_revision, /^[0-9a-f]{64}$/);
    assert.match(item.edit_schema, /^[0-9a-f]{64}$/);
    const form = { ...formOf(item), field_values: {} };

    await request(`/api/items/${item.id}`, json('PUT', { ...form, description: 'Newer' }));
    const stale = await fetch(`${base}/api/items/${item.id}`, json('PUT', { ...form, name: 'Drill 2', expected_revision: item.edit_revision }));
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { error: { code: 'ITEM_EDIT_CONFLICT', params: {} } });
    const after = await request(`/api/items/${item.id}`);
    assert.equal(after.name, 'Drill');
    assert.equal(after.description, 'Newer');

    const saved = await request(`/api/items/${item.id}`, json('PUT', { ...form, description: 'Newer', name: 'Drill 2', expected_revision: after.edit_revision }));
    assert.equal(saved.name, 'Drill 2');
    // A deleted item cannot be written through an old revision.
    await fetch(`${base}/api/items/${item.id}`, { method: 'DELETE' });
    const gone = await fetch(`${base}/api/items/${item.id}`, json('PUT', { ...form, expected_revision: after.edit_revision }));
    assert.equal(gone.status, 404);
  } finally {
    await stopServer(child);
    await rm(dataDir, { recursive: true, force: true });
  }
});
