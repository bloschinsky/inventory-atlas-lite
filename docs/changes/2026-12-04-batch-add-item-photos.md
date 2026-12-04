# Batch Add Items from JSON — photo support (#101)

- Completed: 2026-12-04
- Version: 0.75.0

## Summary

Batch Add from JSON can now create complete items with photos in one reviewed, atomic batch
(Phase 1 of #101).

- **Preview.** Every proposed item has an optional, compact Photos section: Add photos (file picker
  and phone photo library), Take photo (`capture="environment"`), desktop drag and drop onto the
  card, and image paste scoped to the card that leaves text pastes into fields alone. Each photo has
  move left/right, Make cover, Replace, and Remove; the first photo is the cover. The summary shows
  the photo coverage (`2 of 3 with photos, 4 photos.`). Valid drafts start folded to their header
  and photos (**Details**, **Expand all**, **Collapse all**); drafts that need attention start open
  and are marked.
- **Identity and safety.** Drafts are entries with stable client ids, so removing a draft never moves
  its photos to another item. Photos survive field edits, folding, failed submissions, and Edit JSON;
  a new preview keeps them only where the item names are unchanged in order or unique in both
  documents, and otherwise asks before discarding them. While the batch is created every control,
  Cancel, Escape, and the backdrop are disabled. A missing answer (network error or a proxy page
  without the application's error body) keeps drafts and photos and requires an explicit check of
  the Items list before another try. Cancel releases every object URL.
- **Contract.** `POST /api/items/batch` keeps its JSON request and answer; with photos it is one
  `multipart/form-data` request with a `request` JSON field (`categoryId`, `document`, and a
  `photos` manifest of 1-based item positions and opaque file keys) and one file part per key.
  `shared/batchPhotos.js` refuses missing, extra, duplicate, and conflicting mappings, checks the
  real image signature (the stored type is the detected one), and applies the limits: 15 MB per
  file, 10 per item, 100 photos and 150 MB per batch. The upload middleware checks `Content-Length`
  before reading the body. Items and photos are written in one transaction through the existing
  `ItemPhotoRepository.insertMany`; any failure rolls everything back. The answer adds each item's
  `photos` metadata. No schema change.
- **Demo.** The public demo builds the same route with a FormData stand-in for multer's `.any()`.
- **Documentation.** `docs/features/batch-add-items.md` (photos, the request contract, limits,
  recovery), `docs/features/item-photo-order.md`, `docs/features/README.md`, `docs/HOW-TO.md` and
  `docs/HOW-TO.uk.md`, the README's reverse proxy note on the request size, `AGENTS.md`, and the
  release history.

## Pull request review fixes (2026-12-05)

- **Photo identity on a new preview (P1).** A name is no longer treated as an identity, and the
  shortcut that carried photos by position when the names kept their order is gone. A photo list
  follows on its own only to a draft of the same category whose whole parsed entry is unchanged and
  unique in both documents, so two items of one name swapped in the JSON keep their own photos. A
  changed item with a unique name is moved only after **Keep photos with the same-name items and
  preview**; identical duplicates, renamed or removed items, and another category are discarded only
  on confirmation.
- **Stale question (P2).** Any change of the JSON or the category withdraws the open photo question,
  and the next preview asks again for the current document.
- **Real image content (P2).** Signatures only identify the claimed format. Every photo is now
  decoded before the transaction (`verifyBatchPhotos` with `server/src/integrations/imageVerifier.js`,
  sharp; the browser decoder in the demo): the header must match the format and stay within 100
  megapixels (`BATCH_PHOTO_DIMENSIONS_TOO_LARGE`), and a full decode into a small thumbnail refuses
  truncated, corrupt, or spoofed data. Test images are now complete images generated with sharp.
- **500 after commit (P2).** The answer, items and photo metadata, is built inside the batch
  transaction, so nothing can fail after the commit; the client also treats `UNEXPECTED_ERROR` as an
  uncertain outcome, which Edit JSON no longer clears.

## Second review fixes (2026-12-05)

- **Database changes during decoding (P1).** The batch with photos takes a write ticket from
  `DatabaseMaintenance` before decoding (the connection generation, now advanced by
  `openDatabase`) and checks it right before the synchronous transaction: a running restore or reset
  is `DATABASE_MAINTENANCE`, a finished one is the new `DATABASE_REPLACED` (both `503`). The
  document is then read again against the current category and fields, so a rename, deletion, or
  type change during decoding refuses the batch. Deterministic tests hold the verifier until the
  test releases it.
- **JSON request with a manifest (P2).** `createBatch` checks `photos` against no files again, so a
  manifest that lists photos is refused instead of silently creating the items without them.

## Verification

- `npm run lint` — passed.
- `npm test` — 457 of 460 passed, 1 skipped; the 2 failures are the known Windows-only landing guide
  tests that read CRLF working copies (`core.autocrlf`) and pass on LF checkouts and CI. The new
  `test/batch-photos.test.js` (14 tests) passed.
- `npm run build` — passed.
- `npm run test:e2e` (with `APP_VERSION=0.75.0`) — 343 passed, including the new
  `test/e2e/batch-item-photos.spec.js`, the updated `batch-items.spec.js`, and the demo batch test in
  `demo.spec.js`.
