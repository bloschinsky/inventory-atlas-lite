import { AppError } from './appError.js';
import {
  BATCH_PHOTO_TYPES, MAX_BATCH_PHOTOS, MAX_BATCH_PHOTO_BYTES, MAX_BATCH_PHOTO_TOTAL_BYTES, MAX_PHOTOS_PER_BATCH_ITEM, detectImageType
} from './batchPhotos.js';
import { sha256Text } from './sha256.js';

/*
  Image sources of an item import document: the optional, ordered `photos` array of an item. Each
  entry is exactly one source:
  - `{ "url": "https://…" }`, an image on the web, downloaded only when the user asks for it in the
    preview, through the server's narrow resolver (never stored as a link);
  - `{ "base64": "…", "mimeType": "image/png", "filename": "back.png" }`, the image bytes themselves,
    decoded in the browser; `filename` is optional.
  The first photo is the cover. A source is never the item's `sourceUrl`, the product page address.
  Structural problems refuse the document with the item and photo position; problems of one source's
  content (an unreachable address, bad Base64, bytes of another type) are that source's own status in
  the preview, where it can be retried, replaced, or removed.
*/

export const PHOTO_URL_PROPERTIES = ['url'];
export const PHOTO_BASE64_PROPERTIES = ['base64', 'mimeType', 'filename'];
export const MAX_PHOTO_SOURCE_URL_LENGTH = 2048;
export const MAX_PHOTO_FILENAME_LENGTH = 255;
// Base64 is 4 characters per 3 bytes, so the encoded limits follow from the decoded ones.
const encodedLength = bytes => 4 * Math.ceil(bytes / 3);
export const MAX_PHOTO_BASE64_LENGTH = encodedLength(MAX_BATCH_PHOTO_BYTES);
export const MAX_PHOTO_BASE64_TOTAL_LENGTH = encodedLength(MAX_BATCH_PHOTO_TOTAL_BYTES);

const MEGABYTE = 1024 * 1024;
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const refuse = (code, params = {}) => new AppError(code, params, 400);

const blank = value => value === undefined || value === null || value === '';

function readSource(entry, params) {
  if (!isPlainObject(entry)) throw refuse('IMPORT_PHOTO_NOT_OBJECT', params);
  const hasUrl = entry.url !== undefined;
  const hasBase64 = entry.base64 !== undefined;
  if (hasUrl && hasBase64) throw refuse('IMPORT_PHOTO_SOURCE_CONFLICT', params);
  if (!hasUrl && !hasBase64) throw refuse('IMPORT_PHOTO_SOURCE_MISSING', params);
  const supported = hasUrl ? PHOTO_URL_PROPERTIES : PHOTO_BASE64_PROPERTIES;
  const unsupported = Object.keys(entry).find(property => !supported.includes(property));
  if (unsupported) throw refuse('IMPORT_PHOTO_UNSUPPORTED_PROPERTY', { ...params, property: unsupported, supported: supported.join(', ') });
  for (const property of supported) {
    const value = entry[property];
    const optional = property === 'filename';
    if (optional ? !blank(value) && typeof value !== 'string' : typeof value !== 'string' || !value.trim()) {
      throw refuse('IMPORT_PHOTO_TEXT_EXPECTED', { ...params, property });
    }
  }
  if (hasUrl) {
    const url = entry.url.trim();
    return { kind: 'url', url, key: `url:${url}` };
  }
  if (!BATCH_PHOTO_TYPES.includes(entry.mimeType)) {
    throw refuse('IMPORT_PHOTO_MIME_UNSUPPORTED', { ...params, supported: BATCH_PHOTO_TYPES.join(', ') });
  }
  const filename = blank(entry.filename) ? null : entry.filename;
  if (filename && filename.length > MAX_PHOTO_FILENAME_LENGTH) {
    throw refuse('IMPORT_PHOTO_FILENAME_TOO_LONG', { ...params, max: MAX_PHOTO_FILENAME_LENGTH });
  }
  const { base64, mimeType } = entry;
  // The key of Base64 content is its SHA-256, computed by withSourceKeys() before the preview uses it.
  return { kind: 'base64', base64, mimeType, filename, key: null };
}

/*
  The image sources of one item (1-based `position`), in their order. Absent, `null`, and `[]` mean
  none. Returns [{ kind: 'url', url, key } | { kind: 'base64', base64, mimeType, filename, key: null }];
  withSourceKeys() completes the keys.
*/
export function readPhotoSources(value, position) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw refuse('IMPORT_PHOTOS_NOT_ARRAY', { index: position });
  if (value.length > MAX_PHOTOS_PER_BATCH_ITEM) {
    throw refuse('IMPORT_PHOTOS_TOO_MANY_FOR_ITEM', { index: position, max: MAX_PHOTOS_PER_BATCH_ITEM });
  }
  return value.map((entry, index) => readSource(entry, { index: position, photo: index + 1 }));
}

