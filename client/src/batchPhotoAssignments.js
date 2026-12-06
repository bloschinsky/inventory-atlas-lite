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
  A draft without photos is followed too when its document listed image sources (`sourceList`), so a
  source the user removed is not offered again; it is never `byName` or `lost`, as it holds nothing.
  Returns `assigned` (photo lists by position of `next`), `from` (the previous entry each assigned list
  came from, by position of `next`), `byName` ([{ index, entry }]), and `lost`.
*/
export function carryPhotos(previous, next) {
  const assigned = next.map(() => []);
  const from = next.map(() => null);
  const byName = [];
  const lost = [];
  const count = (list, key) => list.reduce((counts, entry) => counts.set(entry[key], (counts.get(entry[key]) ?? 0) + 1), new Map());
  const signatures = [count(previous, 'signature'), count(next, 'signature')];
  const names = [count(previous, 'matchKey'), count(next, 'matchKey')];
  const unique = (entry, key, counts) => counts.every(map => map.get(entry[key]) === 1);
  for (const entry of previous.filter(candidate => candidate.photos.length || candidate.sourceList?.length)) {
    const sameCategory = next.length > 0 && next[0].categoryId === entry.categoryId;
    const exact = sameCategory && unique(entry, 'signature', signatures) ? next.findIndex(candidate => candidate.signature === entry.signature) : -1;
    const named = sameCategory && entry.matchKey && unique(entry, 'matchKey', names) ? next.findIndex(candidate => candidate.matchKey === entry.matchKey) : -1;
    if (exact >= 0) {
      assigned[exact] = entry.photos;
      from[exact] = entry;
    } else if (!entry.photos.length) continue;
    else if (named >= 0) byName.push({ index: named, entry });
    else lost.push(entry);
  }
  return { assigned, from, byName, lost };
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
  The refusal of adding `files` to the unassigned photos of the Batch Photo Assignment tray, as an
  AppError, or null. Tray photos count toward the batch limits too, so the files held in memory stay
  bounded; the per-item limit applies only when a photo is assigned.
*/
export function trayAdditionError(files, batch) {
  if (files.some(file => !BATCH_PHOTO_TYPES.includes(file.type))) return new AppError('UNSUPPORTED_IMAGE_TYPE');
  if (files.some(file => file.size > MAX_BATCH_PHOTO_BYTES)) return new AppError('UPLOAD_FILE_TOO_LARGE');
  return batchPhotoLimitError([...batch, ...files]);
}

/*
  The same local file chosen again. The name and the size only make a file a suspect: two different
  images from different folders or devices can share both. Only equal bytes make it a duplicate. The
  bytes are read only for suspects, one pair at a time, and every file is at most 15 MB, so the check
  stays bounded. A file that cannot be read is kept, so it is never dropped on a guess.
*/
const sameMetadata = (a, b) => a.name === b.name && a.size === b.size;
const bytesOf = async file => new Uint8Array(await file.arrayBuffer());
export async function sameFileBytes(a, b) {
  try {
    const [left, right] = await Promise.all([bytesOf(a), bytesOf(b)]);
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
    return true;
  } catch {
    return false;
  }
}
/*
  Splits `files` into those not held yet (and not repeated within `files`) and the duplicates. The
  caller checks the selection with trayAdditionError(files, []) first, so no oversized or unsupported
  file is ever read. `stopped` is asked before every read: once it is true, nothing more is read and
  the result is null.
*/
export async function withoutDuplicateFiles(files, held, { sameBytes = sameFileBytes, stopped = () => false } = {}) {
  const fresh = [];
  const duplicates = [];
  for (const file of files) {
    let duplicate = false;
    for (const other of [...held, ...fresh]) {
      if (other !== file && !sameMetadata(other, file)) continue;
      if (stopped()) return null;
      if (other === file || await sameBytes(other, file)) {
        duplicate = true;
        break;
      }
    }
    (duplicate ? duplicates : fresh).push(file);
  }
  return { fresh, duplicates };
}

// File names in their natural order, so IMG_2 comes before IMG_10.
export const byFileName = (a, b) => a.file.name.localeCompare(b.file.name, undefined, { numeric: true, sensitivity: 'base' });

/*
  The text a file name and an item name are compared by: Unicode-normalized, case-insensitive, with
  the file extension dropped and every run of spaces, underscores, hyphens, and dots read as one
  space. "Zenit_ET.jpg", "zenit-et.PNG", and the item "Zenit ET" all become "zenit et".
*/
const comparable = text => String(text ?? '').normalize('NFKC').toLocaleLowerCase().replace(/[\s_.-]+/g, ' ').trim();
export const photoNameKey = fileName => comparable(String(fileName ?? '').replace(/\.[^.]*$/, ''));
export const itemNameKey = name => comparable(name);

/*
  The automatic assignment proposals of the tray. Both take the tray photos ({ file }) in their shown
  order and the entries ({ draft, photos }) in their preview order, and only propose: nothing changes
  until the dialog applies the `pairs` ([{ photo, entry }]). `unmatched` ([{ photo, reason }]) stay in
  the tray, and `itemsLeft` are the entries that will still have no photo afterwards.
*/

// One photo per item, in the shown order, only to items without photos: no cover is ever replaced.
export function proposeByOrder(tray, entries) {
  const targets = entries.filter(entry => !entry.photos.length);
  const count = Math.min(tray.length, targets.length);
  return {
    pairs: tray.slice(0, count).map((photo, index) => ({ photo, entry: targets[index] })),
    unmatched: tray.slice(count).map(photo => ({ photo, reason: 'noItemLeft' })),
    itemsLeft: targets.slice(count)
  };
}

/*
  A photo goes to the one item whose current name equals its file name (photoNameKey/itemNameKey).
  Nothing is guessed: a file name shared by several tray photos, an item name shared by several
  drafts, no equal name, or an item that already has the most photos leaves the photo unassigned
  with that reason. A matched photo is added after the item's photos, so an existing cover stays.
*/
export function proposeByName(tray, entries) {
  const tally = keys => keys.reduce((counts, key) => counts.set(key, (counts.get(key) ?? 0) + 1), new Map());
  const fileCounts = tally(tray.map(photo => photoNameKey(photo.file.name)));
  const itemCounts = tally(entries.map(entry => itemNameKey(entry.draft.name)));
  const pairs = [];
  const unmatched = [];
  for (const photo of tray) {
    const key = photoNameKey(photo.file.name);
    const entry = key ? entries.find(candidate => itemNameKey(candidate.draft.name) === key) : null;
    let reason = null;
    if (!entry) reason = 'noMatch';
    else if (fileCounts.get(key) > 1) reason = 'duplicateFiles';
    else if (itemCounts.get(key) > 1) reason = 'duplicateItems';
    else if (entry.photos.length >= MAX_PHOTOS_PER_BATCH_ITEM) reason = 'itemFull';
    if (reason) unmatched.push({ photo, reason });
    else pairs.push({ photo, entry });
  }
  const matched = new Set(pairs.map(pair => pair.entry));
  return { pairs, unmatched, itemsLeft: entries.filter(entry => !entry.photos.length && !matched.has(entry)) };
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
