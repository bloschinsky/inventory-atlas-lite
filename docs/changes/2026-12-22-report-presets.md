# Report Generator Phase 03 — Saved report presets (#131)

- **Completed:** 2026-12-22
- **Version:** 0.86.0
- **Branch:** `feature/131-report-presets`

## Summary

- **Shared presets.** A named configuration of the Report Generator (ordered fields, title, format,
  layout, width, and options), stored on the server for the whole installation. It never holds a
  search, filter values, the scope, a report, or item data. New installations have none; Quick List and
  Standard Report stay built in.
- **Report Generator.** **Saved preset** applies one over the current query. Administrators have
  **Save as preset…** and **Update**. The `presets` slot of Phase 02 became `ReportPresetBar.vue`, so
  every future entry point of the dialog has presets.
- **Settings → General → Report Presets** (administrators): create, edit, rename, duplicate, and
  delete, with an empty state, unsaved-changes protection, and conflict choices. The field picker and
  the format options were moved out of the dialog into `ReportFieldPicker.vue` and
  `ReportFormatFields.vue`, which both screens use.
- **Field identity.** Custom fields are saved by a durable reference, the new `custom_fields.uuid`
  (schema version 15), random for new and existing fields. A rename, a backup, and a restore keep it;
  no other field, even one created at the same moment in a copy of the database, is taken for it. The reports accept these references too, and the
  dialog now sends them instead of bare ids. Fields that are missing or do not apply are named in a
  warning, skipped, and kept in the preset until removed.
- **API.** `GET /api/report-presets` (`inventory:read`), `POST`, `PUT /:id`, and `DELETE /:id`
  (`settings:manage`). Changes carry the revision they were made from, and an outdated one is refused.
- **Storage.** `DATA_DIR/report-presets.json`, outside the inventory database, through the existing
  `JsonFileStore` with a new `strict` mode that never writes over a file it cannot read. Backups do not
  contain it; restore, reset, restart, and upgrade keep it. The demo keeps presets in memory.

## Review fixes

- **Update after Refresh.** The report kept the applied preset only by id, so reading the list again
  silently moved it to the newest revision and Update could replace someone else's change. The version
  that was applied is now held separately; only applying, saving, or a refusal the person has seen
  moves it, and a newer version is announced.
- **Field identity.** The first version of this branch built the reference from the field id, the
  creation time (one second), and the database UUID, which two copies of a database could share. Each
  field now has its own UUID. References in the old form, which no release wrote, read as missing.

## Decisions

- #124 (Dashboard configuration) is not implemented yet, so there was no instance-wide settings store to
  share beyond `JsonFileStore`; #124 can use the same one.
- Applying a preset skips unavailable fields at once, with a warning, instead of asking first: a preset
  with fields of several categories would otherwise ask on every filtered report. A field that
  disappears while the dialog is open still stops the report until it is removed or skipped.
- Preset names are unique without regard to case. At most 100 presets can be saved.

## Verification

- `test/report-presets.test.js` (8 tests) and `test/e2e/report-presets.spec.js` (7 tests) are new.
  `report.spec.js` now allows the dialog's read of the presets, and `settings-navigation.spec.js` knows
  the new section.
- `npm run lint`: clean. `npm run build`: succeeds.
- `npm test`: 595 passed, 2 failed. The two are the guide tests of `test/landing.test.js`, which fail on
  this Windows working copy because the guides are checked out with CRLF; in a copy with LF that file
  passes completely (20/20).
- Playwright (`APP_VERSION=0.86.0`), run as three isolated parts, each with its own server and
  database: `tour` 16 passed; `app` 436 passed, 2 failed. The two (*audits a container…* in
  `checklists.spec.js` and *the info button beside Condition…* in `condition-grading.spec.js`) timed out
  while the parts shared the machine; both spec files then passed three times in a row.
- Checked visually at 1440 and 390 px.
- `npm run mcp:test` was not run: no endpoint the MCP adapter reads was changed.
