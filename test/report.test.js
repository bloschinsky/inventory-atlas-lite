import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import initSqlJs from 'sql.js';

// The report engine is tested against in-memory databases (and one real server), never data/.
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), 'inventory-report-test-'));

const { applySchema } = await import('../server/src/db.js');
const { CategoryRepository } = await import('../server/src/repositories/categoryRepository.js');
const { CustomFieldRepository } = await import('../server/src/repositories/customFieldRepository.js');
const { DatabaseMetadataRepository } = await import('../server/src/repositories/databaseMetadataRepository.js');
const { ItemPhotoRepository } = await import('../server/src/repositories/itemPhotoRepository.js');
const { ItemHistoryRepository } = await import('../server/src/repositories/itemHistoryRepository.js');
const { ItemRepository } = await import('../server/src/repositories/itemRepository.js');
const { ItemHistoryService } = await import('../server/src/services/itemHistoryService.js');
const { ItemLifecycleService } = await import('../server/src/services/itemLifecycleService.js');
const { CategoryService } = await import('../server/src/services/categoryService.js');
const { CustomFieldService } = await import('../server/src/services/customFieldService.js');
const { ItemService } = await import('../server/src/services/itemService.js');
const { ReportService, REPORT_BATCH_SIZE, reportFileName } = await import('../server/src/services/reportService.js');
const { REPORT_LIMITS, REPORT_CORE_FIELDS, REPORT_CONTEXT_KEYS, coreFieldLabelKey, reportQueryOf } = await import('../shared/reportOptions.js');
const { COLOR_PRESETS } = await import('../shared/colors.js');
const { normalizeText, textWidth, wrapText, graphemes } = await import('../server/src/reports/textLayout.js');
const { escapeMarkdown, renderMarkdown } = await import('../server/src/reports/markdownRenderer.js');
const { renderTxt } = await import('../server/src/reports/txtRenderer.js');
const { createDemoServices } = await import('../client/src/demo/services.js');
const { seedDemoInventory } = await import('../client/src/demo/seed.js');
const { photoFiles } = await import('../client/src/demo/fixture.js');
const { startServer, stopServer } = await import('./serverProcess.js');

const GOLDEN_DIR = 'test/fixtures/reports';
const NOW = new Date('2026-12-19T12:00:00Z');

const build = () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applySchema(db);
  const categoryRepository = new CategoryRepository(db);
  const customFieldRepository = new CustomFieldRepository(db);
  const itemRepository = new ItemRepository(db);
  const categoryService = new CategoryService(categoryRepository);
  const itemHistoryService = new ItemHistoryService({ itemHistoryRepository: new ItemHistoryRepository(db) });
  const itemService = new ItemService({
    itemRepository, customFieldRepository, itemPhotoRepository: new ItemPhotoRepository(db), categoryRepository, itemHistoryService
  });
  return {
    db,
    categoryService,
    customFieldService: new CustomFieldService(customFieldRepository, categoryService),
    itemService,
    lifecycle: new ItemLifecycleService({ itemRepository, itemService, itemHistoryService }),
    reports: new ReportService({ itemRepository, customFieldRepository, categoryRepository, databaseMetadataRepository: new DatabaseMetadataRepository(db), itemService, clock: () => NOW })
  };
};

const failure = (work, code, params) => assert.throws(work, error => {
  assert.equal(error.code, code, error.message);
  assert.equal(error.status, 400);
  if (params) assert.deepEqual(error.params, params);
  return true;
});

const color = (key, hex = COLOR_PRESETS.find(preset => preset.key === key)?.hex) => JSON.stringify({ key, hex });

/*
  The small, fixed inventory of the golden outputs: two categories with a same-name, different-type
  field, a merged same-name field, a container with an inherited location, multiline and Unicode
  text, money, zero, false, and a missing value.
*/
function goldenInventory() {
  const env = build();
  const { categoryService, customFieldService, itemService } = env;
  const cameras = categoryService.create({ name: 'Cameras' });
  const books = categoryService.create({ name: 'Книги' });
  const brand = customFieldService.create(cameras.id, { name: 'Brand', type: 'text' });
  const cameraYear = customFieldService.create(cameras.id, { name: 'Year', type: 'text' });
  const working = customFieldService.create(cameras.id, { name: 'Working', type: 'boolean' });
  const shade = customFieldService.create(cameras.id, { name: 'Color', type: 'color' });
  const bookYear = customFieldService.create(books.id, { name: 'Year', type: 'number' });
  const author = customFieldService.create(books.id, { name: 'brand', type: 'text' });
  const box = itemService.create({ name: 'Archive box', category_id: books.id, location: 'Study', location_detail: 'Top shelf' });
  itemService.create({
    name: 'Canon AE-1 Program', category_id: cameras.id, condition_grade: 'good', description: 'Film camera.\nLight seals replaced | 2024 *serviced*',
    purchase_price: { amount: '149.90', currency: 'EUR' }, location: 'Living room',
    field_values: { [brand.id]: 'Canon', [cameraYear.id]: '1981', [working.id]: true, [shade.id]: color('black', '#171717') }
  });
  itemService.create({
    name: 'Zenit-E', category_id: cameras.id, condition_grade: 'fair', is_new: false,
    field_values: { [brand.id]: 'KMZ', [working.id]: false, [shade.id]: color('custom', '#A08C75') }
  });
  itemService.create({
    name: 'Кобзар 😀 東京', category_id: books.id, is_new: true, parent_item_id: box.id, location: 'Ignored own place',
    purchase_price: { amount: '0', currency: 'UAH' }, field_values: { [bookYear.id]: '0', [author.id]: 'Тарас Шевченко' }
  });
  itemService.create({
    name: 'Notebook with a deliberately long name that has to wrap inside narrow table columns', category_id: books.id,
    description: 'Supercalifragilisticexpialidocious_without_any_break_at_all_whatsoever_continues_further_still'
  });
  return {
    ...env,
    fields: ['core:name', 'core:category', 'core:condition', 'core:isNew', 'core:location', `field:${brand.id}`, `field:${author.id}`,
      `field:${cameraYear.id}`, `field:${bookYear.id}`, `field:${working.id}`, `field:${shade.id}`, 'core:purchasePrice', 'core:description'],
    tableFields: ['core:name', 'core:category', 'core:condition', `field:${brand.id}`, `field:${author.id}`, `field:${cameraYear.id}`,
      `field:${bookYear.id}`, 'core:purchasePrice', 'core:description']
  };
}

// ---------- Text measurement and wrapping ----------

test('display width counts terminal cells, not string length', () => {
  assert.equal(textWidth('Canon'), 5);
  assert.equal(textWidth('Кобзар'), 6);
  assert.equal(textWidth('e\u0301te\u0301'), 3, 'combining marks take no cell');
  assert.equal(textWidth('東京'), 4);
  assert.equal(textWidth('😀'), 2);
  assert.equal(textWidth('👨‍👩‍👧'), 2, 'a ZWJ family is one wide grapheme');
  assert.equal(textWidth('🇺🇦'), 2);
  assert.equal(textWidth('❤️'), 2, 'an emoji presentation selector makes it wide');
  assert.equal(textWidth('a\u200bb'), 2);
  assert.equal(textWidth('ｆｕｌｌ'), 8);
});

test('stored text is normalized: escape sequences, controls, and bidirectional overrides go, line breaks stay', () => {
  assert.equal(normalizeText('\u001b[31mred\u001b[0m \u001b]8;;http://x\u0007link\u001b]8;;\u0007'), 'red link');
  assert.equal(normalizeText('a\tb\r\nc\rd'), 'a b\nc\nd');
  assert.equal(normalizeText('safe\u202ereversed\u2066x\u2069'), 'safereversedx');
  assert.equal(normalizeText('bell\u0007 nul\u0000 del\u007f c1\u009b'), 'bell nul del c1');
  assert.equal(normalizeText('trailing   \nkept  inner'), 'trailing\nkept  inner');
  assert.equal(normalizeText(null), '');
  assert.equal(normalizeText(0), '0');
});

