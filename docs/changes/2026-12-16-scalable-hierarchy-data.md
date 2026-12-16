# Scalable hierarchy data and the inventory browsing API (#121)

- **Completed:** 2026-12-16
- **Version:** 0.79.0
- **Branch:** `feature/121-scalable-hierarchy-data`

## Summary

The Hierarchy page downloaded every item with `GET /api/items/hierarchy` and built both projections,
the search, and Expand all in the browser. At 50,000 items that was a 14 MB response, about 1.9 s
before the first row, and 513 MB of JS heap after Expand all. The page now reads the paged, read-only
[inventory browsing API](../features/inventory-browsing-api.md), and the server owns every
projection rule, count, ordering, key, and search path.

- New routes: `GET /api/items/hierarchy/groups`, `/children`, `/branches`, and `/search`
  (`server/src/services/hierarchyService.js` over `server/src/repositories/hierarchyRepository.js`,
  keys in `shared/hierarchyKeys.js`). Pages default to 50 and are limited to 200; a batch of branches
  has at most 25 nodes; a search query has at most 200 characters. Every answer carries a snapshot
  token (`<database uuid>:<last modification>`). Invalid input is refused with stable codes
  (`HIERARCHY_GROUP_INVALID`, `_NODE_INVALID`, `_PAGE_INVALID`, `_QUERY_INVALID`, `_SEARCH_INVALID`,
  and `404 HIERARCHY_NODE_NOT_FOUND`). The routes are in the route policy as `inventory:read`
  (Admin, Viewer, read tokens) and run unchanged in the demo.
- Projection rules are unchanged: they are the previous client rules, now on the server. Location
  groups top-level items by their trimmed, case-folded saved location, keeps every branch whole,
  lists containers first and the location's Uncontained items group last, and puts No location last.
  Category keeps only direct same-category nesting, with *Stored inside* as metadata. Lifecycle views
  are `active`, `all`, and `retired`. Damaged cycles are neither listed, counted, nor matched.
- Keys are typed and path-scoped: `location:<normalized>`, `location:<normalized>/uncontained`,
  `category:<id>`, `item:<id>`, and `inventory`. A `/` or `%` in location text is escaped. Keys are
  display identities and are never stored.
- `groups?group=category&empty=include` lists every category, empty ones included, with its count:
  the category summary #118 needs. The flat category index stays `GET /api/items` with its filters;
  nothing duplicates it.
- The legacy `GET /api/items/hierarchy` is unchanged. The page no longer requests it, and its client
  projection is kept as `test/hierarchyReference.js`, the oracle of a parity test.
- Client: `client/src/hierarchySource.js` is one store per grouping and lifecycle (four kept),
  shared by the Tree and the Graph. It caches branch pages with their status, makes one request per
  branch, and drops answers from an older generation or another snapshot. A `404` for a listed node
  clears the cache, as does `onDataChanged()` from `client/src/api.js`, which reports every
  successful write, a demo reset, and a sign-out. Search runs on the server after 250 ms, cancels the
  previous query, says *Showing N of M matches* with **Load more matches**, and never shows a partial
  result as complete. A branch shows its first 50 items and **Show N more of M**; a failed branch
  shows **Retry**.
- **Expand all** is budgeted: at most 2,000 rows or 250 requests in the Tree, and below the 500-node
  limit in the Graph. It opens closed branches 25 to a request with `branches`, runs up to four
  requests at a time, and works on a private copy of the opened set that it shows once a second and
  at the end. It can be stopped, and it says when it stopped early. In the Graph, opening a branch or
  **Show more** past the limit is refused with a notice, and the graph already drawn is kept.
- No schema change and no write: the same tables and indexes (`idx_items_parent`,
  `idx_items_lifecycle`, `idx_items_category`). `scripts/hierarchy-benchmark.mjs` is the opt-in
  benchmark.

### Implications for #83 and #118

- #83 (drag and drop): only the Location grouping is a physical move target. A location or
  Uncontained items key says where a row is shown. It never becomes a stored value, so a drop
  resolves to a container id (`parent_item_id`) or a location text edit through the existing item
  routes. The client already clears its cache after every write, so a move needs no extra
  invalidation. `branches` and the snapshot token are enough to reload the open branches after a move.
- #118 (category-first browsing): use `groups?group=category&empty=include&lifecycle=…` for the
  category list with counts, `children?group=category&node=category:<id>` and `item:<id>` for a
  category tree, `GET /api/items` for flat filtered lists, and `GET /api/items/:id` and
  `GET /api/photos/:id` for details and photos.

## Measurements

