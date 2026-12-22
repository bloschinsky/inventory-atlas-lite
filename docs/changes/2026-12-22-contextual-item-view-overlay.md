# Contextual Item View Phase 02 — details and edit overlay (#154)

- **Completed:** 2026-12-22
- **Version:** 0.85.0
- **Branch:** `feature/154-item-details-edit-overlay`

## Summary

- **Item over the list.** An existing item opened from the Items list is a dialog over that list, for
  viewing and editing, with the existing Item details and item form. Closing returns in one step to the
  same search, filters, sort, page, scroll, and selection. Direct links, QR scans, new tabs, and reloads
  keep the standalone pages.
- **History.** One item is one history entry: the form replaces the details and Save or Cancel replaces the
  form. Back from a form therefore leaves the item, and Forward never opens a saved form.
- **List refresh.** The covered list follows changes with its own query, keeps its rows until the answer
  arrives, steps back from a page that no longer exists, drops a deleted item from the selection, and
  offers Retry when it cannot be read.
- **Unsaved changes.** The edit form of an existing item, also on its own page, asks before edits or photos
  are discarded and cannot be left while a save runs. The guard moved from `settingsOverlay.js` to
  `unsavedChanges.js` and is shared with Settings.
- **Phones.** Save item and Cancel stay at the bottom of the edit form, above the on-screen keyboard. The
  title of the standalone edit page no longer shares its row with the actions, which broke long
  Ukrainian titles into single letters.
- **Review follow-up.** A deletion, photo deletion, or transfer that finishes after its item was closed still
  updates the list and never closes or deselects another item. The form waits for a running photo
  deletion. Unapplied work in Edit as JSON is asked about on Back and reload, not only on its Close.
- No API, database, or route change. Details: [Contextual item view](../features/contextual-item-view.md).

## Verification

Windows 10, Node.js 24, on commit `a9c2c2c` (the final code; only this record changed after it) in clean
checkouts with LF line endings. The browser suite ran complete, as two parallel halves and the tour, each
with its own database and ports.

- `npm run lint` and `npm run build`: clean.
- `npm test`: 590 tests, 588 passed, 2 skipped, none failed.
- Playwright `app`: 431 tests, 430 passed, 1 failed. Playwright `tour`: 16 tests, 15 passed, 1 failed.
- The `tour` failure, *the self-hosted application never shows the public tour*, waited five seconds in vain for
  the Dashboard while other browser runs loaded the machine. Repeated, it passed 5 of 5.
- The `app` failure is *Batch Add from JSON suggests locations…* in `location-autocomplete.spec.js`. The Batch
  Add dialog and its suggestion list are not changed here. The test is unstable in two places:
  - Line 185, the more frequent one, is a race in the test: once the answer without suggestions is there,
    its Escape closes the whole dialog. Unmodified, it failed there 2 of 5 and 2 of 6 times on this branch
    and 0 of 5 and 1 of 6 on `master`; with a one second pause before Escape, 3 of 3 on `master`.
  - Line 170, where the list is replaced during the click, is where the full run and one later run of the
    file stopped, both on this branch. It was not reproduced on `master`, so its cause is not proven.
- `condition-grading.spec.js`, *the info button beside Condition…*, passed in this run but is unstable: side by
  side it failed 4 of 6 times on `master` and 3 of 6 on this branch.
- New regressions hold the server's answer and then close, go back, or open another item; others cover the
  JSON dialog with changed text, changed review values, a refused and an accepted question, and Apply.
- Screenshots of the details and the form were checked on a desktop and on a dark 360 px phone. A real
  phone keyboard was not available; the test simulates it through `visualViewport`.
