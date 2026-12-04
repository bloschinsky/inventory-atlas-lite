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

## Verification

- `npm run lint` — passed.
- `npm test` — 453 of 456 passed, 1 skipped; the 2 failures are the known Windows-only landing guide
  tests that read CRLF working copies (`core.autocrlf`) and pass on LF checkouts and CI. The new
  `test/batch-photos.test.js` (10 tests) passed.
- `npm run build` — passed.
- `npm run test:e2e` (with `APP_VERSION=0.75.0`) — 341 passed, including the new
  `test/e2e/batch-item-photos.spec.js`, the updated `batch-items.spec.js`, and the demo batch test in
  `demo.spec.js`.
