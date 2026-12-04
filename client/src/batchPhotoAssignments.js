import {
  BATCH_PHOTO_TYPES, BATCH_REQUEST_FIELD, MAX_BATCH_PHOTO_BYTES, MAX_PHOTOS_PER_BATCH_ITEM, batchPhotoLimitError
} from '../../shared/batchPhotos.js';
import { AppError } from '../../shared/appError.js';

/*
  The photos of Batch Add from JSON in the browser. Every draft is an entry with its own client id,
  so photos stay with the draft they were added to when another draft is removed; the draft's position
  in the document is only computed when the request is sent. Nothing here touches the DOM or Vue, so
  the rules are tested in Node.
*/

// The name a draft had in the document it was previewed from.
export const draftMatchKey = name => String(name ?? '').trim().toLocaleLowerCase();
// Everything the document said about a draft: its name, attributes, and custom field values.
export const draftSignature = draft => JSON.stringify(draft);

/*
  Carries the photos of the previous preview over to the drafts of a new one. `previous` and `next`
  are entries with `categoryId`, `signature` and `matchKey` (both taken from the document as it was
  parsed, never from later edits in the preview), and `photos`. A name is not an identity: two items
  can share it, and a document can be swapped for another one with the same names. So a photo list
  follows on its own only to a draft of the same category whose whole entry in the document is
  unchanged and unique in both documents; reordering items keeps their photos with them. Otherwise:
  - `byName`: the draft's entry changed, but its name is unique in both documents of the same
    category. The dialog may move these photos only when the user explicitly keeps them.
  - `lost`: no draft can be told apart (a renamed, removed, or duplicated item, or another category).
  Returns `assigned` (photo lists by position of `next`), `byName` ([{ index, entry }]), and `lost`.
*/
export function carryPhotos(previous, next) {
  const assigned = next.map(() => []);
  const byName = [];
  const lost = [];
  const count = (list, key) => list.reduce((counts, entry) => counts.set(entry[key], (counts.get(entry[key]) ?? 0) + 1), new Map());
  const signatures = [count(previous, 'signature'), count(next, 'signature')];
  const names = [count(previous, 'matchKey'), count(next, 'matchKey')];
  const unique = (entry, key, counts) => counts.every(map => map.get(entry[key]) === 1);
  for (const entry of previous.filter(candidate => candidate.photos.length)) {
    const sameCategory = next.length > 0 && next[0].categoryId === entry.categoryId;
    const exact = sameCategory && unique(entry, 'signature', signatures) ? next.findIndex(candidate => candidate.signature === entry.signature) : -1;
    const named = sameCategory && entry.matchKey && unique(entry, 'matchKey', names) ? next.findIndex(candidate => candidate.matchKey === entry.matchKey) : -1;
    if (exact >= 0) assigned[exact] = entry.photos;
    else if (named >= 0) byName.push({ index: named, entry });
    else lost.push(entry);
  }
  return { assigned, byName, lost };
}

/*
  The refusal of adding `files` (File objects) to an entry that already has `current` photos, while
  the whole batch holds `batch` photos, as an AppError, or null. The server checks all of this again.
*/
export function photoAdditionError(files, { current, batch, position }) {
  if (files.some(file => !BATCH_PHOTO_TYPES.includes(file.type))) return new AppError('UNSUPPORTED_IMAGE_TYPE');
  if (files.some(file => file.size > MAX_BATCH_PHOTO_BYTES)) return new AppError('UPLOAD_FILE_TOO_LARGE');
  if (current.length + files.length > MAX_PHOTOS_PER_BATCH_ITEM) {
    return new AppError('BATCH_PHOTOS_TOO_MANY_FOR_ITEM', { index: position, max: MAX_PHOTOS_PER_BATCH_ITEM });
  }
  return batchPhotoLimitError([...batch, ...files]);
}

/*
  The fetch options of the create request. A batch without photos is the JSON request it has always
  been; otherwise one multipart request carries the same object with the photo manifest, and every
  photo as a file part named by its key, in the order the draft shows it (the first is the cover).
*/
export function batchCreateOptions({ categoryId, document, entries }) {
  const photos = entries.map((entry, index) => ({ item: index + 1, files: entry.photos.map(photo => photo.key) }))
    .filter(entry => entry.files.length);
  if (!photos.length) {
    return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ categoryId, document }) };
  }
  const body = new FormData();
  body.append(BATCH_REQUEST_FIELD, JSON.stringify({ categoryId, document, photos }));
  for (const entry of entries) {
    for (const photo of entry.photos) body.append(photo.key, photo.file, photo.file.name);
  }
  return { method: 'POST', body };
}
