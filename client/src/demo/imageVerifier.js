import { MAX_BATCH_PHOTO_PIXELS } from '../../../shared/batchPhotos.js';

/*
  The public demo's stand-in for server/src/integrations/imageVerifier.js: the browser's own decoder
  proves that a Batch Add photo is an image of its type within the pixel limit. Browsers draw some
  truncated images that sharp refuses, so the demo can be more lenient; the rules are otherwise the same.
*/
export async function verifyImageInBrowser(bytes, type) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes], { type }));
  } catch {
    return 'invalid';
  }
  const { width, height } = bitmap;
  bitmap.close();
  if (!width || !height) return 'invalid';
  return width * height > MAX_BATCH_PHOTO_PIXELS ? 'dimensions' : 'ok';
}
