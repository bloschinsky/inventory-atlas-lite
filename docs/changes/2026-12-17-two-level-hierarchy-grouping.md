# Two-level Hierarchy grouping: Location → Category and Category → Location (#122)

- **Completed:** 2026-12-17
- **Version:** 0.80.0
- **Branch:** `feature/122-bidirectional-hierarchy-grouping`

## Summary

The Hierarchy page gains two groupings that nest both virtual levels, in either order, on top of the
paged browsing API and client model of #121. No new route, schema, or visualization page was added,
and the flat inventory is never fetched.

```text
Location → Category: Inventory → Location → Category → category-root items → same-category nested items
Category → Location: Inventory → Category → Location → category-root items → same-category nested items
```

- **Interface.** **Group by** is now a compact, labelled, localized native dropdown: **Location**
  (default), **Category**, **Location → Category**, **Category → Location**. The **View** (Tree |
  Graph) and **Inventory** (Active | All | Retired) switches are unchanged and independent. The
  address keeps the choice: the existing `group` values are unchanged, the new ones are
  `?group=location-category` and `?group=category-location`, and an unknown value falls back to
  Location. **Back** returns to the same grouping and view. The demo tour selects Category through
  the dropdown.
- **Projection.** Every item belongs to exactly one nested group: its effective location (the
  outermost container's saved text, normalized and named as in the Location grouping; never a
  nested item's own text) and its category id. Within a nested group the Category rules apply: an
  item stays under its direct container only when both share the category (a container and its
  contents always share the effective location, so the container is always in the same group); a
  container of another category is *Stored inside* metadata, never duplicated, and no skipped
  parent is inferred. There are no Uncontained items groups and no empty groups; No location is the
  last location at either level. Counts are real items only, and an outer category or location
  counts exactly what the Category or Location grouping counts for it.
- **Keys.** Nested groups have path-scoped keys, `location:<normalized>/category:<id>` and
  `category:<id>/location:<normalized>`, so the same category under two locations (or two
  categories whose names differ only in letter case) never collide. A nested group node has the
  `type` of its level and carries `category_id`, `location_key`, `parent_key`, `item_count`,
  `child_count`, and `position`.
- **Server.** `HierarchyService` accepts the two new `group` values on `groups`, `children`,
  `branches`, and `search`. `HierarchyRepository.pairSummaries()` aggregates items and category roots
  per saved top-level location spelling and category (the whole forest for the groups and the
  search; only one location's branches, or only one category's items walked up, for one outer
  group). `pairRoots()` ranks the category roots of one or many nested groups in one statement and
  stays within the outer group: down from the location's top-level items in Location → Category, up
  from the category's roots in Category → Location. Item contents reuse the Category rules
  (`content_count`, `stored_in`). Keys of another grouping (the other order, an Uncontained items
  group, a group of the other level) are refused with `HIERARCHY_NODE_INVALID`.
- **Search** matches item, location, and category names at both levels. An item's path is the outer
  group, the nested group, and its same-category ancestors; a matching nested group's path is its
  outer group, and the page opens it one level.
- **Client.** `useHierarchyExpansion` keeps one browsing expansion set for each of the four
  groupings (plus the search set); the caches stay one per grouping and lifecycle (four kept, so one
  lifecycle view of every grouping). A nested group row carries its `outer` group: it is announced
  as *Expand Photography — Garage* (`hierarchy.groupIn`) while its row shows only its own name, and
  item lines leave out the category under a category group at either level. The blue location and
  purple category styling applies at both levels in the Tree and the Graph. The graph region is
  named *Location and category graph* or *Category and location graph*. Loading, Retry, Show more,
  the budgeted Expand all, Collapse all, the 500-node Graph limit, pan/zoom/fit, and item links work
  as in #121.
- **Unchanged.** The Location and Category groupings, their keys and answers, the legacy
  `GET /api/items/hierarchy`, route policy (no new route: Admin, Viewer, and `inventory:read`
  tokens), the demo (the same service runs in the browser), and the #118 contracts
  (`groups?group=category&empty=include` and the category item list). Drag & drop (#83) stays
  specific to the physical Location grouping; the two-level groupings are read-only.

### Review fixes

- **Status row keys.** The `loading`, `error`, and `more` rows were keyed by their branch key with a
  `#loading`, `#error`, or `#more` suffix. Location text may hold `#`, so in Category → Location (and
  in Location) a location spelled `Garage#more` had the key of the Garage branch's Show more row:
  two Tree rows and two Graph nodes shared an id. Status rows are now keyed
  `status:<type>/<branch key>` (`statusKey()` in `client/src/hierarchyTree.js`), a type no node key
  has and `parseNodeKey()` refuses.
- **Key length.** `parseNodeKey()` limited the whole key to 1,000 characters, so a location that
  opened in the Location grouping could give nested keys, one segment longer, that `children` and
  `branches` refused. The limit is now per segment: a normalized location of up to 1,000 characters
  (`MAX_LOCATION_LENGTH`), however much of it is escaped, opens in all four groupings, alone or
  nested; a longer one is refused alike in every grouping. `loadMany()` starts a new `branches`
  request before its query passes 8,000 characters (`BRANCH_QUERY_LIMIT`), so a batch of long keys
  stays within the server's 16 KB request-header limit.
- **Expand all budget.** Splitting batches by length made `loadMany()` send more requests than
  **Expand all** was charged (`pages + ceil(branches / 25)`): with 300 locations of 1,000
  percent signs under one category it sent 306 requests (the review measured 51 in flight at once) and reported the
  result complete. `planBatches()` now plans the batches for both, so a step is charged the
  requests it really sends; requests already in flight count against the four allowed at once
  (`inFlight()`, `idle()`), and branches still loading are requested in planned batches within
  both limits. The same inventory now stops at the 250-request budget with at most four requests
  in flight and says the result is partial, and opens completely when the budget allows. A single
  key longer than `BRANCH_QUERY_LIMIT` is sent alone (1,000 CJK characters take about 9,100).
- **Graph item link.** The new end-to-end test opens the item from a Graph node again: a search
  narrows the graph to the match's path and focuses it, so the click does not depend on the rest of
  the shared test database; **Back** returns to the grouping and the Graph.

## Measurements

`node scripts/hierarchy-benchmark.mjs --sizes 500,1000,10000,50000 --http --browser` (after
`npm run build`), on the same machine as the #121 baseline: Intel Core i7-6600U (4 cores), 20 GB,
Windows 10, Node.js 24.21. The benchmark now measures the two groupings as well. Service times are
medians; the #121 Location and Category numbers of the same run are the baseline.

Service reads (ms; L→C = Location → Category, C→L = Category → Location):

| Items | Location groups | L→C groups | C→L groups | L→C largest location | C→L largest category | L→C largest nested page | C→L largest nested page | Location branches ×25 | L→C branches ×25 | C→L branches ×25 | Location search "camera" | L→C search | C→L search |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 500 | 1.3 | 2.4 | 2.3 | 1.8 | 3.3 | 5.3 | 7.0 | 6.4 | 15.6 | 10.2 | 10.3 | 7.9 | 7.7 |
| 1,000 | 3.9 | 4.4 | 4.6 | 3.0 | 7.6 | 4.9 | 9.0 | 4.5 | 27.1 | 30.3 | 15.7 | 11.8 | 12.1 |
| 10,000 | 33 | 62 | 44 | 21 | 39 | 21 | 28 | 10 | 91 | 91 | 70 | 87 | 86 |
| 50,000 | 192 | 271 | 260 | 123 | 180 | 81 | 135 | 31 | 473 | 424 | 402 | 503 | 493 |

- Every two-level read is 4 to 7 statements, the same at every size; the groups are 5.5–6.4 KB, a
  nested page 19 KB, and a search page 40–44 KB at 50,000 items. A further page of the largest
  nested group (474 roots at 50,000) costs the same as its first page (79 and 137 ms).
- The groups and the search walk the whole forest once, like the #121 groups and search, so they
  cost 1.0–1.4× the Location grouping's. A batch of 25 branches that includes outer groups costs one
  such walk plus one statement for all nested groups, so it is slower than the Location batch, which
  opens item containers only (31 ms); opening a single nested group reads only its outer group.
- The first version of `pairRoots()` matched the wanted groups with `IS` and always walked up from
  the category roots: 20 nested groups took 536 ms (L→C) and 882 ms (C→L) at 50,000 items. Equality
  joins and walking within the outer group brought them to 181 and 155 ms, and the whole batch from
  850 and 1,133 ms to 473 and 424 ms.

Over HTTP at 50,000 items: L→C groups 266 ms, its largest location 118 ms, its largest nested page
82 ms, its search 505 ms; C→L groups 299 ms, its largest category 190 ms, its largest nested page
135 ms, its search 492 ms; for comparison the Location groups 184 ms, the largest location 55 ms,
the search 380 ms, and the legacy endpoint 803 ms and 13.3 MB.

In Chromium against the production build (requests and rows of the hierarchy reads; the search
includes the 250 ms debounce):

| Items | Grouping | First rows | Open largest group | Open its largest nested group | Search "camera" | Expand all |
| --- | --- | --- | --- | --- | --- | --- |
| 1,000 | Location | 393 ms, 1 request, 3.8 KB, 4.8 MB heap | 138 ms | — | 861 ms, 167 rows | 1,228 ms, 70 requests, 1,062 rows (complete), 16.2 MB heap |
| 1,000 | L→C | 393 ms, 1 request, 3.8 KB | 123 ms | 155 ms | 440 ms, 124 rows | 760 ms, 22 requests, 1,248 rows (complete), 17.1 MB heap |
| 1,000 | C→L | 344 ms, 1 request, 2.2 KB | 120 ms | 164 ms | 388 ms, 120 rows | 744 ms, 23 requests, 1,230 rows (complete), 16.9 MB heap |
| 10,000 | Location | 382 ms, 5.5 KB | 118 ms | — | 843 ms, 183 rows | 1,435 ms, 40 requests, 1,999 rows (partial), 25.4 MB heap |
| 10,000 | L→C | 395 ms, 5.5 KB | 151 ms | 176 ms | 836 ms, 139 rows | 1,107 ms, 6 requests, 1,998 rows (partial), 21.9 MB heap |
| 10,000 | C→L | 417 ms, 6.3 KB | 139 ms | 142 ms | 891 ms, 135 rows | 1,585 ms, 31 requests, 1,999 rows (partial), 22.9 MB heap |
| 50,000 | Location | 605 ms, 5.6 KB, 5.0 MB heap | 150 ms | — | 870 ms, 182 rows | 3,364 ms, 36 requests, 2,000 rows (partial), 26.0 MB heap, 26,540 DOM nodes |
| 50,000 | L→C | 664 ms, 5.6 KB, 5.0 MB heap | 203 ms | 212 ms | 1,374 ms, 154 rows | 1,495 ms, 3 requests, 1,984 rows (partial), 23.6 MB heap, 24,341 DOM nodes |
| 50,000 | C→L | 670 ms, 6.4 KB, 5.0 MB heap | 295 ms | 256 ms | 1,366 ms, 147 rows | 4,522 ms, 30 requests, 2,000 rows (partial), 24.9 MB heap, 25,085 DOM nodes |

At 500 items all three open completely with Expand all (541, 624, and 612 rows in 825, 459, and
424 ms). The browser search at 50,000 items varied between runs (885–921 ms in the first run before
the `pairRoots()` change, which the search does not use, and 1,366–1,374 ms in the second). Expand
all stays within its 2,000-row budget in every grouping, and the heap and DOM stay at the #121
level; no step downloads the inventory.

## Verification

- `npm run lint`: passed.
- `npm test` (after the review fixes): 525 tests, 522 passed, 1 skipped, and the 2 known `test/landing.test.js` guide
  failures of this Windows clone (CRLF checkout); with the two guides converted to LF,
  `node --test test/landing.test.js` passed 20/20, and the guides were converted back.
  `test/hierarchy.test.js` has 52 tests, 11 of them new: the two-level keys and their validation;
  both projections on a fixture with a category spread across two locations, a location with four
  categories, two categories whose names differ only in letter case (*Фото*, *ФОТО*), normalized
  spellings, a nested item with its own saved location, a container of another category between two
  items of one category, and No location (rows, keys, counts adding up, the outer counts equal to
  the Location and Category groupings, accessible names, item lines); searches through both levels
  with full paths; paging past 50 with equal names, a page past the end, batches equal to single
  pages, and every refused key; a fixed statement count at 60 and 600 items with no forest walk for
  a nested page and nothing written; an independent derivation from the legacy flat endpoint on a
  700-item synthetic inventory in the Active, All, and Retired views with five searches each; and
  four independent expansion sets shared by the Tree and the Graph without refetching; status rows
  keyed apart from a location spelled `Garage#more` or `garage/uncontained` in Category →
  Location, Location → Category, and Location, with unique Tree rows and Graph nodes and edges; and
  locations of 1,000 characters, plain and fully escaped, that round-trip as one-level and nested
  keys, open through `children` and `branches` and Expand all in every grouping, and split a
  batch so its address stays within 8,000 characters; and Expand all over 300 such locations in
  both two-level groupings, within 250 requests and four in flight (306 requests before the fix) and
  partial, then complete with the budget to spare.
  `test/i18n.test.js`, `test/errors.test.js`, `test/auth-policy.test.js`, and `test/release*.test.js`
  passed.
- `npm run build`: passed. The demo build is part of the e2e run below.
- Playwright: `test/e2e/hierarchy.spec.js` has three new tests — both two-level groupings in the
  Tree and the Graph (the dropdown's options, nested groups with their names and counts,
  same-category nesting and *Stored inside*, Tree ↔ Graph keeping the opened branches, **Back**,
  search through both levels and its clearing, the original groupings unchanged, each grouping
  keeping its own opened branches, no write request), the two-level groupings in the Retired and
  Active views, and the dropdown and a two-level search in both views on a phone without sideways
  scrolling. The existing hierarchy, lifecycle, and tour tests use the dropdown. With
  `APP_VERSION=0.79.0` the hierarchy, lifecycle, tour, and bulk move specs passed after the fixes
  (the first run found two mistakes in the new tests: retiring a container needs
  `include_contents`, and the opened branches are kept while the page is open, not across **Back**).
- Full run, `APP_VERSION=0.80.0 npm run test:e2e` (one worker, default ports): 386 of 387 passed.
  The failure was the new two-level test: in the full shared database the fitted graph is small
  enough for nodes to overlap, so clicking an item link inside the graph was intercepted by a
  neighbouring node. The test now opens the item from the Tree and checks the graph by its content
  only. `test/e2e/hierarchy.spec.js` and `test/e2e/lifecycle.spec.js` were then run again after a
  fresh `npm run build`: 23 passed, 0 failed.
- After the review fixes (status row keys, per-segment key length, batches split by length, and the
  item opened from a Graph node again): a full run, `APP_VERSION=0.80.0 npm run test:e2e`, passed
  386 of 387. The failure was `a failed further page of groups keeps the groups shown and offers
  Retry` from #121: it counted the groups once, right after Retry disappeared, while the next page
  was still loading. It now waits for the count. `test/e2e/hierarchy.spec.js` then passed 15/15,
  including the new two-level test with its Graph item link and **Back**.
- After the Expand all budget fix: `npm run lint` and `npm run build` passed; `npm test` 526 tests,
  523 passed, 1 skipped, and the 2 known CRLF guide failures; `test/hierarchy.test.js` 52/52. A
  full `APP_VERSION=0.80.0 npm run test:e2e` passed 385 of 387, every hierarchy, lifecycle, and tour
  test included. The two failures were in specs this change does not touch
  (`condition-grading.spec.js`: the folded sidebar intercepted a click; `location-autocomplete.spec.js`:
  a Batch Add timeout). Both passed 13/13 on a clean `origin/master` build and then 13/13 on this
  branch, so they were flaky under load.
