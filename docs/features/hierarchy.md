# Hierarchy (Location, Category, and two-level groupings, Tree and Graph)

## Summary

The **Hierarchy** page shows the whole inventory as a read-only hierarchy, either as an expandable
tree or as an interactive graph. Two independent choices control it:

```text
Group by: Location | Category | Location → Category | Category → Location   — what the hierarchy means
View:     Tree | Graph                                                       — how it is drawn
```

All eight combinations work. **Location** is the default grouping: the physical/storage hierarchy of
effective locations and the existing **Stored inside** links. It answers where things are, what is
inside a container, where an item sits in the containment chain, which top-level containers each
location has, and which items are not inside anything. **Category** is a classification projection
of the same items: it answers what is owned of each kind, and which same-category items are
structurally nested, such as a PC and its components. **Location → Category** and **Category →
Location** combine both: what kinds of things each place holds, and where the things of each kind
are, with the same Category rules for the items inside each group.

The page adds no location, category-tree, or container entity and no schema change:
`items.parent_item_id` stays the only source of containment, `items.category_id` the only category,
and the text `items.location` the only stored location. All groupings and both views read the same
pages of the [inventory browsing API](inventory-browsing-api.md) through one client model, so the
page loads only the levels that are opened, whatever the size of the inventory.

The four hierarchies are:

```text
Location:            Inventory → Location → container branches / Uncontained items → nested contents
Category:            Inventory → Category → category-root items → same-category nested items
Location → Category: Inventory → Location → Category → category-root items → same-category nested items
Category → Location: Inventory → Category → Location → category-root items → same-category nested items
```

## User-visible behaviour

- **Hierarchy** is a top-level navigation entry, after **Items**, at `/hierarchy`. Next to the search
  are the **Group by** dropdown (**Location**, **Category**, **Location → Category**, **Category →
  Location**) and the **View** switch (**Tree | Graph**). Both choices live in the address —
  `?group=category`, `?group=location-category`, or `?group=category-location`, and `?view=graph`;
  the defaults are left out (`/hierarchy?group=category&view=graph` is Category Graph) — so **Back**
  from an item returns to the same grouping and view. Unknown values fall back to Location and Tree.
  The dropdown is a labelled native select, so it works with the keyboard and screen readers and
  wraps with the other switches under the search on a phone.
- The hierarchy is headed by **Inventory**, a virtual root that exists only in the interface.
- The intro text, the search placeholder, and the no-matches text describe the selected grouping.
- Branches start collapsed. Expanding is per node, at any depth, and loads that node's first 50
  children; a branch with more ends in a **Show N more of M** row that loads the next page in place.
  A branch that is loading shows a spinner row, and one that failed shows the error with **Retry**,
  while the rest of the hierarchy stays usable. The group level works the same way: past the first
  50 groups it ends in **Show more**, and a failed further page keeps the groups shown and ends in
  **Retry**. The Tree shows at most 3,000 rows and the Graph 500 nodes; when open branches hold
  more, the rows past the limit are left out (and not loaded) with a notice to collapse branches or
  search. During a search the limit never hides a match: the matches and their paths are kept
  first, and the other contents of matching groups and containers fill the room that is left; only
  if the matches and their paths alone pass the limit does the page say *Only N of M loaded matches
  fit in this view* and ask for a narrower search. **Expand all** opens groups and branches level by
  level and loads their pages, many branches to a request, while the page announces *Expanding
  branches…* with a **Stop** button. It stops early rather than make the page unresponsive — after
  2,000 rows or 250 requests in the Tree, or before the Graph would pass 500 nodes — and then says
  that some branches stayed collapsed; a small inventory still opens completely. **Collapse all**
  closes everything and cancels a running **Expand all**. The opened nodes are shared by the two views of one
  grouping, so switching Tree ↔ Graph keeps them. Each of the four groupings keeps its own opened
  nodes, so Location → Category → Location restores both. They are kept while the page stays open but not
  across a reload.
- The page shows a loading state, an error with **Retry**, an empty-inventory state with **Add item**,
  and the no-matches state. The heading counts the items of the view.