test('wrapping keeps every character, respects the width, and breaks long words at grapheme boundaries', () => {
  const samples = [
    'The quick brown fox jumps over the lazy dog',
    'Supercalifragilisticexpialidocious_without_any_break',
    'Кобзар — Тарас Шевченко, повне видання з ілюстраціями',
    '東京タワー東京タワー東京タワー 😀😀😀😀 🇺🇦🇺🇦',
    'line one\n\nline three keeps its blank line above',
    'e\u0301e\u0301e\u0301e\u0301e\u0301e\u0301e\u0301e\u0301'
  ];
  for (const text of samples) {
    for (const width of [2, 3, 5, 8, 13, 40]) {
      const lines = wrapText(text, width);
      for (const line of lines) assert.ok(textWidth(line) <= width, `${JSON.stringify(line)} fits ${width}`);
      const strip = value => value.replace(/\s+/g, '');
      assert.equal(strip(lines.join('')), strip(text), `nothing lost at width ${width}`);
      assert.equal(graphemes(lines.join('')).join('').length, lines.join('').length);
    }
  }
  assert.deepEqual(wrapText('a\nb', 10), ['a', 'b']);
  assert.deepEqual(wrapText('', 10), ['']);
});

test('Markdown escaping keeps user text literal', () => {
  assert.equal(escapeMarkdown('a|b*c_d`e[f](g)<h>&i~j$k#l\\m'), 'a\\|b\\*c\\_d\\`e\\[f\\](g)\\<h\\>\\&i\\~j\\$k#l\\\\m');
});

test('file names are safe and never empty', () => {
  assert.equal(reportFileName('Inventory report', '2026-12-19', 'txt'), 'Inventory-report-2026-12-19.txt');
  assert.equal(reportFileName('../../etc/passwd: "x" <y>|*?', '2026-12-19', 'md'), 'etc-passwd-x-y-2026-12-19.md');
  assert.equal(reportFileName('...', '2026-12-19', 'md'), 'inventory-report-2026-12-19.md');
  assert.equal(reportFileName('Звіт про інвентар', '2026-12-19', 'txt'), 'Звіт-про-інвентар-2026-12-19.txt');
});

// ---------- Golden outputs ----------

// The text of one TXT table column, read across every row line by the border cells of the first border.
function columnText(content, index) {
  const lines = content.split('\n').filter(line => /^[+|]/.test(line));
  const borders = [];
  let cell = 0;
  for (const grapheme of graphemes(lines[0])) {
    if (grapheme === '+') borders.push(cell);
    cell += textWidth(grapheme);
  }
  return lines.filter(line => line.startsWith('|')).slice(1).map(line => {
    let text = '';
    let position = 0;
    for (const grapheme of graphemes(line)) {
      if (position > borders[index] && position < borders[index + 1]) text += grapheme;
      position += textWidth(grapheme);
    }
    return text;
  }).join(' ');
}

const COMBINATIONS = ['txt', 'md'].flatMap(format => ['list', 'table', 'records'].map(layout => ({ format, layout })));

// Every table line has the same display width, and its borders stand in the same cells on every line.
function assertAlignedTables(content) {
  const blocks = [];
  let block = [];
  for (const line of content.split('\n')) {
    if (/^[+|]/.test(line)) block.push(line);
    else if (block.length) { blocks.push(block); block = []; }
  }
  if (block.length) blocks.push(block);
  for (const lines of blocks) {
    const border = lines[0];
    assert.match(border, /^\+(-+\+)+$/);
    const positions = text => {
      const result = [];
      let cell = 0;
      for (const grapheme of graphemes(text)) {
        if (grapheme === '|' || grapheme === '+') result.push(cell);
        cell += textWidth(grapheme);
      }
      return result;
    };
    const expected = positions(border);
    for (const line of lines) {
      assert.equal(textWidth(line), textWidth(border), `width of ${JSON.stringify(line)}`);
      if (/^\+/.test(line)) assert.deepEqual(positions(line), expected, line);
      else {
        // A value may contain a pipe, so only the expected border cells are checked to hold one.
        const cells = [];
        let cell = 0;
        for (const grapheme of graphemes(line)) { cells[cell] = grapheme; cell += textWidth(grapheme); }
        for (const position of expected) assert.equal(cells[position], '|', `${JSON.stringify(line)} at ${position}`);
      }
    }
  }
  return blocks.length;
}

