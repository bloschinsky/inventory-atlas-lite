import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { nextTick, ref, shallowRef } from 'vue';
import * as reference from './hierarchyReference.js';
import { ROOT, itemMeta, rowName, rowsWithPending, statusKey, visibleRows } from '../client/src/hierarchyTree.js';
import { BRANCH_QUERY_LIMIT, MAX_CACHED_NODES, PAGE_SIZE, addSearchPage, createHierarchyContext, emptySearch } from '../client/src/hierarchySource.js';
import { fitViewport, graphBounds, GRAPH_NODE_LIMIT, layoutGraph, NODE_HEIGHT, NODE_WIDTH } from '../client/src/hierarchyGraph.js';
import { EXPAND_REQUEST_BUDGET, TREE_EXPAND_BUDGET, TREE_ROW_LIMIT, useHierarchyExpansion } from '../client/src/useHierarchyExpansion.js';
import { MAX_LOCATION_LENGTH, categoryKey, compareNocase, itemKey, locationKey, normalizeLocation, pairKey, parseNodeKey, uncontainedKey } from '../shared/hierarchyKeys.js';
import { fillHierarchy } from '../scripts/hierarchy-benchmark.mjs';

// The browsing API and the page's client are exercised without HTTP against an in-memory database.
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), 'inventory-hierarchy-test-'));

const { applySchema } = await import('../server/src/db.js');
const { CategoryRepository } = await import('../server/src/repositories/categoryRepository.js');
const { CustomFieldRepository } = await import('../server/src/repositories/customFieldRepository.js');
const { DatabaseMetadataRepository } = await import('../server/src/repositories/databaseMetadataRepository.js');
const { HierarchyRepository } = await import('../server/src/repositories/hierarchyRepository.js');
const { ItemPhotoRepository } = await import('../server/src/repositories/itemPhotoRepository.js');
const { ItemHistoryRepository } = await import('../server/src/repositories/itemHistoryRepository.js');
const { ItemRepository } = await import('../server/src/repositories/itemRepository.js');
const { HierarchyService, MAX_BRANCHES, MAX_PAGE_SIZE } = await import('../server/src/services/hierarchyService.js');
const { ItemHistoryService } = await import('../server/src/services/itemHistoryService.js');
const { ItemService } = await import('../server/src/services/itemService.js');
const { startServer, stopServer, provisionUser, signIn } = await import('./serverProcess.js');

const build = () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applySchema(db);
  const categoryRepository = new CategoryRepository(db);
  const itemService = new ItemService({
    itemHistoryService: new ItemHistoryService({ itemHistoryRepository: new ItemHistoryRepository(db) }),
    itemRepository: new ItemRepository(db),
    customFieldRepository: new CustomFieldRepository(db),
    itemPhotoRepository: new ItemPhotoRepository(db),
    categoryRepository
  });
  const hierarchyService = new HierarchyService({
    hierarchyRepository: new HierarchyRepository(db), categoryRepository, databaseMetadataRepository: new DatabaseMetadataRepository(db)
  });
  const categoryId = db.prepare("INSERT INTO categories (name) VALUES ('Storage')").run().lastInsertRowid;
  const add = (name, parent = null, location = null, category = categoryId) =>
    itemService.create({ name, category_id: category, location, parent_item_id: parent?.id ?? null });
  return { db, itemService, hierarchyService, add, categoryId };
};

/*
  Saves the items of a fixture with their ids, in id order, so parents exist first. `location` is the
  saved location of each item; a nested item's own value never decides where its branch is shown.
*/
const seed = (db, items, categories = { Storage: 1 }) => {
  db.prepare('UPDATE items SET parent_item_id = NULL').run();
  db.prepare('DELETE FROM items').run();
  db.prepare('DELETE FROM categories').run();
  for (const [name, id] of Object.entries(categories)) db.prepare('INSERT INTO categories (id, name) VALUES (?, ?)').run(id, name);
  const insert = db.prepare('INSERT INTO items (id, uuid, name, category_id, location, parent_item_id) VALUES (?, ?, ?, ?, ?, ?)');
  for (const item of [...items].sort((a, b) => a.id - b.id)) {
    insert.run(item.id, `u${item.id}`, item.name, item.category_id ?? 1, item.location ?? null, item.parent_id ?? null);
  }
};
const node = (id, name, parentId = null, location = null) => ({ id, name, parent_id: parentId, location });

/*
  A page client over the service, as the browser has it: `request` answers like api() (a rejected
  promise with the error code), records every URL, and honours an aborted signal.
*/
const serve = (service, log = []) => async (url, { signal } = {}) => {
  const { pathname, searchParams } = new URL(url, 'http://atlas.test');
  log.push(url);
  const method = pathname.slice('/api/items/hierarchy/'.length);
  await Promise.resolve();
  if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  // Repeated parameters become a list, as Express and the demo read them.
  const params = {};
  for (const [key, value] of searchParams) params[key] = key in params ? [params[key]].flat().concat(value) : value;
  return JSON.parse(JSON.stringify(service[method](params)));
};
const settle = async () => { for (let index = 0; index < 30; index++) await new Promise(resolve => setImmediate(resolve)); };

async function open(service, group = 'location', { lifecycle = 'active', log = [], request = serve(service, log), rowLimit } = {}) {
  const context = createHierarchyContext({ group, lifecycle, request });
  const view = ref(context);
  const search = shallowRef(null);
  const expansion = useHierarchyExpansion(view, search, rowLimit ? { rowLimit } : undefined);
  await settle();
  const find = async text => {
    search.value = addSearchPage(emptySearch(text), await context.search(text));
    await settle();
    return search.value;
  };
  const toggle = async key => { expansion.toggle(key); await settle(); };
  const expandAll = async options => { await expansion.expandAll({ budget: 100000, requestBudget: 100000, ...options }); await settle(); };
  return { context, view, search, log, ...expansion, toggle, expandAll, find };
}

/*
  Rows and graph nodes are named for readable assertions: `@Home` is a Location, `@-` No location,
  `#Gaming` a Category, `[uncontained]` a location's Uncontained items group, `[more]`, `[loading]`,
  and `[error]` the status rows, and anything else an item.
*/
const GROUP = '[uncontained]';
const nameOf = row => (row.type === 'root' ? '[root]' : row.type === 'location' ? `@${row.group.name ?? '-'}`
  : row.type === 'category' ? `#${row.group.name}` : row.type === 'uncontained' ? GROUP : row.type === 'item' ? row.item.name : `[${row.type}]`);
const names = rows => rows.map(nameOf);
const depths = rows => rows.map(row => row.depth);
const NONE = locationKey('');
const NONE_GROUP = uncontainedKey('');
const I = itemKey;

test('node keys are typed, path-scoped, and validated', () => {
  assert.equal(locationKey('kp garage'), 'location:kp garage');
  assert.equal(uncontainedKey('kp garage'), 'location:kp garage/uncontained');
  assert.equal(uncontainedKey(''), 'location:/uncontained');
  // A slash or percent sign in location text stays inside its segment.
  assert.equal(locationKey('shelf 1/2 100%'), 'location:shelf 1%2F2 100%25');
  assert.deepEqual(parseNodeKey(uncontainedKey('shelf 1/2 100%')), { type: 'uncontained', location: 'shelf 1/2 100%' });
  assert.deepEqual(parseNodeKey('category:12'), { type: 'category', id: 12 });
  assert.deepEqual(parseNodeKey('item:7'), { type: 'item', id: 7 });
  assert.deepEqual(parseNodeKey(ROOT), { type: 'root' });
  for (const bad of ['item:0', 'item:-1', 'item:1.5', 'item:x', 'location:Garage', 'location: garage', 'location:a/b', 'location:a/uncontained/x',
    'category:3/uncontained', 'shelf:1', 'item', '', null, 'x'.repeat(2000)]) {
    assert.equal(parseNodeKey(bad), null, String(bad).slice(0, 20));
  }
  // Siblings are ordered like SQLite's NOCASE: ASCII folded, then code points.
  assert.deepEqual(['b', 'B2', 'a', 'Ä', '_x'].sort(compareNocase), ['_x', 'a', 'b', 'B2', 'Ä']);
  assert.ok(compareNocase('Box', 'box') === 0 && compareNocase('a', 'B') < 0 && compareNocase('Z', 'Ä') < 0);
});

test('the legacy flat endpoint still returns lightweight nodes with inherited locations', () => {
  const { db, itemService, add } = build();
  assert.deepEqual(itemService.hierarchy(), { items: [] });
  const box = add('Box A', null, 'KP Garage');
  const bag = add('Camera Bag', box, 'Hallway');
  const camera = add('Nikon F80', bag);
  add('Coffee mug', null, '  ');
  db.prepare("INSERT INTO item_photos (item_id, filename, mime_type, data, sort_order) VALUES (?, 'a.png', 'image/png', x'00', 0)").run(camera.id);
  db.prepare("INSERT INTO item_photos (item_id, filename, mime_type, data, sort_order) VALUES (?, 'b.png', 'image/png', x'00', 1)").run(camera.id);
  const firstPhoto = db.prepare('SELECT MIN(id) AS id FROM item_photos').get().id;

  const { items } = itemService.hierarchy();
  assert.deepEqual(items.map(item => item.name), ['Box A', 'Camera Bag', 'Coffee mug', 'Nikon F80']);
  const byName = Object.fromEntries(items.map(item => [item.name, item]));
  assert.deepEqual(byName['Nikon F80'], {
    id: camera.id, uuid: camera.uuid, name: 'Nikon F80', parent_id: bag.id, category_id: camera.category_id,
    category_name: 'Storage', thumbnail_id: firstPhoto, children_count: 0, effective_location: 'KP Garage', effective_location_detail: null,
    lifecycle_status: 'active'
  });
  assert.equal(byName['Camera Bag'].effective_location, 'KP Garage');
  assert.equal(byName['Coffee mug'].effective_location, null);
});

test('item nodes carry the same cover photo, inherited location, and counts as the item list', async () => {
  const { db, hierarchyService, itemService, add } = build();
  const box = add('Box A', null, 'KP Garage');
  const bag = add('Camera Bag', box, 'Hallway');
  const camera = add('Nikon F80', bag);
  db.prepare("INSERT INTO item_photos (item_id, filename, mime_type, data, sort_order) VALUES (?, 'a.png', 'image/png', x'00', 1)").run(camera.id);
  db.prepare("INSERT INTO item_photos (item_id, filename, mime_type, data, sort_order) VALUES (?, 'b.png', 'image/png', x'00', 0)").run(camera.id);
  const cover = db.prepare('SELECT id FROM item_photos WHERE sort_order = 0').get().id;

  const { nodes } = hierarchyService.children({ group: 'location', node: I(bag.id) });
  assert.deepEqual(nodes, [{
    key: I(camera.id), type: 'item', id: camera.id, uuid: camera.uuid, name: 'Nikon F80', parent_id: bag.id, category_id: camera.category_id,
    category_name: 'Storage', lifecycle_status: 'active', thumbnail_id: cover, effective_location: 'KP Garage', effective_location_detail: null,
    children_count: 0, content_count: 0, stored_in: null
  }]);
  const listed = itemService.list({ pageSize: 100 }).items;
  const client = await open(hierarchyService);
  await client.expandAll();
  for (const row of client.rows.value.filter(row => row.type === 'item')) {
    const item = listed.find(candidate => candidate.id === row.item.id);
    assert.equal(row.item.effective_location, item.effective_location);
    assert.equal(row.item.thumbnail_id, item.thumbnail_id);
  }
});

test('real data groups each branch by its top-level location and leaves saved locations as they are', async () => {
  const { db, hierarchyService, add } = build();
  const box = add('Box A', null, 'KP Garage');
  const bag = add('Camera Bag', box, 'Home');
  add('Nikon F80', bag, 'Office');
  const battery = add('Car battery', null, 'kp garage');
  const adapter = add('Unknown adapter');
  // The item form trims locations; older rows may still hold spaced or blank text.
  db.prepare("UPDATE items SET location = ' kp garage ' WHERE id = ?").run(battery.id);
  db.prepare("UPDATE items SET location = '   ' WHERE id = ?").run(adapter.id);
  const saved = db.prepare('SELECT id, location, updated_at FROM items ORDER BY id').all();

  const client = await open(hierarchyService);
  await client.expandAll();
  assert.deepEqual(names(client.rows.value), ['@KP Garage', 'Box A', 'Camera Bag', 'Nikon F80', GROUP, 'Car battery', '@-', GROUP, 'Unknown adapter']);
  assert.deepEqual(client.rows.value.filter(row => row.type === 'location').map(row => row.itemCount), [4, 1]);
  assert.equal(client.context.state.totalItems, 5);
  // Reading wrote nothing: the saved locations, spaced and blank ones included, stay as entered.
  assert.deepEqual(db.prepare('SELECT id, location, updated_at FROM items ORDER BY id').all(), saved);
  assert.deepEqual(saved.map(row => row.location), ['KP Garage', 'Home', 'Office', ' kp garage ', '   ']);
});

test('an empty inventory has no groups', async () => {
  const { hierarchyService } = build();
  assert.deepEqual(hierarchyService.groups({}).nodes, []);
  assert.equal(hierarchyService.groups({}).total_items, 0);
  const client = await open(hierarchyService);
  assert.deepEqual(client.rows.value, []);
  assert.equal(client.context.branch(ROOT).status, 'ready');
});

