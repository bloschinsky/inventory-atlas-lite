# Related Items — bidirectional item relationships (#135)

- **Completed:** 2026-12-31
- **Version:** 0.88.0
- **Branch:** `feature/135-related-items`

## Summary

Items can now be related to each other with explicit, symmetric, many-to-many associations that are
independent of containment, category, location, lifecycle, and loans: a flash and the cameras it
fits, a lens and every body it suits. See [Related Items](../features/related-items.md).

- **Storage.** Schema version 17 adds `item_relations`: one canonical row per unordered pair (smaller
  item id first), `CHECK (item_a_id < item_b_id)` against self-relations and reversed pairs,
  `UNIQUE (item_a_id, item_b_id)`, an index for the second endpoint, and `ON DELETE CASCADE` on both
  item references. It follows the report preset field UUIDs (version 15) and the Quantity (version 16)
  that reached `master` first. The table is created idempotently in existing databases, staged restores of older
  backups, and resets, is tracked for `last_updated_at`, and is part of `CURRENT_SCHEMA`.
- **Service and API.** `ItemRelationRepository` and `ItemRelationService` behind
  `GET /api/items/:id/relations`, `GET /api/items/:id/relation-candidates`,
  `POST /api/items/:id/relations`, and `DELETE /api/items/:id/relations/:relatedId`, by id or UUID:
  bounded pages (1–50, default 20) of lightweight summaries with the effective location walked only
  from the page's items; candidates of any category and lifecycle without the item itself or its
  related items, searched by name, serial number, or UUID prefix; atomic adds of up to 50 items with
  `ON CONFLICT DO NOTHING` on the unique pair, so repeats in either direction and concurrent duplicates
  are counted as already related; idempotent removal. Invalid, self, unknown, and oversized selections
  are refused as a whole with new localized error codes. `GET /api/items/:id` carries only
  `related_count`. No history event, operation, or item column is ever written by a relation.
- **Access.** The four routes are in the route policy and the access matrix: reads for
  `inventory:read`, writes for `items:write`.
- **Interface.** A **Related items** card on Item details, separate from **Contents**: count,
  thumbnails, links, the ×N of an item with several units, Retired badges, category and effective placement, Load more, empty, loading, and
  error states, and per-row **Remove** for writers. **Add relation** opens a picker with a debounced
  server search, bounded pages, a multi-selection, same-name disambiguation by category, location,
  serial number, and UUID, and a review step before one atomic add; full-screen on phones, keyboard
  operable, English and Ukrainian.
- **Reports.** The report engine, the Report Generator, and saved presets (#129–#131) offer the core
  field `core:relatedItems` (*Related items*): each record's direct related items by name in the
  card's order, `; ` between them, a retired one labeled in the report's language, and the missing
  dash without relations. It is never in Quick or Standard and is not sensitive. One statement reads
  the names of a whole batch (`ItemRelationRepository.listNamesFor()`), and the size check measures
  them in UTF-8 bytes before any row is read (`relatedNamesLengthSql()` in `measureReportText()`).
- **Item dialog.** Over the Items list (#154), a related item's link opens it in the same dialog, Back
  returns to the previous item, and Close goes straight back to the list.
- **MCP.** `get_item` returns `related_count`; the new seventh read-only tool `list_related_items`
  reads one page of direct relations, each with its `quantity`.
- **Demo.** The demo builds the same service and routes over sql.js and seeds five relations from the
  fixture's new `relations` list.
- **Edit as JSON.** The version 1 document carries the item's complete relation set as
  `item.relatedItems` (UUIDs), as Quantity was added to it. Omitting it keeps every relation; a new
  UUID adds a relation and a left-out one removes it. Malformed, repeated, self, and too many entries
  are refused with new codes, and **Preview changes** looks new UUIDs up
  (`POST /api/items/:id/relation-set/lookup`) and refuses one that no item has. Each relation change
  is its own review row (added ticked, removals unticked), the form keeps applied ones as pending
  changes listed above it, and **Save item** sends them as `related_items` with `expected_revision`;
  `ItemService.update()` applies them in the same transaction or refuses the whole save. The
  revision now covers the relation set (its count and greatest relation id). The form reads the set
  with `GET /api/items/:id/relation-set`; an item with more than 200 relations is exported without
  them.
- **Batch Add from JSON** still refuses a relation property: it creates items and has no reviewed
  way to name others, so this import path is documented as unsupported. Duplicate and templates
  never copy relations.
- **Review fixes.** The picker now uses `ItemDialogLayer`, so over the Items list it owns Tab, focus,
  and Escape, the item dialog underneath is inert, and the focus returns to **Add relation**. The
  card no longer lets **Load more** and **Remove** overlap, and it drops a removal answer for an item
  or reload it no longer shows, so a slow answer cannot hide a relation, restore an old count, or
  show a message on another item. Three Playwright regressions hold the answers to reproduce each
  case; all three failed on the previous card and pass now. The re-review found that **Add relation**
  stayed open during a removal, and its reload could leave Remove and Load more disabled; Add now
  waits for pending reads and removals too, with a fourth regression that failed before the fix.
- **Unchanged.** The Hierarchy, its Tree and Graph, the browsing API, the Items list, and nesting rules.
- **Rebase.** The branch was rebased onto `master` at 0.87.0. The schema version became 17, the
  release 0.88.0, and every test that asserts the current schema version now expects 17, including the
  Quantity migration test.
- **Documentation.** New feature document, the features index, the access matrix, the MCP adapter,
  client integration, remote OAuth, and operator playbook documents (EN/UK), the public demo document,
  README, AGENTS.md, the user guide in English and Ukrainian (new section *Relate items that belong
  together*, with its demo link in `landing/guidePresentation.js`, the quantity mark, the item dialog,
  and the report field), the report document's core field list, the landing page (a point and a
  *Relating items* guide link in 01 / Organize, in both languages, with `landing/guideLinks.js` and
  the landing document), and the 0.88.0 release-history entry.
  The reset test seeds a relation.

## Verification

After the rebase onto 0.87.0 and the integrations above, on Windows:

- `npm run lint` — passed.
- `npm test` — 635 tests: 634 passed, 1 skipped, none failed. `test/item-relations.test.js` (16 tests)
  covers the report field, the Edit as JSON relation set, and its conditional save. In the first run
  one test of `test/e2e.test.js` failed with `EBUSY` while deleting its temporary database; the
  file then passed 15 of 15 on its own.
- `npm run build` — passed.
- `npm run test:e2e` with `APP_VERSION=0.88.0`, run as its two projects because a single run had
  been stopped for low memory: `app` 456 of 458 passed and `tour` 16 of 16. The two failures,
  `condition-grading.spec.js` (the folded sidebar took the click) and `location-detail.spec.js` on a
  phone (the card was looked for before the search applied), passed when run again.
- After the Edit as JSON relations were added, the build was repeated and `related-items.spec.js`,
  `edit-json.spec.js`, `landing.spec.js`, `item-overlay.spec.js`, `condition-grading.spec.js`, and
  `location-detail.spec.js` were run again: 83 passed, including the 7 Related Items workflows.
- After the review fixes, the build was repeated, `npm run lint` passed, and
  `related-items.spec.js`, `item-overlay.spec.js`, and `edit-json.spec.js` passed 48 of 48, including
  the 10 Related Items workflows; `test/item-relations.test.js`, `test/docs.test.js`, and
  `test/i18n.test.js` passed 26 of 26.
- After the re-review fix, the build was repeated, `npm run lint` passed, and the same three specs
  passed 49 of 49, including the 11 Related Items workflows.
- `npm run mcp:test` — 87 passed.
