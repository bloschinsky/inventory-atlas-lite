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

// The name a draft had in the document it was previewed from: the identity a new preview is matched by.
export const draftMatchKey = name => String(name ?? '').trim().toLocaleLowerCase();

/*
  Carries the photos of the previous preview over to the drafts of a new one, only where the draft is
  unambiguously the same: the whole document kept its item names in the same order, or the name is
  unique in both documents. `previous` and `next` are entries with `matchKey` and `photos`. Returns
  the photo lists by position of `next`, and the previous entries whose photos have no unambiguous
  draft, which the dialog must not drop or move without the user's confirmation.
*/
export function carryPhotos(previous, next) {
  const assigned = next.map(() => []);
  const withPhotos = previous.filter(entry => entry.photos.length);
  if (!withPhotos.length) return { assigned, lost: [] };
  const sameOrder = previous.length === next.length && previous.every((entry, index) => entry.matchKey === next[index].matchKey);
  if (sameOrder) return { assigned: previous.map(entry => entry.photos), lost: [] };

  const count = list => list.reduce((counts, entry) => counts.set(entry.matchKey, (counts.get(entry.matchKey) ?? 0) + 1), new Map());
  const before = count(previous);
  const after = count(next);
  const lost = [];
  for (const entry of withPhotos) {
    const unique = entry.matchKey && before.get(entry.matchKey) === 1 && after.get(entry.matchKey) === 1;
    if (unique) assigned[next.findIndex(candidate => candidate.matchKey === entry.matchKey)] = entry.photos;
    else lost.push(entry);
  }
  return { assigned, lost };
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