test('named locations are virtual nodes with their own containers and Uncontained items', async () => {
  const { db, hierarchyService } = build();
  seed(db, [node(1, 'Box A', null, 'Home'), node(2, 'Camera', 1, 'Home'), node(3, 'Keyboard', null, 'Home'),
    node(4, 'Book', null, 'Home'), node(5, 'Box B', null, 'KP Garage'), node(6, 'Cables', 5, 'KP Garage'),
    node(7, 'Car battery', null, 'KP Garage'), node(8, 'Unknown adapter'), node(9, 'Atlas', null, 'Attic')]);
  const client = await open(hierarchyService);

  // Named locations by name, then No location; nothing but locations sits at the root level.
  const collapsed = client.rows.value;
  assert.deepEqual(names(collapsed), ['@Attic', '@Home', '@KP Garage', '@-']);
  assert.ok(collapsed.every(row => row.type === 'location' && row.parent === ROOT && row.depth === 0));
  assert.deepEqual(collapsed.map(row => row.key), ['location:attic', 'location:home', 'location:kp garage', NONE]);

  await client.expandAll();
  const all = client.rows.value;
  assert.deepEqual(names(all), ['@Attic', GROUP, 'Atlas', '@Home', 'Box A', 'Camera', GROUP, 'Book', 'Keyboard',
    '@KP Garage', 'Box B', 'Cables', GROUP, 'Car battery', '@-', GROUP, 'Unknown adapter']);
  assert.deepEqual(depths(all.slice(3, 9)), [0, 1, 2, 1, 2, 2]);
  // Every group belongs to one location, under a key inside the location's own path.
  const groups = all.filter(row => row.type === 'uncontained');
  assert.deepEqual(groups.map(row => row.key), [uncontainedKey('attic'), uncontainedKey('home'), uncontainedKey('kp garage'), NONE_GROUP]);
  assert.deepEqual(groups.map(row => row.parent), ['location:attic', 'location:home', 'location:kp garage', NONE]);
  assert.equal(all.find(row => row.key === 'location:home').childCount, 2);

  // A location with only containers has no group.
  seed(db, [node(1, 'Box', null, 'Loft'), node(2, 'Lamp', 1)]);
  assert.deepEqual(hierarchyService.children({ node: 'location:loft' }).nodes.map(entry => entry.name), ['Box']);
  assert.throws(() => hierarchyService.children({ node: uncontainedKey('loft') }), { code: 'HIERARCHY_NODE_NOT_FOUND', status: 404 });
});

test('location text is normalized for grouping without touching the items', async () => {
  const { db, hierarchyService } = build();
  seed(db, [node(1, 'Drill', null, 'GARAGE'), node(2, 'Saw', null, ' garage '), node(3, 'Hammer', null, 'Garage'),
    node(4, 'Nails', null, 'garage'), node(5, 'Mug', null, '   '), node(6, 'Pen', null, ''), node(7, 'Cup')]);
  const saved = db.prepare('SELECT * FROM items ORDER BY id').all();
  const { nodes } = hierarchyService.groups({});
  assert.deepEqual(nodes.map(group => [group.key, group.name, group.item_count]), [['location:garage', 'garage', 4], [NONE, null, 3]]);
  const garage = hierarchyService.children({ node: uncontainedKey('garage') }).nodes.map(entry => entry.name);
  assert.deepEqual(garage, ['Drill', 'Hammer', 'Nails', 'Saw']);
  // Grouping never rewrites item data, including the spelling of the saved location.
  assert.deepEqual(db.prepare('SELECT * FROM items ORDER BY id').all(), saved);

  // The display name is the most used spelling, and a tie takes the first in code-point order.
  const named = spellings => {
    seed(db, spellings.map((location, index) => node(index + 1, `Item ${index}`, null, location)));
    return hierarchyService.groups({}).nodes[0].name;
  };
  assert.equal(named(['garage', ' Garage', 'Garage ']), 'Garage');
  assert.equal(named(['garage', 'Garage']), 'Garage');
  assert.equal(named(['Garage', 'garage']), 'Garage');
  // Letter case folds beyond ASCII too, so Cyrillic spellings are one location.
  assert.equal(named(['Гараж', 'Гараж', 'ГАРАЖ', ' гараж']), 'Гараж');
  assert.equal(hierarchyService.groups({}).nodes.length, 1);
});

test('a branch stays whole under the location of its top-level item, at any depth', async () => {
  const { db, hierarchyService } = build();
  seed(db, [node(1, 'Box A', null, 'KP Garage'), node(2, 'Camera Bag', 1, 'Home'), node(3, 'Nikon F80', 2, 'Office'),
    node(4, 'Strap', 3, null), node(5, 'Tripod', null, 'Office')]);
  let client = await open(hierarchyService);
  await client.expandAll();
  const all = client.rows.value;
  assert.deepEqual(names(all), ['@KP Garage', 'Box A', 'Camera Bag', 'Nikon F80', 'Strap', '@Office', GROUP, 'Tripod']);
  assert.deepEqual(depths(all), [0, 1, 2, 3, 4, 0, 1, 2]);
  // Counts include every descendant and no virtual node.
  assert.deepEqual(all.filter(row => row.type === 'location').map(row => [row.group.name, row.itemCount]), [['KP Garage', 4], ['Office', 1]]);
  assert.equal(all.find(row => row.item?.name === 'Strap').item.effective_location, 'KP Garage');

  seed(db, Array.from({ length: 200 }, (_, index) => node(index + 1, `Level ${index}`, index || null, 'Cellar')));
  client = await open(hierarchyService);
  await client.toggle('location:cellar');
  assert.deepEqual(names(client.rows.value), ['@Cellar', 'Level 0']);
  await client.expandAll();
  const deep = client.rows.value;
  assert.equal(deep.length, 201);
  assert.equal(deep.at(-1).depth, 200);
  assert.equal(deep[0].itemCount, 200);
});

test('rows are announced by their item, location, or location group name', async () => {
  const { db, hierarchyService } = build();
  seed(db, [node(1, 'Box', null, ' Home '), node(2, 'Mug'), node(3, 'Lid', 1)]);
  const t = (key, params) => (key === 'hierarchy.noLocation' ? 'No location' : `Uncontained items — ${params.location}`);
  const client = await open(hierarchyService);
  await client.expandAll();
  assert.deepEqual(client.rows.value.map(row => rowName(row, t)), ['Home', 'Box', 'Lid', 'No location', 'Uncontained items — No location', 'Mug']);
});

test('search keeps the location and ancestor path of every match, including unloaded branches', async () => {
  const { db, hierarchyService } = build();
  seed(db, [node(1, 'Box A', null, 'KP Garage'), node(2, 'Camera Bag', 1), node(3, 'Nikon F80', 2), node(4, 'Strap', 3),
    node(5, 'VHS tapes', 1), node(6, 'Box B', null, 'Home'), node(7, 'Lens cloth', 6), node(8, 'Nikon manual')]);
  const client = await open(hierarchyService);
  // Nothing below the groups was loaded, yet the search finds what is deep inside them.
  assert.deepEqual(client.log.map(url => url.split('?')[0]), ['/api/items/hierarchy/groups']);

  const nikon = await client.find('  NIKON ');
  assert.deepEqual([...nikon.matches], [I(3), I(8)]);
  assert.deepEqual(nikon.expanded, new Set(['location:kp garage', I(1), I(2), NONE, NONE_GROUP]));
  assert.equal(nikon.total, 2);
  assert.equal(nikon.hasMore, false);
  const rows = client.rows.value;
  assert.deepEqual(names(rows), ['@KP Garage', 'Box A', 'Camera Bag', 'Nikon F80', '@-', GROUP, 'Nikon manual']);
  // The match's own contents stay reachable, collapsed until opened, and load like any branch.
  assert.equal(rows[3].childCount, 1);
  await client.toggle(I(3));
  assert.deepEqual(names(client.rows.value).slice(0, 5), ['@KP Garage', 'Box A', 'Camera Bag', 'Nikon F80', 'Strap']);
  // A location row keeps counting all of its items while a search narrows its branches.
  assert.equal(rows[0].itemCount, 5);
  // A path node lists only the children leading to matches, never its other contents.
  assert.ok(!names(client.rows.value).includes('VHS tapes'));

  const none = await client.find('tripod');
  assert.equal(none.matches.size, 0);
  assert.equal(none.total, 0);
  assert.deepEqual(client.rows.value, []);
});

test('search matches location names and opens a matching location with all of its branches', async () => {
  const { db, hierarchyService } = build();
  seed(db, [node(1, 'Tool Box', null, 'KP Garage'), node(2, 'Wrench', 1), node(3, 'Car battery', null, ' kp garage'),
    node(4, 'Garage door remote', null, 'Home'), node(5, 'Book', null, 'Home')]);
  const client = await open(hierarchyService);
  const garage = await client.find('GARAGE');
  // Groups come first in group order, then items by name.
  assert.deepEqual([...garage.matches], ['location:kp garage', I(4)]);
  assert.deepEqual(names(client.rows.value), ['@Home', GROUP, 'Garage door remote', '@KP Garage', 'Tool Box', GROUP]);
  assert.equal(client.rows.value.find(row => row.key === uncontainedKey('kp garage')).childCount, 1);
  await client.expandAll();
  assert.deepEqual(names(client.rows.value), ['@Home', GROUP, 'Garage door remote', '@KP Garage', 'Tool Box', 'Wrench', GROUP, 'Car battery']);
  // The No location label is interface text, not data, so it is never matched.
  seed(db, [node(1, 'Mug')]);
  assert.equal(hierarchyService.search({ q: 'location' }).page.total, 0);
});

test('branch pages are bounded, stable, complete, and never repeat an item', async () => {
  const { db, hierarchyService, categoryId } = build();
  const crate = db.prepare("INSERT INTO items (uuid, name, category_id, location) VALUES ('crate', 'A crate', ?, 'Hall')").run(categoryId).lastInsertRowid;
  const insert = db.prepare('INSERT INTO items (uuid, name, category_id, parent_item_id, location) VALUES (?, ?, ?, ?, ?)');
  // Equal names in mixed case: only the id can order them, and it must.
  for (let index = 0; index < 120; index++) insert.run(`c${index}`, index % 3 ? `Part ${index % 7}` : `part ${index % 7}`, categoryId, crate, null);
  for (let index = 0; index < 55; index++) insert.run(`l${index}`, `Loose ${String(index).padStart(2, '0')}`, categoryId, null, 'hall');
  for (let index = 0; index < 51; index++) insert.run(`b${index}`, `Bin ${String(index).padStart(2, '0')}`, categoryId, null, 'HALL');
  for (let index = 0; index < 51; index++) insert.run(`i${index}`, `Inside ${index}`, categoryId, db.prepare('SELECT id FROM items WHERE uuid = ?').get(`b${index}`).id, null);

  const read = (node, offset, limit) => hierarchyService.children({ node, offset: offset === undefined ? undefined : String(offset), limit: limit && String(limit) });
  const first = read(I(crate));
  assert.equal(first.nodes.length, PAGE_SIZE);
  assert.deepEqual(first.page, { offset: 0, limit: 50, total: 120, has_more: true });
  const pages = [first, read(I(crate), 50), read(I(crate), 100)];
  assert.deepEqual(pages.map(page => [page.nodes.length, page.page.has_more]), [[50, true], [50, true], [20, false]]);
  const keys = pages.flatMap(page => page.nodes.map(entry => entry.key));
  assert.equal(new Set(keys).size, 120);
  // Siblings in name order without case, then id; repeated reads give the same order.
  const ordered = db.prepare('SELECT id FROM items WHERE parent_item_id = ? ORDER BY name COLLATE NOCASE, id').all(crate).map(row => I(row.id));
  assert.deepEqual(keys, ordered);
  assert.deepEqual(read(I(crate), 50).nodes.map(entry => entry.key), pages[1].nodes.map(entry => entry.key));
  assert.deepEqual(read(I(crate), 120).nodes, []);
  assert.equal(read(I(crate), 0, MAX_PAGE_SIZE).nodes.length, 120);

  // A location lists its 52 containers (the crate and 51 bins), then its Uncontained items group last.
  const hall = 'location:hall';
  assert.deepEqual(read(hall).page, { offset: 0, limit: 50, total: 53, has_more: true });
  const tail = read(hall, 50);
  assert.deepEqual(tail.nodes.map(entry => entry.type), ['item', 'item', 'uncontained']);
  assert.equal(tail.nodes[2].child_count, 55);
  assert.deepEqual(read(hall, 52, 1).nodes.map(entry => entry.key), [uncontainedKey('hall')]);
  assert.deepEqual(read(hall, 53).nodes, []);
  assert.deepEqual(read(uncontainedKey('hall'), 50).nodes.map(entry => entry.name), ['Loose 50', 'Loose 51', 'Loose 52', 'Loose 53', 'Loose 54']);

  // The page client shows a page, then a Show more row that loads the next one.
  const client = await open(hierarchyService);
  await client.toggle(hall);
  await client.toggle(I(crate));
  const more = client.rows.value.find(row => row.type === 'more' && row.branchKey === I(crate));
  assert.deepEqual([more.remaining, more.depth, more.parent], [70, 2, I(crate)]);
  await client.context.load(I(crate), { more: true });
  await client.context.load(I(crate), { more: true });
  await settle();
  const crateRows = client.rows.value.filter(row => row.parent === I(crate));
  assert.equal(crateRows.length, 120);
  assert.ok(!client.rows.value.some(row => row.type === 'more' && row.branchKey === I(crate)));
});

test('invalid selectors, pages, groups, and searches are refused with stable codes', () => {
  const { hierarchyService, add } = build();
  const box = add('Box', null, 'Hall');
  const refused = (work, code, status = 400) => assert.throws(work, error => error.code === code && error.status === status, code);
  refused(() => hierarchyService.groups({ group: 'shelf' }), 'HIERARCHY_GROUP_INVALID');
  refused(() => hierarchyService.groups({ lifecycle: 'gone' }), 'ITEM_LIFECYCLE_FILTER_INVALID');
  refused(() => hierarchyService.groups({ empty: 'yes' }), 'HIERARCHY_QUERY_INVALID');
  for (const page of [{ limit: '0' }, { limit: String(MAX_PAGE_SIZE + 1) }, { limit: '1.5' }, { offset: '-1' }, { offset: 'x' }, { limit: ['1', '2'] }]) {
    refused(() => hierarchyService.children({ node: I(box.id), ...page }), 'HIERARCHY_PAGE_INVALID');
  }
  for (const node of [undefined, '', 'item:abc', 'location:Hall', 'shelf:1', ['item:1']]) refused(() => hierarchyService.children({ node }), 'HIERARCHY_NODE_INVALID');
  // A key of the other grouping is refused; a node that is gone is not found.
  refused(() => hierarchyService.children({ group: 'category', node: 'location:hall' }), 'HIERARCHY_NODE_INVALID');
  refused(() => hierarchyService.children({ group: 'location', node: 'category:1' }), 'HIERARCHY_NODE_INVALID');
  refused(() => hierarchyService.children({ node: 'item:999999' }), 'HIERARCHY_NODE_NOT_FOUND', 404);
  refused(() => hierarchyService.children({ node: 'location:attic' }), 'HIERARCHY_NODE_NOT_FOUND', 404);
  refused(() => hierarchyService.children({ group: 'category', node: 'category:999' }), 'HIERARCHY_NODE_NOT_FOUND', 404);
  refused(() => hierarchyService.children({ node: I(box.id), lifecycle: 'retired' }), 'HIERARCHY_NODE_NOT_FOUND', 404);
  for (const q of [undefined, '', '   ', 'x'.repeat(201), ['a', 'b']]) refused(() => hierarchyService.search({ q }), 'HIERARCHY_SEARCH_INVALID');
  assert.equal(hierarchyService.search({ q: 'x'.repeat(200) }).page.total, 0);
  // The root key answers the group page, so a client can treat every level alike.
  assert.deepEqual(hierarchyService.children({ node: ROOT }).nodes.map(entry => entry.key), ['location:hall']);
});

