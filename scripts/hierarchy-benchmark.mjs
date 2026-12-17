/*
  Hierarchy scale benchmark. It fills fresh databases with deterministic synthetic inventories and
  measures what the Hierarchy page costs at each size: the SQL statements and their query plans, the
  service time and the JSON bytes of every read, the same reads over HTTP, and optionally the page in
  a real Chromium (first view, expanding the largest group, a search, Expand all, requests, bytes, and
  the JS heap).

  Run it on demand; it is not part of `npm test`:

    node scripts/hierarchy-benchmark.mjs                          # 100, 500, 1,000, 10,000, 50,000 items
    node scripts/hierarchy-benchmark.mjs --sizes 1000,100000 --http       # also over HTTP, all four groupings
    npm run build && node scripts/hierarchy-benchmark.mjs --sizes 10000,50000 --browser

  Every database is written to a temporary directory and removed afterwards; data/ is never touched.
  The inventories contain only invented names. `fillHierarchy()` is also used by test/hierarchy.test.js.
*/
/* global document -- the browser measurement passes functions to page.waitForFunction(). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// A small deterministic generator, so every run builds the same inventory.
const random = seed => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

const ADJECTIVES = ['Old', 'Blue', 'Spare', 'Small', 'Heavy', 'Vintage', 'Folding', 'Wooden', 'Metal', 'Червона'];
const NOUNS = ['Box', 'Camera', 'Lens', 'Cable', 'Drill', 'Lamp', 'Book', 'Charger', 'Crate', 'Коробка', 'Tripod', 'Bag'];

/*
  Adds `items` items in `categories` (default about √n/2) and about √n locations, both heavily skewed,
  with spelling variants, blank and missing locations, mixed- and same-category containers, one wide
  crate holding 5% of everything, one deep chain, and some retired leaf roots. Returns the ids the
  measurements name.
*/
export function fillHierarchy(db, { items, seed = 7 }) {
  const next = random(seed);
  const pick = (count, skew) => Math.min(count - 1, Math.floor(count * next() ** skew));
  const categoryCount = Math.max(5, Math.min(60, Math.round(Math.sqrt(items) / 2)));
  const locationCount = Math.max(5, Math.min(200, Math.round(Math.sqrt(items))));
  const location = () => {
    const roll = next();
    if (roll < 0.12) return null;
    if (roll < 0.15) return '   ';
    const name = `Room ${pick(locationCount, 2)}`;
    if (roll < 0.25) return name.toLowerCase();
    if (roll < 0.3) return ` ${name} `;
    if (roll < 0.33) return name.toUpperCase();
    return name;
  };
  const result = { wide: null, deepest: null };
  db.transaction(() => {
    const insertCategory = db.prepare('INSERT INTO categories (name) VALUES (?)');
    const categories = Array.from({ length: categoryCount }, (_, index) =>
      insertCategory.run(`Category ${String(index).padStart(2, '0')}`).lastInsertRowid);
    const insert = db.prepare(`INSERT INTO items (uuid, name, category_id, location, parent_item_id) VALUES (?, ?, ?, ?, ?)`);
    const add = (name, category, place, parent) => insert.run(crypto.randomUUID(), name, category, place, parent?.id ?? null).lastInsertRowid;
    const created = [];
    const remember = (id, category) => { const row = { id, category }; created.push(row); return row; };
    const wide = remember(add('Wide crate', categories[0], 'Room 0', null), categories[0]);
    result.wide = wide.id;
    const deepLength = Math.min(60, Math.max(3, Math.floor(items / 10)));
    let chain = null;
    for (let depth = 0; depth < deepLength && created.length < items; depth++) {
      chain = remember(add(`Deep level ${depth}`, categories[1 + (depth % 3)], depth ? null : 'Cellar', chain), categories[1]);
    }
    result.deepest = chain.id;
    while (created.length < items) {
      const index = created.length;
      const name = `${ADJECTIVES[pick(ADJECTIVES.length, 1)]} ${NOUNS[pick(NOUNS.length, 1)]} ${index}`;
      const roll = next();
      let parent = null;
      if (roll < 0.05) parent = wide;
      else if (roll > 0.4) parent = created[Math.floor(next() * created.length)];
      // Half of the contents share their container's category, the rest are mixed-category.
      const category = parent && next() < 0.5 ? parent.category : categories[pick(categories.length, 2.5)];
      remember(add(name, category, parent ? (next() < 0.3 ? location() : null) : location(), parent), category);
    }
    // Some loose items are retired; a container and its contents always share one status.
    db.prepare(`UPDATE items SET lifecycle_status = 'retired', retired_at = '2026-01-01', retired_reason = 'sold'
      WHERE parent_item_id IS NULL AND id % 50 = 3 AND NOT EXISTS (SELECT 1 FROM items k WHERE k.parent_item_id = items.id)`).run();
  })();
  return result;
}

