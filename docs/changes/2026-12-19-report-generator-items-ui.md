# Report Generator Phase 02 — Items UI, preview, and text/Markdown export (#130)

- **Completed:** 2026-12-19
- **Version:** 0.84.0
- **Branch:** `feature/130-report-generator-items-ui`

## Summary

- **Entry point.** A **Report** action (document icon) sits in the Items toolbar beside the selection
  count, for Administrators and Viewers alike; it is a labeled button from `sm` up and an icon named
  *Report* on phones. It is not a navigation entry and does not depend on Add item, label printing, the
  selection, or AI.
- **Report Generator dialog** (`client/src/components/ReportGeneratorDialog.vue`): a large dialog,
  full screen below `md`, that keeps the Items page as it was (search, filters, sort, page, selection,
  scroll) and returns focus to **Report** on close or Escape. It receives the list's inventory query
  context — never rows or visible columns — and the current page for the optional *Current Items page
  only* scope; every count comes from the server. It offers the report title, Quick List / Standard
  Report / Custom, Format and Layout as separate choices, the TXT width, and the header, footer,
  numbering, hidden empty fields, grouping, and opt-in active filters, with Standard, TXT, Table, and
  80 characters as defaults.
- **Field picker.** Custom starts from the fields shown; core fields and the custom fields of the
  matching categories (grouped by category with their item counts, each with its category and type)
  are ticked on and off, ordered with accessible up/down buttons, removed, reset to Standard, or cut
  to Name only. Fields that a later catalog read no longer offers are shown as *Unavailable* and
  stop the preview and export. Sensitive fields carry a badge and, with the active filters, a warning.
- **Preview.** A bounded server render of the first 25 records in a monospace view that keeps
  whitespace and scrolls sideways; debounced, with the older request aborted and late answers ignored,
  a status line that tells a partial preview from the whole report, the export limit, and buttons for
  132 characters, Auto, or Record Blocks when a table is too wide. **Refresh** reads the inventory
  again. The browser renders nothing itself.
- **Copy Report / Download .txt / .md** ask the server for the complete report and use exactly its
  text, file name, and UTF-8 MIME type. The clipboard write starts inside the click; without clipboard
  access (plain HTTP, a refusal) or when a download cannot start, the complete text is shown selected
  for copying by hand, and *No file? Show the report text* does the same after a download. Messages
  report the exported record count and say so when the inventory changed since the preview.
- **Shared pieces.** `reportQueryOf()` and `coreFieldLabelKey()` in `shared/reportOptions.js` (the
  strict report query of a screen's context, used by the dialog; the core labels, now also used by the
  report service); `client/src/textExport.js` (`writeClipboard()` and `downloadText()`, now also used
  by the Inventory Schema Export). The dialog's `presets` slot is the Phase 03 hook; nothing is
  stored.
- Documentation: `docs/features/item-reports.md` (new *Report Generator* section), the feature index,
  `docs/HOW-TO.md` and `docs/HOW-TO.uk.md` (*Create a report of the matching items*), its guide
  presentation entry, the roadmap (Phase 03 remains), `AGENTS.md`, and the release history.

## Verification

- `test/report.test.js` (38 tests): two new tests for the Report Generator's query context (empty
  values left out, every key accepted by the engine, rows, columns, pages, and malformed values
  refused) and the core field labels in both locales.
- `test/e2e/report.spec.js` (6 tests): 137 filtered items on page 2 of a descending sort reported
  completely in order (TXT download with aligned borders, Markdown copy, Custom fields reordered, a
  sensitive field with its warning, only report requests, the list kept on Escape); the Retired view
  with a just-typed search, the status column, the page scope, the too-wide guidance, and an empty
  result; the manual-copy fallback; a Viewer; a Ukrainian phone; and the public demo with no server
  request. Checked visually at 320, 390, 768, and 1440 px.
- `npm run lint`: clean. `npm run build` and `npm run demo:build`: succeed.
- `npm test`: 589 passed. On this Windows working copy the two guide tests of `test/landing.test.js`
  fail only while the guides are checked out with CRLF; with LF they pass (20/20), as on CI.
- `npm run test:e2e` (`APP_VERSION=0.84.0`, one worker): 407 passed, 2 failed in the Inventory Schema Export (31.5 min). One was a real regression of the shared `writeClipboard()`: with no clipboard, the derived text promise of a failed read went unhandled; it now handles the promise it is given. The other (*Download JSON after a failed count*) passed on its own three times in a row. After the fix, `inventory-schema-export.spec.js` and `report.spec.js` pass completely (19 tests).
