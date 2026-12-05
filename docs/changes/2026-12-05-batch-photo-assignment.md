# Batch Add Items — Batch Photo Assignment (#102)

- Completed: 2026-12-05
- Version: 0.76.0

## Summary

Phase 2 of photos in Batch Add from JSON: many photos can be selected at once and assigned to the
reviewed drafts without opening each card. It reuses Phase 1 (#101) as it is — the draft identities,
the ordered photo lists with the first-photo cover rule, the browser limits, the multipart request,
and the single SQLite transaction. There is no server, API, or schema change.

- **Panel.** **Assign photos** in the preview opens `client/src/components/BatchPhotoAssignment.vue`
  above the cards: the tray of **Unassigned photos** (multi-select file input, which is the photo
  library on phones, and a desktop drop zone), **Sort by file name** (natural order), **Discard N
  unassigned photos**, one row per photo with an item selector, **Assign**, and **Remove photo**, the
  counts of unassigned photos and of items with and without photos, and a compact list of every draft
  with its cover thumbnail and photo count. Assigning needs no dragging, so mouse, keyboard, and touch
  work alike; an assigned photo is added after the item's photos, so an existing cover stays.
- **Automatic assignment.** `proposeByOrder` gives the tray photos, in their shown order, one each to
  the drafts without photos; `proposeByName` matches the normalized file name (NFKC, case-insensitive,
  extension dropped, spaces, underscores, hyphens, and dots folded) to exactly one draft name, and
  leaves duplicate file names, duplicate item names, unmatched files, and full items unassigned with
  their reason. Every proposal is shown for review (pairs, what stays, items left without a photo)
  and is recalculated from the current state; **Assign N photos** applies it, **Cancel** drops it,
  and **Undo** returns the photos it assigned to the tray. The panel keeps the applied proposal only
  as photo keys and draft ids, so a photo removed, replaced, or discarded afterwards is released; Undo
  offers only the pairs that still hold and disappears when none do.
- **No silent loss.** Unassigned photos are never sent: while the tray holds one, the panel stays
  open, **Create** is disabled, and the footer asks to assign or discard them. **Move to unassigned
  photos** on a card unassigns a photo so it can move to another draft. Removing a draft now moves its
  photos to the tray instead of discarding them, and a new preview offers **Keep them as unassigned
  photos and preview** for photos it cannot match. The tray survives folding, edits, Edit JSON, and
  failed or uncertain creates.
- **Bounded resources.** Tray photos count toward the batch limits (100 photos, 150 MB) when they are
  added; type and size are checked then, the 10-photo item limit on assignment. A file already held in
  the dialog is skipped with a notice. The same name and size only make it a suspect: it is skipped
  only when its bytes are equal, so two different images with the same name both stay for a manual
  choice. The selection is checked for type, per-file size, and the batch limits before any byte is
  read, and bytes are read for suspects alone. One selection is compared at a time; meanwhile every
  control that changes the batch is locked as during a create, and Cancel stops the comparison and
  adds nothing. Object URLs are revoked on remove,
  discard, and close.
- **Demo.** The panel works offline in the public demo.
- **Documentation.** `docs/features/batch-add-items.md` (new *Batch Photo Assignment* section,
  Remove, the new-preview choices, boundaries, implementation, verification),
  `docs/features/README.md`, `docs/HOW-TO.md` and `docs/HOW-TO.uk.md`, `AGENTS.md`, the release
  history, and both locales.

## Verification

- `npm run lint` — passed.
- `npm test` — 460 of 463 passed, 1 skipped; the 2 failures are the known Windows-only landing guide
  tests that read CRLF working copies (`core.autocrlf`). With the two guides converted to LF,
  `test/landing.test.js` passed 20 of 20. `test/batch-photos.test.js` (17 tests) passed, including
  the new order, file name, and tray rule tests, and duplicates decided by bytes.
- `npm run build` — passed.
- `npm run test:e2e` (with `APP_VERSION=0.76.0` and the `E2E_*_PORT` overrides of this Windows
  machine), run serially per project on the final head to bound memory: `--project=app --workers=1`
  passed 332 of 332, and `--project=tour` passed 16 of 16. `test/e2e/dashboard.spec.js` no longer
  expects its new category among the six largest of the shared e2e database before selecting it, which
  the categories of the new batch tests, run earlier, had made untrue; it checks the category once
  selected, where it is always shown. Covered: the new scenarios in
  `test/e2e/batch-item-photos.spec.js` (ten photos by order with review, Cancel, Undo, and ten
  matching covers; file name matching, manual and keyboard assignment, moves, the tray over a new
  preview; different images with the same name and size kept, and Undo after a removed photo and a
  removed draft; refused files never read, the batch locked while a held comparison runs, and Cancel
  stopping it; the tray by touch on a 390 px phone), the updated Phase 1 scenario (a removed draft's
  photo waits in the tray and blocks Create until it is discarded), and the demo batch with a photo
  assigned by file name.
- Screenshots of the panel on a desktop and a 390 px phone were taken from the e2e application for
  review; they are not committed.