- Loaded pages are cached per grouping and lifecycle while the page is open, so switching back and
  forth does not load them again. Each cache keeps at most 5,000 nodes once its requests have
  answered: past that it keeps only what the rows show. A branch that is not open on screen is
  dropped and loads again when it is reopened; an open branch keeps the children shown before the
  first one the row limit leaves out, and its **Show more** continues from there when it shows
  again. The first page of groups always stays. Any change made in the application, a restore, a demo reset, or a
  sign-out clears the cache; a change made elsewhere is noticed when the page opens or a later
  answer comes from newer data, and the opened branches then load again.
- **Search hierarchy** runs on the server 250 ms after typing stops; a newer query cancels the older
  one. The status line says *Searching…*, then the number of matches. When there are more than the
  first 50 it says *Showing 50 of N matches* and offers **Load more matches**, so a partial result is
  never presented as complete. A search loads at most 500 matches; past that it asks for a narrower
  search. A match is shown inside its path even when it lies beyond the loaded pages of a matching
  container or group, after the page already loaded, and it is not counted again in **Show more**.
  A result is only ever shown for the grouping, lifecycle view, data, and text it was read for: any
  of them changing drops it at once, a failed new search shows an error with **Retry**, and a failed
  **Load more matches** keeps the matches shown and offers **Retry** beside them.

### Location grouping

- **Locations** are the level directly under **Inventory**. Each is a virtual grouping node with a pin
  icon, sorted by name, followed by **No location**. A location node shows the total number of real
  items in all of its branches, descendants included; virtual nodes are never counted. Location nodes
  are not items: they have no item page and cannot be edited, dragged, or used as a destination.
- Grouping uses the **effective location** sent by the server — the outermost container's location,
  the same value as on **Items** and the item page. Only top-level items are grouped; everything
  inside them stays in their branch, so the saved locations of nested items never split a branch
  across locations. The browser never derives the effective location itself.
- **Normalization.** Surrounding spaces and letter case are ignored for grouping, so `Garage`,
  ` garage `, and `GARAGE` are one location. The node is named by the most used spelling among the
  top-level items of the group; equally used spellings fall back to the first in code-point order, so
  the name is always the same for the same data. Saved item text is never rewritten.
- **No location** gathers every top-level branch whose effective location is empty, blank, or unset.
  It is always last, behaves like any other location node in both views, and is never stored.
- Inside each location, **top-level containers** — items without a container that hold at least one
  item — come first, sorted by name. **Uncontained items** — top-level items that hold nothing — are
  gathered in that location's own virtual group, with its item count, so loose items never flood the
  level. A location without loose items has no group. There is no global Uncontained items group.
- **Search hierarchy** matches item names and location names, ignoring letter case. An item match is shown
  together with its location and its whole container path, which are expanded automatically; matches
  among loose items open their location's group. A matching container keeps its contents available,
  collapsed. A matching location is highlighted and opened one level, with all of its branches
  available. The **No location** label is interface text and is not searched.

### Category grouping

- Every category that has items is one virtual node under **Inventory**, with a tag icon, sorted by
  name. Its identity is the category id (`category:<id>`), never its name, so two categories with the
  same name stay two nodes. Categories without items have no node, just as empty locations have none.
- A category node counts every item assigned to that category, wherever it is stored and whatever
  contains it; virtual nodes are never counted.
- **Same-category containment rule.** An item is shown under its direct parent only when the parent
  belongs to the same category; otherwise it is a root item directly under its own category. The
  rule applies at any depth, so a PC → motherboard → CPU chain of one category stays nested.
- **Cross-category containment is metadata only.** A container of another category is never copied
  into the category: a camera stored in a box of the Containers category is a root of Photography,
  and the box appears only under Containers.
- **Direct parent only.** No relation is inferred by skipping an intermediate parent of another
  category: in Camera [Photography] → Camera Bag [Containers] → Lens [Photography], the camera and the
  lens are both roots of Photography.
- **No duplication.** Every item appears exactly once, under its own category.
- Item rows show the effective location and, when the item has a direct container that is not the
  parent shown, *Stored inside: &lt;container&gt;*. The category name is left out, because the row is
  already under it. The contents count of a row, and the expandable children, are the same-category
  children in this projection, never the physical `children_count`.
- There are no **Uncontained items** groups; items without a valid same-category parent are simply
  listed under their category.
- **Search hierarchy** matches item names and category names. An item match is shown with its
  category and same-category ancestors, which are expanded; cross-category physical parents are never
  inserted into the path. A matching category is highlighted and opened one level. Changing **Group
  by** during a search recomputes the result for the new grouping.