/*
  Category projection. Ids of the sample categories are chosen so that id order differs from name
  order.
*/
const CATEGORIES = { Photography: 1, Containers: 2, Accessories: 3, 'Computer Equipment': 4 };
const item = (id, name, category, parentId = null, location = null) => ({ ...node(id, name, parentId, location), category_id: CATEGORIES[category] });
const catalog = () => [
  item(1, 'Box A', 'Containers', null, 'KP Garage'),
  item(2, 'Nikon F65', 'Photography', 1),
  item(3, 'Nikon 50mm', 'Photography', 2),
  item(4, 'Film Roll', 'Photography', 2),
  item(5, 'Battery', 'Accessories', 2),
  // Camera -> Camera Bag -> Lens: the bag of another category sits between two photography items.
  item(6, 'Camera', 'Photography', null, 'Home'),
  item(7, 'Camera Bag', 'Containers', 6),
  item(8, 'Lens', 'Photography', 7),
  item(9, 'Main PC', 'Computer Equipment', null, 'Office'),
  item(10, 'ASUS Motherboard', 'Computer Equipment', 9),
  item(11, 'Ryzen 7 3700X', 'Computer Equipment', 10),
  item(12, 'RTX 3060', 'Computer Equipment', 9),
  item(13, 'ThinkPad T14s', 'Computer Equipment')
];
const PHOTO = categoryKey(CATEGORIES.Photography);
const COMPUTER = categoryKey(CATEGORIES['Computer Equipment']);
const rowByName = (rows, name) => rows.find(row => row.type === 'item' && row.item.name === name);
const catalogService = () => {
  const built = build();
  seed(built.db, catalog(), CATEGORIES);
  return built;
};

test('every category is one virtual node keyed by its id and counting its items', async () => {
  const { hierarchyService } = catalogService();
  const client = await open(hierarchyService, 'category');
  const collapsed = client.rows.value;
  // Categories by name, never by id; nothing but categories sits at the root level.
  assert.deepEqual(names(collapsed), ['#Accessories', '#Computer Equipment', '#Containers', '#Photography']);
  assert.ok(collapsed.every(row => row.type === 'category' && row.parent === ROOT && row.depth === 0));
  assert.deepEqual(collapsed.map(row => row.key), ['category:3', 'category:4', 'category:2', 'category:1']);
  // Each count is every item of the category, wherever it is stored; virtual nodes are never counted.
  assert.deepEqual(collapsed.map(row => row.itemCount), [1, 5, 2, 5]);
});

test('the category projection keeps only direct same-category nesting and shows every item once', async () => {
  const { hierarchyService } = catalogService();
  const client = await open(hierarchyService, 'category');
  await client.expandAll();
  const all = client.rows.value;
  assert.deepEqual(names(all), ['#Accessories', 'Battery',
    '#Computer Equipment', 'Main PC', 'ASUS Motherboard', 'Ryzen 7 3700X', 'RTX 3060', 'ThinkPad T14s',
    '#Containers', 'Box A', 'Camera Bag',
    '#Photography', 'Camera', 'Lens', 'Nikon F65', 'Film Roll', 'Nikon 50mm']);
  assert.deepEqual(depths(all.slice(2, 8)), [0, 1, 2, 3, 2, 1]);
  const itemRows = all.filter(row => row.type === 'item');
  assert.equal(itemRows.length, 13);
  assert.equal(new Set(itemRows.map(row => row.key)).size, 13);
  assert.ok(!all.some(row => row.type === 'uncontained'));

  // A cross-category parent is left out: Nikon F65 is a root of Photography, and Box A never enters it.
  assert.equal(rowByName(all, 'Nikon F65').parent, PHOTO);
  assert.equal(rowByName(all, 'Box A').group.name, 'Containers');
  // No relation is invented across the bag: Lens stays a root of Photography, not a child of Camera.
  assert.equal(rowByName(all, 'Lens').parent, PHOTO);
  assert.equal(rowByName(all, 'Camera').childCount, 0);
  assert.equal(rowByName(all, 'Ryzen 7 3700X').parent, I(10));
  // Counts follow the projection, not the physical children_count (3, with the battery).
  const nikon = rowByName(all, 'Nikon F65');
  assert.equal(nikon.item.children_count, 3);
  assert.deepEqual([nikon.childCount, nikon.contentCount], [2, 2]);
  assert.deepEqual(hierarchyService.groups({ group: 'category' }).nodes.map(group => group.child_count), [1, 2, 2, 3]);
});

test('category rows keep the location and the direct physical container as metadata', async () => {
  const { hierarchyService } = catalogService();
  const t = (key, params) => (key === 'hierarchy.storedIn' ? `Stored inside: ${params.name}` : key);
  const client = await open(hierarchyService, 'category');
  await client.expandAll();
  const rows = client.rows.value;
  const meta = name => itemMeta(rowByName(rows, name), t);
  assert.equal(meta('Nikon F65'), 'KP Garage · Stored inside: Box A');
  assert.equal(meta('Lens'), 'Home · Stored inside: Camera Bag');
  assert.equal(meta('Battery'), 'KP Garage · Stored inside: Nikon F65');
  assert.equal(meta('Nikon 50mm'), 'KP Garage');
  assert.equal(rowByName(rows, 'Nikon 50mm').storedIn, null);
  assert.equal(meta('ThinkPad T14s'), '');
  assert.equal(rowByName(rows, 'Battery').storedIn.id, 2);

  // In the location grouping every container is the parent shown, so the line stays category · location.
  const location = await open(hierarchyService);
  await location.expandAll();
  assert.ok(location.rows.value.filter(row => row.type === 'item').every(row => row.storedIn === null));
  assert.equal(itemMeta(rowByName(location.rows.value, 'Nikon F65'), t), 'Photography · KP Garage');
  assert.equal(rowByName(location.rows.value, 'Nikon F65').contentCount, 3);
});

test('category search matches item and category names with same-category paths only', async () => {
  const { hierarchyService } = catalogService();
  const client = await open(hierarchyService, 'category');

  const ryzen = await client.find('RYZEN');
  assert.deepEqual([...ryzen.matches], [I(11)]);
  assert.deepEqual(ryzen.expanded, new Set([COMPUTER, I(9), I(10)]));
  assert.deepEqual(names(client.rows.value), ['#Computer Equipment', 'Main PC', 'ASUS Motherboard', 'Ryzen 7 3700X']);

  // A cross-category physical parent is never inserted into the path.
  await client.find('lens');
  assert.deepEqual(names(client.rows.value), ['#Photography', 'Lens']);
  await client.find('film');
  assert.deepEqual(names(client.rows.value), ['#Photography', 'Nikon F65', 'Film Roll']);

  // A matching category opens one level with all of its items available.
  const photo = await client.find('photo');
  assert.deepEqual([...photo.matches], [PHOTO]);
  assert.deepEqual(names(client.rows.value), ['#Photography', 'Camera', 'Lens', 'Nikon F65']);
  await client.expandAll();
  assert.deepEqual(names(client.rows.value), ['#Photography', 'Camera', 'Lens', 'Nikon F65', 'Film Roll', 'Nikon 50mm']);

  // The same query gives the result of each projection.
  const location = await open(hierarchyService);
  await location.find('film');
  assert.deepEqual(names(location.rows.value), ['@KP Garage', 'Box A', 'Nikon F65', 'Film Roll']);
  assert.equal(hierarchyService.search({ group: 'category', q: 'garage' }).page.total, 0);
});

test('search pages add matches without losing or repeating a path', async () => {
  const { hierarchyService, add } = build();
  const shelf = add('Shelf', null, 'Hall');
  const box = add('Box', shelf);
  for (let index = 0; index < 7; index++) add(`Cable ${index}`, index % 2 ? box : null, index % 2 ? null : 'Hall');
  add('Cable room', null, 'Cable room');
  const client = await open(hierarchyService);
  const pages = [];
  let result = emptySearch('cable');
  for (let offset = 0; ; offset += 3) {
    const body = hierarchyService.search({ q: 'cable', offset: String(offset), limit: '3' });
    pages.push(body);
    result = addSearchPage(result, JSON.parse(JSON.stringify(body)));
    if (!body.page.has_more) break;
  }
  // One location match and eight items, in three pages of three.
  assert.equal(pages.length, 3);
  assert.deepEqual(pages.map(page => page.page.total), [9, 9, 9]);
  const keys = pages.flatMap(page => page.matches.map(match => match.key));
  assert.equal(new Set(keys).size, 9);
  assert.equal(keys[0], 'location:cable room');
  assert.equal(result.loaded, 9);
  assert.equal(result.hasMore, false);
  // Each parent lists its children once, in the projection's order, whatever page brought them.
  for (const [, children] of result.children) assert.equal(new Set(children).size, children.length);
  assert.deepEqual(result.children.get(ROOT), ['location:cable room', 'location:hall']);
  client.search.value = result;
  await settle();
  const names_ = names(client.rows.value);
  // The matching location opens with all of its contents; the Hall shows only the paths to its matches.
  assert.deepEqual(names_, ['@Cable room', GROUP, 'Cable room', '@Hall', 'Shelf', 'Box', 'Cable 1', 'Cable 3', 'Cable 5', GROUP,
    'Cable 0', 'Cable 2', 'Cable 4', 'Cable 6']);
});

test('lifecycle views count and list only their items, and the category summary can include empty categories', () => {
  const { db, hierarchyService, add, categoryId } = build();
  const empty = db.prepare("INSERT INTO categories (name) VALUES ('Archive')").run().lastInsertRowid;
  const box = add('Box', null, 'Hall');
  add('Lid', box);
  const old = add('Old phone', null, 'Hall');
  db.prepare("UPDATE items SET lifecycle_status = 'retired', retired_at = '2026-01-01', retired_reason = 'sold' WHERE id = ?").run(old.id);
  const summary = lifecycle => hierarchyService.groups({ group: 'category', lifecycle, empty: 'include' });
  assert.deepEqual(summary('active').nodes.map(group => [group.name, group.item_count]), [['Archive', 0], ['Storage', 2]]);
  assert.deepEqual(summary('retired').nodes.map(group => [group.name, group.item_count]), [['Archive', 0], ['Storage', 1]]);
  assert.deepEqual(summary('all').nodes.map(group => [group.category_id, group.item_count, group.child_count]), [[empty, 0, 0], [categoryId, 3, 2]]);
  assert.equal(summary('all').total_items, 3);
  // The Hierarchy leaves empty groups out.
  assert.deepEqual(hierarchyService.groups({ group: 'category' }).nodes.map(group => group.name), ['Storage']);
  assert.deepEqual(hierarchyService.children({ node: 'location:hall', lifecycle: 'retired' }).nodes.map(entry => entry.type), ['uncontained']);
  assert.deepEqual(hierarchyService.children({ node: uncontainedKey('hall'), lifecycle: 'retired' }).nodes.map(entry => [entry.name, entry.lifecycle_status]),
    [['Old phone', 'retired']]);
  assert.deepEqual(hierarchyService.search({ q: 'o', lifecycle: 'all' }).matches.map(match => match.key), [I(box.id), I(old.id)]);
});

test('each read is a fixed number of set-based statements, whatever the inventory size, and writes nothing', () => {
  const statementsOf = (db, work) => {
    const prepare = db.prepare.bind(db);
    const seen = [];
    db.prepare = sql => { seen.push(sql); return prepare(sql); };
    try { work(); } finally { db.prepare = prepare; }
    return seen;
  };
  const counts = [];
  for (const size of [60, 600]) {
    const { db, hierarchyService } = build();
    const ids = fillHierarchy(db, { items: size, seed: 3 });
    const before = db.prepare('SELECT id, parent_item_id, location, updated_at FROM items ORDER BY id').all();
    const groups = hierarchyService.groups({}).nodes;
    const largest = [...groups].sort((a, b) => b.item_count - a.item_count)[0];
    const containers = db.prepare("SELECT 'item:' || id AS key FROM items p WHERE lifecycle_status = 'active' AND EXISTS (SELECT 1 FROM items k WHERE k.parent_item_id = p.id) ORDER BY id LIMIT 25")
      .all().map(row => row.key);
    counts.push([
      statementsOf(db, () => hierarchyService.groups({})).length,
      statementsOf(db, () => hierarchyService.groups({ group: 'category' })).length,
      statementsOf(db, () => hierarchyService.children({ node: largest.key })).length,
      statementsOf(db, () => hierarchyService.children({ node: I(ids.wide), limit: '200' })).length,
      statementsOf(db, () => hierarchyService.children({ group: 'category', node: 'category:1' })).length,
      statementsOf(db, () => hierarchyService.search({ q: 'e', limit: '200' })).length,
      statementsOf(db, () => hierarchyService.branches({ node: containers.slice(0, MAX_BRANCHES) })).length
    ]);
    // Only the summaries and the search walk the forest; a branch page never does.
    const branch = statementsOf(db, () => hierarchyService.children({ node: I(ids.wide) }));
    assert.ok(!branch.some(sql => /WITH RECURSIVE roots/.test(sql)));
    assert.deepEqual(db.prepare('SELECT id, parent_item_id, location, updated_at FROM items ORDER BY id').all(), before);
    // The plan of a branch page reads the children through the parent index, not the whole table.
    const plan = db.prepare("EXPLAIN QUERY PLAN SELECT i.id FROM items i WHERE i.parent_item_id = 1 AND i.lifecycle_status = 'active' ORDER BY i.name COLLATE NOCASE, i.id")
      .all().map(row => row.detail).join(' | ');
    assert.match(plan, /idx_items_parent/);
  }
  assert.deepEqual(counts[0], counts[1]);
  assert.ok(counts[0].every(count => count <= 5), JSON.stringify(counts[0]));
});

