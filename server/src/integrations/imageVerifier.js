import sharp from 'sharp';
import { MAX_BATCH_PHOTO_PIXELS } from '../../../shared/batchPhotos.js';

const FORMATS = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
const DECODE_TIMEOUT_SECONDS = 30;

/*
  Proves that an uploaded photo is a whole, decodable image of the type its signature names, within
  the pixel limit. The header is read first, so an oversized image is refused before any pixel is
  decoded; the image is then decoded completely into a small thumbnail (JPEG shrinks while it is
  read), which fails on truncated or corrupt data without holding the full bitmap in memory. Decoding
  has a deadline, so a pathological image cannot hold a worker for long.
  Answers 'ok', 'dimensions' (over the pixel limit), or 'invalid'.
*/
export async function verifyImage(buffer, type) {
  let metadata;
  try {
    metadata = await sharp(buffer, { animated: false, limitInputPixels: false }).metadata();
  } catch {
    return 'invalid';
  }
  if (FORMATS[metadata.format] !== type || !metadata.width || !metadata.height) return 'invalid';
  if (metadata.width * metadata.height > MAX_BATCH_PHOTO_PIXELS) return 'dimensions';
  try {
    await sharp(buffer, { animated: false, failOn: 'truncated', limitInputPixels: MAX_BATCH_PHOTO_PIXELS, sequentialRead: true })
      .resize(64, 64, { fit: 'inside' }).timeout({ seconds: DECODE_TIMEOUT_SECONDS }).raw().toBuffer();
    return 'ok';
  } catch {
    return 'invalid';
  }
}
