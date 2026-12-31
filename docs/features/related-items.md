# Related Items

Related Items are explicit, user-made, many-to-many associations between existing items: a flash and
the cameras it fits, a microphone and the cameras it works with, a lens and every body it suits while
it is mounted on only one. They are independent of physical containment, category, location,
lifecycle, and loans, and generic: nothing is category-specific, inferred, or transitive. Introduced
in version 0.82.0 for [#135](https://github.com/bloschinsky/inventory-atlas-lite/issues/135).

## Storage

Schema version 17 adds the `item_relations` table (`server/src/schema.js`):

| Column | Meaning |
| --- | --- |
| `id` | Row id. |
| `item_a_id` | The smaller item id of the pair, `REFERENCES items(id) ON DELETE CASCADE`. |
| `item_b_id` | The larger item id of the pair, `REFERENCES items(id) ON DELETE CASCADE`. |
| `created_at` | When the relation was added. |

- One row is one unordered pair, stored canonically with the smaller id first: `CHECK (item_a_id <
  item_b_id)` refuses a self-relation and a reversed pair whatever writes the row, and `UNIQUE
  (item_a_id, item_b_id)` keeps one row per pair. The unique index serves lookups by the first
  endpoint and `idx_item_relations_b (item_b_id, item_a_id)` by the second. There are no directional
  duplicates and no JSON arrays.
- The table is created by the idempotent `CREATE TABLE IF NOT EXISTS` of `applySchema()`, so an
  existing database, a staged restore of any older backup, and a reset all gain it empty without any
  change to their records. It is in `TRACKED_TABLES` (a relation change advances
  `database_metadata.last_updated_at`) and in `CURRENT_SCHEMA` (restore validation).
- Permanently deleting an item deletes its incident relations through the cascade, in the delete's own
  statement; the related items are untouched. Retiring and restoring never touch relations.
- Backups, restore, and reset carry the table like every other inventory table; `auth.sqlite` is not
  involved.

## Semantics

- Relations are symmetric: A ↔ B is one row, shown on both items, and adding B ↔ A afterwards is a
  no-op. They may form cycles (A ↔ B ↔ C ↔ A) and cross every category, location, and containment
  tree. Only direct relations exist; nothing is transitive.
- A relation is not containment. Adding or removing one never changes either item's row (location,
  Specific location, container, quantity of contents, condition, lifecycle, loans, QR identity,
  `updated_at`) and records no history event or operation. The nesting rules are unchanged.
- A retired item keeps its relations and is shown with its Retired badge; relating a retired item
  never restores it, and relating an active item never retires it.
- Relations are never copied by Duplicate or templates, and never inferred from names, categories,
  AI, or URLs.

## API

Every route accepts the item by numeric id or UUID, like the other item routes. The service is
`ItemRelationService` (`server/src/services/itemRelationService.js`) over `ItemRelationRepository`
(`server/src/repositories/itemRelationRepository.js`); the route table is
`server/src/routes/itemRelationRoutes.js`.

| Method | Path | Permission | Result |
| --- | --- | --- | --- |
| GET | `/api/items/:id/relations?limit=&offset=` | `inventory:read` | `{ total, limit, offset, has_more, items }`, one page by name then id. |
| GET | `/api/items/:id/relation-candidates?search=&limit=&offset=` | `inventory:read` | `{ limit, offset, has_more, items }`: items that could be related. |
| POST | `/api/items/:id/relations` | `items:write` | Body `{ item_ids: [id or UUID, …] }`; answers `{ added_count, already_related_count, total }`. |
| DELETE | `/api/items/:id/relations/:relatedId` | `items:write` | Answers `{ removed, total }`. |
| GET | `/api/items/:id/relation-set` | `inventory:read` | `{ total, max, complete, items }`: every related item for Edit as JSON (up to 200). |
| POST | `/api/items/:id/relation-set/lookup` | `items:write` | Body `{ uuids: [UUID, …] }` (at most 400); answers `{ items, missing }` without linking anything. |

- `limit` is 1–50 (default 20) and `offset` 0 or more; out-of-range values are clamped as in the
  Items list.
- Each summary is lightweight and never recursive: `id`, `uuid`, `name`, `quantity`, `category_id`,
  `category_name`, `lifecycle_status`, `serial_number`, `effective_location`,
  `effective_location_detail`, `effective_location_source`, and `thumbnail_id`. The effective location
  is the outermost container's, as everywhere else; the container chain is walked upwards only from
  the items of the page, with the usual depth guard.
