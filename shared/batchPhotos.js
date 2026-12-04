import { AppError } from './appError.js';

/*
  Photos of a Batch Add from JSON request. The import document itself never mentions photos: a
  multipart request carries the document, a photo manifest, and the image files, and the manifest maps
  1-based item positions of the document to opaque file keys, each the field name of one file part.
  The keys and positions are transport-only; nothing of them is stored. The browser applies the same
  limits before it sends anything, and the server applies them again with the real bytes.
*/

export const BATCH_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
// The per-file size and the per-item count are those of a regular photo upload.
export const MAX_BATCH_PHOTO_BYTES = 15 * 1024 * 1024;
export const MAX_PHOTOS_PER_BATCH_ITEM = 10;
// The whole batch is held in memory until its single transaction, so the total is bounded too.
export const MAX_BATCH_PHOTOS = 100;
export const MAX_BATCH_PHOTO_TOTAL_BYTES = 150 * 1024 * 1024;
// Decoding is bounded too: a photo may have at most this many pixels (100 megapixels).
export const MAX_BATCH_PHOTO_PIXELS = 100 * 1000 * 1000;
// How many photos are decoded at the same time while a batch is verified.
const VERIFY_CONCURRENCY = 4;
// The name of the multipart field that carries { categoryId, document, photos } as JSON text.
export const BATCH_REQUEST_FIELD = 'request';

const FILE_KEY = /^[A-Za-z0-9_-]{1,64}$/;
const MEGABYTE = 1024 * 1024;
const refuse = (code, params = {}) => new AppError(code, params, 400);
const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

// The image type the bytes claim to be, from their signature, or null; the declared type is not trusted.
// This only identifies the format: verifyBatchPhotos() proves that the image really decodes.
export function detectImageType(bytes) {
  const at = (signature, offset = 0) => signature.every((value, index) => bytes[offset + index] === value);
  if (at([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (at([0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
  if (at([0x52, 0x49, 0x46, 0x46]) && at([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}

/*
  The batch-wide limits, shared by the browser (on File objects) and the server (on uploaded files):
  every entry has a `size`. Returns null, or the refusal as an AppError.
*/
export function batchPhotoLimitError(files) {
  if (files.length > MAX_BATCH_PHOTOS) return refuse('BATCH_PHOTOS_TOO_MANY', { max: MAX_BATCH_PHOTOS });
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_BATCH_PHOTO_TOTAL_BYTES) return refuse('BATCH_PHOTOS_TOO_LARGE', { max: MAX_BATCH_PHOTO_TOTAL_BYTES / MEGABYTE });
  return null;
}

/*
  Reads the manifest against the uploaded files (multer's { fieldname, originalname, mimetype, size,
  buffer }) and returns, for each of the `itemCount` items, its photos in their submitted order: the
  first is the cover. Every reference and every file must match exactly once; a missing, extra,
  duplicate, or conflicting mapping, a file that is not really an image, or a limit refuses the whole
  request. Nothing here writes, so every check is done before the batch transaction starts.
*/
export function readBatchPhotos(manifest, files, itemCount) {
  const photos = Array.from({ length: itemCount }, () => []);
  if (manifest === undefined || manifest === null) {
    if (files.length) throw refuse('BATCH_PHOTO_UNREFERENCED', { key: files[0].fieldname });
    return photos;
  }
  if (!Array.isArray(manifest)) throw refuse('BATCH_PHOTOS_MANIFEST_INVALID');

  const filesByKey = new Map();
  for (const file of files) {
    if (filesByKey.has(file.fieldname)) throw refuse('BATCH_PHOTO_KEY_DUPLICATE', { key: file.fieldname });
    filesByKey.set(file.fieldname, file);
  }
  const used = new Set();
  for (const entry of manifest) {
    if (!isPlainObject(entry) || Object.keys(entry).some(property => property !== 'item' && property !== 'files')
      || !Array.isArray(entry.files) || !entry.files.length || !entry.files.every(key => typeof key === 'string' && FILE_KEY.test(key))) {
      throw refuse('BATCH_PHOTOS_MANIFEST_INVALID');
    }
    const { item } = entry;
    if (!Number.isInteger(item) || item < 1 || item > itemCount) throw refuse('BATCH_PHOTOS_ITEM_INVALID', { item: String(item) });
    if (photos[item - 1].length) throw refuse('BATCH_PHOTOS_ITEM_DUPLICATE', { index: item });
    if (entry.files.length > MAX_PHOTOS_PER_BATCH_ITEM) {
      throw refuse('BATCH_PHOTOS_TOO_MANY_FOR_ITEM', { index: item, max: MAX_PHOTOS_PER_BATCH_ITEM });
    }
    for (const key of entry.files) {
      if (used.has(key)) throw refuse('BATCH_PHOTO_KEY_DUPLICATE', { key });
      used.add(key);
      const file = filesByKey.get(key);
      if (!file) throw refuse('BATCH_PHOTO_MISSING', { key });
      photos[item - 1].push(file);
    }
  }
  const unreferenced = files.find(file => !used.has(file.fieldname));
  if (unreferenced) throw refuse('BATCH_PHOTO_UNREFERENCED', { key: unreferenced.fieldname });

  const limit = batchPhotoLimitError(files);
  if (limit) throw limit;
  return photos.map((list, index) => list.map(file => {
    if (file.size > MAX_BATCH_PHOTO_BYTES) throw refuse('UPLOAD_FILE_TOO_LARGE');
    const type = detectImageType(file.buffer);
    if (!type) throw refuse('BATCH_PHOTO_NOT_IMAGE', { index: index + 1, name: file.originalname });
    // The stored type is the one the bytes prove, so a photo is always served as what it is.
    return { ...file, mimetype: type };
  }));
}

/*
  Decodes every photo of a batch read by readBatchPhotos() with `verify(buffer, type)`, an image
  decoder of the platform (sharp on the server, the browser in the public demo) that answers 'ok',
  'dimensions', or 'invalid'. A truncated, corrupt, spoofed, or oversized image refuses the whole
  batch, naming its item and file, before anything is written. Photos are decoded a few at a time.
*/
export async function verifyBatchPhotos(photos, verify) {
  const queue = photos.flatMap((list, index) => list.map(file => ({ file, index: index + 1 })));
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const result = await verify(next.file.buffer, next.file.mimetype);
      const params = { index: next.index, name: next.file.originalname };
      // A refusal stops the other workers too: the rest of the batch no longer matters.
      if (result !== 'ok') queue.length = 0;
      if (result === 'dimensions') throw refuse('BATCH_PHOTO_DIMENSIONS_TOO_LARGE', { ...params, max: MAX_BATCH_PHOTO_PIXELS / 1000000 });
      if (result !== 'ok') throw refuse('BATCH_PHOTO_NOT_IMAGE', params);
    }
  };
  await Promise.all(Array.from({ length: VERIFY_CONCURRENCY }, work));
}
