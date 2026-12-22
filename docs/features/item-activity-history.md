# Item activity history

## Summary

Every item tells its chronological story: where it moved, which containers held it, to whom it was
lent and when it came back, every change of its Transferred To note, when it was retired from
the inventory or restored to it ([Item lifecycle](item-lifecycle.md)), and every change of its
[New/Used status](item-new-flag.md) and [Condition grade](condition-grading.md). The current state stays in
the existing `items` columns; history is a compact, append-only log of meaningful confirmed changes,
written by the server in the same SQLite transaction as the change itself. It is not event
sourcing: nothing is ever rebuilt from the log.

## User-visible behaviour

- **Item details** has a **History** card with the five newest entries and **View full history**,
  which opens `/items/:id/history` as an **Item History** dialog over the same Item details page
  (see *Full history dialog* below): a Tabler timeline, newest first, with **All | Locations |
  Transfers | Lifecycle | Condition & Usage | Quantity** filters (separate buttons that wrap on narrow screens),
  **Load more** (20 per page), loading, empty, and error states, and a closing note that changes from
  before they were tracked are not shown. Both work on phones (no horizontal scrolling) and in
  English and Ukrainian.
- **Full history dialog** (`ItemHistoryDialog.vue`): `/items/:id/history` is a child route of
  `/items/:id`, so Item details stays mounted underneath with its data, dialogs' state, and scroll
  position, and renders the dialog through its own `RouterView` with the item it already loaded (no
  second item request; the timeline is the same `ItemHistoryTimeline.vue`). The link and the return
  address keep the item's address as it was opened, by id or by the UUID a QR scan and the demo use,
  so opening and closing never changes the page's `:id` or reloads it. A directly loaded or
  reloaded address therefore shows the item page behind the dialog. The dialog is Tabler modal markup
  without Bootstrap JavaScript, teleported to `body`: about 54rem wide on desktops,
  `modal-fullscreen-md-down` on phones, with the **Item History** title, the item name, **Close
  history**, and a body that scrolls on its own. While it is open the shell's page is `inert` and
  `aria-hidden`, the body scroll is locked, Tab wraps inside the dialog, and the focus starts on Close.
  Close, Escape, and a backdrop click go Back when the previous history entry is the item (so Forward
  reopens the dialog) and otherwise replace the address with `/items/:id`, so Back never reopens a
  directly loaded dialog; the focus returns to **View full history** without scrolling. A link to
  another item in the timeline opens that item without the dialog. The shell's own dialogs (About,
  What's New, the password confirmation) open above it, and a Settings address over it hides it until
  Settings closes. The public demo uses the same routes in its hash history.
- **Usage status changed** and **Condition changed** show the transition with the same badges as the
  item itself (*New → Used*, *Excellent → Good*, *Not set → Fair*); the badge text carries the
  meaning on its own, in both color modes.
- Events of one action share an operation and appear as one entry (for example a new container and
  the location it brings). An entry shows the time, a type icon, the label, from → to values, and
  for inherited moves *Moved together with …* linking to the container that moved. Bulk actions are
  marked **Bulk move** or **Bulk replace**. Container names link to the item while it exists and are
  marked *(deleted)* afterwards.
- **Transfer** (next to **Edit**) starts a temporary loan: recipient (required, Transferred To
  suggestions), Transferred on (default now, not in the future), optional Expected return and Note.
  While it is open, a **Loan** card shows *On loan to …*, since when, the expected return with an
  **Overdue** badge after that day, the note, and **Mark as returned** (Returned on, default now, and
  a note). The timeline shows *Lent to …* (with *Still on loan* while open) and *Returned from …* with
  the actual duration measured from the stored start and end.
- Taking an item out of its container in the item form requires an explicit choice of where it is now
  (see [Nested items](nested-items.md)).
- The public demo seeds a small curated history through the same services: the Camping Box (and its
  contents) moved from Home / Storage, the Speedlight moved from the Electronics Drawer into the
  Camera Bag, and the Cordless drill was lent to Volodia and returned. Their dates are set back after
  the services recorded them, like the demo's other dates.

## What is recorded

`ItemHistoryService.track(type, ids, mutate)` snapshots the given items and everything below them
before and after `mutate()` inside one transaction and records only real differences:

