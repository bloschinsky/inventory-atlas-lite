/*
  The vocabulary of the item report engine (POST /api/items/report), shared so a client can offer
  exactly what the server accepts. Field keys are stable identities: `core:<key>` names a core item
  attribute, `field:<id>` one custom field by its database id, which a rename never changes. The
  merged column keys of the Items view are name-derived and are deliberately not used here.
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
  { key: 'lifecycle', type: 'lifecycle' },
  { key: 'location', type: 'text', sensitive: true },
  { key: 'locationDetail', type: 'text', sensitive: true },
  { key: 'storedInside', type: 'text', sensitive: true },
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
export const customFieldIdOf = key => (typeof key === 'string' && CUSTOM_KEY.test(key) ? Number(key.slice(6)) : null);
