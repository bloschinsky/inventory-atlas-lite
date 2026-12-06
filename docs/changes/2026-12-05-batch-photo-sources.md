# Batch Add Items — Phase 3: JSON Import Image Sources (#103)

- Completed: 2026-12-05
- Version: 0.78.0

## Summary

An item of a version 1 import document may now list its photos in an optional, ordered `photos`
array of image sources: `{ "url": "https://…" }` or `{ "base64": "…", "mimeType": "image/png",
"filename": "…" }`. The first photo is the cover. Documents without `photos` read exactly as before,
and `null` or `[]` mean no photos. URL support and bounded Base64 support are both delivered.

- **Format.** `shared/importPhotoSources.js` reads the sources strictly: exactly one source per
  entry, only the listed properties, the four photo MIME types, an optional file name of at most 255
  characters, 10 photos per item, 100 per document, and at most the Base64 encoding of 150 MB per
  document. Every refusal names the item and photo. `readItemImportDocumentWithPhotos()` returns
  `{ drafts, photoSources }` for the preview. `readItemImportDocument()`, which the batch API uses,
  refuses a document that still names sources (`IMPORT_PHOTO_SOURCES_UNRESOLVED`) rather than
  ignoring them. Templates never contain `photos` or binary data. The inventory schema export now
  describes the `photos` sources in its rules and instructions.
- **Preview.** Each source becomes a slot at its document position in the draft's photo list
  (`client/src/batchPhotoSources.js`). A slot can be moved, made the cover, replaced with a local
  file, or removed. Base64 is decoded in the browser when the preview opens, with these checks:
  encoded size before decoding, strict Base64, the image signature, the declared MIME type, and the
  browser's decoder. Web addresses wait until the user agrees: an **Images from web addresses** box
  names the hosts, and **Load N images** or a slot's own Load/Try again button downloads them two at
  a time. A source keeps its status and is never dropped on its own. **Create** stays disabled until
  every source is loaded, replaced, or removed. Edit JSON and removing a slot cancel downloads. Resolved images are
  ordinary local `File`s, sent in the existing multipart batch and written in its single transaction.
  The public demo decodes Base64 and explains that web addresses are unavailable there, without
  sending any request.
- **Resolver.** `POST /api/items/batch/photo-source` (`items:write`, in the route policy and the
  authorization matrix) downloads one address through its own `PublicWebClient`. That client allows
  only public addresses, checks every DNS answer when it connects, checks every redirect hop
  manually, uses only the default ports (new `defaultPortOnly` option of `readPublicUrl`,
  `URL_IMPORT_BLOCKED_PORT`), and applies a deadline, a streamed 15 MB limit, and a concurrency cap.
  It sends no cookies or credentials. The bytes are verified with the batch photo verifier, and the
  server makes at most 300 downloads per 10 minutes. Errors come back as stable
  `BATCH_PHOTO_SOURCE_*` codes. Nothing is stored or cached, and the address is never saved.
- Localized UI and error messages in English and Ukrainian, plus small styles for the source status and the consent box. Screenshots for the pull request showed that the consent box was laid out as a row (Tabler's `.alert` is flex), which broke on phones; its content is now one stacked block, and the phone test checks the order and width.
- Documentation: `docs/features/batch-add-items.md` (new *Image sources in the document* section,
  boundaries, implementation, verification), `docs/features/README.md`,
  `docs/features/authentication-and-access.md`, `docs/HOW-TO.md` and `docs/HOW-TO.uk.md`,
  `AGENTS.md`, and the release history.

## Review fixes (pull request #114)

- **A new preview reconciles sources.** Every source has an exact key (the address, or the MIME type,
  file name, and SHA-256 of the Base64 text; no short hash) and an occurrence per item, so the same
  image listed twice is two photos. `reconcileSources` replaces `mergeSourceSlots`: an unchanged
  list keeps every decision; a changed list follows the document's order and cover, reuses loaded
  sources, keeps removed sources removed, and keeps hand-added photos after the sources. A loaded
  photo whose source is no longer listed is asked about with the unmatched photos (unassign or
  discard), and a waiting one is dropped. `carryPhotos` also follows a draft that has only removed
  sources and reports where each carried list came from.
- **Decodes and downloads belong to one preview.** A preview generation stops the bulk loading
  queue and the Base64 decoder on Edit JSON, a new preview, or Cancel; every decode or download
  settles only its own slot while it still waits for it, and nothing is created after the dialog
  closed. A result that arrives while the tray compares a selection waits until it has ended.
- **Limits after a new preview.** Unloaded sources count toward the photo limits; a draft over 10
  photos or a batch over 100 shows the refusal and disables Create, with nothing hidden.
- **Bounded decoding.** The browser reads the declared size from the image header
  (`imageDimensions`) and never decodes an image over 100 megapixels. The resolver holds one of four
  places for its whole life, download and decoding together, stops when its client goes away
  (`BATCH_PHOTO_SOURCE_CANCELLED`), and sharp has a decoding deadline.

## Second review fixes (pull request #114)

- **No secure context needed.** The SHA-256 of a Base64 source is plain JavaScript
  (`shared/sha256.js`), so a plain-HTTP installation on a trusted network previews and creates
  Base64 photos as before. The identity is unchanged: the full SHA-256, no short hash and no fallback.
- **Bounded preparation.** `withSourceKeys` hashes one text at a time, 1 MiB at a time with a pause
  between pieces, and stops before its next piece when its preview is obsolete. Only one preparation
  runs; **Preview** shows *Preparing images…* meanwhile, and Cancel stays responsive.
- **One decode at a time across previews.** The browser decoder is shared: a decode of a left
  preview keeps it until it ends, and only then may the next one start.
- **Tests.** `test/sha256.test.js` (3 tests); e2e tests for the decoder across previews, the tray
  comparison holding back a decoded source, the preparation (single run, busy button, Cancel), and
  Base64 without `crypto.subtle`.

## Third review fix (pull request #114)

- **One decode at a time for the whole page.** The decoder gate moved from the dialog to
  `client/src/batchPhotoSources.js` (`decoderBusy`, `useDecoder`), so a decode left running by a
  closed dialog keeps it, and a dialog opened again waits until that decode has ended. The slot is
  chosen again after the wait. A unit test covers the gate, and the held-decoder e2e test reopens the
  dialog while the old decode is held.

## Verification

- `npm run lint` — passed.
- `npm run build` — passed.
- `npm test` — 494 passed, 1 skipped, 2 failed: the two guide tests of `test/landing.test.js`,
  which fail the same way on an unchanged `master` in this Windows CRLF working copy. The new
  `test/batch-photo-sources.test.js` (24 tests) and `test/sha256.test.js` (3 tests) passed. It covers the SSRF cases with a mocked
  resolver and a local server and proves that no refused destination is connected to.
- `APP_VERSION=0.78.0 npm run test:e2e` (with `E2E_API_PORT=3800 E2E_CLOUD_STUB_PORT=3801
  E2E_LANDING_PORT=4200`, because of Windows reserved ports) — 374 passed, 0 failed. This includes
  the new `test/e2e/batch-photo-sources.spec.js` (11 tests) and the new demo test.
