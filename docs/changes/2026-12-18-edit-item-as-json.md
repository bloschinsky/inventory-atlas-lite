# Edit as JSON — single item JSON editing with selective review (#116)

- **Completed:** 2026-12-18
- **Version:** 0.81.0
- **Branch:** `feature/116-edit-as-json`

## Summary

One existing item can now be exported as a strict, versioned JSON document, revised by hand or with
any outside AI tool, and read back as a reviewed change set that is applied to the ordinary Edit item
form. Save item stays the only write. See [Edit as JSON](../features/item-edit-json.md).

- **Format.** `shared/itemEdit.js` defines the `inventory-atlas-item-edit` version 1 document:
  `itemUuid`, `revision`, `schema`, and `category` as verification metadata, and every allowed base
  attribute and custom field of the item's category, unset values included, with their types kept
  (`false`, `0`, `null`, dates, colors, currency, Unicode). Photos, ids, the container, loans, the
  lifecycle, timestamps, and history are never exported or writable.
- **Revision.** `revision` and `schema` are SHA-256 fingerprints of the stored item (values, custom
  values, container link, lifecycle, identity) and of its category's field definitions, computed on
  the server and returned by `GET /api/items/:id` as `edit_revision` and `edit_schema`. No schema
  migration: they are derived from the stored data.
- **Reader.** Strict structural checks with stable error codes (format, version, metadata, wrong item,
  category change, schema change, stale revision, unknown or protected properties, wrong types,
  unknown, ambiguous, or repeated custom field names, size limit, prototype keys). Omitted values,
  custom fields, and price members are kept; explicit `""`/`null` clears where permitted. Custom
  values reuse the batch import reader (`draftFieldValue()` is now exported; batch-create semantics are
  unchanged).
- **Review.** Normalized comparison groups real changes into Added, Modified, and Cleared, folds
  unchanged values, and offers editable proposals with the form's own controls. Clearing, invalid
  values, and sensitive attributes (location, Specific location, New, Condition, purchase date and
  price, serial number, Transferred To) start unselected. Apply writes only the chosen values into the
  form and refuses if the form changed since the preview.
- **Conditional save.** After JSON changes are applied, Save item sends `expected_revision`;
  `ItemService.update()` compares it inside its transaction and answers `409 ITEM_EDIT_CONFLICT`
  without writing or recording history. Requests without it are unchanged ordinary edits.
- **Interface.** Item details → More → **Edit as JSON** (`/items/:id/edit?edit=json`) and an
  **Edit as JSON** button in the Edit item form open `ItemEditJsonDialog.vue`: Copy JSON, Copy for AI
  (instructions and this category's field types only), Download JSON, Load JSON file, Format JSON,
  Reset to current item, a manual-copy fallback without a clipboard, confirmations before discarding
  edited text, full-screen on phones, English and Ukrainian, both themes, and the public demo.
- **Documentation.** New feature document, the features index, Application UI, the user guide in
  English and Ukrainian (new section *Edit an item as JSON* and the More menu list), AGENTS.md, and the
  0.81.0 release-history entry.

## Verification

- `npm run lint` — passed.
- `npm test` — 535 tests: 532 passed, 1 skipped or todo, 2 failed: the two known guide tests of
  `test/landing.test.js` that fail only on a Windows checkout with CRLF line endings (they pass with
  LF, as in CI). The new `test/item-edit.test.js` (9 tests) passed.
- `npm run build` — passed.
- `npm run test:e2e` (with `APP_VERSION=0.81.0` and the local port overrides) — 395 passed, including
  the new `test/e2e/edit-json.spec.js` (8 tests) and the updated `test/e2e/item-actions.spec.js`.
- `npm run mcp:test` — 85 passed (the item details response gained two fields).