- Category grouping is read-only: nothing can be recategorized or reparented from it.

### Location → Category and Category → Location

- Both levels are virtual groups. **Location → Category** lists the locations under **Inventory** and,
  inside each, the categories that have items there; **Category → Location** lists the categories
  and, inside each, the locations of its items. Location groups keep the azure pin (or the crossed-out
  pin of **No location**) and category groups the purple tag at either level.
- Every item belongs to exactly one nested group: that of its **effective location** — the location of
  its outermost container, as everywhere else, never the saved text of a nested item — and of its
  category, by id. Locations are normalized and named exactly as in the Location grouping, by the
  top-level items of the whole view, so a location has the same name at either level, and **No
  location** is always the last location. Categories are told apart by id, so two categories whose
  names differ only in letter case (such as *Фото* and *ФОТО*) are two groups.
- Inside a nested group the Category rules apply: an item is under its direct container only when
  both share the category (a container and its contents always share the effective location, so the
  container is always in the same group); a container of another category is shown as *Stored
  inside* on the item's line and is never copied or skipped over. There are no **Uncontained items**
  groups, and no empty groups.
- Counts are real items only: a nested group counts its items, an outer group the items of all its
  nested groups. In Category → Location an outer category counts exactly what the Category grouping
  counts for it, and in Location → Category an outer location exactly what the Location grouping
  counts.
- A nested group is announced with its outer group, for example *Expand Photography — Garage*, because
  one category appears under several locations; its row shows only its own name. Item lines leave the
  category out, as under a category in the Category grouping.
- **Search hierarchy** matches item, location, and category names. A matching item is shown through
  both group levels and its same-category containers; a matching nested group (a category under each
  location where it has items, or a location under each category) is shown inside its outer group
  and opened one level.
