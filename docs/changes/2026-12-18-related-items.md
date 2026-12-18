# Related Items — bidirectional item relationships (#135)

- **Completed:** 2026-12-18
- **Version:** 0.82.0
- **Branch:** `feature/135-related-items`

## Summary

Items can now be related to each other with explicit, symmetric, many-to-many associations that are
independent of containment, category, location, lifecycle, and loans: a flash and the cameras it
fits, a lens and every body it suits. See [Related Items](../features/related-items.md).

- **Storage.** Schema version 15 adds `item_relations`: one canonical row per unordered pair (smaller
  item id first), `CHECK (item_a_id < item_b_id)` against self-relations and reversed pairs,
  `UNIQUE (item_a_id, item_b_id)`, an index for the second endpoint, and `ON DELETE CASCADE` on both
  item references. The table is created idempotently in existing databases, staged restores of older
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
  thumbnails, links, Retired badges, category and effective placement, Load more, empty, loading, and
  error states, and per-row **Remove** for writers. **Add relation** opens a picker with a debounced
  server search, bounded pages, a multi-selection, same-name disambiguation by category, location,
  serial number, and UUID, and a review step before one atomic add; full-screen on phones, keyboard
  operable, English and Ukrainian.
- **MCP.** `get_item` returns `related_count`; the new seventh read-only tool `list_related_items`
  reads one page of direct relations.
- **Demo.** The demo builds the same service and routes over sql.js and seeds five relations from the
  fixture's new `relations` list.
- **JSON.** Edit as JSON and Batch Add from JSON do not represent relations: a document naming them is
  refused as an unsupported property, saving an item never removes relations, and Duplicate and
  templates never copy them. This is documented as an unsupported import path; a reviewed UUID-based
  round trip would need a new document version.
- **Unchanged.** The Hierarchy, its Tree and Graph, the browsing API, the Items list, and nesting rules.
  There is no report system yet (#129–#131) to integrate with.
- **Documentation.** New feature document, the features index, the access matrix, the MCP adapter,
  client integration, remote OAuth, and operator playbook documents (EN/UK), the public demo document,
  README, AGENTS.md, the user guide in English and Ukrainian (new section *Relate items that belong
  together*, with its demo link in `landing/guidePresentation.js`), and the 0.82.0 release-history
  entry. Tests that assert the current schema version now expect 15, and the reset test seeds a
  relation.

## Verification

- `npm run lint` — passed.
- `npm test` — 565 tests: 564 passed, 1 failed: the known guide test of `test/landing.test.js`
  (*the guide renders Markdown safely…*) that fails only on a Windows checkout with CRLF line endings
  and passes with LF, as in CI. `test/item-relations.test.js` (13 tests) and the new demo test passed.
- `npm run build` — passed.
- `npm run test:e2e` (with `APP_VERSION=0.82.0`, run as its two projects because a single run was stopped for low
  memory) — 407 passed: `app` 391, `tour` 16, including
  `test/e2e/related-items.spec.js` (4 tests).
- `npm run mcp:test` — 86 passed.