The synthetic inventories come from `scripts/hierarchy-benchmark.mjs` (`fillHierarchy`, a fixed
seed). They have 30 categories, skewed locations with spelling variants, 12% without and 3% with
blank locations, a wide crate holding 5% of the items, a chain 60 levels deep, mixed- and
same-category nesting, and retired items. The machine is an Intel Core i7-6600U (4 cores) with
19.9 GB RAM, on Windows 10 (10.0.19045) and Node.js v24.21.0. Times are medians of several runs.
Baseline is `master` at 0.78.1; after is this branch.

### Server and HTTP

| Items | Legacy endpoint (SQL+JSON) | Legacy bytes | Legacy HTTP | Location groups | Largest location page | Wide crate page | 25 branches at once | Search "camera" (matches) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 1.3 ms | 27 KB | 4.6 ms | 0.45 ms, 1.3 KB | 0.7 ms, 0.5 KB | 0.4 ms | 2.3 ms, 20 KB | 1.4 ms (5) |
| 500 | 5.9 ms | 136 KB | 9.3 ms | 1.4 ms, 2.7 KB | 0.8 ms | 0.8 ms, 7 KB | 4.0 ms, 29 KB | 8.4 ms (40) |
| 1,000 | 9.0 ms | 274 KB | 16.8 ms | 2.6 ms, 3.8 KB | 2.7 ms | 1.7 ms, 13 KB | 5.8 ms, 36 KB | 17 ms (88) |
| 10,000 | 107 ms | 2.77 MB | 151 ms | 35 ms, 5.6 KB | 10 ms, 17 KB | 2.1 ms, 17 KB | 9.4 ms, 48 KB | 71 ms (854) |
| 50,000 | 613 ms | 13.99 MB | 780 ms | 192 ms, 5.8 KB | 49 ms, 17.5 KB | 6.9 ms, 17 KB | 32 ms, 56 KB | 387 ms (4,155) |

Over HTTP at 50,000 items: location groups 178 ms, the largest location's page 53 ms, the wide
crate's page 9 ms, the search 381 ms, against 786 ms and 14 MB for the legacy endpoint. Every read
is a fixed number of statements, whatever the inventory size: 2 for location groups, 3 for category
groups, 4–5 for a page, 4 for a batch of 25 branches, and 5–6 for a search page. The group summaries
and the search walk the forest once from the roots with a recursive CTE. A page reads
`parent_item_id = ?` through `idx_items_parent`, and a category page reads through
`idx_items_category`. A batch ranks the children of all its parents in one statement with a window
function. The `EXPLAIN QUERY PLAN` output of every statement is part of the benchmark's report. The
group summaries and the search cost most at 50,000 items (150–390 ms), because their counts and
matches cover the whole view.

The baseline client projection at 50,000 items took 62 ms (Location) and 53 ms (Category) after the
download, and its Expand all produced 50,182 rows.

### Browser (production build, Chromium, Tree)

| Items | Step | Baseline | After |
| ---: | --- | --- | --- |
| 100 | First rows | 366 ms, 1 request, 27 KB, 4.6 MB heap | 461 ms, 1 request, 1.3 KB, 4.6 MB heap |
| 100 | Search | 44 ms, 13 rows | 345 ms (incl. 250 ms debounce), 1 request, 13 rows |
| 100 | Expand all | 120 ms, 117 rows, 6.5 MB heap, 1,671 DOM nodes | 244 ms, 13 requests, 117 rows (complete), 6.7 MB heap, 1,672 DOM nodes |
| 500 | First rows | 374 ms, 1 request, 136 KB, 4.9 MB heap | 546 ms, 1 request, 2.7 KB, 4.6 MB heap |
| 500 | Search | 137 ms, 123 rows, 7.0 MB heap | 850 ms (incl. 250 ms debounce), 7 requests, 123 rows, 7.0 MB heap |
| 500 | Expand all | 364 ms, 541 rows, 11.1 MB heap, 7,035 DOM nodes | 826 ms, 54 requests, 541 rows (complete), 11.2 MB heap, 7,036 DOM nodes |
| 1,000 | First rows | 399 ms, 1 request, 274 KB, 5.3 MB heap | 369 ms, 1 request, 3.8 KB, 4.7 MB heap |
| 1,000 | Search | 228 ms, 244 rows, 8.6 MB heap | 531 ms (incl. 250 ms debounce), 167 rows, 60 KB, 7.2 MB heap |
| 1,000 | Expand all | 485 ms, 1,062 rows, 16.4 MB heap, 13,643 DOM nodes | 1,097 ms, 70 requests, 1,062 rows (complete), 16.1 MB heap, 13,644 DOM nodes |
| 10,000 | First rows | 802 ms, 2.77 MB, 11.3 MB heap | 381 ms, 5.6 KB, 4.9 MB heap |
| 10,000 | Search | 852 ms, 1,896 rows, 31.7 MB heap | 849 ms, 183 rows (first 50 of 854 matches), 7.4 MB heap |
| 10,000 | Expand all | 3,730 ms, 10,149 rows, 107.9 MB heap, 129,007 DOM nodes | 1,397 ms, 40 requests, 1,999 rows (partial), 25.3 MB heap, 25,917 DOM nodes |
| 50,000 | First rows | 1,879 ms, ~14 MB, 36.9 MB heap | 575 ms, 5.8 KB, 4.9 MB heap |
| 50,000 | Search | 3,735 ms, 8,885 rows, 130.8 MB heap | 909 ms, 182 rows (first 50 of 4,155 matches), 7.4 MB heap |
| 50,000 | Expand all | 16,122 ms, 50,182 rows, 513 MB heap, 639,097 DOM nodes | 3,245 ms, 36 requests, 2,000 rows (partial), 26.2 MB heap, 26,540 DOM nodes |