- Candidates are items of any category and lifecycle, never the item itself or one already related to
  it. `search` matches the name or serial number anywhere, or the start of the UUID (case-insensitive).
  Paging asks for one row more than the limit to report `has_more`.
- Adding is atomic and idempotent. At most 50 distinct items per request. A selection that is empty
  (`ITEM_RELATION_NO_ITEMS`), names an item other than by id or UUID (`ITEM_RELATION_INVALID_ITEMS`),
  is too large (`ITEM_RELATION_TOO_MANY` with `max` and `count`), names missing items
  (`ITEM_RELATION_ITEMS_NOT_FOUND` with `count`, 404), or names the item itself (`ITEM_RELATION_SELF`)
  is refused as a whole, and nothing is linked. A pair that already exists, in either direction, or
  is named twice counts as `already_related_count`. The insert is `ON CONFLICT DO NOTHING` on the
  unique pair, so concurrent duplicates can never create a second row.
- Removing deletes only the association and is idempotent: a pair that is not related answers
  `{ removed: false }`. A related item that no longer exists answers `RELATED_ITEM_NOT_FOUND` (404); an
  unknown item answers `ITEM_NOT_FOUND`.
- `GET /api/items/:id` carries only `related_count`; it never embeds the related items. The Items list
  is unchanged, so it makes no request per item.
- The routes are in `server/src/auth/routePolicy.js` and the matrix of
  [authentication-and-access.md](authentication-and-access.md): viewers and `inventory:read` tokens
  read, administrators and `items:write` tokens change, with the usual CSRF checks for browser
  sessions and the 1 MB JSON body limit.

## Interface

- `client/src/components/ItemRelatedItems.vue` is the **Related items** card of Item details, below
  the Storage card and separate from **Contents**: the count, then each related item's thumbnail,
  name (a link to it), the ×N of an item with several units (as in the Items list), Retired badge,
  category, and effective location and Specific location. It reads
  20 at a time, in a stable order, with **Load more** and *Showing n of total*; a loading state, an
  empty state, and an error with **Retry**. It never expands the neighbours' own relations. Every
  visit reads the relations again, so both sides agree after any write. Over the Items list (the
  contextual item dialog) a related item's link opens that item in the same dialog, Back returns to
  the previous one, and Close goes straight back to the list.
- Reads, removals, and adding on the card never overlap. **Load more** asks for the next page at the
  offset of the rows shown, which is right only while nothing is removed under it, so **Remove** is
  disabled while a page loads and **Load more** while a removal is pending. **Add relation**, whose
  success reloads the card, is disabled while either is on its way, and nothing else of the card can
  start while the picker is open; after a removal the card keeps its
  rows, takes the server's new total, and offers **Load more** only while rows are still missing.
  Every answer is tied to the item and reload it was asked for: one that arrives after the page moved
  to another item (Item details reuses its page) or reloaded is dropped and changes no row, count, or
  message.
- Writers (`items:write`) get **Add relation** and, per row, **Remove** (an unlink icon with an
  accessible name *Remove the relation to …*; the word is hidden on phones). Removing announces
  *The relation to … was removed. Both items are unchanged.* and returns the focus to the card heading.
  Viewers can follow the links but see neither action; the server refuses them anyway.
- `client/src/components/RelatedItemPickerDialog.vue` is **Add relation**: a debounced server search
  (250 ms, stale answers dropped) over bounded candidate pages with **Load more**, check boxes for a
  multi-selection that survives new searches, and the selected count. Each candidate shows its
  lifecycle badge, ×N, category, placement, serial number, and the start of its UUID, so same-name items
  stay apart. **Review** lists the chosen items (each removable, **Back** to the search), and **Add**
  sends them in one request; a refusal keeps the dialog and the selection. The dialog is full-screen
  on phones, works with the keyboard, and closes with Escape. Like the other dialogs of Item details
  it is wrapped in `ItemDialogLayer`: over the Items list it moves out of the item dialog, which
  becomes inert, keeps Tab and Shift+Tab inside, takes Escape for itself only, and gives the focus back
  to **Add relation** when it closes (also on a standalone page).
- Every text is in `relations.*` and the new error codes in both locales.

## Integrations