// The limits of the whole document: the photo count of a batch, and the Base64 text it may carry at all.
export function checkPhotoSourceTotals(sourcesByItem) {
  const all = sourcesByItem.flat();
  if (all.length > MAX_BATCH_PHOTOS) throw refuse('IMPORT_PHOTOS_TOO_MANY', { max: MAX_BATCH_PHOTOS });
  const encoded = all.reduce((sum, source) => sum + (source.kind === 'base64' ? source.base64.length : 0), 0);
  if (encoded > MAX_PHOTO_BASE64_TOTAL_LENGTH) {
    throw refuse('IMPORT_PHOTOS_BASE64_TOTAL_TOO_LARGE', { max: MAX_BATCH_PHOTO_TOTAL_BYTES / MEGABYTE });
  }
}

/*
  Completes the identity of every source of a read document, item by item (`sourcesByItem` as
  readItemImportDocumentWithPhotos returns it), so a new preview can tell exactly which source is which:
  - `key` is the content: the exact address, or the MIME type, file name, and SHA-256 of the Base64
    text, so equal keys mean the same bytes under the same name;
  - `occurrence` is that key and its count among the item's earlier sources with the same key, so the
    same image listed twice in one item is two sources, and the order of an item's list is its order.
  The texts are hashed one after another in bounded pieces (sha256Text, plain JavaScript, so it works
  without a secure context). `pause` is awaited after every piece and `stopped` asked before it: a
  stopped run returns null and reads nothing more. Returns new source objects; the input is not changed.
*/
export async function withSourceKeys(sourcesByItem, { pause, stopped = () => false } = {}) {
  const result = [];
  for (const sources of sourcesByItem) {
    const seen = new Map();
    const keyed = [];
    for (const source of sources) {
      let { key } = source;
      if (source.kind === 'base64') {
        const digest = await sha256Text(source.base64, { pause, stopped });
        if (!digest) return null;
        key = `base64:${source.mimeType}:${JSON.stringify(source.filename)}:${digest}`;
      }
      const count = seen.get(key) ?? 0;
      seen.set(key, count + 1);
      keyed.push({ ...source, key, occurrence: `${key}#${count}` });
    }
    result.push(keyed);
  }
  return stopped() ? null : result;
}

/*
  The browser's first check of an image address, before the user is asked to load it: a web address
  without credentials. The server checks it again, with the network rules only it can apply. Returns
  null or the refusal as an AppError.
*/
export function photoSourceUrlError(text) {
  if (text.length > MAX_PHOTO_SOURCE_URL_LENGTH) return refuse('BATCH_PHOTO_SOURCE_INVALID_URL');
  let url;
  try {
    url = new URL(text);
  } catch {
    return refuse('BATCH_PHOTO_SOURCE_INVALID_URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return refuse('BATCH_PHOTO_SOURCE_UNSUPPORTED_PROTOCOL');
  if (url.username || url.password) return refuse('BATCH_PHOTO_SOURCE_URL_CREDENTIALS');
  return null;
}

// A file name without folders or control characters, at most 255 characters, or null when nothing is left.
export function safePhotoFileName(name) {
  const clean = String(name ?? '').split(/[\\/]/).pop().replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  return clean ? clean.slice(-MAX_PHOTO_FILENAME_LENGTH) : null;
}

// The last part of an image address as a file name, or null.
export function photoUrlName(url) {
  try {
    return safePhotoFileName(decodeURIComponent(new URL(url).pathname.split('/').pop() ?? ''));
  } catch {
    return null;
  }
}

// The name a downloaded image is stored under: the last part of its address, with the extension of its real type.
export const urlPhotoFileName = (url, type, fallback) => withExtension(photoUrlName(url) ?? fallback, type);

const withExtension = (name, type) => {
  const extension = EXTENSIONS[type];
  const base = name.replace(/\.(jpe?g|png|webp|gif)$/i, '');
  return `${base}.${extension}`;
};

/*
  Decodes a Base64 source into its bytes. The encoded length is checked before anything is decoded,
  the text must be strict standard Base64 (no `data:` prefix, no line breaks), and the bytes must be an
  image of the declared type. Returns { bytes, type, name }; refusals are AppErrors.
*/
export function decodeBase64Photo(source, fallbackName) {
  const { base64, mimeType } = source;
  if (base64.length > MAX_PHOTO_BASE64_LENGTH) throw refuse('BATCH_PHOTO_SOURCE_TOO_LARGE', { max: MAX_BATCH_PHOTO_BYTES / MEGABYTE });
  if (base64.length % 4 !== 0 || !BASE64.test(base64)) throw refuse('BATCH_PHOTO_SOURCE_BASE64_INVALID');
  let binary;
  try {
    binary = globalThis.atob(base64);
  } catch {
    throw refuse('BATCH_PHOTO_SOURCE_BASE64_INVALID');
  }
  if (!binary.length) throw refuse('BATCH_PHOTO_SOURCE_NOT_IMAGE');
  if (binary.length > MAX_BATCH_PHOTO_BYTES) throw refuse('BATCH_PHOTO_SOURCE_TOO_LARGE', { max: MAX_BATCH_PHOTO_BYTES / MEGABYTE });
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const type = detectImageType(bytes);
  if (!type) throw refuse('BATCH_PHOTO_SOURCE_NOT_IMAGE');
  if (type !== mimeType) throw refuse('BATCH_PHOTO_SOURCE_MIME_MISMATCH', { declared: mimeType, detected: type });
  return { bytes, type, name: withExtension(safePhotoFileName(source.filename) ?? fallbackName, type) };
}
