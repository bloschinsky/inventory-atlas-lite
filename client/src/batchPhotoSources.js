import {
  decodeBase64Photo, photoSourceUrlError, photoUrlName, safePhotoFileName, urlPhotoFileName
} from '../../shared/importPhotoSources.js';
import { MAX_BATCH_PHOTO_PIXELS } from '../../shared/batchPhotos.js';
import { AppError } from '../../shared/appError.js';

/*
  The image sources of an import document in the Batch Add preview. A source is a photo slot in its
  draft's ordered photo list, so it keeps its place (the first photo is the cover) and can be moved,
  made the cover, replaced with a local file, or removed like any photo. A slot has no file until it
  is resolved: { key, file: null, url: null, name, source, sourceKey, status, error }, where `status`
  is 'pending' (a web address waiting for the user's Load images), 'loading', or 'error'. Once
  resolved it becomes an ordinary photo ({ key, file, url }) that remembers its `sourceKey`.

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
    const slot = { key: nextKey(), file: null, url: null, name, source, sourceKey: source.key, status: 'pending', error: null };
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
  The local File of a web address slot, downloaded by the server's resolver. `fetchBlob(url, options)`
  is apiBlob; `signal` cancels the request when the slot is removed or the dialog closes.
*/
export async function downloadSlot(slot, fetchBlob, signal) {
  const blob = await fetchBlob('/api/items/batch/photo-source', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: slot.source.url }), signal
  });
  return new File([blob], urlPhotoFileName(slot.source.url, blob.type, slot.name), { type: blob.type });
}

/*
  The photos a new preview gives a draft: the photos carried over from the previous preview, then the
  document's sources that none of them came from, in the document's order. A source already resolved,
  still waiting, or failed in the previous preview is therefore never added twice.
*/
export function mergeSourceSlots(carried, slots) {
  const known = new Set(carried.map(photo => photo.sourceKey).filter(Boolean));
  return [...carried, ...slots.filter(slot => !known.has(slot.sourceKey))];
}
