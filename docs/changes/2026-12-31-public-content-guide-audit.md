# Public content and user guide consistency audit (#97)

- **Completed:** 2026-12-31
- **Version:** 0.87.0 (unchanged: only public copy, documentation, and tests changed, not the application)
- **Branch:** `bugfix/97-public-content-guide-audit`

## Summary

The English and Ukrainian landing pages and the public user guide now agree with the shipped
application on sign-in, on what an inventory backup covers, and on search and Location suggestions.
The page structure, the visual design, and the application are unchanged; the expanded landing layout
stays with #98.

## Audit

| Before | After | Files | Evidence |
| --- | --- | --- | --- |
| Landing fact "No accounts" | "Access control — Accounts, roles & API tokens", in the same place among six facts | `landing/src/content.js`, `landing/src/locales/{en,uk}.json` | `shared/permissions.js`, `server/src/http/authGate.js` |
| Install note "There are no user accounts" | Sign-in, one-time setup code, no public registration or default password, private network or VPN, HTTPS, never directly on the public Internet | `landing/src/locales/{en,uk}.json` | `server/src/auth/routePolicy.js`, README *Accounts, sign-in, and HTTPS* |
| Diagram "One file holds everything", guide "The file contains everything" | An inventory backup, with a table of the six files and a separate paragraph on moving an installation; the same boundary under Download, Restore, Reset, Core concepts, and Limitations | `docs/HOW-TO.md`, `docs/HOW-TO.uk.md`, both locales | `server/src/app.js`, `server/src/auth/authConfig.js`, `server/src/cloudBackup/cloudBackupConfig.js` |
| Limitations and troubleshooting: search covers four fields; landing: all custom field values | Also the displayed Specific location and text custom fields; the broad Location and other field types are named as outside it, and Search hierarchy is separate | Both guides, both locales | `SEARCH_COLUMNS` and `CUSTOM_TEXT_SEARCH` in `server/src/repositories/itemRepository.js` |
| Limitations: no suggestions for Location | Location is suggested in item forms, Batch Add from JSON, and Restore to inventory; Specific location is not | Both guides | `docs/features/location-autocomplete.md`, `LocationAutocomplete.vue` |
| Ukrainian row for the disabled *Enable AI features* checkbox had three broken cells, so its remedy was not rendered | The symptom and the remedy of the English row | `docs/HOW-TO.uk.md` | The rendered table |

Discrepancies found during the audit and fixed:

- The guide said AI suggests "four supported types" of fields; there are five, with Color. The landing
  list of field types left Color out too.
- The guide's Viewer role did not mention reports and presets, and the API token section did not say
  that tokens cannot change report presets or use backup, restore, and reset.
- Limitations denied "any export of items", although reports and Edit as JSON exist. It now denies CSV
  import and export and says what those two are.
- The guide used `Shelf 2` as an example of a broad Location; it is a Specific location.
- `docs/proxmox.md` did not list `ai-settings.json` and `report-presets.json`, and
  `docs/features/database-backup-and-restore.md` did not name the cloud backup files.
- `docs/features/authentication-and-access.md` did not name reports and report presets in the permission
  table, and now says that the MCP adapter is a separate service with its own boundary.

Kept on purpose:

- "No installation, no sign-up" in the demo's metadata, sharing copy, and preview images: the demo has
  no accounts.
- The fact "Items and photos in one file", which is true of `inventory.sqlite`.
- The README's access, API token, MCP, and data sections and the guide's MCP paragraphs, which already
  match the implementation; phase descriptions in the MCP documents; past releases and `docs/changes/`.

## Verification

- `test/landing.test.js`: new checks for the access copy in both locales (the demo copy is exempt), for
  the number of cells in every guide table row and a remedy for every symptom, for the backup table and
  its recovery link, and for the search and Location statements. The row check reports the original
  malformed Ukrainian row.
- `test/e2e/landing.spec.js` checks the new fact and the install note in both locales, and
  `test/e2e/guide.spec.js` the backup table, the diagram, and the repaired row in both guides.
- `npm run lint`, `npm run build`, and `npm run landing:build` pass.
- `npm test`: 614 of 617 pass, 1 is skipped, and 2 existing guide tests fail in this Windows working copy
  only, because their patterns expect LF and Git checks the Markdown out with CRLF. With both guides
  converted to LF, all 26 tests of `test/landing.test.js` and `test/docs.test.js` pass.
- `npm run test:e2e`: all 465 tests pass in Chromium (with `APP_VERSION=0.87.0`, as on a tagged build).
- The facts, the install note, the diagram, and the backup table were viewed at 360 and 1366 pixels in
  both languages, with no sideways scrolling.
- `.github/workflows/pages.yml` already runs for every changed public source (`landing/**`,
  `docs/HOW-TO.md`, `docs/HOW-TO.*.md`). The deployment itself can only be checked after the merge.