for (const { format, layout } of COMBINATIONS) {
  test(`golden output: ${format} ${layout}`, () => {
    const { reports, fields, tableFields } = goldenInventory();
    // A table shows the fields a table is good for; the blocks and lists show every kind of field.
    const shown = layout === 'table' ? tableFields : fields;
    const report = reports.generate({
      format, layout, fields: shown, width: layout === 'table' ? 132 : 80, numbering: true, includeFilters: true,
      groupByCategory: layout === 'records', title: 'Inventory report', timeZone: 'Europe/Kyiv'
    });
    const file = path.join(GOLDEN_DIR, `${layout}.${format}`);
    if (process.env.UPDATE_REPORT_GOLDEN) fs.writeFileSync(file, report.content);
    assert.equal(report.content, fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
    assert.equal(report.count, 5);
    assert.equal(report.mimeType, format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8');
    assert.equal(report.fileName, `Inventory-report-2026-12-19.${format}`);
    assert.equal(report.bytes, Buffer.byteLength(report.content));
    assert.ok(report.content.endsWith('\n') && !report.content.includes('\r'));
    if (format === 'txt') {
      assert.equal(report.content.includes('\u001b') || report.content.includes('\u0007'), false);
      for (const line of report.content.split('\n')) assert.ok(textWidth(line) <= (layout === 'table' ? 132 : 80), line);
      if (layout === 'table') assert.equal(assertAlignedTables(report.content), 1);
    }
  });
}

test('TXT tables stay aligned at 80, 132, and Auto, wrap instead of clipping, and refuse what cannot fit', () => {
  const { reports, fields } = goldenInventory();
  for (const width of [80, 132, 'auto']) {
    const narrow = ['core:name', 'core:category', 'core:condition', 'core:description'];
    const { content } = reports.generate({ layout: 'table', fields: narrow, width, header: false, footer: false });
    assertAlignedTables(content);
    const limit = width === 'auto' ? REPORT_LIMITS.maxAutoWidth : width;
    for (const line of content.split('\n')) assert.ok(textWidth(line) <= limit);
    const names = columnText(content, 0).replace(/\s+/g, '');
    const descriptions = columnText(content, 3).replace(/\s+/g, '');
    assert.ok(descriptions.includes('Supercalifragilisticexpialidocious_without_any_break_at_all_whatsoever_continues_further_still'), `no loss at ${width}`);
    assert.ok(names.includes('Кобзар😀東京'), `no loss at ${width}`);
    assert.ok(names.includes('Notebookwithadeliberatelylongnamethathastowrapinsidenarrowtablecolumns'), `no loss at ${width}`);
  }
  failure(() => reports.generate({ layout: 'table', fields, width: 80, numbering: true }), 'REPORT_LAYOUT_TOO_WIDE');
  // Record Blocks fit any width.
  assert.ok(reports.generate({ layout: 'records', fields, width: 80 }).content.includes('Canon AE-1 Program'));
  // Auto follows a small table instead of padding it to a page.
  const auto = reports.generate({ layout: 'table', fields: ['core:name'], width: 'auto', header: false, footer: false }).content;
  assert.ok(Math.max(...auto.trimEnd().split('\n').map(textWidth)) < 100);
});

test('Markdown tables keep one row per record with pipes, markup, HTML, and links neutralized', () => {
  const env = build();
  const category = env.categoryService.create({ name: 'Evil | <b>bold</b>' });
  const hostile = [
    '<script>alert(1)</script>', '[click](javascript:alert(1))', '![img](http://x/y.png)', '| a | b |', '# Heading', '- list', '1. list',
    '`code`', '**strong** _em_ ~~del~~', '$x^2$', '&lt;entity&gt;', 'back\\slash\\', 'multi\nline\n\nvalue', '> quote', '<!-- comment -->'
  ];
  hostile.forEach((name, index) => env.itemService.create({ name: `${index} ${name.replace(/\n/g, ' ')}`, category_id: category.id, description: name }));
  for (const layout of ['list', 'table', 'records']) {
    const { content } = env.reports.generate({ format: 'md', layout, fields: ['core:name', 'core:category', 'core:description'], title: '# <i>Title</i> |' });
    assert.equal(/(^|[^\\])<(?!br>)[a-z!/]/i.test(content), false, `${layout}: no raw HTML other than <br>`);
    assert.equal(/(^|[^\\])\[/.test(content), false, `${layout}: no unescaped link bracket`);
    assert.equal(/(^|[^\\])`/.test(content), false, `${layout}: no unescaped code`);
    if (layout === 'table') {
      const rows = content.split('\n').filter(line => line.startsWith('| '));
      assert.equal(rows.length, hostile.length + 2);
      for (const row of rows) assert.equal(row.replace(/\\\\/g, '').replace(/\\\|/g, '').split('|').length, 5, row);
    }
    assert.ok(content.includes('multi<br>line<br><br>value'));
  }
});

// ---------- Parity with the Items list ----------

function parityInventory() {
  const env = build();
  const { categoryService, customFieldService, itemService, lifecycle } = env;
  const cameras = categoryService.create({ name: 'Cameras' });
  const audio = categoryService.create({ name: 'audio' });
  const tools = categoryService.create({ name: 'Tools' });
  categoryService.create({ name: 'Empty' });
  const cameraColor = customFieldService.create(cameras.id, { name: 'Color', type: 'color' });
  const audioColor = customFieldService.create(audio.id, { name: 'color', type: 'color' });
  const cameraYear = customFieldService.create(cameras.id, { name: 'Year', type: 'number' });
  const note = customFieldService.create(audio.id, { name: 'Note', type: 'text' });
  const colors = [color('black', '#171717'), color('custom', '#A08C75'), color('custom', '#112233'), color('red'), null];
  const grades = ['excellent', 'good', 'fair', 'poor', 'broken', null];
  const crate = itemService.create({ name: 'Crate 00', category_id: tools.id, location: 'Garage', location_detail: 'Left wall' });
  const box = itemService.create({ name: 'Box 01', category_id: tools.id, location: 'Attic', parent_item_id: crate.id });
  const created = [];
  for (let index = 0; index < 46; index += 1) {
    const category = [cameras, audio, tools][index % 3];
    const values = {};
    if (category === cameras) {
      if (colors[index % 5]) values[cameraColor.id] = colors[index % 5];
      if (index % 4) values[cameraYear.id] = String(1950 + (index * 7) % 60);
    }
    if (category === audio) {
      if (colors[(index + 2) % 5]) values[audioColor.id] = colors[(index + 2) % 5];
      values[note.id] = index % 2 ? `Lens cap ${index}` : `Spare ${index}`;
    }
    created.push(itemService.create({
      // Repeated names make ties that only the id can order.
      name: `${['Alpha', 'beta', 'Gamma', 'delta'][index % 4]} ${String(Math.floor(index / 8)).padStart(2, '0')}`,
      category_id: category.id,
      condition_grade: grades[index % 6],
      condition_notes: index % 5 ? `Scratch ${index % 3}` : null,
      is_new: index % 3 === 0,
      location: index % 7 ? ['Shelf', 'Desk', 'shelf'][index % 3] : null,
      location_detail: index % 2 ? `Drawer ${index % 4}` : null,
      serial_number: index % 6 ? `SN-${index % 9}` : null,
      purchase_date: index % 3 ? `2024-0${1 + index % 9}-1${index % 10}` : null,
      purchase_price: index % 4 ? { amount: String((index * 13) % 200), currency: 'EUR' } : null,
      parent_item_id: index % 9 === 0 ? box.id : index % 11 === 0 ? crate.id : null,
      field_values: values
    }));
  }
  // Retired leaves, so the Active, All, and Retired views differ.
  for (const item of created.filter((entry, index) => index % 10 === 7)) {
    lifecycle.change(item.id, { status: 'retired', reason: 'sold', retired_at: '2026-01-02T03:04:05.000Z', recipient: 'A friend' });
  }
  return { ...env, cameras, audio, tools, cameraColor, audioColor, cameraYear, note };
}

// Every row of the Items list for `query`, page by page.
function listAll(itemService, query) {
  const rows = [];
  for (let page = 1; ; page += 1) {
    const result = itemService.list({ ...query, page: String(page), pageSize: '7' });
    rows.push(...result.items);
    if (page >= result.pagination.pages) return rows;
  }
}

// The report rows of a Markdown table without numbering, as arrays of cell texts.
const tableCells = content => content.split('\n').filter(line => line.startsWith('| ')).slice(2)
  .map(line => line.slice(2, -2).split(' | '));

// The report rows of a TXT table without numbering, as arrays of trimmed cell texts.
const txtCells = content => {
  const lines = content.split('\n');
  return lines.slice(lines.findIndex(line => line.startsWith('+=')) + 1).filter(line => line.startsWith('|'))
    .map(line => line.slice(1, -1).split('|').map(cell => cell.trim()));
};

test('the full report matches the Items list exactly, page after page, for every filter, view, and sort', () => {
  const env = parityInventory();
  const { itemService, reports, cameras, audio, cameraColor, note } = env;
  const colorKey = itemService.columns().fields.find(column => column.type === 'color').key;
  const queries = [
    {},
    { search: 'a' },
    { search: 'drawer 1' },
    { search: 'left wall' },
    { search: 'lens' },
    { categoryId: String(cameras.id) },
    { categoryId: String(audio.id), sort: 'name', direction: 'desc' },
    { condition: 'good' },
    { condition: 'unset' },
    { colorField: colorKey, color: 'custom' },
    { colorField: colorKey, color: 'unset' },
    { colorField: colorKey, color: 'black', lifecycle: 'all' },
    { lifecycle: 'all' },
    { lifecycle: 'retired' },
    { sort: 'location' },
    { sort: 'locationDetail', direction: 'desc' },
    { sort: 'condition', direction: 'desc' },
    { sort: 'purchasePrice' },
    { sort: 'purchaseDate', direction: 'desc', lifecycle: 'all' },
    { sort: 'isNew' },
    { sort: 'category' },
    { sort: colorKey },
    { sort: itemService.columns().fields.find(column => column.label === 'Year').key, direction: 'desc' },
    { sort: itemService.columns().fields.find(column => column.label === 'Note').key },
    { sort: 'unknown-sort' },
    { search: 'zzz-no-match' }
  ];
  assert.ok(cameraColor && note);
  for (const query of queries) {
    const expected = listAll(itemService, query);
    const report = reports.generate({
      format: 'md', layout: 'table', query, header: false, footer: false,
      fields: ['core:name', 'core:category', 'core:location', 'core:locationDetail', 'core:lifecycle', 'core:storedInside']
    });
    assert.equal(report.count, expected.length, JSON.stringify(query));
    const cells = tableCells(report.content);
    const dash = value => value ?? '—';
    assert.deepEqual(cells, expected.map(item => [item.name, item.category_name, dash(item.effective_location), dash(item.effective_location_detail),
      item.lifecycle_status === 'active' ? 'Active' : 'Retired', dash(item.parent_name)]), JSON.stringify(query));
    if (!expected.length) assert.ok(report.content.includes('No items match this report.'));
  }
  // Repeated names come in id order, exactly as the list pages them.
  const alphas = tableCells(reports.generate({ format: 'md', layout: 'table', fields: ['core:name'], header: false, footer: false }).content)
    .map(([name]) => name).filter(name => name === 'Alpha 00');
  assert.equal(alphas.length, 2);
});

test('the current-page scope is exactly that page of the list', () => {
  const { itemService, reports } = parityInventory();
  for (const [page, pageSize] of [['1', '5'], ['3', '5'], ['2', '100'], ['99', '12']]) {
    const query = { sort: 'name', direction: 'desc', page, pageSize };
    const expected = itemService.list(query);
    const report = reports.generate({ format: 'md', layout: 'table', scope: 'page', query, fields: ['core:name'], header: true, footer: false });
    assert.deepEqual(tableCells(report.content).map(([name]) => name), expected.items.map(item => item.name));
    assert.equal(report.count, expected.items.length);
    assert.equal(report.total, expected.pagination.total);
    assert.ok(report.content.includes(`page ${expected.pagination.page} of ${expected.pagination.pages}, ${expected.pagination.pageSize} per page`));
  }
});

test('a clean installation with no categories reports an empty inventory', () => {
  const { reports } = build();
  for (const { format, layout } of COMBINATIONS) {
    const report = reports.generate({ format, layout });
    assert.equal(report.count, 0);
    assert.ok(report.content.includes('No items match this report.'));
    assert.ok(report.content.includes('End of report · 0 records'));
  }
  const fields = reports.fieldsFor({});
  assert.equal(fields.total, 0);
  assert.deepEqual(fields.customFields, []);
  assert.deepEqual(fields.presets, { quick: ['core:name'], standard: ['core:name', 'core:category', 'core:condition', 'core:isNew'] });
});

// ---------- Fields ----------

test('dynamic fields keep their identity: per-category fields, merged and told-apart labels, rename, and delete', () => {
  const env = goldenInventory();
  const { reports, customFieldService, db } = env;
  const discovered = reports.fieldsFor({ query: {} });
  assert.deepEqual(discovered.customFields.map(field => [field.categoryName, field.name, field.type, field.itemCount]), [
    ['Cameras', 'Brand', 'text', 2], ['Cameras', 'Year', 'text', 2], ['Cameras', 'Working', 'boolean', 2], ['Cameras', 'Color', 'color', 2],
    ['Книги', 'Year', 'number', 3], ['Книги', 'brand', 'text', 3]
  ]);
  assert.ok(discovered.customFields.every(field => field.key === `field:${field.fieldId}`));
  // Only the categories of the matching items are offered.
  const cameraOnly = reports.fieldsFor({ query: { search: 'zenit' } });
  assert.deepEqual(cameraOnly.customFields.map(field => field.name), ['Brand', 'Year', 'Working', 'Color']);
  assert.equal(cameraOnly.total, 1);

  const report = reports.generate({ format: 'md', layout: 'table', fields: env.fields, header: false, footer: false });
  const labels = report.columns.map(column => column.label);
  assert.deepEqual(labels, ['Name', 'Category', 'Condition', 'New', 'Location', 'Brand', 'Year (Text)', 'Year (Number)', 'Working', 'Color',
    'Purchase Price', 'Description']);
  const merged = report.columns.find(column => column.label === 'Brand');
  assert.equal(merged.fieldIds.length, 2, 'Brand and brand of two categories share one column');

  const brandId = merged.fieldIds[0];
  customFieldService.rename(brandId, { name: 'Maker' });
  const renamed = reports.generate({ format: 'md', layout: 'table', fields: [`core:name`, `field:${brandId}`], header: false, footer: false });
  assert.deepEqual(renamed.columns.map(column => column.label), ['Name', 'Maker']);
  assert.ok(renamed.content.includes('| Canon AE-1 Program | Canon |'));

  db.prepare('DELETE FROM custom_fields WHERE id = ?').run(brandId);
  failure(() => reports.generate({ fields: ['core:name', `field:${brandId}`] }), 'REPORT_FIELD_NOT_FOUND', { key: `field:${brandId}` });
});

test('missing, not applicable, false, and zero are told apart; money, dates, and multiline text are kept', () => {
  const env = goldenInventory();
  const cells = tableCells(env.reports.generate({ format: 'md', layout: 'table', fields: env.fields, header: false, footer: false }).content);
  const byName = Object.fromEntries(cells.map(row => [row[0], row]));
  // Name, Category, Condition, New, Location, Brand, Year (Text), Year (Number), Working, Color, Purchase Price, Description
  assert.deepEqual(byName['Zenit-E'], ['Zenit-E', 'Cameras', 'Fair', 'Used', '—', 'KMZ', '—', '', 'No', 'Custom #A08C75', '—', '—']);
  assert.deepEqual(byName['Кобзар 😀 東京'], ['Кобзар 😀 東京', 'Книги', '—', 'New', 'Study', 'Тарас Шевченко', '', '0', '', '', '0 UAH', '—']);
  assert.deepEqual(byName['Canon AE-1 Program'].slice(8, 12), ['Yes', 'Black', '149.90 EUR', 'Film camera.<br>Light seals replaced \\| 2024 \\*serviced\\*']);

  const records = env.reports.generate({ format: 'txt', layout: 'records', fields: env.fields, header: false, footer: false, hideEmpty: true }).content;
  assert.match(records, /Year \(Number\) +: 0\n/, 'zero is a value');
  assert.match(records, /Working +: No\n/, 'false is a value');
  assert.equal(records.split('\n\n').find(block => block.includes('Zenit-E')).includes('Location'), false, 'hidden when empty');

  const timestamps = build();
  const category = timestamps.categoryService.create({ name: 'Dated' });
  const item = timestamps.itemService.create({ name: 'Dated item', category_id: category.id, purchase_date: '2024-02-29' });
  timestamps.db.prepare("UPDATE items SET created_at = '2026-06-30 22:30:00' WHERE id = ?").run(item.id);
  timestamps.lifecycle.change(item.id, { status: 'retired', reason: 'gifted', retired_at: '2026-01-31T23:30:00.000Z', note: 'To\nmy sister' });
  const dated = timestamps.reports.generate({
    format: 'md', layout: 'table', query: { lifecycle: 'all' }, timeZone: 'Europe/Kyiv', header: false, footer: false,
    fields: ['core:name', 'core:purchaseDate', 'core:created', 'core:retiredAt', 'core:retiredReason', 'core:retiredNote']
  });
  assert.deepEqual(tableCells(dated.content)[0], ['Dated item', '2024-02-29', '2026-07-01 01:30', '2026-02-01 01:30', 'Gifted', 'To<br>my sister']);
  // Retirement details do not apply to an active item: blank, not a dash.
  const active = build();
  const tools = active.categoryService.create({ name: 'T' });
  active.itemService.create({ name: 'Hammer', category_id: tools.id });
  assert.deepEqual(tableCells(active.reports.generate({ format: 'md', layout: 'table', header: false, footer: false,
    fields: ['core:name', 'core:retiredReason', 'core:serialNumber'] }).content)[0], ['Hammer', '', '—']);
});

test('system configurations never disclose sensitive fields, and filters appear only when asked for', () => {
  const env = parityInventory();
  const sensitive = REPORT_CORE_FIELDS.filter(field => field.sensitive).map(field => field.key);
  assert.deepEqual(sensitive.sort(), ['core:conditionNotes', 'core:description', 'core:location', 'core:locationDetail', 'core:purchaseDate',
    'core:purchasePrice', 'core:retiredNote', 'core:retiredRecipient', 'core:serialNumber', 'core:sourceUrl', 'core:storedInside',
    'core:transferredTo'].sort());
  const standard = env.reports.generate({ query: { search: 'drawer' } });
  assert.deepEqual(standard.columns.map(column => column.key), ['core:name', 'core:category', 'core:condition', 'core:isNew']);
  assert.equal(standard.content.includes('drawer'), false, 'the search text is not printed without includeFilters');
  assert.equal(standard.content.includes('Filters'), false);
  for (const value of ['Garage', 'SN-', 'EUR', 'Drawer', 'Scratch', 'A friend']) assert.equal(standard.content.includes(value), false, value);
  const all = env.reports.generate({ query: { lifecycle: 'all' } });
  assert.deepEqual(all.columns.map(column => column.key), ['core:name', 'core:category', 'core:condition', 'core:isNew', 'core:lifecycle']);
  assert.ok(all.content.includes('All items, active and retired'));
  assert.deepEqual(env.reports.generate({ preset: 'quick' }).columns.map(column => column.key), ['core:name']);
  const colorKey = env.itemService.columns().fields.find(column => column.type === 'color').key;
  const withFilters = env.reports.generate({
    includeFilters: true,
    width: 'auto',
    query: { search: 'drawer', categoryId: String(env.cameras.id), condition: 'unset', colorField: colorKey, color: 'custom', sort: 'purchasePrice', direction: 'desc' }
  });
  assert.ok(withFilters.content.includes('Filters   : Search: "drawer"; Category: Cameras; Condition: Not set; Color: Custom'));
  assert.ok(withFilters.content.includes('Sort      : Purchase Price, descending'));
});

test('grouping by category uses category identities, sorted by name, and numbering continues across groups', () => {
  const env = build();
  const first = env.categoryService.create({ name: 'Same' });
  const books = env.categoryService.create({ name: 'books' });
  env.itemService.create({ name: 'A', category_id: books.id });
  env.itemService.create({ name: 'B', category_id: first.id });
  env.db.prepare('UPDATE categories SET name = ? WHERE id = ?').run('Same ', books.id);
  const content = env.reports.generate({ format: 'md', layout: 'list', groupByCategory: true, numbering: true, header: false, footer: false }).content;
  // Two categories that print the same name stay two groups, in name then id order.
  assert.equal(content, [
    '## Same · 1 record', '', '1. **B** — Category: Same · Condition: — · New: Used', '',
    '## Same · 1 record', '', '2. **A** — Category: Same · Condition: — · New: Used', ''
  ].join('\n'));
});

test('Ukrainian labels, plurals, and number formats come from the interface locale', () => {
  const env = goldenInventory();
  const report = env.reports.generate({ locale: 'uk', format: 'md', layout: 'list', fields: ['core:name', 'core:isNew', 'core:condition'] });
  assert.ok(report.content.startsWith('# Звіт про інвентар\n'));
  assert.ok(report.content.includes('- **Записів:** 5'));
  assert.ok(report.content.includes('*Кінець звіту · 5 записів*'));
  assert.ok(report.content.includes('**Zenit-E** — Новий: Вживаний · Стан: Задовільний'));
  assert.equal(report.fileName, 'Звіт-про-інвентар-2026-12-19.md');
});

// ---------- Preview, limits, and validation ----------

test('a preview uses the same formatter, says it is partial, and a full export never is', () => {
  const env = parityInventory();
  const full = env.reports.generate({ format: 'txt', layout: 'list', fields: ['core:name'], numbering: true });
  const preview = env.reports.generate({ format: 'txt', layout: 'list', fields: ['core:name'], numbering: true, preview: { limit: 3 } });
  assert.deepEqual(preview.preview, { shown: 3, count: full.count, truncated: true, exportable: true });
  assert.equal(full.preview, null);
  const body = content => content.split('\n').filter(line => /^\s*\d+\. /.test(line));
  assert.deepEqual(body(preview.content), body(full.content).slice(0, 3));
  assert.ok(preview.content.includes(`Preview: the first 3 of ${full.count} records. The full report includes every record.`));
  assert.equal(full.content.includes('Preview'), false);
  assert.equal(env.reports.generate({ preview: true }).preview.shown, Math.min(REPORT_LIMITS.defaultPreviewRecords, full.count));
});

test('requests are validated strictly; nothing unknown is ignored', () => {
  const { reports } = goldenInventory();
  const refusals = [
    [null, 'REPORT_OPTION_INVALID', { option: 'body' }],
    [[], 'REPORT_OPTION_INVALID', { option: 'body' }],
    [{ unknown: true }, 'REPORT_OPTION_INVALID', { option: 'unknown' }],
    [{ __proto__: { polluted: 1 }, format: 'pdf' }, 'REPORT_OPTION_INVALID', { option: 'format' }],
    [{ format: 'html' }, 'REPORT_OPTION_INVALID', { option: 'format' }],
    [{ layout: 'grid' }, 'REPORT_OPTION_INVALID', { option: 'layout' }],
    [{ width: 100 }, 'REPORT_OPTION_INVALID', { option: 'width' }],
    [{ width: '80' }, 'REPORT_OPTION_INVALID', { option: 'width' }],
    [{ numbering: 'yes' }, 'REPORT_OPTION_INVALID', { option: 'numbering' }],
    [{ title: 'x'.repeat(121) }, 'REPORT_OPTION_INVALID', { option: 'title' }],
    [{ title: 42 }, 'REPORT_OPTION_INVALID', { option: 'title' }],
    [{ locale: 'de' }, 'REPORT_OPTION_INVALID', { option: 'locale' }],
    [{ timeZone: 'Mars/Olympus' }, 'REPORT_OPTION_INVALID', { option: 'timeZone' }],
    [{ preview: { limit: 101 } }, 'REPORT_OPTION_INVALID', { option: 'preview' }],
    [{ preview: { limit: 5, extra: 1 } }, 'REPORT_OPTION_INVALID', { option: 'preview' }],
    [{ preview: 'yes' }, 'REPORT_OPTION_INVALID', { option: 'preview' }],
    [{ scope: 'inventory' }, 'REPORT_OPTION_INVALID', { option: 'scope' }],
    [{ preset: 'quick', fields: ['core:name'] }, 'REPORT_OPTION_INVALID', { option: 'preset' }],
    [{ preset: 'custom' }, 'REPORT_FIELDS_INVALID'],
    [{ fields: [] }, 'REPORT_FIELDS_INVALID'],
    [{ fields: 'core:name' }, 'REPORT_FIELDS_INVALID'],
    [{ fields: ['core:category'] }, 'REPORT_FIELDS_INVALID'],
    [{ fields: ['core:name', 'core:name'] }, 'REPORT_FIELDS_INVALID'],
    [{ fields: ['core:name', { key: 1 }] }, 'REPORT_FIELDS_INVALID'],
    [{ fields: ['core:name', ...Array.from({ length: 40 }, (value, index) => `field:${index + 1}`)] }, 'REPORT_FIELDS_INVALID'],
    [{ fields: ['core:name', 'core:photo'] }, 'REPORT_FIELD_NOT_FOUND'],
    [{ fields: ['core:name', 'core:uuid'] }, 'REPORT_FIELD_NOT_FOUND'],
    [{ fields: ['core:name', 'field:abc'] }, 'REPORT_FIELD_NOT_FOUND'],
    [{ fields: ['core:name', 'field:999'] }, 'REPORT_FIELD_NOT_FOUND'],
    [{ fields: ['core:name', 'custom:text:brand'] }, 'REPORT_FIELD_NOT_FOUND'],
    [{ query: 'search=a' }, 'REPORT_QUERY_INVALID', { param: 'query' }],
    [{ query: { fields: 'custom:text:brand' } }, 'REPORT_QUERY_INVALID', { param: 'fields' }],
    [{ query: { search: ['a', 'b'] } }, 'REPORT_QUERY_INVALID', { param: 'search' }],
    [{ query: { search: { $ne: 1 } } }, 'REPORT_QUERY_INVALID', { param: 'search' }],
    [{ query: { search: 'x'.repeat(1001) } }, 'REPORT_QUERY_INVALID', { param: 'search' }],
    [{ query: { lifecycle: 'deleted' } }, 'ITEM_LIFECYCLE_FILTER_INVALID']
  ];
  for (const [body, code, params] of refusals) failure(() => reports.generate(body), code, params);
  failure(() => reports.fieldsFor({ query: {}, format: 'txt' }), 'REPORT_OPTION_INVALID', { option: 'format' });
  failure(() => reports.fieldsFor({ query: { lifecycle: 'gone' } }), 'ITEM_LIFECYCLE_FILTER_INVALID');
  // SQL-looking input is only ever a bound search value.
  const injected = reports.generate({ query: { search: "'; DROP TABLE items; --", sort: 'name; DROP TABLE items' } });
  assert.equal(injected.count, 0);
  assert.equal(reports.generate({}).count, 5);
});

test('reports never write: the database is byte-for-byte unchanged and no write statement runs', () => {
  const env = goldenInventory();
  const snapshot = () => ['items', 'item_field_values', 'custom_fields', 'categories', 'database_metadata', 'item_events']
    .map(table => env.db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());
  const before = snapshot();
  const changes = env.db.prepare('SELECT total_changes() AS count').get().count;
  const prepare = env.db.prepare.bind(env.db);
  const statements = [];
  env.db.prepare = sql => { statements.push(sql); return prepare(sql); };
  for (const { format, layout } of COMBINATIONS) env.reports.generate({ format, layout, fields: env.fields, width: 'auto', groupByCategory: true });
  env.reports.fieldsFor({ query: { search: 'a' } });
  env.db.prepare = prepare;
  assert.equal(statements.some(sql => /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE)\b/i.test(sql.replace(/LEFT JOIN|ROOTS_CTE/g, ''))), false);
  assert.equal(env.db.prepare('SELECT total_changes() AS count').get().count, changes);
  assert.deepEqual(snapshot(), before);
});

// ---------- Scale ----------

// Fills `count` items over three categories with a text and a number field, in a few statements.
function syntheticInventory(count, description = null) {
  const env = build();
  const categories = ['Alpha', 'Beta', 'Gamma'].map(name => env.categoryService.create({ name }));
  const fields = categories.flatMap(category => [
    env.customFieldService.create(category.id, { name: 'Code', type: 'text' }),
    env.customFieldService.create(category.id, { name: 'Weight', type: 'number' })
  ]);
  env.db.transaction(() => {
    const insert = env.db.prepare(`INSERT INTO items (uuid, name, category_id, condition_grade, location, description)
      VALUES (lower(hex(randomblob(16))), ?, ?, ?, ?, ?)`);
    const value = env.db.prepare('INSERT INTO item_field_values (item_id, field_id, value) VALUES (?, ?, ?)');
    for (let index = 0; index < count; index += 1) {
      const category = index % 3;
      const id = insert.run(`Item ${String(index).padStart(6, '0')}`, categories[category].id, ['good', 'fair', null][index % 3], `Shelf ${index % 50}`, description).lastInsertRowid;
      value.run(id, fields[category * 2].id, `C-${index}`);
      value.run(id, fields[category * 2 + 1].id, String(index % 997));
    }
  })();
  return { ...env, fieldKeys: ['core:name', 'core:category', 'core:condition', ...fields.map(field => `field:${field.id}`)] };
}

test('500, 1,000, and 10,000 records: a bounded number of set-based statements, no statement per item', t => {
  for (const count of [500, 1000, 10000]) {
    const env = syntheticInventory(count);
    const prepare = env.db.prepare.bind(env.db);
    let statements = 0;
    env.db.prepare = sql => { statements += 1; return prepare(sql); };
    const started = performance.now();
    const report = env.reports.generate({ format: 'txt', layout: 'table', width: 132, fields: env.fieldKeys, query: { sort: 'name' } });
    const elapsed = performance.now() - started;
    env.db.prepare = prepare;
    const batches = Math.ceil(count / REPORT_BATCH_SIZE);
    // Field catalog twice (columns, criteria), the count, and two statements per batch.
    assert.ok(statements <= 4 + 2 * batches, `${statements} statements for ${count} records`);
    assert.equal(report.count, count);
    assert.equal(report.content.split('\n').filter(line => line.startsWith('| Item ')).length, count);
    t.diagnostic(`${count} records: ${statements} statements, ${elapsed.toFixed(0)} ms, ${report.bytes} bytes`);
  }
});

test('a full export above the record or size limit fails with guidance instead of a partial report', () => {
  const env = syntheticInventory(REPORT_LIMITS.maxRecords + 1);
  failure(() => env.reports.generate({ preset: 'quick' }), 'REPORT_TOO_MANY_RECORDS', { count: REPORT_LIMITS.maxRecords + 1, max: REPORT_LIMITS.maxRecords });
  // A narrower query, a page, or a preview still works.
  assert.equal(env.reports.generate({ preset: 'quick', query: { search: 'Item 000' } }).count, 1000);
  assert.equal(env.reports.generate({ preset: 'quick', scope: 'page', query: { page: '2', pageSize: '100' } }).count, 100);
  assert.equal(env.reports.generate({ preset: 'quick', preview: { limit: 10 } }).preview.truncated, true);

  const large = syntheticInventory(5000, 'x'.repeat(1000) + ' '.repeat(1) + 'y'.repeat(1000));
  failure(() => large.reports.generate({ layout: 'records', fields: ['core:name', 'core:description'] }), 'REPORT_TOO_LARGE', { max: 8 });
});

test('two fields of one category whose names differ only in Unicode case keep separate columns and values', () => {
  const env = build();
  const { categoryService, customFieldService, itemService, reports } = env;
  const books = categoryService.create({ name: 'Books' });
  const films = categoryService.create({ name: 'Films' });
  // SQLite NOCASE folds only ASCII, so the ordinary create service accepts both names in one category.
  const upper = customFieldService.create(books.id, { name: 'Рік', type: 'number' });
  const lower = customFieldService.create(books.id, { name: 'рік', type: 'number' });
  const filmYear = customFieldService.create(films.id, { name: 'РІК', type: 'number' });
  itemService.create({ name: 'Only lower', category_id: books.id, field_values: { [lower.id]: '1840' } });
  itemService.create({ name: 'Both', category_id: books.id, field_values: { [upper.id]: '1912', [lower.id]: '1913' } });
  itemService.create({ name: 'Film', category_id: films.id, field_values: { [filmYear.id]: '1966' } });
  const fields = ['core:name', `field:${upper.id}`, `field:${lower.id}`, `field:${filmYear.id}`];
  for (const format of ['md', 'txt']) {
    const report = reports.generate({ format, layout: 'table', fields, header: false, footer: false, query: { sort: 'name' } });
    // The film's field joins the first column (another category); the second field of Books keeps its own.
    assert.deepEqual(report.columns.map(column => column.fieldIds ?? []), [[], [upper.id, filmYear.id], [lower.id]]);
    assert.deepEqual(report.columns.map(column => column.label), ['Name', `Рік (Number) #${upper.id}`, `рік (Number) #${lower.id}`]);
    const missing = format === 'md' ? '—' : '-';
    assert.deepEqual((format === 'md' ? tableCells : txtCells)(report.content), [
      ['Both', '1912', '1913'], ['Film', '1966', ''], ['Only lower', missing, '1840']
    ]);
  }
});

// Whether text holds a control character other than a line break, or a bidirectional control.
const hasControls = text => [...text].some(character => {
  const code = character.codePointAt(0);
  return (code < 0x20 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
});

test('custom labels are normalized for the report: tabs, escape sequences, controls, and line breaks never reach it', () => {
  const env = build();
  const { categoryService, customFieldService, itemService, reports } = env;
  const category = categoryService.create({ name: 'Cat\u001b[31megory\tname' });
  const tabbed = customFieldService.create(category.id, { name: 'Serial\tcode', type: 'text' });
  const coloured = customFieldService.create(category.id, { name: '\u001b[31mRed\u001b[0m \u202ELabel', type: 'text' });
  const broken = customFieldService.create(category.id, { name: 'Two\nlines', type: 'text' });
  const blank = customFieldService.create(category.id, { name: '\u001b[0m\u0007', type: 'text' });
  itemService.create({ name: 'Thing', category_id: category.id, field_values: { [tabbed.id]: 'A1', [coloured.id]: 'B2', [broken.id]: 'C3', [blank.id]: 'D4' } });
  const fields = ['core:name', 'core:category', ...[tabbed, coloured, broken, blank].map(field => `field:${field.id}`)];
  const labels = ['Name', 'Category', 'Serial code', 'Red Label', 'Two lines', `Text #${blank.id}`];
  for (const format of ['txt', 'md']) {
    for (const layout of ['list', 'table', 'records']) {
      for (const groupByCategory of [false, true]) {
        const report = reports.generate({ format, layout, fields, groupByCategory, width: 132 });
        assert.deepEqual(report.columns.map(column => column.label), labels);
        assert.equal(hasControls(report.content), false, `${format} ${layout}`);
        if (format === 'txt' && layout === 'table') assertAlignedTables(report.content);
      }
    }
  }
  const table = reports.generate({ format: 'txt', layout: 'table', fields, width: 132, header: false, footer: false });
  assert.match(table.content, /\| Name +\| Category +\| Serial code +\| Red Label +\| Two lines +\| Text #\d+ +\|/);
});

test('a report reads only the long text it shows and measures its size before it reads a row', () => {
  const env = syntheticInventory(30, 'd'.repeat(5000));
  const prepare = env.db.prepare.bind(env.db);
  const statements = [];
  env.db.prepare = sql => { statements.push(sql); return prepare(sql); };
  const quick = env.reports.generate({ preset: 'quick', layout: 'list' });
  env.db.prepare = prepare;
  assert.equal(quick.content.includes('ddd'), false);
  const batch = statements.find(sql => sql.includes('null AS description'));
  assert.ok(batch, 'the batch leaves out the description it does not show');
  assert.ok(statements.findIndex(sql => sql.includes('AS printed')) < statements.indexOf(batch), 'the measurement runs first');
  assert.ok(env.reports.generate({ layout: 'list', fields: ['core:name', 'core:description'] }).content.includes('d'.repeat(50)));

  // Oversized text is refused from the measurement alone: not a single batch is read.
  const large = syntheticInventory(1200, 'x'.repeat(8000));
  const before = large.db.prepare.bind(large.db);
  const read = [];
  large.db.prepare = sql => { read.push(sql); return before(sql); };
  failure(() => large.reports.generate({ layout: 'list', fields: ['core:name', 'core:description'] }), 'REPORT_TOO_LARGE', { max: 8 });
  large.db.prepare = before;
  assert.equal(read.some(sql => sql.includes('i.description') && sql.includes('LIMIT @limit') && !sql.includes('AS printed')), false);
  // The same items without their description are reported, and a preview measures only what it shows.
  assert.equal(large.reports.generate({ preset: 'quick' }).count, 1200);
  assert.equal(large.reports.generate({ layout: 'list', fields: ['core:name', 'core:description'], preview: { limit: 5 } }).preview.shown, 5);
});

test('a custom text value too long for the report is refused before it is read', () => {
  const env = syntheticInventory(3);
  const field = env.customFieldService.create(env.categoryService.list()[0].id, { name: 'Notes', type: 'text' });
  const item = env.db.prepare('SELECT id FROM items WHERE category_id = ? LIMIT 1').get(env.categoryService.list()[0].id);
  env.db.prepare('INSERT INTO item_field_values (item_id, field_id, value) VALUES (?, ?, ?)').run(item.id, field.id, 'n'.repeat(REPORT_LIMITS.maxBytes + 1));
  failure(() => env.reports.generate({ fields: ['core:name', `field:${field.id}`] }), 'REPORT_TOO_LARGE', { max: 8 });
  assert.equal(env.reports.generate({ preset: 'quick' }).count, 3);
});

test('padding and wrapping stop at the size limit: rendering is bounded by its output, not only by its input', () => {
  // Text that fits the measurement but expands past the limit once it is wrapped into a narrow column.
  const model = {
    title: 'R', format: 'txt', layout: 'table', width: 240, numbering: false, hideEmpty: false, numberLabel: '#', groupedHeadings: false,
    header: null, footer: null, previewNote: null, emptyText: '',
    columns: [{ key: 'a', label: 'A', align: 'left' }, ...Array.from({ length: 20 }, (_, index) => ({ key: `c${index}`, label: 'Wide column', align: 'left' }))],
    groups: [{ heading: null, records: [{ number: 1, title: 'x', cells: [
      { text: 'w '.repeat(20000), state: 'value', label: 'A' },
      ...Array.from({ length: 20 }, () => ({ text: 'v', state: 'value', label: 'Wide column' }))
    ] }] }],
    recordCount: 1, lastNumber: 1
  };
  assert.throws(() => renderTxt(model, { maxBytes: 100000 }), error => error.code === 'REPORT_TOO_LARGE');
  assert.ok(renderTxt(model).length > 100000, 'unbounded, the same model renders far more than its input');
  const markdown = { ...model, format: 'md', groups: [{ heading: null, records: [{ ...model.groups[0].records[0],
    cells: [{ text: '| '.repeat(60000), state: 'value', label: 'A' }] }] }], columns: [model.columns[0]] };
  assert.throws(() => renderMarkdown(markdown, { maxBytes: 150000 }), error => error.code === 'REPORT_TOO_LARGE');
});

test('the response tells the rendered columns from the selected ones, and an over-limit preview says it cannot be exported', () => {
  const env = goldenInventory();
  const report = env.reports.generate({ format: 'txt', layout: 'table', hideEmpty: true, fields: ['core:name', 'core:serialNumber', 'core:condition'] });
  assert.deepEqual(report.columns.map(column => [column.key, column.shown]), [['core:name', true], ['core:serialNumber', false], ['core:condition', true]]);
  assert.equal(report.content.includes(report.columns[1].label), false);

  const many = syntheticInventory(REPORT_LIMITS.maxRecords + 1);
  const preview = many.reports.generate({ preset: 'quick', preview: { limit: 2 } });
  assert.deepEqual(preview.preview, { shown: 2, count: REPORT_LIMITS.maxRecords + 1, truncated: true, exportable: false });
  assert.ok(preview.content.replace(/\s+/g, ' ').includes('A full export allows at most 10,000 records'));
  assert.equal(preview.content.includes('The full report includes every record'), false);
});

/*
  SQLite's LENGTH() of a TEXT stops at the first NUL, which stored text may hold, so the measurement
  counts stored bytes instead. A text led by NUL would otherwise measure as empty and be read in full.
*/
test('text with embedded NUL characters is measured in full and refused before any batch or value is read', () => {
  const env = syntheticInventory(1);
  const [category] = env.categoryService.list();
  const notes = env.customFieldService.create(category.id, { name: 'Notes', type: 'text' });
  // The ordinary services store a NUL inside a description and a text custom value.
  const stored = env.itemService.create({ name: 'Real', category_id: category.id, description: '\u0000desc', field_values: { [notes.id]: '\u0000note' } });
  assert.equal(env.db.prepare('SELECT description FROM items WHERE id = ?').get(stored.id).description, '\u0000desc');
  assert.equal(env.db.prepare('SELECT LENGTH(description) AS size FROM items WHERE id = ?').get(stored.id).size, 0, 'LENGTH() alone would see nothing');

  const huge = '\u0000' + 'x'.repeat(8000);
  env.db.transaction(() => {
    const insert = env.db.prepare(`INSERT INTO items (uuid, name, category_id, description) VALUES (lower(hex(randomblob(16))), ?, ?, ?)`);
    const value = env.db.prepare('INSERT INTO item_field_values (item_id, field_id, value) VALUES (?, ?, ?)');
    for (let index = 0; index < 1200; index += 1) value.run(insert.run(`NUL ${index}`, category.id, huge).lastInsertRowid, notes.id, huge);
  })();
  const repository = env.reports.items;
  const calls = { rows: 0, values: 0 };
  const { listReportRows, listColumnValues } = repository;
  repository.listReportRows = function (...args) { calls.rows += 1; return listReportRows.apply(this, args); };
  repository.listColumnValues = function (...args) { calls.values += 1; return listColumnValues.apply(this, args); };
  for (const fields of [['core:name', 'core:description'], ['core:name', `field:${notes.id}`]]) {
    for (const format of ['txt', 'md']) {
      failure(() => env.reports.generate({ format, layout: 'list', fields }), 'REPORT_TOO_LARGE', { max: 8 });
    }
  }
  assert.deepEqual(calls, { rows: 0, values: 0 }, 'refused from the measurement alone');
  // The Quick preset still leaves the long text out, and a preview measures only what it shows.
  assert.equal(env.reports.generate({ preset: 'quick' }).count, 1202);
  assert.equal(env.reports.generate({ layout: 'list', fields: ['core:name', 'core:description', `field:${notes.id}`], preview: { limit: 3 } }).preview.shown, 3);
  assert.ok(calls.rows > 0);
});

test('multibyte text is measured in UTF-8 bytes, not characters', () => {
  const env = syntheticInventory(1);
  const [category] = env.categoryService.list();
  // 4.5 Mi characters, 9 MiB in UTF-8: under the limit in characters, over it in bytes.
  env.db.prepare(`INSERT INTO items (uuid, name, category_id, description) VALUES (lower(hex(randomblob(16))), 'Ukrainian', ?, ?)`)
    .run(category.id, 'ї'.repeat(4.5 * 1024 * 1024));
  const repository = env.reports.items;
  let rows = 0;
  const { listReportRows } = repository;
  repository.listReportRows = function (...args) { rows += 1; return listReportRows.apply(this, args); };
  failure(() => env.reports.generate({ layout: 'list', fields: ['core:name', 'core:description'] }), 'REPORT_TOO_LARGE', { max: 8 });
  assert.equal(rows, 0);
});

// ---------- Demo and HTTP ----------

test('the Report Generator builds its query from the Items context and refuses anything it would drop', async () => {
  const { readReportQuery } = await import('../server/src/services/reportService.js');
  const context = { search: 'lens', categoryId: 3, condition: '', colorField: '', color: '', lifecycle: 'retired', sort: 'name', direction: 'desc' };
  const query = reportQueryOf(context);
  // Empty values are left out, as the Items list leaves them out of its own request.
  assert.deepEqual(query, { search: 'lens', categoryId: 3, lifecycle: 'retired', sort: 'name', direction: 'desc' });
  // Every context key is a query parameter the report engine accepts.
  assert.deepEqual(readReportQuery(Object.fromEntries(REPORT_CONTEXT_KEYS.map(key => [key, 'x']))), Object.fromEntries(REPORT_CONTEXT_KEYS.map(key => [key, 'x'])));
  assert.deepEqual(reportQueryOf({}), {});
  // Rows, visible columns, the page, and malformed values never travel silently.
  for (const bad of [{ fields: 'custom:text:brand' }, { page: 2 }, { items: [] }, { search: true }, { categoryId: Number.NaN }, { sort: { key: 'name' } }]) {
    assert.throws(() => reportQueryOf(bad), TypeError, JSON.stringify(bad));
  }
  for (const bad of [null, undefined, 'search=lens', []]) assert.throws(() => reportQueryOf(bad), TypeError);
});

test('every core report field has an interface label in both locales', () => {
  for (const locale of ['en', 'uk']) {
    const messages = JSON.parse(fs.readFileSync(`client/src/i18n/locales/${locale}.json`, 'utf8'));
    for (const field of REPORT_CORE_FIELDS) {
      const label = coreFieldLabelKey(field.attribute).split('.').reduce((node, key) => node?.[key], messages);
      assert.equal(typeof label, 'string', `${locale} ${field.key}`);
    }
  }
});

test('the public demo runs the same report engine over its in-browser database', async () => {
  const SQL = await initSqlJs();
  const services = createDemoServices(SQL);
  const photosDir = new URL('../client/src/demo/photos/', import.meta.url);
  seedDemoInventory(services, new Map(photoFiles.map(name => [name, new Uint8Array(fs.readFileSync(new URL(name, photosDir)))])), 'en');
  const list = listAll(services.itemService, { sort: 'name' });
  const report = services.reportService.generate({ format: 'md', layout: 'table', fields: ['core:name', 'core:location'], query: { sort: 'name' }, header: false, footer: false });
  assert.ok(list.length > 0);
  assert.deepEqual(tableCells(report.content).map(([name]) => name), list.map(item => item.name.replace(/[\\`*_[\]<>|~&$]/g, '\\$&')));
  const custom = services.reportService.fieldsFor({}).customFields;
  assert.ok(custom.length > 0);
  // The size measurement and the projected batches run on sql.js too.
  const keys = ['core:name', 'core:description', ...custom.slice(0, 5).map(field => field.key)];
  const records = services.reportService.generate({ format: 'txt', layout: 'records', fields: keys, query: { sort: 'name' } });
  assert.equal(records.count, list.length);
  assert.deepEqual(records.columns.flatMap(column => column.keys ?? [column.key]), keys);
});

test('HTTP: POST /api/items/report and /fields answer JSON, refuse bad input with codes, and leave the database alone', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'inventory-report-http-'));
  const server = await startServer(dataDir);
  try {
    const { base, fetch: admin } = server;
    const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const category = await (await admin(`${base}/api/categories`, json({ name: 'Cameras' }))).json();
    await admin(`${base}/api/items`, json({ name: 'Leica M6', category_id: category.id }));
    const before = await (await admin(`${base}/api/database/metadata`)).json();
    const response = await admin(`${base}/api/items/report`, json({ format: 'md', layout: 'records', preset: 'quick' }));
    assert.equal(response.status, 200);
    const report = await response.json();
    assert.equal(report.count, 1);
    assert.match(report.content, /^# Inventory report\n/);
    assert.match(report.content, /## Leica M6/);
    const fields = await (await admin(`${base}/api/items/report/fields`, json({ query: { search: 'leica' } }))).json();
    assert.equal(fields.total, 1);
    const refused = await admin(`${base}/api/items/report`, json({ format: 'pdf' }));
    assert.equal(refused.status, 400);
    assert.deepEqual(await refused.json(), { error: { code: 'REPORT_OPTION_INVALID', params: { option: 'format' } } });
    // A browser session still needs the anti-CSRF header, as for every POST.
    const noCsrf = await fetch(`${base}/api/items/report`, { ...json({}), headers: { 'Content-Type': 'application/json', cookie: admin.session.cookie } });
    assert.equal(noCsrf.status, 403);
    const after = await (await admin(`${base}/api/database/metadata`)).json();
    assert.equal(after.last_updated_at, before.last_updated_at);
  } finally {
    await stopServer(server.child);
    await rm(dataDir, { recursive: true, force: true });
  }
});