Opening the largest location took 101–351 ms before and 78–159 ms after. The search figures after
the change include the 250 ms debounce. A small inventory still opens completely with Expand all
(1,000 items here), but it costs more requests and time than the single download did. A larger one
stops at the 2,000-row budget and says so, instead of freezing the page. The baseline search showed
every match at once. Now the first 50 are shown with the total, and the rest load on request. At
100 and 500 items the paged page is slower than the single download (by 0.1–0.7 s), because it
asks the server for what the browser used to compute; from 10,000 items it is faster, and its
memory no longer grows with the inventory. The 100 and 500 rows were measured after the review
fixes below, their baseline on `master` with the same script. The 50,000-item page was measured
again after the fixes (first rows 607 ms, search 872 ms, Expand all 3,267 ms with 36 requests,
2,000 rows, partial, 26.4 MB heap), within run-to-run noise of the first measurement.

### Bounds

| What | Bound |
| --- | --- |
| One page of a branch, of groups, or of search matches | 50 (the API allows 200) |
| Branches in one `branches` request | 25 |
| Rows the Tree shows | 3,000; open rows past it are left out, not loaded, and a notice says so; a search keeps its matches and paths first |
| Nodes the Graph draws | 500 with the root; the same cut and notice |
| **Expand all** | 2,000 rows or 250 requests in the Tree, 499 rows in the Graph, four requests at a time |
| Matches one search loads | 500; past it the page asks for a narrower search |
| Nodes one cache keeps | 5,000 once its loads have settled; past it the cache keeps only what the rows show (at most 3,000 rows plus the first page of groups), plus at most one page per request in flight |
| Caches kept | 4 (grouping × lifecycle), least recently used dropped |

## Review follow-up

The pull request review found three correctness problems and two missing bounds; all are fixed in
this branch.

- **A match beyond a loaded page was not shown.** Below a matching group or container the rows
  listed only the loaded pages, so a match the search returned but the first page did not hold
  stayed hidden. `visibleRows()` now lists the loaded pages and then the path children they do not
  hold yet; **Show more** counts those as shown and its next page still starts at the loaded count,
  so a page that brings the match again never repeats it.
- **The Graph limit missed cached pages.** The guard assumed one page per opened branch. It now
  counts the rows the opening would really show (`openingGrowth()`: every cached page and open
  descendant) plus the most each loading branch can add (`pendingGrowth()`), for opening, **Show
  more**, **Retry**, and each **Expand all** step. Whatever still grows past it is cut at the limit
  by `visibleRows(..., { limit })` with a notice, and nothing past it loads, so the graph is never
  replaced by a warning. The *graph too large* message is gone.
- **A search result outlived its view.** It was matched to the query text only. It is now scoped to
  the context, its data revision, and the query; any change drops it at once, **Load more matches**
  works only on the shown result, a failed new search shows an error with **Retry**, and a failed
  further page keeps the matches shown and offers **Retry** beside them.
- **A failed further page of groups lost its controls.** The group level now ends in its loading,
  **Retry**, or **Show more** row whenever groups are shown, like any branch.
- **The cache grew with browsing.** Each context keeps at most 5,000 nodes: past that, every branch
  that is not open on screen is dropped, together with nodes no kept branch lists, and loads again
  when reopened (open branches are bounded too since the second review, below). A search loads at most 500 matches, and
  the views show at most 3,000 rows (Tree) and 500 nodes (Graph).
