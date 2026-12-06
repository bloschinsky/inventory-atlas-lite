import { AppError } from '../../../shared/appError.js';
import { BATCH_PHOTO_TYPES, MAX_BATCH_PHOTO_BYTES, MAX_BATCH_PHOTO_PIXELS, detectImageType } from '../../../shared/batchPhotos.js';
import { MAX_PHOTO_SOURCE_URL_LENGTH } from '../../../shared/importPhotoSources.js';
import { httpError } from '../httpError.js';

const MEGABYTE = 1024 * 1024;
// How many images may be downloaded per window, for the whole server: enough for a full batch and its retries.
const MAX_DOWNLOADS_PER_WINDOW = 300;
const WINDOW_MS = 10 * 60 * 1000;

// The page fetcher's refusals, named for an image instead of a page. Anything else is a failed connection.
const CODES = {
  URL_IMPORT_URL_REQUIRED: 'BATCH_PHOTO_SOURCE_INVALID_URL',
  URL_IMPORT_INVALID_URL: 'BATCH_PHOTO_SOURCE_INVALID_URL',
  URL_IMPORT_UNSUPPORTED_PROTOCOL: 'BATCH_PHOTO_SOURCE_UNSUPPORTED_PROTOCOL',
  URL_IMPORT_URL_CREDENTIALS: 'BATCH_PHOTO_SOURCE_URL_CREDENTIALS',
  URL_IMPORT_BLOCKED_HOST: 'BATCH_PHOTO_SOURCE_BLOCKED_HOST',
  URL_IMPORT_BLOCKED_PORT: 'BATCH_PHOTO_SOURCE_BLOCKED_PORT',
  URL_IMPORT_BUSY: 'BATCH_PHOTO_SOURCE_BUSY',
  URL_IMPORT_TIMEOUT: 'BATCH_PHOTO_SOURCE_TIMEOUT',
  URL_IMPORT_TOO_MANY_REDIRECTS: 'BATCH_PHOTO_SOURCE_TOO_MANY_REDIRECTS',
  URL_IMPORT_PAGE_UNAVAILABLE: 'BATCH_PHOTO_SOURCE_UNAVAILABLE',
  URL_IMPORT_PAGE_REFUSED: 'BATCH_PHOTO_SOURCE_REFUSED',
  URL_IMPORT_UNSUPPORTED_CONTENT: 'BATCH_PHOTO_SOURCE_NOT_IMAGE',
  URL_IMPORT_TOO_LARGE: 'BATCH_PHOTO_SOURCE_TOO_LARGE',
  URL_IMPORT_HOST_NOT_FOUND: 'BATCH_PHOTO_SOURCE_HOST_NOT_FOUND',
  URL_IMPORT_CONNECTION_FAILED: 'BATCH_PHOTO_SOURCE_CONNECTION_FAILED',
  URL_IMPORT_CANCELLED: 'BATCH_PHOTO_SOURCE_CANCELLED'
};

/*
  The image source resolver of Batch Add from JSON: downloads exactly one image address that the user
  chose to load in the preview and answers its verified bytes, so the browser can attach them as an
  ordinary local photo. It is not a proxy: only GET, only the four photo types, nothing of the
  browser's request is forwarded, and nothing is stored or cached here; the photo is written only
  when the reviewed batch is created through the regular multipart request, which verifies it again.

  The web client applies the network rules on every hop (public addresses checked at connection time,
  manual redirects, default ports only, one deadline, a size limit while reading). The service bounds
  how many resolutions run at once over their whole life, download and decoding together, so no more
  than `maxActive` downloaded images ever wait in memory; more are refused, not queued. It also bounds
  how many downloads the server makes per window. `signal` ends a resolution whose client went away:
  the download stops and nothing is decoded. The bytes must be a whole image of the type their
  signature names, within the pixel limit of a batch photo.
*/
export class BatchPhotoSourceService {
  constructor({ webClient, imageVerifier, now = Date.now, maxActive = 4 }) {
    Object.assign(this, { web: webClient, verify: imageVerifier, now, maxActive });
    this.window = { start: 0, count: 0 };
    this.active = 0;
  }

  async resolve(body, { signal } = {}) {
    const url = body?.url;
    if (typeof url !== 'string' || !url.trim() || url.length > MAX_PHOTO_SOURCE_URL_LENGTH) throw httpError(400, 'BATCH_PHOTO_SOURCE_INVALID_URL');
    if (this.active >= this.maxActive) throw httpError(429, 'BATCH_PHOTO_SOURCE_BUSY');
    this.count();
    this.active += 1;
    try {
      let file;
      try {
        file = await this.web.get(url, { types: BATCH_PHOTO_TYPES, maxBytes: MAX_BATCH_PHOTO_BYTES, signal });
      } catch (error) {
        throw this.translate(error);
      }
      if (signal?.aborted) throw httpError(499, 'BATCH_PHOTO_SOURCE_CANCELLED');
      const type = detectImageType(file.body);
      if (!type) throw httpError(422, 'BATCH_PHOTO_SOURCE_NOT_IMAGE');
      const result = await this.verify(file.body, type);
      if (result === 'dimensions') throw httpError(422, 'BATCH_PHOTO_SOURCE_DIMENSIONS_TOO_LARGE', { max: MAX_BATCH_PHOTO_PIXELS / 1000000 });
      if (result !== 'ok') throw httpError(422, 'BATCH_PHOTO_SOURCE_NOT_IMAGE');
      return { type, data: file.body };
    } finally {
      this.active -= 1;
    }
  }

  count() {
    const now = this.now();
    if (now - this.window.start >= WINDOW_MS) this.window = { start: now, count: 0 };
    if (this.window.count >= MAX_DOWNLOADS_PER_WINDOW) throw httpError(429, 'BATCH_PHOTO_SOURCE_RATE_LIMITED');
    this.window.count += 1;
  }

  translate(error) {
    if (!(error instanceof AppError)) return httpError(502, 'BATCH_PHOTO_SOURCE_CONNECTION_FAILED');
    const code = CODES[error.code] ?? 'BATCH_PHOTO_SOURCE_CONNECTION_FAILED';
    const params = code === 'BATCH_PHOTO_SOURCE_TOO_LARGE' ? { max: MAX_BATCH_PHOTO_BYTES / MEGABYTE } : error.params;
    return new AppError(code, params, error.status);
  }
}
