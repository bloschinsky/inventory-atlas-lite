# Report Generator Phase 01 — report engine and text/Markdown renderers (#129)

- **Completed:** 2026-12-19
- **Version:** 0.83.0
- **Branch:** `feature/129-report-engine`

## Summary

A read-only, server-side report engine exports the complete result of an Items search — search,
filters, lifecycle view, and sort, across every page — as UTF-8 plain text or GitHub-flavored
Markdown. There is no interface yet (Phase 02, #130). See [Item reports](../features/item-reports.md).

- **API.** `POST /api/items/report` renders a report; `POST /api/items/report/fields` lists the core
  allowlist and the custom fields of the matching items' categories with their ids and counts, the
  presets, and the limits. Both need `inventory:read` (Administrator, Viewer, any API token) and are
  in the route policy and the access matrix; browser sessions still send the anti-CSRF header.
- **One query contract.** `ItemService.listCriteria()` and the repository's shared `#criteria()` and
  `#order()` now serve the Items list, its count, and the report, so search, category, Condition,
  color, lifecycle, sort, the id tie-breaker, and the effective location are identical. The page and
  the visible columns are not part of a report; the query refuses unknown keys, including `fields`.
- **Fields.** Stable keys `core:<attribute>` and `field:<id>`; renames keep the key, deleted fields
  are refused (`REPORT_FIELD_NOT_FOUND`), never substituted. Same-name, same-type fields of different selected
  categories share one column, at most one field per category; clashing labels are told apart by
  type, then by field id. Custom labels are normalized and folded onto one line for the report.
  Quick (Name) and Standard (Name, Category, Condition, New, plus Status outside the Active view)
  never include the fields marked sensitive; filters are printed only with `includeFilters`.
- **Values.** Value, missing (`-`/`—`), and not applicable (blank) are distinct; `false` and `0` are
  values. Dates as stored, timestamps in the requested time zone, prices as amount and currency,
  labels from the interface locale files in English or Ukrainian. Control characters, terminal escape
  sequences, and bidirectional overrides are removed; line breaks are kept.
- **Renderers.** One normalized model and two pure renderers for Simple List, Table, and Record
  Blocks. TXT measures display cells (grapheme clusters, combining marks, wide characters, emoji),
  draws aligned ASCII tables at 80, 132, or Auto width with level-based column widths, wraps without
  loss, and refuses a table that cannot fit (`REPORT_LAYOUT_TOO_WIDE`). Markdown escapes every inline
  syntax character and writes value line breaks as `<br>`.
- **Limits.** Batches of 500 rows and one custom-value statement per batch inside one read
  transaction; at most 10,000 records (`REPORT_TOO_MANY_RECORDS`) and 8 MiB (`REPORT_TOO_LARGE`) for a
  full export; previews of 1–100 records are marked as partial, and a preview of a result above the
  record limit says it cannot be exported. The size is measured with SQL before any row is read,
  batches load only the long text the report shows, and rendering stops at the size limit.
  Nothing is logged, stored, or written.
- **Demo.** The public demo builds the same `ReportService` over its sql.js database.
- **Documentation.** New feature document, the features index, the access matrix, the roadmap entry
  for Phases 02–03, the API token section of the user guide in English and Ukrainian, AGENTS.md, and
  the 0.83.0 release-history entry. Version 0.82.0 is taken by the open #135 branch.

## Review fixes

The first review of the pull request found three problems, fixed before the merge:

- **The 8 MiB limit did not bound the work.** Every batch read the description and other long text
  whether or not it was printed, and the size was only checked on the finished text, so a Viewer
  could make the server build gigabytes for a Quick list of items with very long descriptions. Now
  `ItemRepository.measureReportText()` measures the covered range in stored bytes before a row is
  read (printed text at most 8 MiB, all read text at most twice that), `listReportRows()`
  selects only the long text columns the report shows, and both renderers write through
  `ReportLines`, which stops at the size limit instead of padding and wrapping the rest.
- **Two distinct fields could share a column and lose a value.** The database folds only ASCII case,
  so one category can hold *Рік* and *рік*; the report merged them by a Unicode-lowercased name and
  showed only the first one's value. A column now holds at most one field of each category, and
  labels that still clash get the field id.
- **Custom labels skipped normalization.** Tabs, escape sequences, controls, and line breaks in a
  field name reached both outputs and broke TXT alignment. Labels are now normalized and folded onto
  one line; a label left empty is shown as its type and id.
- Also from the review: `columns[].shown` tells the rendered columns from the selected ones when
  Hide empty leaves a column out, `preview.exportable` and the preview marker say when the result is
  above the full-export record limit, and the feature document describes both.

The second review found one more gap in the first fix:

- **The measurement undercounted text with an embedded NUL.** SQLite's `LENGTH()` of a text counts
  characters only up to the first U+0000, and descriptions and text custom values may store one, so
  text led by NUL measured as empty and was read in full. The measurement now counts stored UTF-8
  bytes, `LENGTH(CAST(value AS BLOB))`, for core, read, and custom-value sizes alike, which also
  measures multibyte text by its real encoded size.

## Verification

- `test/report.test.js` (36 tests): display width, normalization, lossless wrapping, Markdown escaping
  and hostile values, the six golden outputs in `test/fixtures/reports/`, TXT alignment at 80, 132, and
  Auto, exact parity with the paged Items list over 26 queries, the page scope, an empty installation,
  field identity, rename and delete, value states and time zones, sensitive defaults, grouping,
  Ukrainian, preview consistency, strict validation, no writes, limits, the demo, and HTTP with CSRF;
  after the review also fields whose names differ only in Unicode case, labels with tabs and escape
  sequences in every format and layout, the size refused from the measurement before any batch,
  unshown long text never read, an oversized custom value, rendering stopped by its output size,
  selected versus rendered columns, the over-limit preview, the measurement on sql.js, and after
  the second review descriptions and custom values led by NUL refused with no batch or value read,
  and multibyte text measured in bytes.
  Measured on in-memory SQLite: 500 records in 6 statements (~0.1 s, 28 KB), 1,000 in 8 (~0.1 s,
  56 KB), 10,000 in 44 (~1.5 s, 570 KB).
- `test/auth.test.js`: the Viewer and a read-only token can generate reports.
- `npm run lint`: clean. `npm run build` and `npm run demo:build`: succeed.
- `npm test`: everything passes except the two guide tests of `test/landing.test.js` that fail on a
  Windows working copy with CRLF line endings; with the guides converted to LF, `test/landing.test.js`
  passes completely (CI checks out LF).
- `npm run test:e2e` (`APP_VERSION=0.83.0`, one worker): 403 passed (35 min); after the review fixes again 403 passed
  (31 min).