test('several branches are read in one request, each exactly like its own first page', () => {
  const { db, hierarchyService } = build();
  const ids = fillHierarchy(db, { items: 400, seed: 5 });
  const keys = db.prepare("SELECT 'item:' || id AS key FROM items p WHERE EXISTS (SELECT 1 FROM items k WHERE k.parent_item_id = p.id AND k.lifecycle_status = 'active') AND lifecycle_status = 'active' ORDER BY id LIMIT 15")
    .all().map(row => row.key);
  const locations = hierarchyService.groups({}).nodes.slice(0, 3).map(node => node.key);
  const loose = locations.map(key => hierarchyService.children({ node: key, limit: '200' }).nodes.find(entry => entry.type === 'uncontained')?.key).filter(Boolean);
  assert.ok(loose.length);
  const nodes = [...keys, I(ids.wide), ...locations, ...loose];
  for (const group of ['location', 'category']) {
    const wanted = group === 'location' ? nodes : [...keys, ...hierarchyService.groups({ group }).nodes.slice(0, 3).map(node => node.key)];
    const body = hierarchyService.branches({ group, node: wanted, limit: '7' });
    assert.deepEqual(body.branches.map(branch => branch.node), [...new Set(wanted)]);
    for (const branch of body.branches) {
      const alone = hierarchyService.children({ group, node: branch.node, limit: '7' });
      assert.deepEqual(branch.nodes, alone.nodes, branch.node);
      assert.deepEqual(branch.page, alone.page, branch.node);
    }
    assert.equal(body.snapshot, hierarchyService.groups({ group }).snapshot);
  }
  // One key is a list of one; the batch is bounded and validated like a single node.
  assert.equal(hierarchyService.branches({ node: keys[0] }).branches.length, 1);
  const refused = (node, code) => assert.throws(() => hierarchyService.branches({ node }), { code });
  refused(undefined, 'HIERARCHY_NODE_INVALID');
  refused([], 'HIERARCHY_NODE_INVALID');
  refused(Array.from({ length: MAX_BRANCHES + 1 }, (_, index) => I(index + 1)), 'HIERARCHY_NODE_INVALID');
  refused([keys[0], 'item:x'], 'HIERARCHY_NODE_INVALID');
  refused([keys[0], 'item:9999999'], 'HIERARCHY_NODE_NOT_FOUND');
  assert.throws(() => hierarchyService.branches({ node: keys[0], limit: '0' }), { code: 'HIERARCHY_PAGE_INVALID' });
});

test('Expand all opens many branches with one request per batch', async () => {
  const { db, hierarchyService } = build();
  seed(db, [node(1, 'Shelf', null, 'Hall'), ...Array.from({ length: 60 }, (_, index) => node(2 + index, `Box ${index}`, 1)),
    ...Array.from({ length: 60 }, (_, index) => node(100 + index, `Thing ${index}`, 2 + index))]);
  const client = await open(hierarchyService);
  await client.expandAll();
  assert.equal(client.rows.value.filter(row => row.type === 'item').length, 121);
  assert.equal(client.progress.partial, false);
  /*
    The groups; the location and then the shelf, one batch each; the first 50 boxes in two batches
    beside the shelf's second page; and the last 10 boxes in one more batch.
  */
  const paths = client.log.map(url => url.split('?')[0].split('/').pop());
  assert.deepEqual(paths, ['groups', 'branches', 'branches', 'branches', 'branches', 'children', 'branches']);
  assert.ok(client.log.length <= 8, client.log.join('\n'));
});

test('the client loads only what is opened, shares one request per branch, and ignores stale answers', async () => {
  const { db, hierarchyService, add } = build();
  const box = add('Box', null, 'Hall');
  for (let index = 0; index < 80; index++) add(`Part ${index}`, box);
  add('Mug', null, 'Kitchen');
  const log = [];
  const client = await open(hierarchyService, 'location', { log });
  assert.equal(log.length, 1);
  assert.match(log[0], /^\/api\/items\/hierarchy\/groups\?/);
  // Two opens of one branch at once make one request; a loaded branch is never fetched again.
  await Promise.all([client.context.load('location:hall'), client.context.load('location:hall')]);
  await client.toggle('location:hall');
  await client.toggle('location:hall');
  await client.toggle('location:hall');
  assert.equal(log.filter(url => url.includes('node=location')).length, 1);
  await client.toggle(I(box.id));
  // The first page of the 80 contents, never the whole inventory.
  assert.equal(client.rows.value.filter(row => row.parent === I(box.id) && row.type === 'item').length, PAGE_SIZE);
  assert.equal(log.length, 3);

  // An answer that arrives after the cache was cleared is dropped, and the open branches reload.
  let release;
  const slow = createHierarchyContext({ group: 'location', lifecycle: 'active', request: async (url, options) => {
    await new Promise(resolve => { release = resolve; });
    return serve(hierarchyService)(url, options);
  } });
  const pending = slow.load(ROOT);
  slow.invalidate();
  release();
  await pending;
  assert.equal(slow.branch(ROOT), null);
  assert.equal(slow.state.revision, 1);

  // A change elsewhere shows as a new snapshot: the first answer from it clears the cache.
  const before = client.context.state.revision;
  db.prepare("UPDATE items SET name = 'Mug 2' WHERE name = 'Mug'").run();
  db.prepare("UPDATE database_metadata SET last_updated_at = '2099-01-01T00:00:00.000Z'").run();
  await client.context.revalidate();
  await settle();
  assert.equal(client.context.state.revision, before + 1);
  assert.deepEqual(names(client.rows.value).slice(0, 3), ['@Hall', 'Box', 'Part 0']);
  assert.ok(client.rows.value.length > PAGE_SIZE, 'the open branches loaded again');

  // A branch that disappeared clears the cache instead of showing an error.
  db.prepare('DELETE FROM items WHERE parent_item_id = ?').run(box.id);
  db.prepare('DELETE FROM items WHERE id = ?').run(box.id);
  const stale = createHierarchyContext({ group: 'location', lifecycle: 'active', request: serve(hierarchyService) });
  stale.state.snapshot = client.context.state.snapshot;
  await stale.load(I(box.id));
  assert.equal(stale.state.revision, 1);
});

test('a failed branch shows an error row with Retry, and a cancelled request is never an error', async () => {
  const { hierarchyService, add } = build();
  const box = add('Box', null, 'Hall');
  add('Lid', box);
  let fail = true;
  const request = async (url, options) => {
    if (fail && url.includes('node=item')) throw Object.assign(new Error('Network down'), { code: 'REQUEST_FAILED' });
    return serve(hierarchyService)(url, options);
  };
  const context = createHierarchyContext({ group: 'location', lifecycle: 'active', request });
  const view = ref(context);
  const expansion = useHierarchyExpansion(view, ref(null));
  await settle();
  expansion.toggle('location:hall');
  expansion.toggle(I(box.id));
  await settle();
  const error = expansion.rows.value.find(row => row.type === 'error');
  assert.deepEqual([error.branchKey, error.error, error.depth], [I(box.id), 'Network down', 2]);
  fail = false;
  await context.load(I(box.id));
  assert.deepEqual(names(expansion.rows.value), ['@Hall', 'Box', 'Lid']);

  const aborted = createHierarchyContext({ group: 'location', lifecycle: 'active', request: async (url, { signal }) => {
    await new Promise(resolve => setTimeout(resolve, 5));
    if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    return serve(hierarchyService)(url, { signal });
  } });
  const loading = aborted.load(ROOT);
  aborted.invalidate();
  await loading;
  assert.equal(aborted.branch(ROOT), null);
  const controller = new AbortController();
  const searching = aborted.search('lid', { signal: controller.signal });
  controller.abort();
  assert.equal(await searching, null);
});

test('Expand all stays within its node and request budgets and says when it stopped early', async () => {
  const { hierarchyService, add } = build();
  for (let room = 0; room < 6; room++) {
    const box = add(`Box ${room}`, null, `Room ${room}`);
    for (let index = 0; index < 120; index++) add(`Thing ${room}.${index}`, box);
  }
  const client = await open(hierarchyService);
  // A graph-sized budget: the rows stay below the node limit and the result is partial.
  const graph = await open(hierarchyService);
  await graph.expandAll({ budget: GRAPH_NODE_LIMIT - 1 });
  assert.ok(graph.rows.value.length + 1 <= GRAPH_NODE_LIMIT, String(graph.rows.value.length));
  assert.equal(graph.progress.partial, true);
  assert.equal(graph.progress.running, false);
  // Collapse all closes everything and clears the partial notice.
  graph.collapseAll();
  await settle();
  assert.equal(graph.rows.value.length, 6);
  assert.equal(graph.progress.partial, false);

  // A request budget stops it as well.
  const counted = await open(hierarchyService);
  await counted.expandAll({ requestBudget: 3 });
  assert.equal(counted.progress.partial, true);
  assert.ok(counted.log.length <= 1 + 3, String(counted.log.length));

  // A small inventory opens completely, every page included.
  await client.expandAll();
  assert.equal(client.progress.partial, false);
  assert.equal(client.rows.value.filter(row => row.type === 'item').length, 6 * 121);
  assert.ok(!client.rows.value.some(row => row.type === 'more' || row.type === 'loading'));
});

test('damaged cycles are neither listed nor counted, and no read loops over them', async () => {
  const { db, hierarchyService, add } = build();
  add('Box', null, 'Hall');
  const a = add('Loop A', null, 'Hall');
  const b = add('Loop B', a);
  // The API refuses cycles; only a damaged database has one.
  db.prepare('UPDATE items SET parent_item_id = ? WHERE id = ?').run(b.id, a.id);
  assert.equal(hierarchyService.groups({}).total_items, 1);
  assert.equal(hierarchyService.search({ q: 'loop' }).page.total, 0);
  assert.throws(() => hierarchyService.children({ node: I(a.id) }), { code: 'HIERARCHY_NODE_NOT_FOUND' });
  const client = await open(hierarchyService);
  await client.expandAll();
  assert.deepEqual(names(client.rows.value), ['@Hall', GROUP, 'Box']);
});

// Graph view: the same rows laid out as nodes and parent -> child edges.
const graphNames = graph => graph.nodes.map(nameOf);
const edgeNames = graph => {
  const byKey = new Map(graph.nodes.map(entry => [entry.key, nameOf(entry)]));
  return graph.edges.map(edge => `${byKey.get(edge.from)} -> ${byKey.get(edge.to)}`);
};
const sample = () => [node(1, 'Box A', null, 'Home'), node(2, 'Camera Bag', 1), node(3, 'Nikon F80', 2), node(4, 'Nikon 50mm', 2),
  node(5, 'Cables', 1), node(6, 'Box B', null, 'KP Garage'), node(7, 'ThinkPad T460s', 6), node(8, 'Keyboard', null, 'Home'),
  node(9, 'Coffee mug')];
const HOME = 'location:home';
const sampleClient = async () => {
  const { db, hierarchyService } = build();
  seed(db, sample());
  return open(hierarchyService);
};

test('the graph draws the location nodes under the virtual root, with edges that follow the projection', async () => {
  assert.deepEqual(layoutGraph([]).nodes.map(entry => entry.key), [ROOT]);
  const client = await sampleClient();
  const collapsed = layoutGraph(client.rows.value);
  assert.deepEqual(graphNames(collapsed), ['[root]', '@Home', '@KP Garage', '@-']);
  assert.deepEqual(edgeNames(collapsed), ['[root] -> @Home', '[root] -> @KP Garage', '[root] -> @-']);
  assert.deepEqual(collapsed.nodes.slice(1).map(entry => [entry.type, entry.itemCount, entry.childCount]), [['location', 6, 2], ['location', 2, 1], ['location', 1, 1]]);

  await client.expandAll();
  const all = layoutGraph(client.rows.value);
  assert.deepEqual(edgeNames(all), ['[root] -> @Home', '@Home -> Box A', 'Box A -> Cables', 'Box A -> Camera Bag', 'Camera Bag -> Nikon 50mm',
    'Camera Bag -> Nikon F80', `@Home -> ${GROUP}`, `${GROUP} -> Keyboard`, '[root] -> @KP Garage',
    '@KP Garage -> Box B', 'Box B -> ThinkPad T460s', '[root] -> @-', `@- -> ${GROUP}`, `${GROUP} -> Coffee mug`]);
  for (const edge of all.edges) {
    const child = all.nodes.find(entry => entry.key === edge.to);
    if (edge.from.startsWith('item:')) assert.equal(I(child.item.parent_id), edge.from);
    else if (child.item) assert.equal(child.item.parent_id, null);
  }
  assert.equal(new Set(all.edges.map(edge => edge.to)).size, all.edges.length);
  const at = new Map(all.nodes.map(entry => [entry.key, entry.position]));
  for (const edge of all.edges) assert.ok(at.get(edge.to).x > at.get(edge.from).x);
  assert.equal(at.get(I(2)).y, (at.get(I(3)).y + at.get(I(4)).y) / 2);
  assert.equal(at.get(HOME).y, (at.get(I(1)).y + at.get(uncontainedKey('home')).y) / 2);
  // Graph nodes never overlap.
  for (const a of all.nodes) {
    for (const b of all.nodes) {
      if (a === b) continue;
      assert.ok(Math.abs(a.position.x - b.position.x) >= NODE_WIDTH || Math.abs(a.position.y - b.position.y) >= NODE_HEIGHT);
    }
  }
});

test('collapsing a graph branch removes its descendants and the layout is deterministic', async () => {
  const client = await sampleClient();
  for (const key of [HOME, I(1), I(2)]) await client.toggle(key);
  const open_ = layoutGraph(client.rows.value);
  assert.deepEqual(graphNames(open_), ['[root]', '@Home', 'Box A', 'Cables', 'Camera Bag', 'Nikon 50mm', 'Nikon F80', GROUP, '@KP Garage', '@-']);
  await client.toggle(I(1));
  const closed = layoutGraph(client.rows.value);
  assert.deepEqual(graphNames(closed), ['[root]', '@Home', 'Box A', GROUP, '@KP Garage', '@-']);
  assert.equal(closed.edges.length, closed.nodes.length - 1);
  assert.ok(closed.nodes.at(-1).position.y < open_.nodes.at(-1).position.y);
  await client.toggle(I(1));
  assert.deepEqual(layoutGraph(client.rows.value), open_);
});