const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const round = value => Math.round(value * 100) / 100;

// The median time of `runs` calls after one warm-up, the statements one call prepares, and the result.
function measure(db, work, runs = 5) {
  const prepare = db.prepare.bind(db);
  const statements = [];
  db.prepare = sql => { statements.push(sql); return prepare(sql); };
  let result;
  try {
    result = work();
  } finally {
    db.prepare = prepare;
  }
  const times = [];
  for (let run = 0; run < runs; run++) {
    const started = performance.now();
    work();
    times.push(performance.now() - started);
  }
  // A client projection is no response, and may be too large to serialize; only responses have bytes.
  let bytes = null;
  try { bytes = Buffer.byteLength(JSON.stringify(result ?? null)); } catch { /* not a response */ }
  return { ms: round(median(times)), statements, result, bytes };
}

// SQLite's plan of a statement: one line per step, joined, for the report.
const planOf = (db, sql, params) => {
  try {
    const statement = db.prepare(`EXPLAIN QUERY PLAN ${sql}`);
    return statement.all(params).map(row => row.detail).join(' | ');
  } catch (error) {
    return `(plan unavailable: ${error.message})`;
  }
};

async function openServices(dataDir) {
  process.env.DATA_DIR = dataDir;
  const Database = (await import('better-sqlite3')).default;
  const { applySchema } = await import('../server/src/schema.js');
  const repositories = await import('../server/src/repositories/itemRepository.js');
  const { ItemService } = await import('../server/src/services/itemService.js');
  const { ItemHistoryService } = await import('../server/src/services/itemHistoryService.js');
  const { ItemHistoryRepository } = await import('../server/src/repositories/itemHistoryRepository.js');
  const { CustomFieldRepository } = await import('../server/src/repositories/customFieldRepository.js');
  const { ItemPhotoRepository } = await import('../server/src/repositories/itemPhotoRepository.js');
  const { CategoryRepository } = await import('../server/src/repositories/categoryRepository.js');
  const db = new Database(path.join(dataDir, 'inventory.sqlite'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  applySchema(db);
  const categoryRepository = new CategoryRepository(db);
  const itemRepository = new repositories.ItemRepository(db);
  const itemService = new ItemService({
    itemRepository, categoryRepository, customFieldRepository: new CustomFieldRepository(db),
    itemPhotoRepository: new ItemPhotoRepository(db), itemHistoryService: new ItemHistoryService({ itemHistoryRepository: new ItemHistoryRepository(db) })
  });
  // The shared browsing service exists from #121 on; the baseline run measures the legacy endpoint only.
  let hierarchyService = null;
  try {
    const { HierarchyRepository } = await import('../server/src/repositories/hierarchyRepository.js');
    const { HierarchyService } = await import('../server/src/services/hierarchyService.js');
    const { DatabaseMetadataRepository } = await import('../server/src/repositories/databaseMetadataRepository.js');
    hierarchyService = new HierarchyService({
      hierarchyRepository: new HierarchyRepository(db), categoryRepository, databaseMetadataRepository: new DatabaseMetadataRepository(db)
    });
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  }
  return { db, itemService, hierarchyService };
}

// The legacy endpoint and the client projection the page computed from it, as the baseline measures them.
async function measureLegacy(db, itemService) {
  const reference = await import('../test/hierarchyReference.js');
  const endpoint = measure(db, () => itemService.hierarchy({ lifecycle: 'active' }));
  const { items } = endpoint.result;
  const project = measure(db, () => reference.buildLocationTree(items));
  const tree = project.result;
  const collapsed = measure(db, () => reference.visibleRows(tree, new Set()));
  const largest = [...tree.groups].sort((a, b) => b.itemCount - a.itemCount)[0];
  const opened = measure(db, () => reference.visibleRows(tree, new Set([largest.key])));
  const search = measure(db, () => reference.searchTree(tree, 'camera'));
  const expandAll = measure(db, () => reference.visibleRows(tree, reference.expandableKeys(tree)), 3);
  const categoryTree = measure(db, () => reference.buildCategoryTree(items));
  return {
    endpoint: { ms: endpoint.ms, bytes: endpoint.bytes, statements: endpoint.statements.length, nodes: items.length },
    plan: planOf(db, endpoint.statements[0], {}),
    client: {
      projectLocationMs: project.ms, projectCategoryMs: categoryTree.ms, collapsedRowsMs: collapsed.ms,
      openLargestGroupMs: opened.ms, openLargestGroupRows: opened.result.length, searchMs: search.ms,
      searchMatches: search.result.matches.size, expandAllMs: expandAll.ms, expandAllRows: expandAll.result.length
    }
  };
}

// The paged reads of the shared browsing API that the page makes for the same steps.
function measurePaged(db, service, ids) {
  const report = {};
  const run = (name, work) => {
    const measured = measure(db, work);
    report[name] = { ms: measured.ms, bytes: measured.bytes, statements: measured.statements.length };
    return measured;
  };
  const groups = run('locationGroups', () => service.groups({ group: 'location' }));
  run('categoryGroups', () => service.groups({ group: 'category' }));
  run('categorySummariesWithEmpty', () => service.groups({ group: 'category', empty: 'include', limit: '200' }));
  const largest = [...groups.result.nodes].sort((a, b) => b.item_count - a.item_count)[0];
  run('largestLocationChildren', () => service.children({ group: 'location', node: largest.key }));
  // The Uncontained items group of the largest location that has one: it is that location's last child.
  const loose = [...groups.result.nodes].sort((a, b) => b.item_count - a.item_count)
    .map(group => service.children({ group: 'location', node: group.key, offset: String(group.child_count - 1), limit: '1' }).nodes[0])
    .find(node => node?.type === 'uncontained');
  run('largestLocationUncontained', () => service.children({ group: 'location', node: loose.key }));
  run('wideCrateChildren', () => service.children({ group: 'location', node: `item:${ids.wide}` }));
  run('wideCrateChildrenLastPage', () => service.children({ group: 'location', node: `item:${ids.wide}`, offset: '1000000' }));
  const categories = service.groups({ group: 'category' }).nodes;
  const largestCategory = [...categories].sort((a, b) => b.item_count - a.item_count)[0];
  run('largestCategoryChildren', () => service.children({ group: 'category', node: largestCategory.key }));
  run('deepItemChildren', () => service.children({ group: 'location', node: `item:${ids.deepest}` }));
  // Expand all opens closed branches 25 to a request: the first page of 25 containers at once.
  const containers = db.prepare("SELECT 'item:' || id AS key FROM items p WHERE lifecycle_status = 'active' AND EXISTS (SELECT 1 FROM items k WHERE k.parent_item_id = p.id AND k.lifecycle_status = 'active') ORDER BY id LIMIT 25")
    .all().map(row => row.key);
  run('branchesBatch25', () => service.branches({ group: 'location', node: containers }));
  const common = run('searchCommon', () => service.search({ group: 'location', q: 'camera' }));
  report.searchCommon.matches = common.result.page.total;
  const rare = run('searchRare', () => service.search({ group: 'location', q: 'deep level 5' }));
  report.searchRare.matches = rare.result.page.total;
  run('searchCategory', () => service.search({ group: 'category', q: 'camera' }));
  // The two-level groupings (#122): the groups, the largest outer group, its largest nested group and
  // a further page of it, a batch of group branches, the same-category contents of a container, and searches.
  for (const [prefix, group] of [['locationCategory', 'location-category'], ['categoryLocation', 'category-location']]) {
    const outer = run(`${prefix}Groups`, () => service.groups({ group })).result.nodes;
    const biggest = [...outer].sort((a, b) => b.item_count - a.item_count)[0];
    const nested = run(`${prefix}LargestOuterChildren`, () => service.children({ group, node: biggest.key, limit: '200' })).result.nodes;
    const pair = [...nested].sort((a, b) => b.item_count - a.item_count)[0];
    run(`${prefix}LargestNestedChildren`, () => service.children({ group, node: pair.key }));
    run(`${prefix}LargestNestedNextPage`, () => service.children({ group, node: pair.key, offset: '50' }));
    run(`${prefix}BranchesBatch25`, () => service.branches({ group, node: [...outer.slice(0, 5), ...nested.slice(0, 20)].map(node => node.key) }));
    run(`${prefix}WideCrateChildren`, () => service.children({ group, node: `item:${ids.wide}` }));
    const found = run(`${prefix}SearchCommon`, () => service.search({ group, q: 'camera' }));
    report[`${prefix}SearchCommon`].matches = found.result.page.total;
    const named = run(`${prefix}SearchGroupName`, () => service.search({ group, q: 'category 0' }));
    report[`${prefix}SearchGroupName`].matches = named.result.page.total;
    report[`${prefix}LargestNestedChildren`].total = pair.child_count;
  }
  // The plans of every statement the reads prepare, deduplicated by their text.
  const plans = new Map();
  const capture = work => {
    const prepare = db.prepare.bind(db);
    db.prepare = sql => {
      const statement = prepare(sql);
      if (!sql.trim().startsWith('EXPLAIN')) {
        return new Proxy(statement, {
          get(target, key) {
            const value = target[key];
            if (!['all', 'get'].includes(key)) return typeof value === 'function' ? value.bind(target) : value;
            return (...args) => {
              if (!plans.has(sql)) plans.set(sql, planOf({ prepare }, sql, args[0] ?? {}));
              return value.apply(target, args);
            };
          }
        });
      }
      return statement;
    };
    try { work(); } finally { db.prepare = prepare; }
  };
  capture(() => service.groups({ group: 'location' }));
  capture(() => service.groups({ group: 'category' }));
  capture(() => service.children({ group: 'location', node: largest.key }));
  capture(() => service.children({ group: 'location', node: loose.key }));
  capture(() => service.children({ group: 'category', node: largestCategory.key }));
  capture(() => service.children({ group: 'location', node: `item:${ids.wide}` }));
  capture(() => service.search({ group: 'location', q: 'camera' }));
  for (const group of ['location-category', 'category-location']) {
    const outer = service.groups({ group }).nodes;
    const biggest = [...outer].sort((a, b) => b.item_count - a.item_count)[0];
    capture(() => service.children({ group, node: biggest.key }));
    const pair = [...service.children({ group, node: biggest.key, limit: '200' }).nodes].sort((a, b) => b.item_count - a.item_count)[0];
    capture(() => service.children({ group, node: pair.key }));
  }
  report.plans = [...plans.entries()].map(([sql, plan]) => ({ sql: sql.replace(/\s+/g, ' ').trim().slice(0, 140), plan }));
  return report;
}

async function measureHttp(dataDir, hierarchyAvailable, ids) {
  const { startServer, stopServer } = await import('../test/serverProcess.js');
  const server = await startServer(dataDir);
  const get = async url => {
    const times = [];
    let bytes = 0;
    for (let run = 0; run < 6; run++) {
      const started = performance.now();
      const response = await server.fetch(`${server.base}${url}`);
      const text = await response.text();
      if (!response.ok) throw new Error(`${url} answered ${response.status}: ${text}`);
      if (run) times.push(performance.now() - started);
      bytes = Buffer.byteLength(text);
    }
    return { ms: round(median(times)), bytes };
  };
  try {
    const report = { legacy: await get('/api/items/hierarchy?lifecycle=active') };
    if (hierarchyAvailable) {
      report.locationGroups = await get('/api/items/hierarchy/groups?group=location');
      const groups = (await (await server.fetch(`${server.base}/api/items/hierarchy/groups?group=location`)).json()).nodes;
      const largest = [...groups].sort((a, b) => b.item_count - a.item_count)[0];
      report.largestLocationChildren = await get(`/api/items/hierarchy/children?${new URLSearchParams({ group: 'location', node: largest.key })}`);
      report.wideCrateChildren = await get(`/api/items/hierarchy/children?group=location&node=item:${ids.wide}`);
      report.searchCommon = await get('/api/items/hierarchy/search?group=location&q=camera');
      for (const group of ['location-category', 'category-location']) {
        const outer = (await (await server.fetch(`${server.base}/api/items/hierarchy/groups?group=${group}`)).json()).nodes;
        const biggest = [...outer].sort((a, b) => b.item_count - a.item_count)[0];
        const nested = (await (await server.fetch(`${server.base}/api/items/hierarchy/children?${new URLSearchParams({ group, node: biggest.key, limit: '200' })}`)).json()).nodes;
        const pair = [...nested].sort((a, b) => b.item_count - a.item_count)[0];
        report[group] = {
          groups: await get(`/api/items/hierarchy/groups?group=${group}`),
          largestOuterChildren: await get(`/api/items/hierarchy/children?${new URLSearchParams({ group, node: biggest.key })}`),
          largestNestedChildren: await get(`/api/items/hierarchy/children?${new URLSearchParams({ group, node: pair.key })}`),
          searchCommon: await get(`/api/items/hierarchy/search?group=${group}&q=camera`)
        };
      }
    }
    return report;
  } finally {
    await stopServer(server.child);
  }
}

/*
  The page in Chromium against the production build: the time until the first group rows show, the
  requests and bytes of the hierarchy reads, the JS heap after each step, and the rows in the DOM.
*/
async function measureBrowser(dataDir, group = 'location') {
  if (!fs.existsSync('dist/index.html')) throw new Error('Run `npm run build` before --browser.');
  const { chromium } = await import('@playwright/test');
  const { startServer, stopServer } = await import('../test/serverProcess.js');
  const server = await startServer(dataDir, { args: ['--production'] });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const [name, value] = server.fetch.session.cookie.split('=');
    await context.addCookies([{ name, value, domain: '127.0.0.1', path: '/', httpOnly: true, secure: false, sameSite: 'Lax' }]);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      const { metrics } = await cdp.send('Performance.getMetrics');
      return round(metrics.find(metric => metric.name === 'JSHeapUsedSize').value / 1048576);
    };
    const traffic = { requests: 0, bytes: 0 };
    page.on('response', async response => {
      if (!response.url().includes('/api/items/hierarchy')) return;
      traffic.requests += 1;
      try { traffic.bytes += (await response.body()).length; } catch { /* navigation */ }
    });
    const step = async work => {
      const before = { ...traffic };
      const started = performance.now();
      await work();
      return { ms: Math.round(performance.now() - started), requests: traffic.requests - before.requests, bytes: traffic.bytes - before.bytes,
        rows: await page.locator('.hierarchy-row').count(), heapMb: await heap() };
    };
    const report = {};
    report.firstView = await step(async () => {
      await page.goto(`${server.base}/hierarchy${group === 'location' ? '' : `?group=${group}`}`);
      await page.locator('.hierarchy-row').first().waitFor();
    });
    // The largest group is the one with the highest count; its toggle is named after it.
    const counts = await page.locator(group.startsWith('category') ? '.hierarchy-row-category' : '.hierarchy-row-location').evaluateAll(rows => rows.map(row => ({
      name: row.querySelector('.hierarchy-label')?.textContent.trim(), count: Number(row.querySelector('.badge')?.textContent.replace(/\D/g, ''))
    })));
    const largest = counts.sort((a, b) => b.count - a.count)[0];
    report.expandLargest = await step(async () => {
      const before = await page.locator('.hierarchy-row').count();
      await page.getByRole('button', { name: `Expand ${largest.name}`, exact: true }).click();
      await page.waitForFunction(count => document.querySelectorAll('.hierarchy-row').length > count
        && !document.querySelector('.hierarchy-row-loading'), before);
    });
    // In a two-level grouping, the largest nested group of the opened one as well (its row follows it, depth 1).
    if (group !== 'location') {
      report.expandLargestNested = await step(async () => {
        const before = await page.locator('.hierarchy-row').count();
        const nested = await page.locator('.hierarchy-row').evaluateAll(rows => rows.filter(row => row.style.getPropertyValue('--hierarchy-depth') === '1')
          .map(row => ({ label: row.querySelector('button[aria-expanded]')?.getAttribute('aria-label'), count: Number(row.querySelector('.badge')?.textContent.replace(/\D/g, '')) })));
        const biggest = nested.sort((a, b) => b.count - a.count)[0];
        await page.getByRole('button', { name: biggest.label, exact: true }).click();
        await page.waitForFunction(count => document.querySelectorAll('.hierarchy-row').length > count
          && !document.querySelector('.hierarchy-row-loading'), before);
      });
    }
    report.search = await step(async () => {
      await page.locator('#hierarchy-search').fill('camera');
      await page.locator('.hierarchy-match').first().waitFor();
      await page.waitForFunction(() => !document.querySelector('.hierarchy-row-loading'));
    });
    report.clearSearch = await step(async () => {
      await page.locator('#hierarchy-search').fill('');
      await page.waitForFunction(() => !document.querySelector('.hierarchy-match') && document.querySelectorAll('.hierarchy-row').length > 0);
    });
    report.expandAll = await step(async () => {
      await page.getByRole('button', { name: 'Expand all' }).click();
      await page.waitForFunction(() => !document.querySelector('.hierarchy-row-loading')
        && !document.querySelector('[data-expanding="true"]'), null, { timeout: 120000 });
    });
    report.partialNotice = await page.locator('.hierarchy-partial').count() > 0;
    report.domNodes = await page.evaluate(() => document.getElementsByTagName('*').length);
    return report;
  } finally {
    await browser.close();
    await stopServer(server.child);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const option = name => { const index = args.indexOf(name); return index === -1 ? null : args[index + 1]; };
  const sizes = (option('--sizes') ?? '100,500,1000,10000,50000').split(',').map(Number);
  const results = [];
  for (const size of sizes) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-hierarchy-benchmark-'));
    let db = null;
    try {
      const opened = await openServices(dataDir);
      db = opened.db;
      const started = performance.now();
      const ids = fillHierarchy(db, { items: size });
      const fillMs = Math.round(performance.now() - started);
      const stats = db.prepare(`SELECT COUNT(*) AS items, SUM(parent_item_id IS NULL) AS roots,
        SUM(lifecycle_status = 'retired') AS retired, (SELECT COUNT(*) FROM items WHERE parent_item_id = ?) AS wide_children
        FROM items`).get(ids.wide);
      const result = { size, fillMs, stats, legacy: await measureLegacy(db, opened.itemService) };
      if (opened.hierarchyService) result.paged = measurePaged(db, opened.hierarchyService, ids);
      db.close();
      db = null;
      const hierarchyService = opened.hierarchyService;
      if (args.includes('--http')) result.http = await measureHttp(dataDir, Boolean(hierarchyService), ids);
      if (args.includes('--browser')) {
        result.browser = await measureBrowser(dataDir);
        for (const group of ['location-category', 'category-location']) result[`browser ${group}`] = await measureBrowser(dataDir, group);
      }
      results.push(result);
      console.log(JSON.stringify(result, null, 2));
    } finally {
      db?.close();
      // A file the server or SQLite still holds on Windows must not hide the measurement or its error.
      try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { console.error(`Could not remove ${dataDir}.`); }
    }
  }
  const environment = { node: process.version, platform: `${os.platform()} ${os.release()}`, cpu: os.cpus()[0]?.model, cores: os.cpus().length,
    memoryGb: round(os.totalmem() / 1073741824) };
  console.log(JSON.stringify({ environment }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
