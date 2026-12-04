import multer from 'multer';
import { httpError } from '../httpError.js';
import {
  BATCH_PHOTO_TYPES, MAX_BATCH_PHOTOS, MAX_BATCH_PHOTO_BYTES, MAX_BATCH_PHOTO_TOTAL_BYTES
} from '../../../shared/batchPhotos.js';

const imageTypes = new Set(BATCH_PHOTO_TYPES);

// Photos and AI images are small enough to be handled in memory.
export const createImageUpload = () => multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, done) => {
    const valid = imageTypes.has(file.mimetype);
    done(valid ? null : httpError(400, 'UNSUPPORTED_IMAGE_TYPE'), valid);
  }
});

// Database backups carry photo BLOBs, so the upload is streamed to a private staging file on disk
// and never buffered in memory like the photo uploads above.
export const createRestoreUpload = ({ staging, maxUploadBytes }) => multer({
  storage: multer.diskStorage({
    destination: (_req, _file, done) => done(null, staging.stagingDir),
    filename: (_req, _file, done) => done(null, staging.stagedFileName())
  }),
  limits: { fileSize: maxUploadBytes, files: 1 }
}).single('backup');

/*
  Batch Add from JSON with photos: a multipart request of one JSON text field and the image files,
  kept in memory until the batch transaction. The declared length is checked before a byte is read,
  so the request as a whole stays within the batch photo total (plus room for the document); multer
  then bounds each file, the file count, and the text field. A JSON request passes through untouched.
*/
const MAX_BATCH_REQUEST_BYTES = MAX_BATCH_PHOTO_TOTAL_BYTES + 2 * 1024 * 1024;

export const createBatchItemUpload = () => {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_BATCH_PHOTO_BYTES, files: MAX_BATCH_PHOTOS, fields: 1, fieldSize: 1024 * 1024, parts: MAX_BATCH_PHOTOS + 1 },
    fileFilter: (_req, file, done) => {
      const valid = imageTypes.has(file.mimetype);
      done(valid ? null : httpError(400, 'UNSUPPORTED_IMAGE_TYPE'), valid);
    }
  }).any();
  return (req, res, next) => {
    if (!req.is('multipart/form-data')) return next();
    const length = Number(req.headers['content-length']);
    if (!Number.isFinite(length)) return next(httpError(411, 'BATCH_REQUEST_INVALID'));
    if (length > MAX_BATCH_REQUEST_BYTES) return next(httpError(413, 'BATCH_PHOTOS_TOO_LARGE', { max: MAX_BATCH_PHOTO_TOTAL_BYTES / 1024 / 1024 }));
    upload(req, res, next);
  };
};
