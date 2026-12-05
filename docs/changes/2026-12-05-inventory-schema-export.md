# Batch Add Items — Inventory Schema Export (#109)

- Completed: 2026-12-05
- Version: 0.77.0

## Summary

The Batch Add from JSON editor can export the whole inventory model for AI assistants as one JSON
reference document, so a user with many categories no longer copies a template per category.
There is no server, API, permission, or schema change, and the item import format and Insert
Template are unchanged.

- **Disclosure.** `client/src/components/InventorySchemaExport.vue` is a compact, folded
  **Export inventory schema** row between the JSON editor and the dialog footer: a full-width toggle
  with a chevron, `aria-expanded`, and a 44 px touch target, folded on every opening. Opened, it
  explains what is included and left out, that user-written category and field names are included,
  that nothing is sent automatically, and to export again after changes; it shows the current
  category count (with Retry) and **Copy schema** and **Download JSON**.
- **Generator.** `shared/inventorySchemaExport.js` builds the envelope — `format:
  "inventory-atlas-schema"`, `schemaVersion: 1`, `itemImportVersion` from `ITEM_IMPORT_VERSION`,
  `exportedAt`, AI `instructions`, `importRules` (one category per document, document properties,
  `MAX_BATCH_ITEMS`, the required name, every base attribute in the template's order with its type,
  empty value, limits, grades, ISO dates and currency, the custom field value conventions per
  `FIELD_TYPES` with the color shape, keys, and presets, and photos added in the preview), and
  `categories` with each category's name, `{ name, type }` fields, and the `itemImportTemplate()`
  output with one blank item. Only those properties are copied, so no id, count, item data, or
  deployment detail can reach it. `serializeInventorySchema()` is the one serialization of copy and
  download, and `collectInventorySchema(read)` reads `GET /api/categories` and each
  `GET /api/categories/:id/fields` fresh for every action; any failed read rejects the whole export.
- **Actions.** `client/src/inventorySchema.js` binds the reads to `api()` (so the public demo uses
  its in-browser backend) and saves `inventory-schema.json` as UTF-8. Copy starts the clipboard write
  within the click through a `ClipboardItem` with promised text (iOS Safari refuses writes after an
  awaited request), falling back to `writeText`; without clipboard access, as over plain HTTP, the
  dialog says the schema was not copied and shows it focused and selected in a read-only field. The
  actions never touch the editor, the category, the preview, or the inventory.
- **Review fixes.**
  - The clipboard is checked before the promised text is made, and that promise is always handled.
    A failed read with a missing or refusing clipboard therefore reports the read error and leaves no
    unhandled rejection.
  - The count shows the latest started read, whether a count read or an export. Each export
    updates the count and clears a count error without Retry. An older, slower count read can no
    longer replace a newer count.
- **Not importable.** The import reader refuses the envelope's `format` property, so it cannot be
  previewed or created; documents written from an exported template are ordinary version 1 imports.
- `MAX_SHORT_TEXT` in `shared/itemValidation.js` is now exported for the rules.
- Documentation: `docs/features/batch-add-items.md` (new *Inventory Schema Export* section,
  implementation, verification), `docs/features/README.md`, `docs/HOW-TO.md` and
  `docs/HOW-TO.uk.md` (*Schema for an AI assistant*, and the limitation on exports), `AGENTS.md`, and
  the release history.

## Verification

- `npm run lint` — passed.
- `npm run build` — passed.
- `npm test` — 467 passed, 1 skipped, 2 failed: the two guide tests of `test/landing.test.js`
  (`a translation that drifts…`, `the guide renders Markdown safely…`), which fail identically on
  an unchanged `master` on this Windows working copy (CRLF checkout) and pass with LF line endings.
  The new `test/inventory-schema-export.test.js` (7 tests) passed. On an LF checkout of the
  same commit (`core.autocrlf=false`), the suite had 458 passed, 12 skipped, and 0 failed. The extra
  skips are the deployment shell tests, which need bash and were skipped because that run used
  PowerShell.
- `npm run test:e2e` with `APP_VERSION=0.77.0` — 356 passed (29.5 min, one worker). The new
  `test/e2e/inventory-schema-export.spec.js` (7 tests), the demo schema test in
  `test/e2e/demo.spec.js`, and the unchanged `batch-items.spec.js` and `batch-item-photos.spec.js`
  passed on their own.
- After the review fixes, `test/e2e/inventory-schema-export.spec.js` had 13 passed, including six
  new regression tests:
  - a failed read with a refusing or a missing clipboard;
  - Copy schema and Download JSON after a failed count;
  - a held count read finishing after each export.

  All six fail against the previous component. `npm run lint` and `npm run build` passed again.
