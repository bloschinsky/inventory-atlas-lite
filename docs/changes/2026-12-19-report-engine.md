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
  are refused (`REPORT_FIELD_NOT_FOUND`), never substituted. Same-name, same-type fields of selected
  categories share one column; same-name fields of different types are labeled with their type.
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
  full export; previews of 1–100 records are marked as partial. Nothing is logged, stored, or written.
- **Demo.** The public demo builds the same `ReportService` over its sql.js database.
- **Documentation.** New feature document, the features index, the access matrix, the roadmap entry
  for Phases 02–03, the API token section of the user guide in English and Ukrainian, AGENTS.md, and
  the 0.83.0 release-history entry. Version 0.82.0 is taken by the open #135 branch.

## Verification

- `test/report.test.js` (28 tests): display width, normalization, lossless wrapping, Markdown escaping
  and hostile values, the six golden outputs in `test/fixtures/reports/`, TXT alignment at 80, 132, and
  Auto, exact parity with the paged Items list over 26 queries, the page scope, an empty installation,
  field identity, rename and delete, value states and time zones, sensitive defaults, grouping,
  Ukrainian, preview consistency, strict validation, no writes, limits, the demo, and HTTP with CSRF.
  Measured on in-memory SQLite: 500 records in 5 statements (~0.1 s, 28 KB), 1,000 in 7 (~0.2 s,
  56 KB), 10,000 in 43 (~1.2 s, 570 KB).
- `test/auth.test.js`: the Viewer and a read-only token can generate reports.
- `npm run lint`: clean. `npm run build` and `npm run demo:build`: succeed.
- `npm test`: everything passes except the two guide tests of `test/landing.test.js` that fail on a
  Windows working copy with CRLF line endings; with the guides converted to LF, `test/landing.test.js`
  passes completely (CI checks out LF).
- `npm run test:e2e` (`APP_VERSION=0.83.0`, one worker): running when the branch was pushed; the
  result is recorded in the pull request.
