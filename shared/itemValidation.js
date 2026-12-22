/*
  Canonical item input rules. The server applies them to every create and update; the batch import
  preview runs the same functions in the browser so its inline errors match what the API enforces.
  They stay plain functions: there is no state, no dependency, and nothing to substitute.
  Refusals are AppErrors with a stable code and the 400 status the API answers with.
*/
import { AppError } from './appError.js';
import { isConditionGrade } from './conditionGrades.js';
import { encodeColor, readColor } from './colors.js';
import { DEFAULT_ITEM_QUANTITY, MAX_ITEM_QUANTITY, isItemQuantity } from './itemQuantity.js';

const invalid = (code, params) => new AppError(code, params, 400);

const currencyCodes = new Set(Intl.supportedValuesOf('currency'));

const isIsoDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value)
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

// `code` names what is missing, such as ITEM_NAME_REQUIRED.
export const requiredText = (value, code) => {
  if (typeof value !== 'string' || !value.trim()) throw invalid(code);
  return value.trim();
};

export const nullableText = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

export const validatePurchaseDate = value => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw invalid('INVALID_PURCHASE_DATE');
  const date = value.trim();
  if (!date) return null;
  if (!isIsoDate(date)) throw invalid('INVALID_PURCHASE_DATE');
  return date;
};

export const validatePurchasePrice = value => {
  if (value === null || value === undefined) return { amount: null, currency: null };
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('INVALID_PURCHASE_PRICE');
  }
  const amount = value.amount === null || value.amount === undefined ? '' : String(value.amount).trim();
  if (!amount) return { amount: null, currency: null };
  if (!/^\d{1,12}(?:\.\d{1,4})?$/.test(amount)) {
    throw invalid('INVALID_PURCHASE_PRICE_AMOUNT');
  }
  const currency = typeof value.currency === 'string' ? value.currency.trim().toUpperCase() : '';
  if (!currencyCodes.has(currency)) {
    throw invalid('INVALID_PURCHASE_PRICE_CURRENCY');
  }
  return { amount, currency };
};

export const MAX_SHORT_TEXT = 255;

// Optional single-line text with the 255-character limit of the short base fields.
const shortText = (value, codes) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw invalid(codes.invalid);
  const text = value.trim();
  if (!text) return null;
  if (text.length > MAX_SHORT_TEXT) throw invalid(codes.tooLong, { max: MAX_SHORT_TEXT });
  return text;
};

export const validateSerialNumber = value => shortText(value, { invalid: 'INVALID_SERIAL_NUMBER', tooLong: 'SERIAL_NUMBER_TOO_LONG' });

export const validateTransferredTo = value => shortText(value, { invalid: 'INVALID_TRANSFERRED_TO', tooLong: 'TRANSFERRED_TO_TOO_LONG' });

// The optional Specific location: free text for the exact place within the broad Location.
export const validateLocationDetail = value => shortText(value, { invalid: 'INVALID_LOCATION_DETAIL', tooLong: 'LOCATION_DETAIL_TOO_LONG' });

export const MAX_SOURCE_URL_LENGTH = 2048;

/*
  The optional product page an item was described from: an absolute http(s) address without
  credentials, stored in the normalized form URL gives it. It is a reference for the user, never a
  location and never fetched on its own.
*/
export const validateSourceUrl = value => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw invalid('INVALID_SOURCE_URL');
  const text = value.trim();
  if (!text) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw invalid('INVALID_SOURCE_URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) throw invalid('INVALID_SOURCE_URL');
  if (url.href.length > MAX_SOURCE_URL_LENGTH) throw invalid('SOURCE_URL_TOO_LONG', { max: MAX_SOURCE_URL_LENGTH });
  return url.href;
};

// The New flag of an item is a real JSON boolean; omitted or null means the item is not new.
export const validateIsNew = value => {
  if (value === null || value === undefined) return false;
  if (typeof value !== 'boolean') throw invalid('INVALID_IS_NEW');
  return value;
};

// A template may leave the New flag unset (null), so items created from it keep their own default.
export const validateTemplateIsNew = value => (value === null || value === undefined ? null : validateIsNew(value));

