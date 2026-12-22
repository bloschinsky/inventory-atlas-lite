# Item quantity (#134)

- **Completed:** 2026-12-22
- **Version:** 0.87.0
- **Branch:** `feature/134-item-quantity`

## Summary

- **One record, several identical units.** Items have a `quantity` (1 to 1,000,000, default 1). Every
  existing item and every item of a restored older backup is one unit; no history is made up for them.
- **Whole-record rules.** Move, loan, retire, restore, QR, and checklists act on the record as a whole.
  A record with more than one unit cannot contain items, and an item with contents keeps quantity 1:
  create, edit, bulk move, and restore all refuse it atomically. The purchase price is the record's total.
- **Interface.** A −/number/+ control in the item form, templates, and Batch Add; Quantity in Item
  details; ×N in the list, cards, contents, and checklists; an optional, numerically sorted Quantity
  column; *Quantity changed* history events with a filter; **Physical units** on the Dashboard.
- **Integrations.** REST, templates, Duplicate, Batch Add JSON, the schema export, Edit as JSON, AI Add
  Item, reports, checklist runs, the MCP adapter, the demo (five film rolls), and both languages.
- **Schema version 16:** `items.quantity`, `item_templates.quantity`,
  `checklist_run_items.quantity_snapshot`, and the `quantity_changed` event type.

See [Item quantity](../features/item-quantity.md).

## Decisions

- An explicit `null`, a numeric string, or a fraction is refused; only an omitted value is filled in.
- AI Add Item never fills the quantity; it shows a suggestion with the user's quoted words that has to be
  accepted (changed in review: any description used to be enough for a number from the model). Smart URL import never
  proposes one, because a pack size is not how many units the user owns.
- Checklist runs from before this version show no quantity: it was not recorded.
- The built-in report presets are unchanged; Quantity is an optional report field.
- The configurable Dashboard of #124 does not exist yet, so Physical units is a plain figure in the
  Total items card.
- The version of the MCP adapter moves to 0.87.0 because its results changed.

## Verification

- New: `test/item-quantity.test.js` (12 tests), `test/e2e/item-quantity.spec.js` (8 tests), one AI draft test, and
  one MCP mapping test. Tests that name the schema version expect 16; tests that list every item
  property, the parent of a bulk move, or the first rows of the Details card include the quantity.
- `npm run lint` and `npm run build`: clean. `npm run mcp:test`: 86 passed.
- `npm test`: 610 passed, 2 failed. The two are the guide tests of `test/landing.test.js`, which fail on
  this Windows working copy because the guides are checked out with CRLF; in a copy with LF the file passes.
- Playwright (`APP_VERSION=0.87.0`), run in parts with their own server and database: `app` 444 passed and 2
  failed (a trailing space after the purchase price and the position of the Quantity row in the Details
  card). Both were fixed in `ItemDetails.vue`; the 298 tests of every spec that opens Item details then
  passed, those two included. `tour`: 16 passed.
- The landing screenshots were captured again from the demo and checked visually.

After the review fixes (the AI quantity suggestion and the migration fixture with a real event), everything
ran again on commit `c2678c8` in a clean clone with LF line endings, on Windows:

- `npm test`: 611 passed, 0 failed. `npm run mcp:test`: 86 passed. Lint and build: clean.
- Playwright `app`, in two parts running side by side: 443 passed, 4 failed (one test each in
  `bulk-replace`, `photos`, `settings-navigation`, and `translate-field`). Run without the parallel load,
  each of the four passed three times in a row, and their four files passed completely (34 tests).
  `tour`: 16 passed.
