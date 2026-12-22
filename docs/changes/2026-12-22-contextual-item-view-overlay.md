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
- No API, database, or route change. Details: [Contextual item view](../features/contextual-item-view.md).

## Verification

Windows 10, Node.js 24. The browser suite ran in parts, each in its own copy of the working tree with its
own database and ports (`APP_VERSION` set), while the change was being finished; it was not repeated as
one run on the final commit.

- `npm run lint` and `npm run build`: clean.
- `npm test`: 590 tests, 586 passed, 3 failed, 1 skipped. Two are the guide tests that fail in a CRLF working
  copy; `test/landing.test.js` passes 20 of 20 with LF guides. The third, in `auth.test.js`, could not
  delete a temporary file (`EBUSY`) on the busy machine; the file passes 7 of 7 on its own.
- Playwright: every spec ran at least once, `tour` 16 of 16. New: `test/e2e/item-overlay.spec.js`.
  `items.spec.js` and `print-labels.spec.js` were adapted to an item that opens over the list. The last
  run after these edits (`item-overlay`, `items`, `print-labels`, `demo`) passed 46 of 46. Single timeouts
  in `auth.spec.js` and `location-autocomplete.spec.js` on the loaded machine passed when repeated.
- One known unstable test still fails: `condition-grading.spec.js`, *the info button beside Condition…*, line
  81, where the expanded sidebar covers the button. Side by side it failed 4 of 6 times on `master` and
  3 of 6 on this branch. It was left unchanged.
- Screenshots of the details and the form were checked on a desktop and on a dark 360 px phone. A real
  phone keyboard was not available; the test simulates it through `visualViewport`.
