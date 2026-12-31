import { readColor } from '../../../shared/colors.js';
import { normalizeText, singleLine } from './textLayout.js';
import { RELATED_ITEM_SEPARATOR } from '../repositories/itemRelationRepository.js';

/*
  The normalized report model that both renderers draw: the title, the optional header rows and
  footer, the resolved columns, and the records (optionally grouped by category), each cell already
  formatted as safe plain text with its state:

    value    - the item has a value here
    missing  - the field applies to the item, but nothing is saved (shown as a dash)
    na       - the field does not apply to the item: a custom field of another category, or a
               retirement detail of an active item (left blank, never invented)

  `false` and `0` are values like any other: No, Used, or 0 are printed, never treated as missing.
  Stored text is kept exactly, after removing control characters and terminal escape sequences.
*/

const MISSING = { txt: '-', md: '—' };
// What coreValue returns for a field that does not apply to the item; a null from the database is missing.
const NOT_APPLICABLE = Symbol('not applicable');

const pad = value => String(value).padStart(2, '0');

/*
  A timestamp as `YYYY-MM-DD HH:MM` in the report's time zone. SQLite stores "YYYY-MM-DD HH:MM:SS" in
  UTC; ISO strings pass through. A value that is not a date is printed as stored.
*/
export function formatTimestamp(value, timeZone) {
  const text = String(value);
  const date = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text) ? `${text.replace(' ', 'T')}Z` : text);
  if (Number.isNaN(date.getTime())) return text;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}`;
}

const timestamp = (value, timeZone) => (value ? formatTimestamp(value, timeZone) : undefined);

const present = value => value !== null && value !== undefined && String(value).trim() !== '';

/*
  The direct Related Items of an item on one line, in the card's order; a retired one is labeled so it
  never reads as active. No relations is missing, like any empty value.
*/
const relatedNames = (related = [], t) => (related.length ? related.map(entry => {
  const name = singleLine(entry.name);
  return entry.lifecycle_status === 'retired' ? `${name} (${t('lifecycle.statuses.retired')})` : name;
}).join(RELATED_ITEM_SEPARATOR) : undefined);

// The formatted text of one core attribute, empty when the item has none, or NOT_APPLICABLE.
function coreValue(attribute, item, t, timeZone) {
  const retired = item.lifecycle_status === 'retired';
  switch (attribute) {
    case 'name': return item.name;
    case 'category': return item.category_name;
    case 'description': return item.description;
    case 'condition': return item.condition_grade ? t(`condition.grades.${item.condition_grade}`) : undefined;
    case 'conditionNotes': return item.condition_notes;
    case 'quantity': return item.quantity;
    case 'isNew': return t(item.is_new ? 'items.newStatus.new' : 'items.newStatus.used');
    case 'lifecycle': return t(`lifecycle.statuses.${item.lifecycle_status}`);
    case 'location': return item.effective_location;
    case 'locationDetail': return item.effective_location_detail;
    case 'storedInside': return item.parent_name;
    case 'relatedItems': return relatedNames(item.related_items, t);
    case 'purchaseDate': return item.purchase_date;
    case 'purchasePrice': return item.purchase_price
      ? [item.purchase_price.amount, item.purchase_price.currency].filter(present).join(' ') : undefined;
    case 'serialNumber': return item.serial_number;
    case 'transferredTo': return item.transferred_to;
    case 'sourceUrl': return item.source_url;
    case 'retiredAt': return retired ? timestamp(item.retirement.retired_at, timeZone) : NOT_APPLICABLE;
    case 'retiredReason': return retired ? (item.retirement.reason ? t(`lifecycle.reasons.${item.retirement.reason}`) : undefined) : NOT_APPLICABLE;
    case 'retiredRecipient': return retired ? item.retirement.recipient : NOT_APPLICABLE;
    case 'retiredNote': return retired ? item.retirement.note : NOT_APPLICABLE;
    case 'created': return timestamp(item.created_at, timeZone);
    case 'updated': return timestamp(item.updated_at, timeZone);
    default: return undefined;
  }
}

// A custom value: Yes/No and color names are the interface's; text, numbers, and dates are printed as stored.
function customValue(type, value, t) {
  if (!present(value)) return undefined;
  if (type === 'boolean') return value === '1' ? t('common.yes') : value === '0' ? t('common.no') : value;
  if (type === 'color') {
    const color = readColor(value);
    if (!color) return value;
    return color.key === 'custom' ? `${t('colors.custom')} ${color.hex}` : t(`colors.presets.${color.key}`);
  }
  return value;
}

const cellOf = (raw, format) => {
  if (raw === NOT_APPLICABLE) return { text: '', state: 'na' };
  if (!present(raw)) return { text: MISSING[format], state: 'missing' };
  return { text: normalizeText(raw), state: 'value' };
};

/*
  `columns` are resolved columns: { key, label, align, core: attribute } or { key, label, align,
  fieldIds, type }. `count` is the size of the whole report (a preview shows fewer). `items` are presented list rows with `values` (field id -> stored text) and
  `categoryFields` (category id -> Set of its field ids). `options` are the validated report options.
*/
export function buildReportModel({ columns, items, count = items.length, categoryFields, options, t, header, footer, previewNote, emptyText }) {
  const cellFor = (column, item) => {
    if (column.core) return cellOf(coreValue(column.core, item, t, options.timeZone), options.format);
    const fields = categoryFields.get(item.category_id);
    const fieldId = column.fieldIds.find(id => fields?.has(id));
    if (fieldId === undefined) return cellOf(NOT_APPLICABLE, options.format);
    return cellOf(customValue(column.type, item.values.get(fieldId), t), options.format);
  };

  let records = items.map(item => ({
    item,
    title: singleLine(item.name) || MISSING[options.format],
    cells: columns.map(column => ({ ...cellFor(column, item), label: column.label, primary: column.key === 'core:name' }))
  }));

  let shownColumns = columns;
  if (options.hideEmpty && options.layout === 'table') {
    const keep = columns.map((column, index) => column.key === 'core:name' || records.some(record => record.cells[index].state === 'value'));
    shownColumns = columns.filter((column, index) => keep[index]);
    records = records.map(record => ({ ...record, cells: record.cells.filter((cell, index) => keep[index]) }));
  }

  let groups = [{ heading: null, records }];
  if (options.groupByCategory) {
    const byCategory = new Map();
    for (const record of records) {
      const id = record.item.category_id;
      if (!byCategory.has(id)) byCategory.set(id, { id, name: record.item.category_name, records: [] });
      byCategory.get(id).records.push(record);
    }
    groups = [...byCategory.values()]
      .sort((a, b) => a.name.localeCompare(b.name, options.locale) || a.id - b.id)
      .map(group => ({ heading: t('report.groupHeading', { name: singleLine(group.name), count: group.records.length }, group.records.length), records: group.records }));
  }
  if (!records.length) groups = [];

  let number = 0;
  for (const group of groups) for (const record of group.records) record.number = ++number;

  return {
    title: options.title,
    format: options.format,
    layout: options.layout,
    width: options.width,
    numbering: options.numbering,
    hideEmpty: options.hideEmpty,
    numberLabel: t('report.number'),
    groupedHeadings: options.groupByCategory,
    header,
    footer,
    previewNote,
    emptyText,
    columns: shownColumns.map(({ key, label, align }) => ({ key, label, align })),
    groups: groups.map(group => ({ heading: group.heading, records: group.records.map(({ number: n, title, cells }) => ({ number: n, title, cells })) })),
    recordCount: number,
    // Numbers are padded for the whole report, so a preview lines up exactly like the export it previews.
    lastNumber: Math.max(number, count, 1)
  };
}
