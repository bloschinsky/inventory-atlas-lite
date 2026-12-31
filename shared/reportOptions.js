/*
  The vocabulary of the item report engine (POST /api/items/report), shared so a client can offer
  exactly what the server accepts. Field keys are stable identities: `core:<key>` names a core item
  attribute, `field:<id>` one custom field by its database id, which a rename never changes. Outside
  one open database a custom field is named by its durable reference (customFieldRef()). The merged column keys of the Items view are name-derived and are deliberately not used here.
*/

export const REPORT_FORMATS = ['txt', 'md'];
export const REPORT_LAYOUTS = ['list', 'table', 'records'];
// A TXT width in characters; `auto` follows the content, bounded by MAX_AUTO_WIDTH.
export const REPORT_WIDTHS = [80, 132, 'auto'];
export const REPORT_SCOPES = ['all', 'page'];
export const REPORT_PRESETS = ['quick', 'standard', 'custom'];

export const REPORT_LIMITS = Object.freeze({
  // A full export refuses a larger matching set instead of cutting it.
  maxRecords: 10000,
  // The rendered document, in UTF-8 bytes.
  maxBytes: 8 * 1024 * 1024,
  maxFields: 40,
  maxTitleLength: 120,
  defaultPreviewRecords: 25,
  maxPreviewRecords: 100,
  // Auto never draws a TXT line wider than this.
  maxAutoWidth: 240
});

/*
  The core attributes a report may show, in their catalog order. `sensitive` marks what no system
  configuration ever selects (money, identifiers, places, people, private notes, addresses): it
  appears only when a caller names it. `numeric` values are right-aligned in tables.
*/
export const REPORT_CORE_FIELDS = [
  { key: 'name', type: 'text', required: true },
  { key: 'category', type: 'text' },
  { key: 'description', type: 'text', sensitive: true },
  { key: 'condition', type: 'conditionGrade' },
  { key: 'conditionNotes', type: 'text', sensitive: true },
  { key: 'isNew', type: 'boolean' },
  { key: 'quantity', type: 'number', numeric: true },
  { key: 'lifecycle', type: 'lifecycle' },
  { key: 'location', type: 'text', sensitive: true },
  { key: 'locationDetail', type: 'text', sensitive: true },
  { key: 'storedInside', type: 'text', sensitive: true },
  // The names of the item's direct Related Items, never containment; a retired one says so.
  { key: 'relatedItems', type: 'text' },
  { key: 'purchaseDate', type: 'date', sensitive: true },
  { key: 'purchasePrice', type: 'money', sensitive: true, numeric: true },
  { key: 'serialNumber', type: 'text', sensitive: true },
  { key: 'transferredTo', type: 'text', sensitive: true },
  { key: 'sourceUrl', type: 'text', sensitive: true },
  { key: 'retiredAt', type: 'datetime' },
  { key: 'retiredReason', type: 'retirementReason' },
  { key: 'retiredRecipient', type: 'text', sensitive: true },
  { key: 'retiredNote', type: 'text', sensitive: true },
  { key: 'created', type: 'datetime' },
  { key: 'updated', type: 'datetime' }
].map(field => ({ ...field, key: `core:${field.key}`, attribute: field.key, sensitive: Boolean(field.sensitive), numeric: Boolean(field.numeric) }));

export const NAME_FIELD = 'core:name';

// The interface message of a core attribute's label: the Items column label unless listed here.
const CORE_LABEL_KEYS = {
  lifecycle: 'report.fields.lifecycle',
  relatedItems: 'relations.title',
  retiredAt: 'lifecycle.fields.retiredAt',
  retiredReason: 'lifecycle.fields.reason',
  retiredRecipient: 'lifecycle.fields.recipient',
  retiredNote: 'report.fields.retiredNote'
};
export const coreFieldLabelKey = attribute => CORE_LABEL_KEYS[attribute] ?? `items.fields.${attribute}`;

/*
  The inventory query context a report is made from: the search, filters, lifecycle view, and sort
  of the screen that opens the Report Generator (the Items page today), never its rows or visible
  columns. Empty values are left out, as the Items list leaves them out of its own request; an
  unknown key or a value that is neither a string nor a finite number is refused instead of dropped,
  so a filter can never silently fall out of a report.
*/
export const REPORT_CONTEXT_KEYS = ['search', 'categoryId', 'condition', 'colorField', 'color', 'lifecycle', 'sort', 'direction'];
export function reportQueryOf(context) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) throw new TypeError('A report context must be an object.');
  const query = {};
  for (const [key, value] of Object.entries(context)) {
    if (!REPORT_CONTEXT_KEYS.includes(key)) throw new TypeError(`Unknown report context key: ${key}`);
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) {
      throw new TypeError(`Invalid report context value: ${key}`);
    }
    query[key] = value;
  }
  return query;
}

/*
  The system configurations. Standard shows the lifecycle status only when the report can contain
  retired items, so an Active report is not padded with a column that always says Active. Custom is
  whatever the caller lists; it has no seeded fields of its own.
*/
export function presetFields(preset, lifecycle = 'active') {
  if (preset === 'quick') return [NAME_FIELD];
  if (preset === 'standard') {
    return ['core:name', 'core:category', 'core:condition', 'core:isNew', ...(lifecycle === 'active' ? [] : ['core:lifecycle'])];
  }
  return null;
}

const CUSTOM_KEY = /^field:([1-9]\d{0,9})$/;
export const customFieldKey = id => `field:${id}`;
/*
  The durable reference of a custom field: the random UUID it got when it was created. A rename, a
  backup, and a restore keep it, and no other field, in this database or in a copy of it, has the
  same one, so a saved reference never finds an unrelated field.
*/
export const customFieldRef = field => `field:${field.uuid}`;
export const customFieldIdOf = key => (typeof key === 'string' && CUSTOM_KEY.test(key) ? Number(key.slice(6)) : null);
