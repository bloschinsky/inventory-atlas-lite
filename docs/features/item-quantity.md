# Item quantity

One item record can stand for several identical physical units kept together: 12 USB-C cables, 4 chairs,
5 film rolls. The **Quantity** is a whole number from 1 to 1,000,000 and is 1 unless it is changed.

## The rule: one record, one homogeneous group

- All units of a record share its name, category, place, condition, holder, and lifecycle. Units that
  differ in any of these, or that have their own serial number, need separate records. The form says so.
- Every action works on the whole record: move, bulk move, loan, Transferred To, retire, restore, and
  the QR code. Retire and the loan dialog say so when the quantity is above 1. There is no partial action.
- A record with a quantity above 1 cannot contain other items, because it would be unknown which unit
  holds them. An item with contents, active or retired, therefore keeps quantity 1 until they are moved out.
- The purchase price is the total for the record. The form and Item details say so when the quantity
  is above 1, and no quantity change recalculates it.

## Behavior

- **Form** (add, edit, template, Batch Add): a number input between **−** and **+** buttons
  (`QuantityInput.vue`). The arrow keys and the numeric phone keyboard work; the buttons stop at the
  bounds. An empty, fractional, or out-of-range value is not saved.
- **Item details** always show **Quantity**.
- **Items list**: `×N` follows the name when the quantity is above 1. **Quantity** is an optional core
  column, hidden by default, sorted on the server as a number; while it is shown the table drops the
  mark. Phone cards always use the mark.
- **History**: every saved change is one *Quantity changed* event with the old value, the new value,
  and the signed difference, under its own filter; see [Item activity history](item-activity-history.md).
  Creating an item, saving the same value, and the migration record nothing.
- **Dashboard**: **Physical units** is the sum of the quantities of the active items in scope, 0 when
  there are none. Every other figure on the page, and every other count in the application, counts records.
- **Checklists** stay record-based. An entry shows the current ×N; a run keeps the quantity it started
  with. Runs from before this feature show none, because it was never recorded.
- **Templates** may set a quantity; without one, new items start at 1. **Duplicate** copies it with a hint.
- **Batch Add from JSON** and the inventory schema export have an optional `quantity`; **Edit as JSON**
  has `quantity`, which is never selected by default and cannot be cleared.
- **AI Add Item** never fills it. When the model reads a count above 1 from the written description, the
  form shows a suggestion with the quoted words and **Set quantity to N** or **Ignore**; the quantity
  stays 1 until the user accepts. The server drops a suggestion whose quote is not in the description, so
  a photo alone never causes one. Whether a number counts owned units or the contents of a pack is not
  guessed in code: that is the user's decision. **Smart URL import** never touches it.
- **Reports** offer Quantity as an optional field; the built-in presets are unchanged.
- The **MCP adapter** returns `quantity`, sorts by it, filters history by it, and adds
  `active_physical_units` to the summary.

## Implementation

- **Storage (schema version 16):** `items.quantity INTEGER NOT NULL DEFAULT 1` and the nullable
  `item_templates.quantity`, both limited by a `CHECK` to stored integers in range, and the nullable
  `checklist_run_items.quantity_snapshot`. `item_events.event_type` gains `quantity_changed` through the
  usual table rebuild. The migration is additive and repeatable, and also runs on the staged copy of an
  older backup.
- **Validation:** `shared/itemQuantity.js` holds the bounds, `validateQuantity()` in
  `shared/itemValidation.js` the rule. An omitted value means 1 on create and the saved value on update,
  so an older client never resets it. An explicit `null`, a string, or a fraction is refused, never coerced.
- **Containment:** `ItemService.assertSingleUnit()` checks every destination (create, edit, bulk move,
  restore) and `assertQuantityFits()` every new quantity, inside the write transaction.
  Parent candidates list only items with quantity 1.
- **Error codes:** `INVALID_QUANTITY`, `ITEM_GROUP_CANNOT_CONTAIN`, `ITEM_CONTAINER_QUANTITY`,
  `IMPORT_ITEM_NUMBER_EXPECTED`, `ITEM_EDIT_NUMBER_EXPECTED`.

## Limitations

- No stock ledger, unit price, minimum stock, partial moves or loans, and no split or merge of records.
- Bulk Replace Value, the Hierarchy, and printed labels do not show or change the quantity.

## Verification

- `test/item-quantity.test.js`: the migration and the restore of a version 15 backup, validation,
  containment on every path, sorting across pages, history with its rollback, the Dashboard, templates,
  the JSON documents, checklist snapshots, reports, the demo, and the HTTP contract with a viewer.
- `test/ai-providers.test.js` covers the AI draft; `mcp/test/` the adapter.
- `test/e2e/item-quantity.spec.js`: the form, history, containment, list, Dashboard, drafts, and a
  Ukrainian phone layout.