- Both are read-only, like the Category grouping. Drag & drop (#83) belongs to the Location grouping
  only.

### Tree

- Location and category rows have a tinted background, their icon (a pin, a crossed-out pin for **No
  location**, or a tag), the name, and the item count badge.
- Every item row shows an expand/collapse button when it has contents in the current grouping, the
  first photo or a container/item icon, the name, the secondary line (category and location in
  Location grouping; location and *Stored inside* in Category grouping), and the number of its
  contents in the current grouping. The name links to the regular item page. There is no expansion
  threshold.
- Toggles are named *Expand/Collapse &lt;name&gt;*; a group's name includes its location, for example
  *Expand Uncontained items — Garage*, and a nested group its outer group, for example *Expand
  Photography — Garage*.
- On a phone the rows are indented by a smaller step that stops growing after six levels, so deep
  chains never need sideways scrolling, and the switches wrap under the search.

### Graph

- A left-to-right tree diagram: **Inventory** is on the left, then the location or category column,
  then each nesting level of the grouping. A parent sits midway along its children. Arrows run from
  the root to each group node, and from a group or item to each child shown under it; in Category
  grouping an item arrow exists only for a direct same-category parent.
- Nodes are compact Tabler cards of a fixed size. Location nodes have an azure border and pin icon,
  category nodes a purple border and tag icon, each with the name and the total item count. Item
  nodes show the first photo or an icon, the name (truncated, with the full name as a tooltip), the
  number of contents in the grouping, and the same secondary line as the tree. Items with contents
  have a coloured left edge and a box icon; leaves a plain border and an item icon. **Inventory** and
  **Uncontained items** have dashed borders.
- Each node with visible contents has a **+**/**−** button named *Expand/Collapse &lt;name&gt;*.
  Collapsing removes the descendants from the graph and the layout closes the gap. The toggled node
  stays in place, unless the contents it opened would fall outside the pane, which is then fitted
  to them.
- Drag the background to pan, scroll or pinch to zoom (10%–200%); buttons zoom in, zoom out, and
  **Fit to view**. The graph fits itself when it opens, after **Expand all**/**Collapse all**, and
  when the search changes; a search fits its matches and their paths and never zooms in past 100%.
- Clicking a node selects it (outlined); clicking an item name, or double-clicking an item node, opens
  the item page. Double-clicking a location, category, or group opens nothing. Matches of the search
  are highlighted in yellow.
- The pane is a region named *Storage graph* in Location grouping, *Category graph* in Category
  grouping, *Location and category graph* in Location → Category, and *Category and location graph*
  in Category → Location. Its height follows the window (`clamp(22rem, 65vh, 44rem)`) and the page never scrolls
  sideways; on a phone the graph fits smaller and stays pannable, and the controls stay above it.
- The graph never draws more than 500 nodes, group nodes included. Opening a branch, **Show more**,
  or **Retry** that could pass the limit is refused with a notice asking to collapse branches,
  search, or use the Tree, and the graph already drawn stays as it is. The check counts what the
  rows would really be: a branch already read in the Tree opens with every cached page and the
  branches left open below it, and each loading branch with the most its answer can add. **Expand
  all** counts its steps the same way and stops before the limit. Whatever still grows past it
  (search paths, pages answering together) is cut at the limit with a notice, so the graph is never
  replaced by a warning; a search keeps its matches and their paths within the limit first.
- The graph is read-only: nodes cannot be dragged, connected, or deleted, and nothing is written.

### Item lifecycle

The page loads the active items by default. A third switch, **Inventory** (Active | All | Retired), is
kept in the address as `?lifecycle=all|retired`; it works with every grouping and both views and is
sent as `lifecycle` to every browsing request. A container and its contents always share one lifecycle
status, so every view is a complete forest. Retired items carry `lifecycle_status` and say **Retired**
first in their secondary line. See [Item lifecycle](item-lifecycle.md).

## Implementation overview

- The server answers every level through the [inventory browsing API](inventory-browsing-api.md):
  `GET /api/items/hierarchy/groups`, `/children`, `/branches`, and `/search`, implemented by
  `server/src/services/hierarchyService.js` over `server/src/repositories/hierarchyRepository.js`.
  The two-level groupings are `group=location-category` and `group=category-location`, with
  path-scoped keys for their nested groups (`location:<name>/category:<id>`,
  `category:<id>/location:<name>`).
  It owns the projection rules, counts, ordering, keys (`shared/hierarchyKeys.js`), and search paths,
  and every answer is one bounded page. The demo runs the same service in the browser.
- The previous `GET /api/items/hierarchy` (every item as one flat list) is unchanged for
  compatibility, but the page no longer requests it. The client projection it fed is kept as
  `test/hierarchyReference.js`, the oracle the server projections are tested against.
- `client/src/hierarchySource.js` is the client store shared by the Tree and the Graph. One context
  per grouping and lifecycle (the four most recent are kept) caches the nodes and the loaded pages of
  each branch, with its status (`loading`, `ready`, or `error`) and total. A branch has at most one
  request in flight, so repeated opens share it. Every answer's `snapshot` is compared with the
  cached one: from different data, or a `404` for a listed node, the cache is cleared and a new
  generation starts, so answers of an older generation are dropped. `loadMany()` opens many
  branches with one `branches` request per 25 of them, or fewer when their keys are long, so the
  address of a request of several keys stays within `BRANCH_QUERY_LIMIT` (8,000 characters); a
  longer single key is sent alone. `planBatches()` makes that plan for both `loadMany()` and
  **Expand all**, and `inFlight()` and `idle()` tell how many requests are on their way. Past `MAX_CACHED_NODES` (5,000) nodes,
  `trim({ open, visible })` keeps only what the rows show: branches not open on screen are dropped,
  an open branch keeps the longest first part of its loaded children that is shown (so its next page
  starts right after it, with no gap), the groups keep at least their first page, and a branch with a
  request in flight is left whole. The expansion calls it whenever the rows change or a load settles,
  so the cache holds at most the rows shown plus the first page of groups (and, briefly, pages still
  in flight). `client/src/api.js` reports
  every successful write, a demo reset, and a sign-out through `onDataChanged()`, which clears every
  context. `search()` reads one page of matches with an abort signal, and `addSearchPage()` merges
  the pages into one result: matches, the expanded path, and each path node's children in display
  order, without repeats.
- `client/src/hierarchyTree.js` turns a context and an expansion set into rows with
  `visibleRows()`: it walks only expanded nodes and adds status rows — `loading` for a branch
  without its first page, `error` with its message, and `more` with the remaining count. A status
  row is keyed `status:<type>/<branch key>` (`statusKey()`), a namespace no node key can take, so
  a location spelled like `Garage#more` never shares a Tree row or Graph node with a status row. During a
  search a path node lists only the children leading to matches, while a match lists all of its
  contents. Each row has its `type` (`location`, `category`, `uncontained`, `item`, or a status),
  key, group, depth, parent key, and `childCount`; item rows carry `contentCount` and `storedIn`.
  A nested group row carries its outer group as `outer`. `rowName()` and `itemMeta()` give both
  views the same accessible names and secondary lines, and `groupLabel()` the visible name of a
  group; `groupingText()` turns a grouping into its translation key part (`locationCategory`).
- `client/src/useHierarchyExpansion.js` keeps one browsing expansion set per grouping (all four) and
  one search set, loads every opened branch that has no page yet, and runs the budgeted **Expand all**
  (breadth first in row order, at most four requests in flight, those already on their way included,
  each step charged the `branches` requests its plan really sends, however long the keys,
  `progress.running` and `progress.partial`). It works on its own copy of the opened set and shows
  it once a second and at the end, so the views do not redraw every row after every step.
- `client/src/pages/Hierarchy.vue` owns the address-backed Group by dropdown and switches, the debounced search with its
  cancellation and status line, the graph limit guard, and the page states, and passes the same rows
  to either view. `client/src/components/HierarchyTree.vue` renders the rows as one flat list
  indented by depth, with the spinner, **Retry**, and **Show more** rows.
- `client/src/hierarchyGraph.js` is the library-independent layout: `layoutGraph(rows)` adds the
  virtual root and returns positioned nodes and one parent -> child edge per row. Every leaf takes the
  next line in tree order and a parent is centred between its first and last child, so equal rows give
  equal positions and nodes of a fixed 240 × 64 px box never overlap. `graphBounds()` and
  `fitViewport()` compute the fitted viewport. `GRAPH_NODE_LIMIT` is 500.
- `client/src/components/HierarchyGraph.vue` maps the layout to [Vue Flow](https://vueflow.dev)
  (`@vue-flow/core` 1.48.2, MIT; its `@vueuse/core` and `d3-*` dependencies are MIT/ISC). Vue Flow was
  chosen because it is a maintained Vue 3 node/edge canvas that provides pan, zoom, selection, custom
  Vue node slots, and SVG edges without a WebGL or 3D stack. It is used only as the renderer:
  dragging, connecting, deleting, and double-click zoom are disabled, the layout is recomputed only
  when the visible rows change, and no dagre or force layout is involved. Each node has exactly one
  incoming edge, so an edge is identified by its target. Status rows are drawn as small nodes with
  the spinner, **Retry**, or **Show more**. The component is loaded with `defineAsyncComponent`, so
  the library is downloaded only when the Graph view opens. The zoom and fit controls are the page's
  own localized buttons rather than the Vue Flow controls package.
- Neither view component implements a grouping rule; they render the rows and receive only the
  grouping name for the graph region's label.

## Verification

- `test/hierarchy.test.js` drives the service and the real client store, expansion, and layout over
  an in-memory database. It covers the legacy endpoint; item fields against the item list; the
  Location rules (virtual locations with containers first and a per-location Uncontained items group,
  normalization and the deterministic display name including Cyrillic, branches kept whole at 200
  levels, row names, search with the location and ancestor path through branches never loaded, and
  search by location name); the Category rules (id-keyed nodes and counts, direct same-category
  nesting, cross-category parents as roots, every item once, projection counts versus
  `children_count`, *Stored inside* metadata, and searches with same-category paths); pages,
  stable order with equal names, and **Show more**; batches of branches; every refused parameter; search pages without
  repeats; lifecycle views and empty categories; a fixed statement count with nothing written; the
  client's shared requests, stale answers after a cache clear or a new snapshot, a vanished branch,
  **Retry**, and cancelled requests; the **Expand all** node and request budgets and its batched requests; damaged cycles; the
  graph layout, collapse, search fitting, and one page per branch below the node limit; a search
  from a cold cache showing every match behind more than a page of earlier siblings in both
  groupings; the graph limit counting a cached multi-page branch, rows cut at the view's limit, and
  **Expand all** leaving such a branch closed; a failed further page of groups ending in **Retry**;
  the cache dropping closed branches past its node budget; a warm cache and crowding matching groups
  never hiding a match under the graph limit, and the count of shown matches when they alone pass
  it; nested wide branches paged with the cache within its budget after every page and coherent
  paging afterwards; per-grouping expansion shared by the Tree
  and the Graph; parity with the previous projection on a synthetic
  inventory for both groupings, three lifecycles, and searches; HTTP access for an Admin, a
  Viewer, and a read token; and the two-level groupings: their keys, both projections on a fixture
  with a category spread across locations, a location holding several categories, case-variant
  category names, a nested item with its own saved location, a container of another category
  between two items of one category, and No location (rows, counts adding up, names, metadata);
  searches through both levels; paging, batches, and refused keys; a fixed statement count; an
  independent derivation from the flat endpoint in three lifecycle views with searches; and four
  independent expansion sets shared by the Tree and the Graph.
- `test/e2e.test.js` reads the legacy endpoint over HTTP in the nesting acceptance test.
- `test/e2e/hierarchy.spec.js` covers the Location tree (navigation, a location row with its count,
  two spellings in one location, no global group, expanding a location and opening a nested item, the
  location's own Uncontained items group, **Expand all**/**Collapse all**, no write requests, search
  with the location path, search by location name, No location, no matches, clearing a search, a
  ten-level chain on a phone), the Location graph (the root and location nodes with their count,
  collapse and expansion, expansion kept when switching to the Tree, search highlighting, the zoom and
  fit controls, opening an item and returning with **Back**, double-clicks, a phone without sideways
  scrolling), the Category grouping in both views, paging (**Show more** in a 55-item crate, *Showing
  50 of 55 matches* with **Load more matches**, and no request to the legacy endpoint), **Expand all**
  in the graph stopping below 500 nodes with its notice, a search result dropped at once when the
  grouping changes while the new search is delayed and replaced by an error with **Retry** when the
  new lifecycle view's search fails, a failed further page of groups keeping the first page with
  **Retry**, the fallback of unknown address values, both two-level groupings in the Tree and the
  Graph (the dropdown's options, nested groups with their counts and names, same-category nesting
  and *Stored inside* across another category, Tree ↔ Graph keeping the
  opened branches, **Back** keeping the grouping and the view, a search through both levels and its
  clearing, the original groupings unchanged, each grouping keeping its own opened branches), the
  two-level groupings in the Retired and Active views, and the dropdown and a two-level search in
  both views on a phone without sideways scrolling.
  Tests that look for their own group page through the groups with **Show more**, because the shared
  test database has more than one page of locations. `test/e2e/bulk-move.spec.js` reads a moved
  subtree under its new location, and `test/e2e/lifecycle.spec.js` searches each lifecycle view.

## Notes and limitations

- Every grouping is read-only. Location nodes cannot be renamed, merged, or dropped onto; to move
  something to another location, change its **Location** (or its outermost container's) in the item
  form. Category nodes cannot be renamed or dropped onto; change an item's category in the item form.
  Drag & drop is specified for Phase 3 and belongs to the Location grouping only; Category and the
  two-level groupings stay read-only.
- Locations are flat free text: there are no nested locations, addresses, or location records.
- Category grouping shows only direct same-category containment. It has no secondary storage links,
  relation types (*part of*, *installed in*), tags, or multiple categories per item.
- Items are not moved, reordered, or edited from either view; use **Stored inside** in the item form,
  or **Move to…** on the **Items** list for several items at once (see
  [Nested items](nested-items.md#bulk-move)). Both views read the result on their next load, and a
  bulk move keeps selected subtrees intact, so descendants stay below the same moved roots, follow the
  location of their new outermost container, and search paths follow the new containers.
- Graph node positions are computed, never saved, and there is no minimap.
- The graph draws at most 500 nodes at once; wide or fully expanded inventories are better read in
  the Tree. **Expand all** opens at most 2,000 rows in the Tree; beyond that, open branches one at a
  time or search.
- Rows that belong to a damaged cycle, which the API cannot create, are not shown and are not matched
  by a search, because no root item leads to them. Nothing is repaired automatically.
- Pages are offset-based and ordered by name and id: if items are added or renamed between two
  pages of one branch, the next answer comes from a newer snapshot and the page reloads the opened
  branches rather than mixing the two states.
- Search matches item names and location or category names, not serial numbers, notes, or custom
  fields; use the **Items** search for those.
- Containment itself is described in [Nested items](nested-items.md), and the displayed location in
  [Effective location inheritance](effective-location-inheritance.md).
