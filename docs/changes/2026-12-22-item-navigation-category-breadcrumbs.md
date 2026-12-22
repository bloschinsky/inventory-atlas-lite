# Contextual Item View Phase 01 — item navigation and category breadcrumbs (#153)

- **Completed:** 2026-12-22
- **Version:** 0.84.1
- **Branch:** `feature/153-item-navigation-category-breadcrumbs`

## Summary

- **Breadcrumbs.** Both parts of the Item details breadcrumb are links in a labelled navigation:
  **All items** opens `/items`, and the category name opens `/items?categoryId=<id>`. A retired item's
  category link adds `lifecycle=all`, so the list includes that item.
- **Category address.** The category picker of the Items list reads and writes `?categoryId=`, so
  direct links, reloads, the navigation entry, and Back/Forward on the open page keep the address,
  picker, and results together. Picking or clearing a category replaces the history entry. Unknown,
  malformed, and deleted IDs mean all categories, without a redirect.
- **Lifecycle.** `?lifecycle=` still wins over the choice kept for the session and never changes it.
  The open list now follows it when the address changes, and choosing a view removes it from the
  address, so a reload keeps the person's choice.
- **Requests.** One address change makes one list request, leaving the page makes none, a pending
  search debounce is dropped when a newer request already carries the search, and a late answer never
  replaces a newer one.
- No API, database, or route change. Documentation: the application UI, item lifecycle, and Playwright
  feature documents, both guides, the roadmap (Phase 02 remains), `AGENTS.md`, and the Item details
  landing screenshots.

## Verification

- `test/e2e/category-navigation.spec.js` (7 new tests): the breadcrumbs of an item opened by UUID; one
  request per category address, reload, and picker changes without new history entries; the navigation
  entry, Back, and Forward on the open list; a late answer; unknown, malformed, and deleted IDs; a
  retired item's category with the kept view; and a Ukrainian phone with a long category name.
  `report.spec.js` now expects the category in the address after Settings closes.
- `npm run lint` and `npm run build`: clean.
- `npm test`: 590 tests, 587 passed, 2 failed. Both are the guide tests of `test/landing.test.js` that
  fail on this Windows copy only while the guides have CRLF; with LF the file passes, as on CI.
- `npm run test:e2e` (`APP_VERSION=0.84.1`), run as three processes with their own database and ports:
  415 of 422 passed. The report address above and one new test that relied on the first list page were
  corrected. The other five failures were in tests of the Add item menu (2), Batch Add, label printing,
  and the Condition help. All six affected spec files were then run twice: everything passed except the
  Condition help test, which failed both times.
- That test (`condition-grading.spec.js`, *the info button beside Condition…*) is unstable without this
  change too: run side by side, it failed 2 of 6 times on `master` and 3 of 6 on this branch. It leaves
  the pointer at `(5, 5)`, where the expanded sidebar can cover the button. It was left unchanged.