test('a graph search reveals the nested match with its path and fits around it', async () => {
  const client = await sampleClient();
  const nikon = await client.find('f80');
  const graph = layoutGraph(client.rows.value);
  assert.deepEqual(graphNames(graph), ['[root]', '@Home', 'Box A', 'Camera Bag', 'Nikon F80']);
  assert.deepEqual(graphBounds(graph.nodes, nikon.matches), { ...graph.nodes.at(-1).position, width: NODE_WIDTH, height: NODE_HEIGHT });
  const garage = await client.find('garage');
  const garageGraph = layoutGraph(client.rows.value);
  assert.deepEqual(graphNames(garageGraph), ['[root]', '@KP Garage', 'Box B']);
  assert.ok(graphBounds(garageGraph.nodes, garage.matches));
  assert.deepEqual(fitViewport({ x: 0, y: 0, width: 240, height: 64 }, 1000, 500, 0.1), { x: 380, y: 218, zoom: 1 });
  assert.deepEqual(fitViewport({ x: 0, y: 0, width: 100000, height: 100000 }, 1000, 500, 0.1), { x: 50, y: 25, zoom: 0.1 });
});

test('a large inventory opens one bounded page per branch, so the graph limit holds', async () => {
  const { db, hierarchyService } = build();
  const items = Array.from({ length: 2000 }, (_, index) => node(index + 1, `Loose ${index}`, null, `Room ${index % 2}`));
  items.push(node(3000, 'Crate', null, 'Room 0'), ...Array.from({ length: 500 }, (_, index) => node(3001 + index, `Packed ${index}`, 3000)));
  seed(db, items);
  const client = await open(hierarchyService);
  assert.deepEqual(graphNames(layoutGraph(client.rows.value)), ['[root]', '@Room 0', '@Room 1']);
  assert.deepEqual(client.rows.value.map(row => row.itemCount), [1501, 1000]);
  await client.toggle('location:room 0');
  assert.deepEqual(names(client.rows.value), ['@Room 0', 'Crate', GROUP, '@Room 1']);
  await client.toggle(I(3000));
  await client.toggle(uncontainedKey('room 0'));
  // Two opened branches of 500 and 1,000 items show one page each and a Show more row.
  assert.equal(client.rows.value.length, 4 + 2 * PAGE_SIZE + 2);
  assert.ok(client.rows.value.length + 1 <= GRAPH_NODE_LIMIT);
  assert.deepEqual(client.rows.value.filter(row => row.type === 'more').map(row => row.remaining), [450, 950]);
});

test('each grouping keeps its own opened branches while Tree and Graph share them', async () => {
  const { hierarchyService } = catalogService();
  const log = [];
  const contexts = { location: createHierarchyContext({ group: 'location', lifecycle: 'active', request: serve(hierarchyService, log) }),
    category: createHierarchyContext({ group: 'category', lifecycle: 'active', request: serve(hierarchyService, log) }) };
  const view = ref(contexts.location);
  const search = shallowRef(null);
  const { rows, toggle, expandAll, collapseAll } = useHierarchyExpansion(view, search);
  await settle();
  toggle('location:kp garage');
  await settle();
  toggle(I(1));
  await settle();
  assert.deepEqual(names(rows.value).slice(0, 3), ['@Home', '@KP Garage', 'Box A']);
  assert.ok(rowByName(rows.value, 'Nikon F65'));

  view.value = contexts.category;
  await settle();
  assert.deepEqual(names(rows.value), ['#Accessories', '#Computer Equipment', '#Containers', '#Photography']);
  toggle(PHOTO);
  await settle();
  toggle(I(2));
  await settle();
  assert.deepEqual(names(rows.value).slice(3), ['#Photography', 'Camera', 'Lens', 'Nikon F65', 'Film Roll', 'Nikon 50mm']);

  // Back in Location the opened branches are there again, and nothing is fetched twice.
  const requests = log.length;
  view.value = contexts.location;
  await settle();
  assert.deepEqual(names(rows.value), ['@Home', '@KP Garage', 'Box A', 'Nikon F65', '@Office', '@-']);
  assert.equal(log.length, requests);
  // The Tree and the Graph render these same rows; switching between them is no data change at all.
  assert.deepEqual(layoutGraph(rows.value).nodes.slice(1).map(entry => entry.key), rows.value.map(row => row.key));
  view.value = contexts.category;
  await settle();
  collapseAll();
  assert.equal(rows.value.length, 4);
  await expandAll({ budget: 1000, requestBudget: 1000 });
  await settle();
  assert.equal(rows.value.length, 17);

  // A search keeps its own opened set; clearing it returns to the browsing branches.
  search.value = addSearchPage(emptySearch('film'), await contexts.category.search('film'));
  await nextTick();
  assert.deepEqual(names(rows.value), ['#Photography', 'Nikon F65', 'Film Roll']);
  search.value = null;
  await nextTick();
  assert.equal(rows.value.length, 17);
});

/*
  The server projections against the previous client projection (test/hierarchyReference.js, the
  rules the page computed before #121) on a synthetic inventory with skewed and missing locations,
  spelling variants, mixed-category containers, a deep chain, a wide crate, and retired items: every
  row, key, depth, parent, count, and metadata line must be the same, and so must searches.
*/
const legacyKey = key => (typeof key === 'number' ? I(key)
  : key.startsWith('uncontained:') ? uncontainedKey(key.slice('uncontained:'.length)) : key);
const comparable = (row, legacy) => ({
  key: legacy ? legacyKey(row.key) : row.key, type: row.type, depth: row.depth, parent: legacy ? legacyKey(row.parent) : row.parent,
  childCount: row.childCount, itemCount: row.itemCount ?? null, contentCount: row.contentCount ?? null,
  storedIn: row.storedIn?.id ?? null, group: row.group.key ? (legacy ? legacyKey(row.group.key) : row.group.key) : null,
  name: row.type === 'item' ? row.item.name : row.group.name ?? null,
  location: row.item?.effective_location ?? null
});

test('the paged API projects exactly like the previous whole-inventory client projection', async () => {
  const { db, itemService, hierarchyService } = build();
  fillHierarchy(db, { items: 700, seed: 11 });
  for (const lifecycle of ['active', 'all', 'retired']) {
    const flat = itemService.hierarchy({ lifecycle }).items;
    for (const group of ['location', 'category']) {
      const tree = (group === 'location' ? reference.buildLocationTree : reference.buildCategoryTree)(flat);
      const expected = reference.visibleRows(tree, reference.expandableKeys(tree)).map(row => comparable(row, true));
      const client = await open(hierarchyService, group, { lifecycle });
      await client.expandAll();
      const actual = client.rows.value.map(row => comparable(row, false));
      assert.equal(actual.length, expected.length, `${group} ${lifecycle}`);
      assert.deepEqual(actual, expected, `${group} ${lifecycle}`);
      assert.equal(client.context.state.totalItems, flat.length);

      for (const text of ['camera', 'КОРОБКА', 'room 1', 'deep level 4', 'category 0']) {
        const legacy = reference.searchTree(tree, text);
        const expectedSearch = reference.visibleRows(tree, legacy.expanded, legacy.visible).map(row => comparable(row, true));
        const body = hierarchyService.search({ group, lifecycle, q: text, limit: String(MAX_PAGE_SIZE) });
        let result = addSearchPage(emptySearch(text), JSON.parse(JSON.stringify(body)));
        for (let offset = MAX_PAGE_SIZE; result.hasMore; offset += MAX_PAGE_SIZE) {
          result = addSearchPage(result, JSON.parse(JSON.stringify(hierarchyService.search({ group, lifecycle, q: text, offset: String(offset), limit: String(MAX_PAGE_SIZE) }))));
        }
        assert.deepEqual(new Set([...result.matches]), new Set([...legacy.matches].map(legacyKey)), `${group} ${lifecycle} ${text}`);
        const rows = visibleRows(client.context, result.expanded, result).map(row => comparable(row, false));
        assert.deepEqual(rows, expectedSearch, `${group} ${lifecycle} ${text}`);
      }
    }
  }
});

test('the browsing API is read-only, signed-in, and readable by viewers and read tokens over HTTP', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-hierarchy-http-'));
  await provisionUser(dataDir, { username: 'hierarchy-viewer', password: 'viewer-password-1', role: 'viewer' });
  const { child, base, fetch: admin } = await startServer(dataDir);
  try {
    const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const category = await (await admin(`${base}/api/categories`, json('POST', { name: 'Tools' }))).json();
    const box = await (await admin(`${base}/api/items`, json('POST', { name: 'Tool box', category_id: category.id, location: 'Garage' }))).json();
    await admin(`${base}/api/items`, json('POST', { name: 'Hammer', category_id: category.id, parent_item_id: box.id }));
    const viewer = await signIn(base, { username: 'hierarchy-viewer', password: 'viewer-password-1' });
    const urls = ['/api/items/hierarchy/groups?group=location', `/api/items/hierarchy/children?node=item:${box.id}`,
      '/api/items/hierarchy/search?q=ham', `/api/items/hierarchy/groups?group=category&empty=include&lifecycle=all`,
      `/api/items/hierarchy/branches?node=item:${box.id}&node=location:garage`];
    for (const url of urls) {
      for (const reader of [admin, viewer]) assert.equal((await reader(`${base}${url}`)).status, 200, url);
      assert.equal((await fetch(`${base}${url}`)).status, 401, url);
    }
    const search = await (await viewer(`${base}/api/items/hierarchy/search?q=ham`)).json();
    assert.deepEqual(search.matches.map(match => match.path), [['location:garage', I(box.id)]]);
    assert.match(search.snapshot, /^[0-9a-f-]{36}:/);
    const refused = await viewer(`${base}/api/items/hierarchy/children?node=location:Garage`);
    assert.equal(refused.status, 400);
    assert.deepEqual(await refused.json(), { error: { code: 'HIERARCHY_NODE_INVALID', params: {} } });
    assert.equal((await viewer(`${base}/api/items/hierarchy/children?node=item:999999`)).status, 404);
    // A read token has the same access; nothing here accepts a write.
    const made = await (await admin(`${base}/api/security/tokens`, json('POST', { name: 'Reader', scopes: ['inventory:read'], expiresInDays: 30 }))).json();
    const bearer = url => fetch(`${base}${url}`, { headers: { Authorization: `Bearer ${made.token}` } });
    for (const url of urls) assert.equal((await bearer(url)).status, 200, url);
  } finally {
    await stopServer(child);
  }
});

/*
  Review regressions (#121): a paged search shows every match from a cold cache, the Graph's limit
  counts cached pages, a failed further page of groups keeps Retry, and the cache stays bounded.
*/
const keysOf = rows => rows.map(row => row.key);
const showsEvery = (rows, keys) => {
  const shown = new Set(keysOf(rows));
  return [...keys].filter(key => !shown.has(key));
};

test('from a cold cache a search shows every match behind more than a page of earlier siblings, in both projections', async () => {
  const { db, hierarchyService } = build();
  // Category: a matching category whose first page is 50 items that do not match, and a match after them.
  seed(db, [...Array.from({ length: 50 }, (_, index) => ({ ...node(index + 1, `A Part ${String(index).padStart(2, '0')}`), category_id: 1 })),
    { ...node(51, 'Z Camera'), category_id: 1 }, { ...node(52, 'Mug'), category_id: 2 }], { Camera: 1, Kitchen: 2 });
  const byCategory = await open(hierarchyService, 'category');
  const found = await byCategory.find('camera');
  assert.deepEqual([...found.matches], ['category:1', I(51)]);
  assert.equal(found.hasMore, false);
  assert.deepEqual(showsEvery(byCategory.rows.value, found.matches), []);
  // The match sits after the loaded page, which comes first, and nothing is listed or counted twice.
  const rows = byCategory.rows.value;
  assert.deepEqual(names(rows).slice(0, 2), ['#Camera', 'A Part 00']);
  assert.equal(names(rows).at(-1), 'Z Camera');
  assert.equal(new Set(keysOf(rows)).size, rows.length);
  assert.ok(!rows.some(row => row.type === 'more' || row.type === 'loading'));
  // The Graph draws the same rows, so it shows the match as well.
  assert.ok(layoutGraph(rows).nodes.some(graphNode => graphNode.key === I(51)));

  // Location: a matching container with 60 contents, one matching beyond its first page.
  seed(db, [node(1, 'Camera box', null, 'Hall'),
    ...Array.from({ length: 60 }, (_, index) => node(2 + index, `A Part ${String(index).padStart(2, '0')}`, 1)), node(62, 'Z Camera lens', 1)]);
  const byLocation = await open(hierarchyService, 'location');
  const result = await byLocation.find('camera');
  assert.deepEqual([...result.matches].sort(), [I(1), I(62)].sort());
  assert.deepEqual(showsEvery(byLocation.rows.value, result.matches), []);
  // The match counts as shown: the next page holds the other ten contents only.
  const more = byLocation.rows.value.find(row => row.type === 'more');
  assert.equal(more.remaining, 10);
  await byLocation.context.load(I(1), { more: true });
  await settle();
  const after = byLocation.rows.value;
  assert.equal(new Set(keysOf(after)).size, after.length);
  assert.equal(after.filter(row => row.key === I(62)).length, 1);
  assert.ok(!after.some(row => row.type === 'more'));
  assert.equal(after.filter(row => row.type === 'item' && row.parent === I(1)).length, 61);
});

