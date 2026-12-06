import {
  decodeBase64Photo, photoSourceUrlError, photoUrlName, safePhotoFileName, urlPhotoFileName
} from '../../shared/importPhotoSources.js';
import { MAX_BATCH_PHOTO_PIXELS } from '../../shared/batchPhotos.js';
import { AppError } from '../../shared/appError.js';

/*
  The image sources of an import document in the Batch Add preview. A source is a photo slot in its
  draft's ordered photo list, so it keeps its place (the first photo is the cover) and can be moved,
  made the cover, replaced with a local file, or removed like any photo. A slot has no file until it
  is resolved: { key, file: null, url: null, name, source, occurrence, status, job, error }, where
  `status` is 'pending' (a web address waiting for the user's Load images, or Base64 waiting for its
  decoder), 'loading', or 'error', and `job` names the decode or download that may settle it. Once
  resolved it becomes an ordinary photo ({ key, file, url }) that remembers its `occurrence`: which
  source of its item's list it stands for (withSourceKeys). A local file chosen to replace a slot
  stands for the same occurrence. A photo added by hand has none.

  Base64 bytes are decoded in the browser, with no network request; a web address is downloaded only
  through the server's resolver, and only after the user asks for it. Nothing here touches the DOM
  or Vue, so the rules are tested in Node.
*/

export const isSlot = photo => !photo.file;
export const isUrlSlot = photo => isSlot(photo) && photo.source.kind === 'url';

// The host a web address will be downloaded from, shown before the user agrees to load it.
export function sourceHost(photo) {
  try {
    return new URL(photo.source.url).host;
  } catch {
    return null;
  }
}

/*
  The slots of one draft's sources. `position` is the item's 1-based position in the document, used
  only for fallback file names. `demo` marks web addresses as unavailable: the public demo has no
  server to download them through.
*/
export function sourceSlots(sources, { position, nextKey, demo = false }) {
  return sources.map((source, index) => {
    const fallback = `item-${position}-photo-${index + 1}`;
    const name = (source.kind === 'url' ? photoUrlName(source.url) : safePhotoFileName(source.filename)) ?? fallback;
    const slot = { key: nextKey(), file: null, url: null, name, source, occurrence: source.occurrence, status: 'pending', job: null, error: null };
    if (source.kind === 'url') {
      const refusal = photoSourceUrlError(source.url) ?? (demo ? new AppError('BATCH_PHOTO_SOURCE_DEMO_UNAVAILABLE') : null);
      if (refusal) Object.assign(slot, { status: 'error', error: refusal });
    }
    return slot;
  });
}

// A source that can be tried (again): a web address that is not refused for good. Base64 is decoded once.
export const canLoad = photo => isUrlSlot(photo) && !['BATCH_PHOTO_SOURCE_INVALID_URL', 'BATCH_PHOTO_SOURCE_UNSUPPORTED_PROTOCOL',
  'BATCH_PHOTO_SOURCE_URL_CREDENTIALS', 'BATCH_PHOTO_SOURCE_DEMO_UNAVAILABLE'].includes(photo.error?.code);

/*
  The local File of a Base64 slot, or the refusal as an AppError. `verify(bytes, type)` is the
  browser's decoder and answers 'ok', 'dimensions', or 'invalid', so a broken image is reported here
  rather than when the batch is created.
*/
export async function decodeSlot(slot, verify) {
  const { bytes, type, name } = decodeBase64Photo(slot.source, slot.name);
  const result = await verify(bytes, type);
  if (result === 'dimensions') throw new AppError('BATCH_PHOTO_SOURCE_DIMENSIONS_TOO_LARGE', { max: MAX_BATCH_PHOTO_PIXELS / 1000000 });
  if (result !== 'ok') throw new AppError('BATCH_PHOTO_SOURCE_NOT_IMAGE');
  return new File([bytes], name, { type });
}

/*
  The browser's decoder is admitted one image at a time for the whole page, not per dialog: a decode
  cannot be cancelled, so one left behind by an Edit JSON, a new preview, or a closed and reopened
  dialog keeps the decoder until it has really ended. `decoderBusy()` is the end of the running decode,
  or null when none runs; `useDecoder(start)` must follow a null answer synchronously (no await in
  between) and holds the decoder until the promise `start()` returns has settled.
*/
let decoding = null;
export const decoderBusy = () => decoding;
export function useDecoder(start) {
  if (decoding) throw new Error('The image decoder is busy.');
  let work;
  try {
    work = Promise.resolve(start());
  } catch (failure) {
    work = Promise.reject(failure);
  }
  const ended = work.then(() => {}, () => {});
  decoding = ended;
  ended.then(() => { if (decoding === ended) decoding = null; });
  return work;
}

/*
  The local File of a web address slot, downloaded by the server's resolver. `fetchBlob(url, options)`
  is apiBlob; `signal` cancels the request when the slot is removed or the dialog closes.
*/
export async function downloadSlot(slot, fetchBlob, signal) {
  const blob = await fetchBlob('/api/items/batch/photo-source', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: slot.source.url }), signal
  });
  return new File([blob], urlPhotoFileName(slot.source.url, blob.type, slot.name), { type: blob.type });
}

const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);

/*
  The photos a new preview gives a draft, from the document's new `slots` (sourceSlots) and, when the
  draft is carried over from the previous preview, that draft's state: `previous` is
  { sourceList, dismissed } (the occurrences its document listed and those the user removed) and
  `carried` its photos.

  - An unchanged source list keeps every decision: the carried photos, their order and cover, and
    every removal stay exactly as they are, and no source is added.
  - A changed list is reconciled with the document, which is authoritative: its sources come first,
    in its order, each reusing its carried photo or slot (loaded, replaced, waiting, or failed), and
    a source that is new to the list gets a new slot. A source the user removed stays removed while
    the document still lists it. Photos added by hand follow, in their order.
  - A carried source photo that the new list no longer names is never kept silently: an unresolved
    slot is `dropped` (nothing of the user's is lost), and a loaded or replaced file is `stale`, for
    the user to move to the unassigned photos or discard.

  Returns { photos, sourceList, dismissed, stale, dropped }, where `sourceList` and `dismissed` are
  the draft's new state; the slots that are not used are not returned and hold nothing.
*/
export function reconcileSources({ carried = [], previous = null, slots }) {
  const sourceList = slots.map(slot => slot.occurrence);
  if (!previous) return { photos: slots, sourceList, dismissed: [], stale: [], dropped: [] };
  if (sameList(previous.sourceList, sourceList)) {
    return { photos: carried, sourceList, dismissed: previous.dismissed, stale: [], dropped: [] };
  }
  const listed = new Set(sourceList);
  const byOccurrence = new Map(carried.filter(photo => photo.occurrence).map(photo => [photo.occurrence, photo]));
  const dismissed = previous.dismissed.filter(occurrence => listed.has(occurrence));
  const removed = new Set(dismissed);
  const sources = slots.filter(slot => !removed.has(slot.occurrence)).map(slot => byOccurrence.get(slot.occurrence) ?? slot);
  const gone = carried.filter(photo => photo.occurrence && !listed.has(photo.occurrence));
  return {
    photos: [...sources, ...carried.filter(photo => !photo.occurrence)],
    sourceList,
    dismissed,
    stale: gone.filter(photo => !isSlot(photo)),
    dropped: gone.filter(isSlot)
  };
}

// A photo that leaves its draft (to the tray or another draft) no longer stands for that draft's source.
export const detachedPhoto = ({ occurrence: _occurrence, ...photo }) => photo;