| Event | When | Values |
| --- | --- | --- |
| `container_changed` | the item's own `parent_item_id` changed | `from_item_*`/`to_item_*` id and name snapshots |
| `location_changed` | the item's **effective** location or [Specific location](specific-location.md) changed, also when inherited from any ancestor | `from_value`/`to_value` exact location text and `from_detail`/`to_detail` the specific location beside it; `via_item_*` names the moved item above it |
| `recipient_changed` | `transferred_to` changed by an edit or bulk replace | `from_value`/`to_value` |
| `transferred` / `returned` | Transfer / Mark as returned | recipient and `transfer_id` |
| `retired` | Retire item, for the item and everything retired with it | `to_value` the reason key, `from_value`/`from_detail` the last effective location and specific location, `from_item_*` the container the item itself left; contents get `via_item_*` |
| `restored` | Restore to inventory, for the item and its contents | `to_value`/`to_detail` the effective location and specific location it came back to, `to_item_*` its new container; contents get `via_item_*` |
| `new_status_changed` | the item's own `is_new` changed (schema version 14) | `from_value`/`to_value` the stable keys `new` or `used` |
| `condition_changed` | the item's own `condition_grade` changed, in either direction (schema version 14) | `from_value`/`to_value` a grade key (`excellent`, `good`, `fair`, `poor`, `broken`) or `NULL` for Not set |
| `quantity_changed` | the item's own [Quantity](item-quantity.md) changed (schema version 16) | `from_value`/`to_value` the old and new number as text |

- Free-text locations and recipients are compared trimmed and case-insensitively (the same rule the
  Hierarchy groups by); blank is no value. Snapshots keep the exact text.
- A location-only move of a container never rewrites descendants' own `location` or
  `parent_item_id`; each descendant whose effective location changed gets exactly one
  `location_changed`, and none gets a false `container_changed`. Reparenting within the same
  effective location records only the moved item's container change.
- Editing the own saved location of an item that shows an inherited one is not recorded; it is
  recorded when it becomes effective, for example when the item is taken out.
- Saving unchanged values, unrelated edits (name, Condition Notes, photos, fields), repeated requests,
  and bulk-move roots already in the destination record nothing; an operation without events is
  never written.
- New/Used and the Condition grade are independent and belong to the item alone: each is compared
  only with the item's own previous value, never inferred from the other (Used + Excellent is
  valid), and a container's change records nothing for its contents. Grade changes are recorded up,
  down, and to or from Not set; they are edits, not a claim that the item wore out. Condition Notes
  edits are not recorded. Whatever produced the draft (manual edit, AI Add Item, Smart URL import,
  Refresh from Source), the change is recorded when `PUT /api/items/:id` saves it, dated by the
  server's clock. One save that also moves the item or changes Transferred To records every event
  in the same `item_update` operation.
- Write paths: `ItemService.update()` (`item_update`), `ItemService.bulkMove()` (`bulk_move`,
  after `selectionRoots()`), `BulkReplaceService.apply()` for Location and Transferred To
  (`bulk_replace`), `ItemTransferService` (`transfer`, `return`), and `ItemLifecycleService`
  (`retire`, `restore`, through `trackLifecycle()`).
- A retirement or restoration is one lifecycle event per item of the subtree, never extra location or
  container events for the detachment it implies; the event carries that context. A retirement is
  dated with its Retired on moment, like a loan with its start; a restoration when it happens. The
  reason is stored as its stable key and translated when shown. Creating an item (also from a
  template, a duplicate, or a batch import) records nothing, and nothing is fabricated for existing
  items on migration: New/Used and Condition changes are logged only from the release with schema
  version 14 on.
- An item reached from several changed items (a bulk replacement matching a box and its contents)
  names the highest one above it as the item it moved with.

## Loans

`item_transfers` holds one row per temporary loan; `returned_at` is `NULL` while it is open, and a
partial unique index allows only one open loan per item. A table was chosen over pairing events
because it answers "the open loan" and "overdue" with one indexed lookup and keeps each period's
start, due date, end, and notes in one row; the `transferred`/`returned` events reference it.

- A transfer sets `items.transferred_to` to the recipient; a return clears it unless it was changed by
  hand to another recipient meanwhile. Loans never change location or container.
- Moments are ISO strings with a time zone (`Z` or an offset), so a browser's local time is never read
  as the server's; up to five minutes of clock skew is tolerated, later is refused. The expected
  return is a calendar date that may not be before the transfer day (one day of time-zone tolerance).
  A return may not be before its transfer, and a new loan may not start before the previous return.
- **Lifecycle:** an item is not retired while it, or anything retired with it, is on loan
  (`ITEM_RETIRE_HAS_OPEN_LOAN`, 409, with the count); the Retire dialog says so and offers no
  confirmation until the loan is marked as returned. A retired item cannot be lent
  (`TRANSFER_ITEM_RETIRED`, 409) and shows no Transfer button. So a retired item never carries an
  open loan, and a permanent departure is a retirement, not a loan left open.