/*
  The Quantity is a whole JSON number from 1 to MAX_ITEM_QUANTITY. Only an omitted one is filled in:
  with the saved quantity of an update, so a client that predates it never resets it, or with 1 for a
  new item. An explicit null, a numeric string, or a fraction is refused, never rounded or guessed.
*/
export const validateQuantity = (value, current = DEFAULT_ITEM_QUANTITY) => {
  if (value === undefined) return current;
  if (!isItemQuantity(value)) throw invalid('INVALID_QUANTITY', { max: MAX_ITEM_QUANTITY });
  return value;
};

// A template may leave the Quantity unset (null), so items created from it start at 1.
export const validateTemplateQuantity = (value, current = null) => (value === null || value === '' ? null : validateQuantity(value, current));

// The structured Condition is one of the fixed grade keys or unset (null). Nothing else is guessed.
export const validateConditionGrade = value => {
  if (value === null || value === undefined || value === '') return null;
  if (!isConditionGrade(value)) throw invalid('INVALID_CONDITION_GRADE');
  return value;
};

/*
  The optional base attributes shared by items and item templates, validated the same way for both.
  `current` is the saved row of an update: a request without `location_detail`, such as one from a
  client that predates it, keeps the saved Specific location instead of clearing it.
*/
export const readItemDetails = (body, current = null) => {
  const purchaseDate = validatePurchaseDate(body.purchase_date);
  const purchasePrice = validatePurchasePrice(body.purchase_price);
  return {
    description: nullableText(body.description),
    conditionGrade: validateConditionGrade(body.condition_grade),
    conditionNotes: nullableText(body.condition_notes),
    location: nullableText(body.location),
    locationDetail: body.location_detail === undefined && current ? current.location_detail ?? null :validateLocationDetail(body.location_detail),
    purchaseDate,
    purchasePriceAmount: purchasePrice.amount,
    purchasePriceCurrency: purchasePrice.currency,
    serialNumber: validateSerialNumber(body.serial_number),
    transferredTo: validateTransferredTo(body.transferred_to)
  };
};

const trueValues = ['true', true, 1, '1'];
const booleanValues = [...trueValues, 'false', false, 0, '0'];
const isNumeric = raw => (typeof raw === 'number' && Number.isFinite(raw))
  || (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw)));

/*
  A custom field value as it is stored: text, with booleans normalized to "1" or "0" and colors to
  their canonical JSON text (a color may arrive as its { key, hex } object or as that text). Empty is
  null. Refusals name the field, which is user data and is shown exactly as it was entered.
*/
export const validateFieldValue = (type, raw, field) => {
  if (raw === '' || raw === null || raw === undefined) return null;
  if (type === 'color') {
    const color = readColor(raw);
    if (!color) throw invalid('INVALID_CUSTOM_FIELD_COLOR', { field });
    return encodeColor(color);
  }
  if (type === 'number' && !isNumeric(raw)) throw invalid('INVALID_CUSTOM_FIELD_NUMBER', { field });
  if (type === 'date' && (typeof raw !== 'string' || !isIsoDate(raw.trim()))) throw invalid('INVALID_CUSTOM_FIELD_DATE', { field });
  if (type === 'boolean' && !booleanValues.includes(raw)) throw invalid('INVALID_CUSTOM_FIELD_BOOLEAN', { field });
  if (type === 'boolean') return trueValues.includes(raw) ? '1' : '0';
  return type === 'date' ? raw.trim() : String(raw);
};

// Custom field values keyed by field id, checked against `fields`, the fields of the chosen category.
export const readFieldValues = (values = {}, fields) => {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw invalid('FIELD_VALUES_NOT_OBJECT');
  const allowed = new Map(fields.map(field => [String(field.id), field]));
  return Object.entries(values).map(([fieldId, raw]) => {
    const field = allowed.get(String(fieldId));
    if (!field) throw invalid('FIELD_NOT_IN_CATEGORY', { fieldId: String(fieldId) });
    return [Number(fieldId), validateFieldValue(field.type, raw, field.name)];
  });
};