test('the graph limit counts a cached multi-page branch and its open descendants, and rows never pass the view limit', async () => {
  const { db, hierarchyService } = build();
  const categories = { Bulk: 1 };
  for (let index = 0; index < 51; index++) categories[`Cat ${String(index).padStart(2, '0')}`] = index + 2;
  seed(db, [...Array.from({ length: 450 }, (_, index) => ({ ...node(index + 1, `Bulk ${index}`), category_id: 1 })),
    ...Array.from({ length: 51 }, (_, index) => ({ ...node(1000 + index, `Single ${index}`), category_id: index + 2 }))], categories);
  const GRAPH_ROWS = GRAPH_NODE_LIMIT - 1;
  // The Tree reads all 450 items of Bulk in nine pages, then closes it.
  const client = await open(hierarchyService, 'category');
  await client.toggle('category:1');
  while (client.rows.value.some(row => row.type === 'more' && row.branchKey === 'category:1')) { await client.context.load('category:1', { more: true }); await settle(); }
  assert.equal(client.context.branch('category:1').keys.length, 450);
  await client.toggle('category:1');
  // 51 groups and a Show more row: reopening Bulk adds every cached item, not one page.
  const bulk = client.rows.value.find(row => row.key === 'category:1');
  assert.equal(client.growthOf(bulk), 450);
  assert.ok(rowsWithPending(client.rows.value) + 1 + client.growthOf(bulk) > GRAPH_NODE_LIMIT, 'the page refuses to open it in the graph');

  // In the Graph the rows stop at the limit whatever opens, and nothing past it loads.
  const log = [];
  const graph = await open(hierarchyService, 'category', { log, rowLimit: () => GRAPH_ROWS });
  await graph.toggle('category:1');
  while (graph.context.branch('category:1').keys.length < 450) { await graph.context.load('category:1', { more: true }); await settle(); }
  assert.equal(graph.rows.value.length, GRAPH_ROWS);
  assert.equal(graph.rows.value.truncated, true);
  assert.ok(layoutGraph(graph.rows.value).nodes.length <= GRAPH_NODE_LIMIT);
  // Expand all within the graph budget opens nothing it cannot show.
  await graph.collapseAll();
  await graph.toggle('category:2');
  await graph.expandAll({ budget: GRAPH_ROWS });
  assert.ok(graph.rows.value.length <= GRAPH_ROWS, String(graph.rows.value.length));
  assert.equal(graph.progress.partial, true);
  assert.ok(!graph.rows.value.find(row => row.key === 'category:1').expanded, 'the cached 450 items stay closed');
});

test('a failed further page of groups keeps the groups shown and a Retry row, and Retry loads it', async () => {
  const { db, hierarchyService } = build();
  seed(db, Array.from({ length: 60 }, (_, index) => node(index + 1, `Thing ${index}`, null, `Room ${String(index).padStart(2, '0')}`)));
  let fail = true;
  const request = async (url, options) => {
    if (fail && url.includes('/groups?') && url.includes('offset=50')) throw Object.assign(new Error('Network down'), { code: 'REQUEST_FAILED' });
    return serve(hierarchyService)(url, options);
  };
  const client = await open(hierarchyService, 'location', { request });
  assert.equal(client.rows.value.at(-1).type, 'more');
  await client.context.load(ROOT, { more: true });
  await settle();
  const rows = client.rows.value;
  assert.equal(rows.filter(row => row.type === 'location').length, PAGE_SIZE);
  assert.deepEqual([rows.at(-1).type, rows.at(-1).branchKey, rows.at(-1).error, rows.at(-1).depth], ['error', ROOT, 'Network down', 0]);
  fail = false;
  await client.context.load(ROOT, { more: true });
  await settle();
  assert.equal(client.rows.value.filter(row => row.type === 'location').length, 60);
  assert.ok(!client.rows.value.some(row => row.type === 'error' || row.type === 'more'));
});

test('the cache drops closed branches past its node budget and keeps every open one whole', async () => {
  const { db, hierarchyService } = build();
  const boxes = 120;
  const items = Array.from({ length: boxes }, (_, index) => node(index + 1, `Box ${String(index).padStart(3, '0')}`, null, 'Hall'));
  for (let box = 1; box <= boxes; box++) {
    for (let index = 0; index < 50; index++) items.push(node(1000 + box * 100 + index, `Part ${box}.${index}`, box));
  }
  seed(db, items);
  const log = [];
  const client = await open(hierarchyService, 'location', { log });
  await client.toggle('location:hall');
  // Every box is read once, as repeated browsing would: far more nodes than the budget.
  await client.context.loadMany(Array.from({ length: boxes }, (_, index) => I(index + 1)));
  assert.ok(client.context.size() > MAX_CACHED_NODES);
  // The next change of the rows trims the cache around what is open.
  await client.toggle(I(1));
  assert.ok(client.context.size() <= MAX_CACHED_NODES, String(client.context.size()));
  assert.equal(client.context.branch(I(1)).keys.length, 50);
  assert.equal(client.context.branch('location:hall').keys.length, PAGE_SIZE);
  assert.equal(client.context.branch(I(2)), null);
  assert.deepEqual(names(client.rows.value).slice(0, 3), ['@Hall', 'Box 000', 'Part 1.0']);
  // A dropped branch loads again when it is opened.
  const before = log.length;
  await client.toggle(I(2));
  assert.equal(log.length, before + 1);
  assert.equal(client.context.branch(I(2)).keys.length, 50);
});

test('the item list of a category pages through exactly the items the category summary counts (#118)', () => {
  const { db, itemService, hierarchyService } = build();
  seed(db, catalog(), CATEGORIES);
  db.prepare("UPDATE items SET lifecycle_status = 'retired', retired_at = '2026-01-01T00:00:00.000Z' WHERE id IN (SELECT id FROM items WHERE parent_item_id IS NULL ORDER BY id LIMIT 2)").run();
  for (const lifecycle of ['active', 'retired', 'all']) {
    const summary = hierarchyService.groups({ group: 'category', empty: 'include', lifecycle, limit: '200' });
    assert.equal(summary.nodes.length, Object.keys(CATEGORIES).length);
    for (const category of summary.nodes) {
      const id = parseNodeKey(category.key).id;
      const seen = [];
      for (let page = 1; ; page++) {
        const body = itemService.list({ categoryId: String(id), lifecycle, pageSize: '2', page: String(page) });
        assert.equal(body.pagination.total, category.item_count, `${lifecycle} ${category.name}`);
        seen.push(...body.items.map(entry => entry.id));
        assert.ok(body.items.every(entry => entry.category_id === id));
        if (page >= body.pagination.pages) break;
      }
      // Every member once, across pages, whether it is stored inside another item or not.
      assert.equal(seen.length, category.item_count);
      assert.equal(new Set(seen).size, seen.length);
    }
  }
});

/*
  Follow-up review (#121): the row limit never hides a returned match behind other rows, and the
  cache stays within its budget however wide and deep the open branches are.
*/
const fitsAsTree = rows => {
  const shown = new Set(rows.map(row => row.key));
  return rows.every(row => row.parent === ROOT || shown.has(row.parent));
};

test('a warm cache never crowds a match out of the graph: matches and their paths come first', async () => {
  const { db, hierarchyService } = build();
  seed(db, [...Array.from({ length: 550 }, (_, index) => ({ ...node(index + 1, `A Part ${String(index).padStart(3, '0')}`), category_id: 1 })),
    { ...node(600, 'Z Camera'), category_id: 1 }, { ...node(601, 'Mug'), category_id: 2 }], { Camera: 1, Kitchen: 2 });
  const limit = ref(TREE_ROW_LIMIT);
  const client = await open(hierarchyService, 'category', { rowLimit: () => limit.value });
  // The Tree reads 550 items of Camera through Show more, then closes it.
  await client.toggle('category:1');
  while (client.context.branch('category:1').keys.length < 550) { await client.context.load('category:1', { more: true }); await settle(); }
  await client.toggle('category:1');
  // The Graph, then a search that returns both matches.
  limit.value = GRAPH_NODE_LIMIT - 1;
  const result = await client.find('camera');
  assert.deepEqual([...result.matches], ['category:1', I(600)]);
  assert.equal(result.hasMore, false);
  const rows = client.rows.value;
  assert.deepEqual(showsEvery(rows, result.matches), []);
  assert.equal(rows.length, GRAPH_NODE_LIMIT - 1);
  assert.equal(rows.truncated, true);
  assert.deepEqual([rows.shownMatches, rows.hiddenMatches], [2, 0]);
  assert.ok(fitsAsTree(rows));
  assert.equal(layoutGraph(rows).nodes.length, GRAPH_NODE_LIMIT);
  // The other contents fill the room left, in tree order: the first parts, then the match.
  assert.deepEqual(names(rows).slice(0, 3), ['#Camera', 'A Part 000', 'A Part 001']);
  assert.equal(names(rows).at(-1), 'Z Camera');
});

test('a cold search whose matching groups would fill the graph still shows every other match', async () => {
  const { db, hierarchyService } = build();
  const categories = { Zeta: 100 };
  const items = [{ ...node(5000, 'Camera strap'), category_id: 100 }];
  for (let group = 0; group < 12; group++) {
    categories[`Camera ${String(group).padStart(2, '0')}`] = group + 1;
    for (let index = 0; index < 60; index++) items.push({ ...node(group * 100 + index + 1, `Part ${group}.${index}`), category_id: group + 1 });
  }
  seed(db, items, categories);
  const client = await open(hierarchyService, 'category', { rowLimit: () => GRAPH_NODE_LIMIT - 1 });
  const result = await client.find('camera');
  assert.equal(result.matches.size, 13);
  const rows = client.rows.value;
  // Twelve open groups of 50 loaded items each would pass the limit; the strap and its group still show.
  assert.equal(rows.truncated, true);
  assert.ok(rows.length <= GRAPH_NODE_LIMIT - 1);
  assert.deepEqual(showsEvery(rows, result.matches), []);
  assert.ok(names(rows).includes('#Zeta'));
  assert.ok(fitsAsTree(rows));

  // When the matches and their paths alone pass the limit, the rows say how many are shown.
  const tight = await open(hierarchyService, 'category', { rowLimit: () => 6 });
  await tight.find('camera');
  const few = tight.rows.value;
  assert.equal(few.length, 6);
  assert.deepEqual([few.shownMatches, few.hiddenMatches], [6, 7]);
  assert.ok(fitsAsTree(few));
});

test('the cache stays within its budget while nested wide branches are paged, and paging stays coherent', async () => {
  const { db, hierarchyService } = build();
  const LAYERS = 4;
  const WIDTH = 2900;
  const layerId = layer => layer * 10000;
  const items = [];
  for (let layer = 1; layer <= LAYERS; layer++) {
    items.push(node(layerId(layer), `0 Layer ${layer}`, layer === 1 ? null : layerId(layer - 1), layer === 1 ? 'Hall' : null));
    const parts = layer === LAYERS ? WIDTH : WIDTH - 1;
    for (let index = 0; index < parts; index++) items.push(node(layerId(layer) + index + 1, `Part ${layer}.${String(index).padStart(4, '0')}`, layerId(layer)));
  }
  seed(db, items);
  const client = await open(hierarchyService);
  const sizes = [];
  const moreOf = key => client.rows.value.find(row => row.type === 'more' && row.branchKey === key);
  await client.toggle('location:hall');
  for (let layer = 1; layer <= LAYERS; layer++) {
    const key = I(layerId(layer));
    await client.toggle(key);
    // Page the layer through its visible Show more row, as a user would.
    while (moreOf(key)) {
      await client.context.load(key, { more: true });
      await settle();
      assert.ok(client.context.size() <= MAX_CACHED_NODES, `layer ${layer}: ${client.context.size()}`);
      assert.ok(fitsAsTree(client.rows.value));
      assert.ok(client.rows.value.every(row => row.type !== 'item' || client.context.node(row.key)));
    }
    sizes.push(client.context.size());
  }
  assert.ok(Math.max(...sizes) <= MAX_CACHED_NODES, sizes.join(', '));
  // The deepest layer is complete on screen; the outer ones were cut back to what was shown.
  assert.equal(client.context.branch(I(layerId(LAYERS))).keys.length, WIDTH);
  assert.ok(client.context.branch(I(layerId(1))).keys.length < WIDTH);

  // Closing the inner layers brings the outer layer's Show more back, and paging it continues where
  // the kept part ends: no gap, no repeat, every child once.
  await client.toggle(I(layerId(2)));
  const outer = I(layerId(1));
  while (moreOf(outer)) { await client.context.load(outer, { more: true }); await settle(); }
  const keys = client.context.branch(outer).keys;
  assert.equal(keys.length, WIDTH);
  assert.equal(new Set(keys).size, WIDTH);
  assert.ok(client.context.size() <= MAX_CACHED_NODES);
});

/*
  The two-level groupings (#122): Location → Category and Category → Location. The fixture has a
  category spread across locations, a location holding several categories, two categories whose
  names differ only in letter case, normalized location spellings, a nested item with its own saved location, an
  intervening container of another category, same-category nesting, and items without a location.
*/
// Фото and ФОТО are two categories: SQLite keeps names unique ignoring ASCII case only, and search folds both alike.
const PAIR_CATEGORIES = { 'Фото': 1, Containers: 2, Tools: 4, 'ФОТО': 5 };
const pairCatalog = () => [
  { ...node(1, 'Box A', null, 'Garage'), category_id: 2 },
  { ...node(2, 'Nikon F65', 1), category_id: 1 },
  { ...node(3, 'Nikon 50mm', 2), category_id: 1 },
  { ...node(4, 'Camera Bag', 2), category_id: 2 },
  { ...node(5, 'Lens', 4), category_id: 1 },
  { ...node(6, 'Drill', null, 'Garage '), category_id: 4 },
  { ...node(7, 'Bit', 6, 'Attic'), category_id: 4 },
  { ...node(8, 'Tripod', null, 'Attic'), category_id: 1 },
  { ...node(9, 'Old Flash', null, 'GARAGE'), category_id: 5 },
  { ...node(10, 'Flash Gun'), category_id: 1 },
  { ...node(11, 'Spare Bag', null, '   '), category_id: 2 }
];
const pairService = () => {
  const built = build();
  seed(built.db, pairCatalog(), PAIR_CATEGORIES);
  return built;
};
const GARAGE = locationKey('garage');
const LC = 'location-category';
// The translate function of the row names and lines of these tests.
const pairT = (key, params) => ({ 'hierarchy.noLocation': 'No location', 'hierarchy.groupIn': `${params?.name} — ${params?.group}`,
  'hierarchy.storedIn': `Stored inside: ${params?.name}` })[key] ?? key;
const CL = 'category-location';