- **#118 contract.** A test pages through `GET /api/items?categoryId=…&lifecycle=…&pageSize=…` for
  every category in every lifecycle view and checks that it lists exactly the members, nested ones
  included, that `groups?group=category&empty=include` counts.

### Second review

- **The row limit could still hide a match.** With 550 cached items before the match of an opened
  category, the Graph's cut showed only the first 498 of them. `visibleRows()` now walks a search
  result whole and keeps every match and path row first, then fills the room left with the other
  rows in tree order, which keeps the rows a whole tree. If the matches and their paths alone pass
  the limit, the rows carry `shownMatches` and `hiddenMatches` and the page says *Only N of the M
  loaded matches fit in this view*.
- **The cache budget was not a bound.** An open branch kept all of its pages, so paging nested wide
  branches grew the cache without limit while the rows stayed at 3,000. `trim()` now also cuts each
  open branch back to the longest first part of its children that is shown, so the cache holds at
  most the rows shown plus the first page of groups. Its next page starts right after that part:
  no gap, no repeat. The expansion trims whenever the rows change or a load settles, including a load
  whose rows are not shown.
- Tests: the warm-cache Tree → Graph case; a cold search whose matching groups would fill the graph;
  matches and paths alone passing the limit; and four nested layers of 2,900 children paged through
  their **Show more** rows with the cache at most 5,000 nodes after every page, then the outer layer
  paged to the end with every child once.

## Verification

- `npm run lint`: passed.
- `npm test`: 507 tests, 504 passed, 1 skipped, 2 failed. The two failures are the `test/landing.test.js` guide
  tests that fail on this Windows checkout because of CRLF line endings, as on `master`. With both
  guides converted to LF, `test/landing.test.js` passed 20/20.
- `test/hierarchy.test.js` (41 tests) covers keys and their validation; item fields against the item
  list; the Location and Category rules through the real client store, expansion, and layout; pages,
  stable order with equal names, and **Show more**; batches of branches; every refused parameter;
  search pages without repeats; lifecycle views and empty categories; a fixed statement count with
  nothing written at two inventory sizes; shared requests, stale answers, a vanished branch, **Retry**,
  and cancelled requests; the Expand all budgets and batches; damaged cycles; the graph limit; and
  parity with the previous whole-inventory projection on a 700-item synthetic inventory for both
  groupings, all three lifecycles, and five searches. The review added a search from a cold cache
  with every match behind more than a page of earlier siblings in both groupings, the graph limit
  over a cached nine-page branch with rows cut at the view's limit, a failed further page of groups
  with **Retry**, the cache budget, and the #118 item list contract. Over HTTP it covers an Admin, a Viewer, a
  read token, and signed-out requests. `test/auth.test.js` reads the new routes as a Viewer.
- `npm run build` and `npm run demo:build`: passed.
- `APP_VERSION=0.79.0 npm run test:e2e --workers=1` (with `E2E_API_PORT=3800
  E2E_CLOUD_STUB_PORT=3801 E2E_LANDING_PORT=4200`, because the default ports are reserved on this
  machine): 380 of 382 passed. The two landing failures announced v0.78.1 because the release history
  was bumped while the landing was already built; `test/e2e/landing.spec.js` then passed 26/26. After
  the batched Expand all, the hierarchy, bulk move, lifecycle, fluid workspace, demo, and tour specs
  were run again with the same settings: 57 passed, 0 failed. New e2e tests cover **Show more** in a 55-item crate, *Showing 50 of 55
  matches* with **Load more matches**, no request to the legacy endpoint, and **Expand all** in the
  graph stopping below 500 nodes with its notice. Specs that look for their own group page through
  the groups with **Show more**, because the shared test database has more than one page of
  locations.
- `node scripts/hierarchy-benchmark.mjs --http` and `--browser` (after `npm run build`) produced the
  numbers above.
- After the review fixes: `npm run lint` passed; `npm test` 512 tests, 509 passed, 1 skipped, and
  the same 2 CRLF landing guide failures; the hierarchy, bulk move, lifecycle, fluid workspace, demo,
  and tour e2e specs with the settings above: 59 passed, 0 failed, including two new hierarchy tests:
  a search result dropped at once when the grouping changes while the new search is delayed and
  replaced by an error with **Retry** when the new lifecycle view's search fails, and a failed
  further page of groups keeping the first page with **Retry**.
- After the second review: `npm run lint` passed; `npm test` 515 tests, 512 passed, 1 skipped, and
  the same 2 CRLF landing guide failures; the hierarchy, bulk move, lifecycle, and demo e2e specs:
  38 passed, 0 failed.