- History is not edited: a mistaken loan is closed with Mark as returned and a note. Editing
  Transferred To in the form records `recipient_changed` and never invents a loan or a return.
- Codes: `TRANSFER_RECIPIENT_REQUIRED`, `INVALID_TRANSFER_DATE`, `TRANSFER_DATE_IN_FUTURE`,
  `INVALID_EXPECTED_RETURN_DATE`, `EXPECTED_RETURN_BEFORE_TRANSFER`, `INVALID_TRANSFER_NOTE`,
  `TRANSFER_NOTE_TOO_LONG` (1000), `TRANSFER_ALREADY_OPEN` (409), `TRANSFER_OVERLAPS_PREVIOUS`,
  `TRANSFER_NOT_FOUND` (404), `TRANSFER_ALREADY_RETURNED` (409), `RETURN_BEFORE_TRANSFER`,
  `TRANSFER_ITEM_RETIRED` (409), and `ITEM_RETIRE_HAS_OPEN_LOAN` (409).

## Schema (version 9)

- `item_operations(id, type, created_at)` — one row per user action that changed something.
- `item_events(id, operation_id → item_operations ON DELETE CASCADE, item_id → items ON DELETE
  CASCADE, event_type, occurred_at, from_value, to_value, from_item_id, from_item_name, to_item_id,
  to_item_name, via_item_id, via_item_name, transfer_id, from_detail, to_detail)`; the two detail columns
  were added in schema version 12 and are `NULL` on older events. Referenced items are plain ids with name
  snapshots, not foreign keys, so deleting a container never touches or blocks other items' history.
  `event_type` has a `CHECK` built from `ITEM_EVENT_TYPES` in `server/src/schema.js`. SQLite cannot
  change a `CHECK` in place, so version 14 rebuilds an older `item_events` from its own definition with
  only that `CHECK` replaced (the same rebuild version 10 uses for `custom_fields`): every row keeps its
  id, operation, item, values, and timestamps, the `AUTOINCREMENT` counter is carried over, and the
  indexes and `last_updated_at` triggers are created again; the rebuild runs with foreign keys off, in
  the migration's transaction, and does not advance `last_updated_at`. A table that already has the
  current `CHECK` is left alone, so the migration is repeat-safe.
- `item_transfers(id, item_id → items ON DELETE CASCADE, recipient, transferred_at,
  expected_return_on, returned_at, note, return_note, created_at)`.
- Indexes: `idx_item_events_item(item_id, occurred_at DESC, id DESC)`,
  `idx_item_events_operation(operation_id)`, `idx_item_transfers_item(item_id, transferred_at)`, and
  the unique partial `idx_item_transfers_open(item_id) WHERE returned_at IS NULL`.
- The tables are created by the additive, idempotent `applySchema()`, listed in `CURRENT_SCHEMA` (so
  restore validation requires them after migrating an older backup) and in `TRACKED_TABLES` (so writes
  advance `last_updated_at`). Backups, cloud backups, restore, and reset carry them like every other
  table. The public demo applies the same schema over sql.js.
- **Permanent delete** removes the item's own events and loans (foreign-key cascade) and the
  operations that grouped only its events, in the delete's transaction. Other items' events that
  name it keep their snapshots. History is kept indefinitely; there is no TTL, cap, or archive.

## API

- `GET /api/items/:id/history?type=all|location|transfer|lifecycle|condition_usage|quantity&limit=1..50&cursor=<event id>` →
  `{ events, next_cursor }`, ordered by `occurred_at DESC, id DESC` with keyset pagination (default
  20). The cursor is the last event id of the previous page and must belong to the item. Codes:
  `INVALID_HISTORY_FILTER`, `INVALID_HISTORY_CURSOR`, `ITEM_NOT_FOUND`.
- An event: `id`, `operation_id`, `operation_type`, `type`, `occurred_at`, `from`, `to`, `from_item`,
  `to_item`, `via_item` (`{ id, name, exists }` or `null`), and `transfer` (the loan row or `null`).
  Types are stable keys; the browser translates them, so events read the same in every language.
  A `quantity_changed` event also has `delta`, the signed difference as a number.
  `condition_usage` shows `new_status_changed` and `condition_changed`, `quantity` shows `quantity_changed`; `all` shows every type, and the
  other filters are unchanged. An unset grade travels as JSON `null`, never the string `"null"`. The
  read-only MCP adapter's `get_item_history` accepts the same filter.