test('two-level keys nest a category in a location or a location in a category, and are validated', () => {
  assert.equal(pairKey(LC, 'garage', 1), 'location:garage/category:1');
  assert.equal(pairKey(CL, 'garage', 1), 'category:1/location:garage');
  assert.equal(pairKey(LC, '', 3), 'location:/category:3');
  assert.equal(pairKey(CL, 'a/b', 3), 'category:3/location:a%2Fb');
  assert.deepEqual(parseNodeKey('location:garage/category:1'), { type: 'pair', group: LC, location: 'garage', id: 1 });
  assert.deepEqual(parseNodeKey('category:1/location:a%2Fb'), { type: 'pair', group: CL, location: 'a/b', id: 1 });
  assert.deepEqual(parseNodeKey('category:7/location:'), { type: 'pair', group: CL, location: '', id: 7 });
  for (const key of ['location:garage/category:x', 'category:1/location:Garage', 'location:a/item:1', 'item:1/location:a',
    'category:1/category:2', 'location:a/location:b', 'location:a/category:1/item:2', 'category:1/uncontained']) {
    assert.equal(parseNodeKey(key), null, key);
  }
});

test('Location → Category nests each location\'s categories by id, with every item once under its own pair', async () => {
  const { hierarchyService } = pairService();
  const client = await open(hierarchyService, LC);
  assert.deepEqual(names(client.rows.value), ['@Attic', '@Garage', '@-']);
  assert.deepEqual(client.rows.value.map(row => [row.itemCount, row.childCount]), [[1, 1], [8, 4], [2, 2]]);
  assert.equal(client.context.state.totalItems, 11);
  await client.expandAll();
  const rows = client.rows.value;
  assert.deepEqual(names(rows), ['@Attic', '#Фото', 'Tripod', '@Garage', '#Containers', 'Box A', 'Camera Bag', '#Tools', 'Drill', 'Bit',
    '#Фото', 'Lens', 'Nikon F65', 'Nikon 50mm', '#ФОТО', 'Old Flash', '@-', '#Containers', 'Spare Bag', '#Фото', 'Flash Gun']);
  // Categories named alike stay two groups, keyed by id and path-scoped under their location.
  assert.deepEqual(rows.filter(row => row.parent === GARAGE).map(row => row.key),
    ['location:garage/category:2', 'location:garage/category:4', 'location:garage/category:1', 'location:garage/category:5']);
  assert.deepEqual(rows.filter(row => row.parent === GARAGE).map(row => [row.itemCount, row.childCount]), [[2, 2], [2, 1], [3, 2], [1, 1]]);
  // Every item appears exactly once, and the group counts add up to the items of the view.
  const items = rows.filter(row => row.type === 'item').map(row => row.item.id);
  assert.deepEqual([...items].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(rows.filter(row => row.depth === 0).reduce((sum, row) => sum + row.itemCount, 0), 11);
  for (const outer of rows.filter(row => row.depth === 0)) {
    assert.equal(rows.filter(row => row.parent === outer.key).reduce((sum, row) => sum + row.itemCount, 0), outer.itemCount);
  }
  // The effective location places a nested item, never its own saved text: Bit is in the Garage.
  assert.equal(rowByName(rows, 'Bit').parent, I(6));
  assert.equal(rowByName(rows, 'Bit').item.effective_location, 'Garage ');
  // Direct same-category nesting stays; a container of another category is metadata only, never inferred past.
  assert.equal(rowByName(rows, 'Nikon 50mm').parent, I(2));
  assert.equal(rowByName(rows, 'Lens').parent, 'location:garage/category:1');
  assert.deepEqual(rowByName(rows, 'Lens').storedIn, { id: 4, uuid: 'u4', name: 'Camera Bag' });
  assert.deepEqual(rowByName(rows, 'Nikon F65').storedIn, { id: 1, uuid: 'u1', name: 'Box A' });
  assert.equal(rowByName(rows, 'Nikon F65').contentCount, 1);
  assert.equal(rowByName(rows, 'Nikon F65').item.children_count, 2);
  assert.equal(rowByName(rows, 'Box A').childCount, 0);
  assert.ok(!rows.some(row => row.type === 'uncontained'));
  // A nested group is announced with its outer group; its own row shows only its name.
  assert.deepEqual(rows.filter(row => row.type !== 'item').map(row => rowName(row, pairT)), ['Attic', 'Фото — Attic', 'Garage',
    'Containers — Garage', 'Tools — Garage', 'Фото — Garage', 'ФОТО — Garage', 'No location',
    'Containers — No location', 'Фото — No location']);
  // The category is left out of an item's line under a category group, at either level.
  assert.equal(itemMeta(rowByName(rows, 'Lens'), pairT), 'Garage · Stored inside: Camera Bag');
});

test('Category → Location nests each category\'s locations, named and ordered as in the Location grouping', async () => {
  const { hierarchyService } = pairService();
  const client = await open(hierarchyService, CL);
  assert.deepEqual(client.rows.value.map(row => row.key), ['category:2', 'category:4', 'category:1', 'category:5']);
  assert.deepEqual(client.rows.value.map(row => [row.itemCount, row.childCount]), [[3, 2], [2, 1], [5, 3], [1, 1]]);
  await client.expandAll();
  const rows = client.rows.value;
  assert.deepEqual(names(rows), ['#Containers', '@Garage', 'Box A', 'Camera Bag', '@-', 'Spare Bag', '#Tools', '@Garage', 'Drill', 'Bit',
    '#Фото', '@Attic', 'Tripod', '@Garage', 'Lens', 'Nikon F65', 'Nikon 50mm', '@-', 'Flash Gun', '#ФОТО', '@Garage', 'Old Flash']);
  assert.deepEqual(rows.filter(row => row.parent === 'category:1').map(row => row.key),
    ['category:1/location:attic', 'category:1/location:garage', 'category:1/location:']);
  assert.equal(rowName(rows.find(row => row.key === 'category:1/location:'), pairT), 'No location — Фото');
  assert.equal(itemMeta(rowByName(rows, 'Lens'), pairT), 'Garage · Stored inside: Camera Bag');
  // The category groups count exactly what the Category grouping and the category item list count (#118).
  const category = hierarchyService.groups({ group: 'category' }).nodes;
  assert.deepEqual(rows.filter(row => row.depth === 0).map(row => [row.key, row.itemCount]), category.map(entry => [entry.key, entry.item_count]));
  const located = hierarchyService.groups({ group: LC }).nodes;
  const location = hierarchyService.groups({ group: 'location' }).nodes;
  assert.deepEqual(located.map(entry => [entry.key, entry.name, entry.item_count]), location.map(entry => [entry.key, entry.name, entry.item_count]));
});

test('two-level search finds items, locations, and categories at either level with their full paths', async () => {
  const { hierarchyService } = pairService();
  const lens = hierarchyService.search({ group: LC, q: 'nikon 50' });
  assert.deepEqual(lens.matches, [{ key: I(3), path: [GARAGE, 'location:garage/category:1', I(2)] }]);
  assert.deepEqual(lens.nodes.map(entry => entry.key), [GARAGE, 'location:garage/category:1', I(2), I(3)]);
  // Across a container of another category the path stops at the pair: no skipped parent is inferred.
  assert.deepEqual(hierarchyService.search({ group: CL, q: 'lens' }).matches, [{ key: I(5), path: ['category:1', 'category:1/location:garage'] }]);
  // A category name matches its group under every location, each in context.
  const photo = hierarchyService.search({ group: LC, q: 'фото' });
  assert.deepEqual(photo.matches.map(match => [match.key, match.path]), [
    ['location:attic/category:1', ['location:attic']], ['location:garage/category:1', [GARAGE]],
    ['location:garage/category:5', [GARAGE]], ['location:/category:1', ['location:']]]);
  assert.equal(photo.page.total, 4);
  const garage = hierarchyService.search({ group: CL, q: 'GARAGE' });
  assert.deepEqual(garage.matches.map(match => match.key),
    ['category:2/location:garage', 'category:4/location:garage', 'category:1/location:garage', 'category:5/location:garage']);
  assert.deepEqual(hierarchyService.search({ group: LC, q: 'garage' }).matches, [{ key: GARAGE, path: [] }]);
  // The No location label is interface text and never matches.
  assert.equal(hierarchyService.search({ group: CL, q: 'no location' }).page.total, 0);

  // On the page a matching nested group opens one level with its loaded contents; a matching item stays closed.
  const client = await open(hierarchyService, LC);
  await client.find('old');
  assert.deepEqual(names(client.rows.value), ['@Garage', '#ФОТО', 'Old Flash']);
  await client.find('ФОТО');
  assert.deepEqual(names(client.rows.value), ['@Attic', '#Фото', 'Tripod', '@Garage', '#Фото', 'Lens', 'Nikon F65',
    '#ФОТО', 'Old Flash', '@-', '#Фото', 'Flash Gun']);
  // A lifecycle view searches only its own items.
  assert.equal(hierarchyService.search({ group: CL, lifecycle: 'retired', q: 'nikon' }).page.total, 0);
});

test('two-level branches are paged, bounded, batched, and validated like the other groupings', () => {
  const { db, hierarchyService } = pairService();
  const insert = db.prepare('INSERT INTO items (uuid, name, category_id, location) VALUES (?, ?, 4, ?)');
  for (let index = 0; index < 120; index++) insert.run(`w${index}`, index % 2 ? 'Same' : 'Wrench', index % 3 ? 'Garage' : 'garage');
  for (const [group, node] of [[LC, 'location:garage/category:4'], [CL, 'category:4/location:garage']]) {
    const seen = [];
    let total;
    for (let offset = 0; ; offset += 50) {
      const body = hierarchyService.children({ group, node, offset: String(offset), limit: '50' });
      seen.push(...body.nodes.map(entry => entry.id));
      total = body.page.total;
      if (!body.page.has_more) break;
    }
    assert.equal(total, 121);
    assert.equal(new Set(seen).size, 121);
    // A page past the end is empty but still counts the group.
    assert.deepEqual(hierarchyService.children({ group, node, offset: '500', limit: '10' }).page, { offset: 500, limit: 10, total: 121, has_more: false });
    const groups = hierarchyService.groups({ group }).nodes;
    const keys = [...groups.map(entry => entry.key), ...groups.flatMap(entry => hierarchyService.children({ group, node: entry.key }).nodes.map(child => child.key)), I(2), I(6)];
    const body = hierarchyService.branches({ group, node: keys, limit: '7' });
    for (const branch of body.branches) {
      const alone = hierarchyService.children({ group, node: branch.node, limit: '7' });
      assert.deepEqual(branch.nodes, alone.nodes, branch.node);
      assert.deepEqual(branch.page, alone.page, branch.node);
    }
  }
  const refused = (group, node, code) => assert.throws(() => hierarchyService.children({ group, node }), { code }, `${group} ${node}`);
  refused(LC, 'category:1', 'HIERARCHY_NODE_INVALID');
  refused(LC, 'location:garage/uncontained', 'HIERARCHY_NODE_INVALID');
  refused(LC, 'category:1/location:garage', 'HIERARCHY_NODE_INVALID');
  refused(CL, 'location:garage', 'HIERARCHY_NODE_INVALID');
  refused(CL, 'location:garage/category:1', 'HIERARCHY_NODE_INVALID');
  refused('category', 'location:garage/category:1', 'HIERARCHY_NODE_INVALID');
  refused('location', 'category:1/location:garage', 'HIERARCHY_NODE_INVALID');
  refused(LC, 'location:nowhere', 'HIERARCHY_NODE_NOT_FOUND');
  refused(LC, 'location:attic/category:2', 'HIERARCHY_NODE_NOT_FOUND');
  refused(CL, 'category:99', 'HIERARCHY_NODE_NOT_FOUND');
  refused(CL, 'category:1/location:nowhere', 'HIERARCHY_NODE_NOT_FOUND');
  assert.throws(() => hierarchyService.branches({ group: LC, node: ['location:garage', 'location:attic/category:2'] }), { code: 'HIERARCHY_NODE_NOT_FOUND' });
  assert.throws(() => hierarchyService.branches({ group: CL, node: ['category:1', 'location:garage'] }), { code: 'HIERARCHY_NODE_INVALID' });
  assert.throws(() => hierarchyService.groups({ group: 'location-tools' }), { code: 'HIERARCHY_GROUP_INVALID' });
  // A lifecycle view lists only its items, and an empty view has no groups.
  assert.deepEqual(hierarchyService.groups({ group: CL, lifecycle: 'retired' }).nodes, []);
});

test('two-level reads are a fixed number of statements, and a pair page never walks the whole forest', () => {
  const statementsOf = (db, work) => {
    const prepare = db.prepare.bind(db);
    const seen = [];
    db.prepare = sql => { seen.push(sql); return prepare(sql); };
    try { work(); } finally { db.prepare = prepare; }
    return seen;
  };
  const counts = [];
  for (const size of [60, 600]) {
    const { db, hierarchyService } = build();
    fillHierarchy(db, { items: size, seed: 3 });
    const before = db.prepare('SELECT id, parent_item_id, location, updated_at FROM items ORDER BY id').all();
    const reads = [];
    for (const group of [LC, CL]) {
      const outer = hierarchyService.groups({ group }).nodes;
      const largest = [...outer].sort((a, b) => b.item_count - a.item_count)[0];
      const pairs = hierarchyService.children({ group, node: largest.key, limit: '200' }).nodes;
      const pair = [...pairs].sort((a, b) => b.item_count - a.item_count)[0];
      reads.push(
        statementsOf(db, () => hierarchyService.groups({ group })).length,
        statementsOf(db, () => hierarchyService.children({ group, node: largest.key })).length,
        statementsOf(db, () => hierarchyService.children({ group, node: pair.key })).length,
        statementsOf(db, () => hierarchyService.branches({ group, node: [...outer.slice(0, 5), ...pairs.slice(0, 20)].map(entry => entry.key) })).length,
        statementsOf(db, () => hierarchyService.search({ group, q: 'e', limit: '200' })).length
      );
      assert.ok(!statementsOf(db, () => hierarchyService.children({ group, node: pair.key })).some(sql => /WITH RECURSIVE roots/.test(sql)));
    }
    counts.push(reads);
    assert.deepEqual(db.prepare('SELECT id, parent_item_id, location, updated_at FROM items ORDER BY id').all(), before);
  }
  assert.deepEqual(counts[0], counts[1]);
  assert.ok(counts[0].every(count => count <= 7), JSON.stringify(counts[0]));
});

/*
  The two-level projections against an independent derivation from the legacy flat endpoint: every
  reachable item in the group of its effective location and category, under its parent only when
  both share the category, sorted as the other groupings sort; and every search match shown with
  exactly its path in the fully opened tree.
*/
function expectedPairRows(flat, group) {
  const names = new Map(reference.buildLocationTree(flat).groups.map(entry => [normalizeLocation(entry.branches[0]?.effective_location ?? entry.leaves[0]?.effective_location), entry.name]));
  const categoryTree = reference.buildCategoryTree(flat);
  const sort = list => list.sort((a, b) => (a.name === null) - (b.name === null) || (a.name ?? '').localeCompare(b.name ?? '') || (a.key < b.key ? -1 : 1));
  const outer = new Map();
  for (const entry of flat) {
    if (!categoryTree.groupOf.has(entry.id)) continue;
    const location = normalizeLocation(entry.effective_location);
    const locationGroup = { key: locationKey(location), type: 'location', name: names.get(location) ?? null };
    const categoryGroup = { key: categoryKey(entry.category_id), type: 'category', name: entry.category_name };
    const [first, second] = group === LC ? [locationGroup, categoryGroup] : [categoryGroup, locationGroup];
    if (!outer.has(first.key)) outer.set(first.key, { ...first, itemCount: 0, pairs: new Map() });
    const top = outer.get(first.key);
    const key = pairKey(group, location, entry.category_id);
    if (!top.pairs.has(key)) top.pairs.set(key, { ...second, key, itemCount: 0, roots: [] });
    top.itemCount += 1;
    top.pairs.get(key).itemCount += 1;
    if (!categoryTree.parentOf.has(entry.id)) top.pairs.get(key).roots.push(entry);
  }
  const rows = [];
  const walk = (entry, depth, parent, owner) => {
    const contents = categoryTree.children.get(entry.id) ?? [];
    const storedIn = entry.parent_id !== null && entry.parent_id !== categoryTree.parentOf.get(entry.id) ? entry.parent_id : null;
    rows.push({ key: I(entry.id), type: 'item', depth, parent, childCount: contents.length, itemCount: null, contentCount: contents.length,
      storedIn, group: owner, name: entry.name, location: entry.effective_location });
    for (const child of contents) walk(child, depth + 1, I(entry.id), owner);
  };
  for (const top of sort([...outer.values()])) {
    const pairs = sort([...top.pairs.values()]);
    rows.push({ key: top.key, type: top.type, depth: 0, parent: ROOT, childCount: pairs.length, itemCount: top.itemCount, contentCount: null,
      storedIn: null, group: top.key, name: top.name, location: null });
    for (const pair of pairs) {
      rows.push({ key: pair.key, type: pair.type, depth: 1, parent: top.key, childCount: pair.roots.length, itemCount: pair.itemCount,
        contentCount: null, storedIn: null, group: pair.key, name: pair.name, location: null });
      for (const root of pair.roots) walk(root, 2, pair.key, pair.key);
    }
  }
  return rows;
}

test('both two-level projections match an independent derivation, in every lifecycle view and search', async () => {
  const { db, itemService, hierarchyService } = build();
  fillHierarchy(db, { items: 700, seed: 11 });
  for (const lifecycle of ['active', 'all', 'retired']) {
    const flat = itemService.hierarchy({ lifecycle }).items;
    for (const group of [LC, CL]) {
      const expected = expectedPairRows(flat, group);
      const client = await open(hierarchyService, group, { lifecycle });
      await client.expandAll();
      const actual = client.rows.value.map(row => comparable(row, false));
      assert.equal(actual.length, expected.length, `${group} ${lifecycle}`);
      assert.deepEqual(actual, expected, `${group} ${lifecycle}`);
      assert.equal(client.context.state.totalItems, flat.length);

      const parentOf = new Map(expected.map(row => [row.key, row.parent]));
      for (const text of ['camera', 'КОРОБКА', 'room 1', 'deep level 4', 'category 0']) {
        const folded = text.toLowerCase();
        let result = emptySearch(text);
        for (let offset = 0; offset === 0 || result.hasMore; offset += MAX_PAGE_SIZE) {
          result = addSearchPage(result, JSON.parse(JSON.stringify(hierarchyService.search({ group, lifecycle, q: text, offset: String(offset), limit: String(MAX_PAGE_SIZE) }))));
        }
        const wanted = expected.filter(row => row.name !== null && row.name.toLowerCase().includes(folded)).map(row => row.key);
        assert.deepEqual(new Set(result.matches), new Set(wanted), `${group} ${lifecycle} ${text}`);
        // Every match is shown under exactly the path it has in the opened tree.
        const rows = visibleRows(client.context, result.expanded, result);
        const shownParent = new Map(rows.map(row => [row.key, row.parent]));
        for (const key of wanted) {
          for (let at = key; at !== ROOT; at = parentOf.get(at)) assert.equal(shownParent.get(at), parentOf.get(at), `${group} ${lifecycle} ${text} ${key}`);
        }
      }
    }
  }
});

test('all four groupings keep their own opened branches, and Tree and Graph share them', async () => {
  const { hierarchyService } = pairService();
  const log = [];
  const contexts = Object.fromEntries(['location', 'category', LC, CL].map(group =>
    [group, createHierarchyContext({ group, lifecycle: 'active', request: serve(hierarchyService, log) })]));
  const view = ref(contexts[LC]);
  const { rows, toggle } = useHierarchyExpansion(view, shallowRef(null));
  await settle();
  toggle(GARAGE);
  await settle();
  toggle('location:garage/category:1');
  await settle();
  const opened = names(rows.value);
  assert.deepEqual(opened, ['@Attic', '@Garage', '#Containers', '#Tools', '#Фото', 'Lens', 'Nikon F65', '#ФОТО', '@-']);
  view.value = contexts[CL];
  await settle();
  assert.deepEqual(names(rows.value), ['#Containers', '#Tools', '#Фото', '#ФОТО']);
  toggle('category:4');
  await settle();
  for (const group of ['location', 'category']) {
    view.value = contexts[group];
    await settle();
    assert.ok(rows.value.every(row => row.depth === 0), group);
  }
  const requests = log.length;
  view.value = contexts[LC];
  await settle();
  assert.deepEqual(names(rows.value), opened);
  assert.deepEqual(layoutGraph(rows.value).nodes.slice(1).map(entry => entry.key), rows.value.map(row => row.key));
  view.value = contexts[CL];
  await settle();
  assert.deepEqual(names(rows.value), ['#Containers', '#Tools', '@Garage', '#Фото', '#ФОТО']);
  assert.equal(log.length, requests);
});

/*
  Row keys name Tree rows and Graph nodes and edges, so the status row of a branch must never take the
  key of a node. Location text may hold any character, so a location spelled like a status suffix of
  another branch is a node of its own.
*/
test('status rows never share a key with a node, whatever the location text', async () => {
  const items = [...Array.from({ length: PAGE_SIZE + 1 }, (_, index) => ({ ...node(index + 1, `Part ${index}`, null, 'Garage'), category_id: 3 })),
    { ...node(100, 'Odd', null, 'Garage#more'), category_id: 3 }, { ...node(101, 'Odder', null, 'garage/uncontained'), category_id: 3 },
    // Each part holds a piece, so in the Location grouping the parts are containers listed by the location itself.
    ...Array.from({ length: PAGE_SIZE + 1 }, (_, index) => ({ ...node(index + 201, `Piece ${index}`, index + 1), category_id: 3 }))];
  for (const [group, outer, branch] of [[CL, 'category:3', pairKey(CL, 'garage', 3)], [LC, locationKey('garage'), pairKey(LC, 'garage', 3)],
    ['location', null, locationKey('garage')]]) {
    const { db, hierarchyService } = build();
    seed(db, items, { Tools: 3 });
    const client = await open(hierarchyService, group);
    if (outer) await client.toggle(outer);
    await client.toggle(branch);
    const rows = client.rows.value;
    const more = rows.find(row => row.type === 'more');
    assert.deepEqual([more.branchKey, more.key, more.remaining], [branch, statusKey('more', branch), 1], group);
    // The old suffix would have collided where a location ends the key: in Category → Location and Location.
    if (group !== LC) assert.ok(rows.some(row => row.key === `${branch}#more` && row.type === 'location'), group);
    assert.equal(new Set(rows.map(row => row.key)).size, rows.length, group);
    const graph = layoutGraph(rows);
    assert.equal(new Set(graph.nodes.map(entry => entry.key)).size, graph.nodes.length, group);
    assert.equal(new Set(graph.edges.map(edge => edge.to)).size, graph.edges.length, group);
    assert.ok(graph.nodes.every(entry => entry.position), group);
  }
  for (const type of ['loading', 'error', 'more']) {
    for (const key of [ROOT, 'location:garage', pairKey(CL, 'a#b/c', 3), itemKey(7)]) assert.equal(parseNodeKey(statusKey(type, key)), null);
  }
});

/*
  A location's length is limited per key segment, so a location that opens in one grouping opens in
  every one, alone or nested, however much its text has to be escaped; long keys split a batch.
*/
test('long and escaped locations open in every grouping, alone and nested', async () => {
  const longest = 'a'.repeat(MAX_LOCATION_LENGTH);
  const escaped = '%/'.repeat(MAX_LOCATION_LENGTH / 2);
  for (const location of [longest, escaped, 'shelf 1/2 100%']) {
    assert.deepEqual(parseNodeKey(locationKey(location)), { type: 'location', location });
    assert.deepEqual(parseNodeKey(uncontainedKey(location)), { type: 'uncontained', location });
    assert.deepEqual(parseNodeKey(pairKey(LC, location, 3)), { type: 'pair', group: LC, location, id: 3 });
    assert.deepEqual(parseNodeKey(pairKey(CL, location, 3)), { type: 'pair', group: CL, location, id: 3 });
  }
  // Past the limit, a location is refused alike in every grouping; a key too long for two segments is never parsed.
  const tooLong = 'a'.repeat(MAX_LOCATION_LENGTH + 1);
  for (const key of [locationKey(tooLong), pairKey(LC, tooLong, 3), pairKey(CL, tooLong, 3), `${locationKey(longest)}/x${'%25'.repeat(5000)}`]) {
    assert.equal(parseNodeKey(key), null);
  }

  const locations = [longest, escaped, ...Array.from({ length: 30 }, (_, index) => `${'%'.repeat(MAX_LOCATION_LENGTH - 3)}${index}`)];
  const items = locations.flatMap((location, index) => [
    { ...node(index * 2 + 1, `Box ${index}`, null, location), category_id: 3 },
    { ...node(index * 2 + 2, `Part ${index}`, index * 2 + 1), category_id: 3 }]);
  const { db, hierarchyService } = build();
  seed(db, items, { Tools: 3 });
  for (const group of ['location', LC, CL]) {
    const log = [];
    const client = await open(hierarchyService, group, { log });
    await client.expandAll();
    const rows = client.rows.value;
    assert.ok(!rows.some(row => row.type === 'error' || row.type === 'loading' || row.type === 'more'), group);
    assert.equal(rows.filter(row => row.type === 'item').length, items.length, group);
    for (const location of [longest, escaped]) {
      const key = group === 'location' ? locationKey(location) : pairKey(group, location, 3);
      assert.ok(rows.some(row => row.key === key), group);
      assert.equal(hierarchyService.children({ group, node: key }).nodes.length, 1, group);
      assert.equal(hierarchyService.branches({ group, node: [key] }).branches.length, 1, group);
    }
    // Long keys split a batch below MAX_BRANCHES, so its address always fits the request-header limit.
    const batches = log.filter(url => url.startsWith('/api/items/hierarchy/branches?'));
    assert.ok(batches.length > 1, group);
    for (const url of batches) assert.ok(url.length - '/api/items/hierarchy/branches?'.length <= BRANCH_QUERY_LIMIT, group);
  }
});

/*
  Expand all is charged the requests it really sends: long keys split a batch below MAX_BRANCHES, so a
  step that opens many of them is several requests. It keeps at most four requests in flight and
  within its request budget, and says when that budget left branches closed.
*/
test('Expand all keeps its request budget and concurrency when long keys split the batches', async () => {
  const locations = Array.from({ length: 300 }, (_, index) => `${'%'.repeat(MAX_LOCATION_LENGTH - 5)}${String(index).padStart(5, '0')}`);
  const items = locations.map((location, index) => ({ ...node(index + 1, `Thing ${index}`, null, location), category_id: 3 }));
  const { db, hierarchyService } = build();
  seed(db, items, { Tools: 3 });
  const counter = (service, log) => {
    const answer = serve(service, log);
    const counts = { sent: 0, flying: 0, peak: 0 };
    const request = async (url, options) => {
      counts.sent += 1;
      counts.flying += 1;
      counts.peak = Math.max(counts.peak, counts.flying);
      try {
        for (let tick = 0; tick < 3; tick++) await new Promise(resolve => setImmediate(resolve));
        return await answer(url, options);
      } finally {
        counts.flying -= 1;
      }
    };
    return { request, counts };
  };

  for (const group of [CL, LC]) {
    const log = [];
    const { request, counts } = counter(hierarchyService, log);
    const client = await open(hierarchyService, group, { request });
    const before = counts.sent;
    await client.expandAll({ budget: TREE_EXPAND_BUDGET, requestBudget: EXPAND_REQUEST_BUDGET });
    assert.ok(counts.sent - before <= EXPAND_REQUEST_BUDGET, `${group}: ${counts.sent - before}`);
    assert.ok(counts.peak <= 4, `${group}: ${counts.peak}`);
    assert.equal(client.progress.partial, true, group);
    assert.equal(client.progress.running, false, group);
    for (const url of log.filter(entry => entry.startsWith('/api/items/hierarchy/branches?'))) {
      const keys = new URL(url, 'http://atlas.test').searchParams.getAll('node');
      assert.ok(keys.length === 1 || url.length - '/api/items/hierarchy/branches?'.length <= BRANCH_QUERY_LIMIT, group);
    }
  }

  // With the budget to spare, the same inventory opens completely, still four requests at a time.
  const { request, counts } = counter(hierarchyService, []);
  const client = await open(hierarchyService, CL, { request });
  await client.expandAll({ budget: TREE_EXPAND_BUDGET, requestBudget: 1000 });
  assert.equal(client.progress.partial, false);
  assert.ok(counts.peak <= 4, String(counts.peak));
  assert.equal(client.rows.value.filter(row => row.type === 'item').length, items.length);
  assert.ok(!client.rows.value.some(row => row.type === 'more' || row.type === 'loading' || row.type === 'error'));
});
