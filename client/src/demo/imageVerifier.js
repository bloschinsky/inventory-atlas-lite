import { MAX_BATCH_PHOTO_PIXELS, imageDimensions } from '../../../shared/batchPhotos.js';

/*
  The browser's check that bytes are an image of their type within the 100-megapixel budget of a batch
  photo, the same budget as the server's. The public demo uses it as its stand-in for
  server/src/integrations/imageVerifier.js, and the Batch Add preview for decoded Base64 sources.

  createImageBitmap() allocates the whole bitmap before it reports a size, so the size the header
  declares is checked first: an image over the budget, or one whose header cannot be read, never
  reaches the decoder. The decoded size is checked again. Browsers draw some truncated images that
  sharp refuses, so this can be more lenient than the server; the rules are otherwise the same.
*/
export async function verifyImageInBrowser(bytes, type) {
  const declared = imageDimensions(bytes, type);
  if (!declared) return 'invalid';
  if (declared.width * declared.height > MAX_BATCH_PHOTO_PIXELS) return 'dimensions';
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