- **Reports**: the Report Generator, saved report presets, and `POST /api/items/report` offer the core
  field `core:relatedItems` (*Related items*), never part of Quick or Standard. Its cell lists the
  record's direct related items by name in the card's order, separated by `; `, a retired one
  followed by *(Retired)* in the report's language; a record without relations shows the missing
  dash. The names of a whole batch are read with one statement (`listNamesFor()`), never one per
  record, and the report measures them in UTF-8 bytes before it reads a row
  (`relatedNamesLengthSql()`, with an allowance for each separator and retired label), so the usual
  size limit refuses an oversized report instead of cutting it. Like Name, the field is not
  sensitive.
- **MCP**: `get_item` returns `related_count`, and the new read-only tool `list_related_items` (item,
  `page`, `page_size` ≤ 25) reads one page of direct relations, with each item's `quantity`, through
  `GET /api/items/:id/relations` and maps it to compact, sanitized rows within the result budget
  (`mcp/src/tools.js`, `relatedItemsResult()` in `mcp/src/mapping.js`).
- **Public demo**: the demo builds the same repository and service over sql.js, registers the route
  table, and seeds the fixture's `relations` (pairs of item keys in `client/src/demo/fixture.js`) through
  the service, so the demo's items show and edit relations like the application.
- **Edit as JSON** (version 1) carries the item's complete set of direct relations as
  `item.relatedItems`, a list of UUIDs, and round-trips it with a review; see
  [Edit as JSON](item-edit-json.md#related-items). An omitted `relatedItems` keeps every relation, a
  name is never a reference, an unknown UUID refuses the document, and reviewed changes are saved
  with the item under its expected revision, which covers the relation set. `GET
  /api/items/:id/relation-set` is the set it exports (up to 200, `complete: false` above that) and
  `POST /api/items/:id/relation-set/lookup` (`{ uuids }`, at most 400) the summaries its review shows.
- **Batch Add from JSON** does not represent relations: a document that names them is refused as an
  unsupported property (`IMPORT_ITEM_UNSUPPORTED_PROPERTY`). It creates items, so it has no existing
  relation to keep, and it has no reviewed way to name other items; this import path is not supported
  yet. Relating new batch items to existing items by UUID, with a review, is planned in
  [#166](https://github.com/bloschinsky/inventory-atlas-lite/issues/166). Duplicate and templates
  never copy relations.
- The Hierarchy, its Tree and Graph, and the browsing API stay grouped by physical location and
  category only. The paged relations endpoint is the bounded read contract for a future relationship
  graph.

## Verification

- `test/item-relations.test.js`: the schema constraints, the migration of an older database, a version
  16 database, and a staged legacy backup; symmetry, idempotence in both directions, cycles, and
  cross-category relations; summaries and effective locations; refused selections and an atomic
  rollback after a late failure; bounded, complete paging and candidate exclusion and search;
  same-name candidates; unchanged items, history, and loans; idempotent unlinking and cascading
  deletion; retire and restore; Batch Add documents that never link and duplicates without relations; the HTTP
  contract with a viewer who can only read; the Edit as JSON relation set, its refusals, lookup, and
  the revision that covers it; reviewed relation changes saved atomically and conditionally with the
  item; and the report field: values from both sides, the retired
  label in English and Ukrainian, its byte measurement, and one statement per batch of 500 records.
- `test/demo.test.js` checks the seeded demo relations on both sides; `test/reset.test.js` seeds one
  and sees it in the pre-reset backup and gone after the reset.
- `mcp/test/tools.test.js`, `integration.test.js`, `acceptance.test.js`, `oauth.test.js`, and
  `remote.test.js` cover the seventh tool and `related_count` against a fake and a real Atlas.
- `test/e2e/related-items.spec.js`: the desktop picker workflow across categories with same-name
  candidates, the review, both sides, exclusion of linked items, and unlinking without changing the
  item; retired related items and Load more; the full-screen phone picker by keyboard; a viewer; the
  item dialog over the Items list with the quantity mark; the picker over the Items list (Tab and
  Shift+Tab kept inside, Escape closing only the picker, the focus back on Add relation); held answers
  that show Load more, Remove, and Add relation never overlap, that adding after a removal leaves the
  card consistent and usable, and that a late removal leaves the next item's card alone; the Related items report field; and Edit as JSON with relation changes reviewed, saved with
  the item, an unknown UUID, and a changed set.