- `POST /api/items/:id/transfers` `{ recipient, transferred_at?, expected_return_on?, note? }` → 201
  and the loan; `POST /api/items/:id/transfers/:transferId/return` `{ returned_at?, note? }` → the
  closed loan.
- `GET /api/items/:id` additionally returns `open_transfer`. The responses of `PUT /api/items/:id`,
  `PATCH /api/items/bulk-parent`, `PATCH /api/items/:id/lifecycle`, and the bulk replace endpoints
  are unchanged.

## Capacity

Measured with `scripts/history-benchmark.mjs` (10,000 items, two events per operation, the busiest
item holding 2% of all events, then a box with 200 contents moved; Windows 10, Node 24):

| Events | History tables + indexes | Bytes/event | First page | Page 2,000+ deep | Box move (202 events) |
| --- | --- | --- | --- | --- | --- |
| 100,000 | 15.6 MiB | 164 | 1.2 ms | 1.3 ms | 17 ms |
| 1,000,000 | 158 MiB | 166 | 1.5 ms | 1.8 ms | 21 ms |

At 1,000,000 events `item_events` takes 80.5 MiB, `idx_item_events_item` 43.2 MiB,
`idx_item_events_operation` 13.0 MiB, and `item_operations` 21.7 MiB. Timeline pages are answered from
`idx_item_events_item` (`SEARCH e USING INDEX idx_item_events_item (item_id=?)`), so their time does
not grow with the total. Inserting history is dominated by the per-row `last_updated_at` triggers
(about 0.13 ms per event in the synthetic fill), which is negligible for real actions. The expected
workload — 1,000–10,000 items with 10–15% moving — produces far fewer events; backup size grows by
about 165 bytes per event, small next to the photos a backup already carries. WAL mode and the
checkpoint on close are unchanged.

`npm test` runs the 100,000-event measurement (`test/item-history.test.js`) with functional limits;
the 1,000,000-event run is opt-in: `node scripts/history-benchmark.mjs` (or `--events N --items N`).

## Verification

- `test/item-history.test.js` — no-ops and formatting-only edits, inherited moves at depth, descendants'
  untouched rows, same-location reparenting, container + location in one operation, inherited own
  location edits and detaching, bulk move with overlapping selections and unchanged roots, 341 items
  in a 40-level tree, rollback on a failing insert or mutation, bulk replace, recipient changes,
  loan lifecycle and validation, pagination with timestamp ties and filters, renames and deletions,
  retire and restore of a subtree with their context, the open-loan rule in both directions, the
  v8 → v9 migration without fabricated events, New → Used and back, every grade up, down, from and
  to Not set, notes-only edits, both values and a move in one operation, a container's change that
  leaves its contents alone, rollback of the item edit with its events, the v13 → v14 rebuild of
  `item_events` (every row, the id counter, indexes, triggers, foreign keys, old filters and pages,
  repeat-safe) and a v13 backup through restore validation, the 100,000-event capacity test, and the
  HTTP contract including `type=condition_usage` and the backup.
- `test/demo.test.js` — the curated demo history in every language. `test/reset.test.js`,
  `test/restore.test.js` — the new tables in resets, safety backups, and migrated restores.
- `test/e2e/item-history.spec.js` — a box move seen in the history of the camera inside it, taking
  the camera out with the required location choice, lending to Volodia → return → lending to Olena
  with the full-history filters, retiring and restoring an item with its History and the loan rule,
  the timeline on a phone in Ukrainian, a New → Used and Excellent → Good save shown as one entry
  with its badges and the **Condition & Usage** filter, Load more joining one save across the page
  boundary, the transitions in Ukrainian in dark mode on a 360 px phone with wrapping filters, and the
  full history dialog: in-app open with the preserved page scroll and locked background, inert page,
  focus on Close and the Tab trap, Escape, Forward and Back, Close and the backdrop, a direct load and
  reload replaced by the item on Close, a link to another item, an item opened by its UUID (no item
  request when the dialog opens, the UUID address kept by Escape, Forward, Close, and a direct load),
  and the full-screen phone dialog with its own scroll. `test/e2e/demo.spec.js` opens the dialog in
  the demo's hash routes and a Settings address over it, which hides the dialog until Settings closes.
  `mcp/test/` checks the `condition_usage` filter and the mapped events. `test/e2e/nesting.spec.js`
  makes the explicit choice when it takes an item out.
