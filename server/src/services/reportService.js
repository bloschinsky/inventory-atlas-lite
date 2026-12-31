import { httpError } from '../httpError.js';
import { listedItemResponse, readListPage } from './itemService.js';
import { NAME_FIELD, REPORT_CORE_FIELDS, REPORT_FORMATS, REPORT_LAYOUTS, REPORT_LIMITS, REPORT_PRESETS, REPORT_SCOPES,
  REPORT_WIDTHS, coreFieldLabelKey, customFieldIdOf, customFieldKey, customFieldRef, presetFields } from '../../../shared/reportOptions.js';
import { CORE_ITEM_COLUMNS, customColumnKey } from '../../../shared/itemColumns.js';
import { buildReportModel, formatTimestamp } from '../reports/reportModel.js';
import { REPORT_LOCALES, createTranslator } from '../reports/reportMessages.js';
import { singleLine } from '../reports/textLayout.js';
import { renderTxt } from '../reports/txtRenderer.js';
import { renderMarkdown } from '../reports/markdownRenderer.js';
import { reportTooLarge } from '../reports/reportLines.js';

/*
  The read-only report engine of the Items list (POST /api/items/report). A report is described by
  the same query the Items page sends (search, filters, lifecycle view, sort) plus its own options,
  never by rows the browser already loaded. The matching items are read in bounded batches, in the
  list's exact order, inside one read transaction, so every batch comes from one snapshot. Custom
  values are read per batch in one statement; nothing is read per item, nothing is written, and the
  rendered text is returned without being logged or stored.
*/

export const REPORT_BATCH_SIZE = 500;

const QUERY_KEYS = ['search', 'categoryId', 'condition', 'colorField', 'color', 'lifecycle', 'sort', 'direction', 'page', 'pageSize'];
const OPTION_KEYS = ['query', 'scope', 'preset', 'fields', 'format', 'layout', 'title', 'width', 'header', 'footer', 'includeFilters',
  'numbering', 'hideEmpty', 'groupByCategory', 'locale', 'timeZone', 'preview'];
