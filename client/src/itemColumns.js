import { CORE_ITEM_COLUMNS, DEFAULT_ITEM_SORT } from '../../shared/itemColumns.js';
import { formatDate, formatDateTime, formatMoney, formatNumber, i18n } from './i18n/index.js';
import { conditionGradeLabelKey } from './conditionGrades.js';
import { colorLabelKey, storedColor } from './colors.js';

// The Items view as the column picker, the table, and the cards see it.
export const ITEMS_VIEW_STORAGE_KEY = 'inventory-atlas.items.view';
export { CORE_ITEM_COLUMNS, DEFAULT_ITEM_SORT };

const { t } = i18n.global;

/*
  Interface labels: a core column is named by its translation, a custom column by the field name the
  user typed. Two custom columns that share a name have different types, so the type tells them apart.
*/
export function labelColumns(columns) {
  const counts = new Map();
  for (const column of columns) if (!column.core) counts.set(column.label.toLowerCase(), (counts.get(column.label.toLowerCase()) || 0) + 1);
  return columns.map(column => ({
    ...column,
    label: column.core
      ? t(`items.fields.${column.key}`)
      : counts.get(column.label.toLowerCase()) > 1 ? `${column.label} (${t(`fieldTypes.${column.type}`)})` : column.label
  }));
}

// A placement as one line: the broad Location, then the Specific location within it.
export const placementText = (location, detail) => [location, detail].filter(Boolean).join(' · ');

const coreText = {
  category: item => item.category_name,
  isNew: item => t(item.is_new ? 'items.newStatus.new' : 'items.newStatus.used'),
  quantity: item => formatNumber(item.quantity),
  condition: item => item.condition_grade && t(conditionGradeLabelKey(item.condition_grade)),
  conditionNotes: item => item.condition_notes,
  location: item => item.effective_location,
  locationDetail: item => item.effective_location_detail,
  storedInside: item => item.parent_name,
  purchaseDate: item => formatDate(item.purchase_date),
  purchasePrice: item => item.purchase_price && formatMoney(item.purchase_price.amount, item.purchase_price.currency),
  serialNumber: item => item.serial_number,
  transferredTo: item => item.transferred_to,
  created: item => formatDateTime(item.created_at),
  updated: item => formatDateTime(item.updated_at)
};

/*
  Custom values are user data and shown as stored; only a boolean's yes/no, a date's format, and a
  color's name are the interface's. A custom color reads as "Custom #A08C75"; raw JSON is never shown.
*/
function customText(type, value) {
  if (value === null || value === undefined || value === '') return '';
  if (type === 'boolean') return t(value === '1' ? 'common.yes' : 'common.no');
  if (type === 'date') return formatDate(value);
  if (type === 'color') {
    const color = storedColor(value);
    if (!color) return '';
    return color.key === 'custom' ? `${t(colorLabelKey(color.key))} ${color.hex}` : t(colorLabelKey(color.key));
  }
  return value;
}

// The display text of one cell, or an empty string when the item has no value there.
export const columnText = (item, column) => (column.core
  ? coreText[column.key]?.(item)
  : customText(column.type, item.custom_values?.[column.key])) || '';