const MAX_QUERY_VALUE = 1000;
const MIME = { txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8' };

/*
  A report is measured in stored UTF-8 bytes before it reads a row. The text of its columns must fit
  the export size, since what it prints is that text in UTF-8 (less the controls normalization
  removes); everything a batch reads, printed or not (such as the root container's name for the
  effective location), must fit twice that. Embedded NUL characters count like any other.
*/
export const REPORT_MAX_READ_TEXT = 2 * REPORT_LIMITS.maxBytes;

const CORE_BY_KEY = new Map(REPORT_CORE_FIELDS.map(field => [field.key, field]));

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = option => httpError(400, 'REPORT_OPTION_INVALID', { option });

/*
  The Items query of a report: exactly the parameters the Items page sends, each a short string or a
  number. Anything else, including the page's visible columns, is refused rather than ignored, so a
  report never silently differs from what its caller meant.
*/
export function readReportQuery(query) {
  if (query === undefined || query === null) return {};
  if (!isPlainObject(query)) throw httpError(400, 'REPORT_QUERY_INVALID', { param: 'query' });
  const result = {};
  for (const [key, value] of Object.entries(query)) {
    if (!QUERY_KEYS.includes(key)) throw httpError(400, 'REPORT_QUERY_INVALID', { param: key });
    if (value === null || value === undefined) continue;
    const valid = (typeof value === 'string' && value.length <= MAX_QUERY_VALUE) || (typeof value === 'number' && Number.isFinite(value));
    if (!valid) throw httpError(400, 'REPORT_QUERY_INVALID', { param: key });
    result[key] = String(value);
  }
  return result;
}

const readChoice = (body, option, choices, fallback) => {
  const value = body[option];
  if (value === undefined || value === null) return fallback;
  if (!choices.includes(value)) throw invalid(option);
  return value;
};

const readFlag = (body, option, fallback) => {
  const value = body[option];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw invalid(option);
  return value;
};

function readTimeZone(value) {
  if (value === undefined || value === null) return 'UTC';
  if (typeof value !== 'string' || value.length > 64) throw invalid('timeZone');
  try {
    // Validated by Intl, but kept as the caller wrote it: Intl may answer an older alias (Europe/Kiev).
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
    return value;
  } catch {
    throw invalid('timeZone');
  }
}

function readPreview(value) {
  if (value === undefined || value === null || value === false) return null;
  if (value === true) return REPORT_LIMITS.defaultPreviewRecords;
  const limit = isPlainObject(value) ? value.limit : undefined;
  if (Object.keys(value ?? {}).some(key => key !== 'limit') || !Number.isInteger(limit) || limit < 1 || limit > REPORT_LIMITS.maxPreviewRecords) {
    throw invalid('preview');
  }
  return limit;
}

// Every option of a report request, validated; an unknown option is refused.
export function readReportOptions(body) {
  if (!isPlainObject(body)) throw invalid('body');
  for (const key of Object.keys(body)) if (!OPTION_KEYS.includes(key)) throw invalid(key);
  const title = body.title === undefined || body.title === null ? '' : body.title;
  if (typeof title !== 'string' || title.length > REPORT_LIMITS.maxTitleLength * 4) throw invalid('title');
  const cleanTitle = singleLine(title);
  if ([...cleanTitle].length > REPORT_LIMITS.maxTitleLength) throw invalid('title');
  const fields = body.fields ?? null;
  const preset = readChoice(body, 'preset', REPORT_PRESETS, fields ? 'custom' : 'standard');
  if (fields && preset !== 'custom') throw invalid('preset');
  if (!fields && preset === 'custom') throw httpError(400, 'REPORT_FIELDS_INVALID', { max: REPORT_LIMITS.maxFields });
  return {
    query: readReportQuery(body.query),
    scope: readChoice(body, 'scope', REPORT_SCOPES, 'all'),
    preset,
    fields,
    format: readChoice(body, 'format', REPORT_FORMATS, 'txt'),
    layout: readChoice(body, 'layout', REPORT_LAYOUTS, 'table'),
    title: cleanTitle,
    width: readChoice(body, 'width', REPORT_WIDTHS, 80),
    header: readFlag(body, 'header', true),
    footer: readFlag(body, 'footer', true),
    includeFilters: readFlag(body, 'includeFilters', false),
    numbering: readFlag(body, 'numbering', false),
    hideEmpty: readFlag(body, 'hideEmpty', false),
    groupByCategory: readFlag(body, 'groupByCategory', false),
    locale: readChoice(body, 'locale', REPORT_LOCALES, 'en'),
    timeZone: readTimeZone(body.timeZone),
    preview: readPreview(body.preview)
  };
}

// A file name that is safe on every system: no path or reserved characters, never empty.
export function reportFileName(title, date, format) {
  const base = title.replace(/[\\/:*?"<>|]/g, ' ').replace(/[\s.]+/g, ' ').trim().slice(0, 80).trim().replace(/ /g, '-');
  return `${base || 'inventory-report'}-${date}.${format}`;
}

export class ReportService {
  // `clock` returns the generation time; tests pass a fixed one so golden outputs stay stable.
  constructor({ itemRepository, customFieldRepository, categoryRepository, itemService, itemRelationRepository, clock = () => new Date() }) {
    this.items = itemRepository;
    this.relations = itemRelationRepository;
    this.fields = customFieldRepository;
    this.categories = categoryRepository;
    this.itemService = itemService;
    this.clock = clock;
  }

  /*
    Resolves the requested field keys to report columns. Core keys come from the allowlist; a custom
    key names one field id, or one durable reference (customFieldRef()), and a field that no longer exists is refused, never replaced. Selected
    custom fields with the same name (ignoring case) and type, from different categories, share one
    column, which holds at most one field of each category. Labels are normalized onto one line, and a
    remaining clash of labels is told apart by the translated type, then by the first field id.
  */
  resolveColumns(requested, allFields, t) {
    let keys = requested;
    if (Array.isArray(requested)) {
      const keyOfRef = new Map(allFields.map(field => [customFieldRef(field), customFieldKey(field.id)]));
      keys = requested.map(key => keyOfRef.get(key) ?? key);
    }
    const typeLabel = field => t(`fieldTypes.${field.type}`);
    if (!Array.isArray(keys) || !keys.length || keys.length > REPORT_LIMITS.maxFields
      || keys.some(key => typeof key !== 'string') || new Set(keys).size !== keys.length || !keys.includes(NAME_FIELD)) {
      throw httpError(400, 'REPORT_FIELDS_INVALID', { max: REPORT_LIMITS.maxFields });
    }
    const fieldById = new Map(allFields.map(field => [field.id, field]));
    const columns = [];
    const merged = new Map();
    for (const key of keys) {
      const core = CORE_BY_KEY.get(key);
      if (core) {
        const label = t(coreFieldLabelKey(core.attribute));
        columns.push({ key, label, align: core.numeric ? 'right' : 'left', core: core.attribute });
        continue;
      }
      const field = fieldById.get(customFieldIdOf(key));
      if (!field) throw httpError(400, 'REPORT_FIELD_NOT_FOUND', { key: key.slice(0, 50) });
      const mergeKey = customColumnKey(field.type, field.name);
      if (!merged.has(mergeKey)) merged.set(mergeKey, []);
      // An item has one category, so a column holds at most one field of each: that is the field it shows.
      const column = merged.get(mergeKey).find(candidate => !candidate.categoryIds.has(field.category_id));
      if (column) {
        column.fieldIds.push(field.id);
        column.keys.push(key);
        column.categoryIds.add(field.category_id);
        continue;
      }
      const created = {
        key, keys: [key], label: singleLine(field.name) || `${typeLabel(field)} #${field.id}`, type: field.type,
        align: field.type === 'number' ? 'right' : 'left', fieldIds: [field.id], categoryIds: new Set([field.category_id])
      };
      merged.get(mergeKey).push(created);
      columns.push(created);
    }
    // Custom labels that clash, ignoring case, are told apart by the type, then by the first field id.
    const clashing = () => {
      const counts = new Map();
      for (const column of columns) counts.set(column.label.toLowerCase(), (counts.get(column.label.toLowerCase()) ?? 0) + 1);
      return columns.filter(column => column.fieldIds && counts.get(column.label.toLowerCase()) > 1);
    };
    for (const column of clashing()) column.label = `${column.label} (${typeLabel(column)})`;
    for (const column of clashing()) column.label = `${column.label} #${column.fieldIds[0]}`;
    return columns.map(({ categoryIds: _categoryIds, ...column }) => column);
  }

  // The header rows: when, how many, which records, in what order, and (only when asked) the filters.
  headerRows({ options, criteria, customColumns, count, scope, t, generatedAt }) {
    const rows = [
      { label: t('report.header.generated'), value: `${formatTimestamp(generatedAt.toISOString(), options.timeZone)} (${options.timeZone})` },
      { label: t('report.header.records'), value: new Intl.NumberFormat(options.locale).format(count) },
      { label: t('report.header.scope'), value: `${t(`report.lifecycle.${criteria.lifecycle}`)} · ${scope.page
        ? t('report.scope.page', { page: scope.page, pages: scope.pages, pageSize: scope.pageSize })
        : t('report.scope.all')}` }
    ];
    const sortColumn = criteria.sort.fieldIds
      ? customColumns.get(options.query.sort).label
      : t(`items.fields.${CORE_SORT_KEYS.includes(criteria.sort.core) ? criteria.sort.core : 'name'}`);
    rows.push({ label: t('report.header.sort'), value: `${singleLine(sortColumn)}, ${t(`report.direction.${criteria.direction === 'desc' ? 'desc' : 'asc'}`)}` });
    if (options.includeFilters) {
      const filters = [];
      if (criteria.search) filters.push(`${t('report.filters.search')}: "${singleLine(criteria.search)}"`);
      if (criteria.categoryId) {
        const category = this.categories.findById(criteria.categoryId);
        filters.push(`${t('items.fields.category')}: ${category ? singleLine(category.name) : `#${criteria.categoryId}`}`);
      }
      if (criteria.conditionGrade !== undefined) {
        filters.push(`${t('items.fields.condition')}: ${t(criteria.conditionGrade ? `condition.grades.${criteria.conditionGrade}` : 'condition.notSet')}`);
      }
      if (criteria.color) {
        const column = customColumns.get(options.query.colorField);
        const color = criteria.color.key === null ? t('colors.notSet')
          : t(criteria.color.key === 'custom' ? 'colors.custom' : `colors.presets.${criteria.color.key}`);
        filters.push(`${singleLine(column.label)}: ${color}`);
      }
      rows.push({ label: t('report.header.filters'), value: filters.length ? filters.join('; ') : t('report.filters.none') });
    }
    return rows;
  }

  /*
    The fields a report of this query can show: the core allowlist, and the custom fields of the
    categories that have at least one matching item, each with its own id, category, and count. Two
    grouped statements, whatever the inventory size.
  */
  fieldsFor(body = {}) {
    if (!isPlainObject(body)) throw invalid('body');
    for (const key of Object.keys(body)) if (key !== 'query') throw invalid(key);
    const query = readReportQuery(body.query);
    const criteria = this.itemService.listCriteria(query);
    return this.items.transaction(() => {
      const counts = new Map(this.items.listMatchingCategoryCounts(criteria).map(row => [row.category_id, row.item_count]));
      const names = new Map(this.categories.listNames().map(category => [category.id, category.name]));
      const customFields = this.fields.listAll()
        .filter(field => counts.has(field.category_id))
        .map(field => ({
          key: customFieldKey(field.id), ref: customFieldRef(field), fieldId: field.id, name: field.name, type: field.type,
          categoryId: field.category_id, categoryName: names.get(field.category_id), itemCount: counts.get(field.category_id)
        }))
        .sort((a, b) => a.categoryName.localeCompare(b.categoryName) || a.categoryId - b.categoryId || a.fieldId - b.fieldId);
      return {
        total: [...counts.values()].reduce((sum, value) => sum + value, 0),
        lifecycle: criteria.lifecycle,
        coreFields: REPORT_CORE_FIELDS.map(({ key, type, required, sensitive, numeric }) => ({ key, type, required: Boolean(required), sensitive, numeric })),
        customFields,
        presets: { quick: presetFields('quick', criteria.lifecycle), standard: presetFields('standard', criteria.lifecycle) },
        formats: REPORT_FORMATS,
        layouts: REPORT_LAYOUTS,
        widths: REPORT_WIDTHS,
        limits: REPORT_LIMITS
      };
    });
  }

  generate(body) {
    const options = readReportOptions(body);
    const t = createTranslator(options.locale);
    const generatedAt = this.clock();
    if (!options.title) options.title = t('report.defaultTitle');
    const customColumns = this.itemService.customColumns();
    const criteria = this.itemService.listCriteria(options.query, customColumns);

    const data = this.items.transaction(() => {
      const allFields = this.fields.listAll();
      const columns = this.resolveColumns(options.fields ?? presetFields(options.preset, criteria.lifecycle), allFields, t);
      const total = this.items.count(criteria);
      let offset = 0;
      let count = total;
      let scope = {};
      if (options.scope === 'page') {
        const { page, pageSize } = readListPage(options.query);
        offset = (page - 1) * pageSize;
        count = Math.max(0, Math.min(pageSize, total - offset));
        scope = { page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
      }
      if (!options.preview && count > REPORT_LIMITS.maxRecords) {
        throw httpError(400, 'REPORT_TOO_MANY_RECORDS', { count, max: REPORT_LIMITS.maxRecords });
      }
      const take = options.preview ? Math.min(count, options.preview) : count;
      const fieldIds = columns.flatMap(column => column.fieldIds ?? []);
      const attributes = columns.filter(column => column.core).map(column => column.core);
      const size = this.items.measureReportText({ ...criteria, limit: take, offset, attributes, fieldIds });
      if (size.printed > REPORT_LIMITS.maxBytes || size.read > REPORT_MAX_READ_TEXT) throw reportTooLarge(REPORT_LIMITS.maxBytes);
      const items = [];
      for (let done = 0; done < take; done += REPORT_BATCH_SIZE) {
        const rows = this.items.listReportRows({ ...criteria, attributes, limit: Math.min(REPORT_BATCH_SIZE, take - done), offset: offset + done });
        const values = new Map(rows.map(row => [row.id, new Map()]));
        if (fieldIds.length && rows.length) {
          for (const value of this.items.listColumnValues(rows.map(row => row.id), fieldIds)) values.get(value.item_id).set(value.field_id, value.value);
        }
        // Related Items, when shown: one statement for the whole batch.
        const related = new Map(rows.map(row => [row.id, []]));
        if (attributes.includes('relatedItems') && rows.length) {
          for (const entry of this.relations.listNamesFor(rows.map(row => row.id))) {
            related.get(entry.item_id).push({ name: entry.name, lifecycle_status: entry.lifecycle_status });
          }
        }
        for (const row of rows) {
          items.push({
            ...listedItemResponse(row), description: row.description, source_url: row.source_url, values: values.get(row.id),
            related_items: related.get(row.id)
          });
        }
        if (rows.length < REPORT_BATCH_SIZE) break;
      }
      const categoryFields = new Map();
      for (const field of allFields) {
        if (!categoryFields.has(field.category_id)) categoryFields.set(field.category_id, new Set());
        categoryFields.get(field.category_id).add(field.id);
      }
      return { columns, items, categoryFields, total, count, scope };
    });

    const { columns, items, categoryFields, count, scope } = data;
    const truncated = items.length < count;
    const exportable = count <= REPORT_LIMITS.maxRecords;
    const previewNote = options.preview
      ? (exportable ? t('report.previewNote', { shown: items.length, count }, count)
        : t('report.previewNoteOverLimit', { shown: items.length, count, max: REPORT_LIMITS.maxRecords }))
      : null;
    const model = buildReportModel({
      columns,
      items,
      count,
      categoryFields,
      options,
      t,
      header: options.header ? this.headerRows({ options, criteria, customColumns, count, scope, t, generatedAt }) : null,
      footer: options.footer ? t('report.footer', { count }, count) : null,
      previewNote,
      emptyText: t('report.empty')
    });
    const render = options.format === 'md' ? renderMarkdown : renderTxt;
    const content = render(model, { maxBytes: REPORT_LIMITS.maxBytes });
    // TextEncoder, not Buffer: the public demo runs this service in the browser.
    const bytes = new TextEncoder().encode(content).length;
    if (bytes > REPORT_LIMITS.maxBytes) throw reportTooLarge(REPORT_LIMITS.maxBytes);
    const shown = new Set(model.columns.map(column => column.key));
    return {
      format: options.format,
      layout: options.layout,
      mimeType: MIME[options.format],
      fileName: reportFileName(options.title, formatTimestamp(generatedAt.toISOString(), options.timeZone).slice(0, 10), options.format),
      generatedAt: generatedAt.toISOString(),
      timeZone: options.timeZone,
      locale: options.locale,
      scope: options.scope,
      lifecycle: criteria.lifecycle,
      count,
      total: data.total,
      preview: options.preview ? { shown: items.length, count, truncated, exportable } : null,
      // Every selected column; `shown` is false for one that Hide empty left out of this table.
      columns: columns.map(column => ({
        key: column.key, label: column.label, shown: shown.has(column.key),
        ...(column.fieldIds && { keys: column.keys, fieldIds: column.fieldIds })
      })),
      bytes,
      content
    };
  }
}

// The core sort keys of the Items list, whose labels name the sort in the header.
const CORE_SORT_KEYS = CORE_ITEM_COLUMNS.filter(column => column.sortable).map(column => column.key);
