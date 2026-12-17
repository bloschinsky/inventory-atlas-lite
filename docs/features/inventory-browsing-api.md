# Inventory browsing API

## Summary

A read-only HTTP contract for browsing the inventory as a hierarchy one bounded page at a time:
group summaries with counts, the children of one node, and a search that returns each match with its
ancestor path. The server owns every projection rule, count, ordering, and key, so a client never
downloads the whole inventory to build a tree. The [Hierarchy](hierarchy.md) page uses it for all
four groupings — Location, Category, Location → Category, and Category → Location — and both views;
a later category-first browser (#118) and drag-and-drop moves in the Location grouping (#83) are
meant to reuse it.

There is no schema change: `items.parent_item_id`, `items.category_id`, and the text
`items.location` stay the only sources of containment, category, and location. Nothing here writes.

## Endpoints

All four are `GET` routes that need a signed-in Admin or Viewer, or an API token with the
`inventory:read` scope; they answer `401` otherwise. They work the same in the public demo, where
the same service runs in the browser over the demo database.

| Route | Answers |
| --- | --- |
| `GET /api/items/hierarchy/groups` | The groups of one grouping under the root: locations or categories with their counts. |
| `GET /api/items/hierarchy/children?node=<key>` | One page of the children of a node, in display order. |
| `GET /api/items/hierarchy/branches?node=<key>&node=<key>…` | The first page of up to 25 nodes at once, each exactly as `children` answers it. |
| `GET /api/items/hierarchy/search?q=<text>` | One page of matches, each with the keys from the root to it, and the nodes on those paths. |

Common query parameters:

| Parameter | Values | Default |
| --- | --- | --- |
| `group` | `location`, `category`, `location-category` (Location → Category), or `category-location` (Category → Location) | `location` |
| `lifecycle` | `active`, `all`, or `retired` (as in [Item lifecycle](item-lifecycle.md)) | `active` |
| `offset` | Whole number from 0 | `0` |
| `limit` | Whole number from 1 to 200 | `50` |
| `empty` | `include` (groups, Category grouping only): also list categories without items | — |

Every response carries:

- `group`, `lifecycle`, and the `page`: `{ offset, limit, total, has_more }`. `total` is the number
  of entries of the whole list; `has_more` says whether a next page exists.
- `snapshot`: `<database uuid>:<last modification time>`. It changes on every write, a restore, or a
  demo reset. A client that cached pages from another snapshot should drop them and load again.

### Groups

`GET /api/items/hierarchy/groups?group=location&lifecycle=active&limit=50`

```json
{
  "group": "location", "lifecycle": "active", "snapshot": "6f1c…:2026-12-16T09:30:12.345Z",
  "node": "inventory", "total_items": 1204,
  "nodes": [
    { "key": "location:kp garage", "type": "location", "name": "KP Garage", "item_count": 311, "child_count": 18, "position": 0 },
    { "key": "location:", "type": "location", "name": null, "item_count": 40, "child_count": 1, "position": 1 }
  ],
  "page": { "offset": 0, "limit": 50, "total": 2, "has_more": false }
}
```

- `item_count` counts every item of the group's branches, descendants included; virtual nodes are
  never counted. `total_items` counts every item of the view.
- `child_count` is the number of children `children` will list for the node: top-level containers
  plus one for the Uncontained items group when the location has loose items; for a category, its
  root items.
- A location's `name` is the most used spelling among its top-level items (a tie takes the first in
  code-point order); `null` is **No location**, which is always last. Categories have `category_id`
  and are sorted by name, then id.
- Empty groups are left out. With `empty=include`, the Category grouping lists every category, with
  `item_count: 0` for the empty ones — the category summary a category-first browser needs. In the
  Location grouping `empty` is refused, because a location exists only through its items.
- In the two-level groupings the outer groups are the same nodes as in Location or Category, with
  `child_count` the number of nested groups: the categories with items in that location
  (Location → Category) or the locations of that category's items (Category → Location). See
  [Two-level groupings](#two-level-groupings).

### Children

`GET /api/items/hierarchy/children?group=location&node=item:42&offset=50&limit=50`

```json
{
  "group": "location", "lifecycle": "active", "snapshot": "…", "node": "item:42",
  "nodes": [
    {
      "key": "item:57", "type": "item", "id": 57, "uuid": "…", "name": "Nikon F80", "parent_id": 42,
      "category_id": 3, "category_name": "Photography", "lifecycle_status": "active", "thumbnail_id": 912,
      "effective_location": "KP Garage", "effective_location_detail": null,
      "children_count": 2, "content_count": 2, "stored_in": null
    }
  ],
  "page": { "offset": 50, "limit": 50, "total": 55, "has_more": false }
}
```

What a node lists:

| Node | Children |
| --- | --- |
| `inventory` | The groups, exactly as `groups` answers them. |
| `location:<name>` | Its top-level containers by name, then its Uncontained items group last: `{ key: "location:<name>/uncontained", type: "uncontained", location_key, child_count }`. |
| `location:<name>/uncontained` | Its top-level items that hold nothing. |
| `category:<id>` | Its items whose direct container is missing, of another category, or outside the view. |
| `location:<name>` (Location → Category) | Its nested category groups, by name, then id. |
| `category:<id>` (Category → Location) | Its nested location groups, by name, No location last. |
| `location:<name>/category:<id>`, `category:<id>/location:<name>` | The category roots of that category whose effective location is that location. |
| `item:<id>` | Its direct contents; in every grouping but Location only those of the same category. |

Item nodes carry the same `thumbnail_id` (cover photo) and effective location as the item list.
`children_count` is the physical number of direct contents; `content_count` is the number of
children in this grouping, which in the Category grouping counts only the same-category ones.
`stored_in` is `{ id, uuid, name }` of the direct physical container when it is not the parent shown
— always `null` in the Location grouping. The two-level groupings list item contents exactly as the
Category grouping does: `content_count` counts same-category children and `stored_in` names a
container of another category.

Siblings are ordered by name ignoring ASCII letter case, then by id, so the order is total and the
same on every read; a page boundary never repeats or skips an item while the data is unchanged.

### Branches

`GET /api/items/hierarchy/branches?group=location&node=item:42&node=item:57&node=location:attic`

```json
{
  "group": "location", "lifecycle": "active", "snapshot": "…",
  "branches": [
    { "node": "item:42", "nodes": [ … ], "page": { "offset": 0, "limit": 50, "total": 55, "has_more": true } },
    { "node": "item:57", "nodes": [ … ], "page": { "offset": 0, "limit": 50, "total": 2, "has_more": false } },
    { "node": "location:attic", "nodes": [ … ], "page": { "offset": 0, "limit": 50, "total": 4, "has_more": false } }
  ]
}
```

The first page of several nodes in one request, for opening many branches at once — the
Hierarchy's **Expand all** opens closed branches 25 to a request (fewer when their keys are long). `node` is repeated, 1 to 25 times
(a repeated key is answered once); `limit` applies to every branch and `offset` is not accepted, so
further pages come from `children`. Each branch is exactly what `children` answers for its first
page. The item and location branches are read with one statement each for the whole batch, so the
number of statements does not grow with the number of nodes; category nodes are read as `children`
reads them. In the two-level groupings every outer group of the batch is answered from one summary
of the view, and every nested group with one statement for all of them. One invalid key refuses the whole request, and one node that is gone makes it not found.

### Search

`GET /api/items/hierarchy/search?group=location&q=nikon&limit=50`

```json
{
  "group": "location", "lifecycle": "active", "snapshot": "…", "query": "nikon",
  "matches": [
    { "key": "item:57", "path": ["location:kp garage", "item:12", "item:42"] },
    { "key": "item:90", "path": ["location:", "location:/uncontained"] }
  ],
  "nodes": [ … every group, Uncontained items group, and item on the paths, and the matches … ],
  "page": { "offset": 0, "limit": 50, "total": 2, "has_more": false }
}
```

- `q` is trimmed and matched as a case-insensitive substring of item names and of location or
  category names (the **No location** label is interface text and is never matched). It must be 1 to
  200 characters.
- Matching groups come first, in group order, then matching items by name and id. `page.total` is
  the number of all matches; further pages bring further matches, never a repeated one.
- `path` lists the keys from the group down to the match's parent: in the Location grouping the
  location, the Uncontained items group for a loose top-level item, and every container; in the
  Category grouping the category and only the same-category ancestors; in the two-level groupings
  the outer group, the nested group of the match's effective location and category, and only the
  same-category ancestors. A matching top-level group's path is empty, and a matching nested group's
  path is its outer group.
- In the two-level groupings both levels are matched: a category name matches its nested group under
  every location where it has items (Location → Category), and a location name its nested group
  under every category (Category → Location). Matching groups come in tree order: an outer group,
  then its matching nested groups.
- `nodes` holds each path node and match once per page, with the fields of `children`, so a client
  can draw the result without another request. Group nodes carry `item_count` and `child_count` for
  the whole group and their `position` among the groups.
- A client must show every match with its path without loading other pages: a match can lie beyond
  the first page of a matching group or container. The Hierarchy page lists such a parent's loaded
  pages and then the path children they do not hold yet, and keeps its next-page offset at the
  number of loaded children, so a later page that brings the match again never repeats or counts it
  twice. Under a row limit the page keeps matches and their paths first. A result belongs to the `group`, `lifecycle`, `snapshot`, and `q` it was read with; a
  client should drop it when any of them changes rather than show it under another view.

### Two-level groupings

`group=location-category` and `group=category-location` nest both virtual levels, in either order,
above the item levels of the Category grouping:

```text
location-category: Inventory → Location → Category → category-root items → same-category contents
category-location: Inventory → Category → Location → category-root items → same-category contents
```

`GET /api/items/hierarchy/children?group=location-category&node=location:kp%20garage`

```json
{
  "group": "location-category", "lifecycle": "active", "snapshot": "…", "node": "location:kp garage",
  "nodes": [
    { "key": "location:kp garage/category:2", "type": "category", "category_id": 2, "location_key": "location:kp garage",
      "parent_key": "location:kp garage", "name": "Containers", "item_count": 2, "child_count": 2, "position": 0 },
    { "key": "location:kp garage/category:1", "type": "category", "category_id": 1, "location_key": "location:kp garage",
      "parent_key": "location:kp garage", "name": "Photography", "item_count": 3, "child_count": 2, "position": 1 }
  ],
  "page": { "offset": 0, "limit": 50, "total": 2, "has_more": false }
}
```

- A nested group has the `type` of its own level (`category` under a location, `location` under a
  category), so a client draws it like any location or category node. It also carries
  `category_id`, `location_key` (the key of its location as a top-level group), `parent_key` (its
  outer group), `item_count` (the items of that category whose effective location it is),
  `child_count` (its category roots), and `position` among its siblings.
- An outer group is the node of the Location or Category grouping, with `item_count` the items of
  all its nested groups and `child_count` the number of nested groups. Only groups with items in the
  view exist; the `empty` parameter is not applied.
- The nested groups of an outer group are listed by `children` and `branches`, in pages like any
  other list; the items of a nested group as well. `location:<name>/uncontained` and the keys of the
  other order are refused in these groupings.


Keys are strings of the form `<type>:<value>`, built by `shared/hierarchyKeys.js` on both sides:

| Key | Meaning |
| --- | --- |
| `inventory` | The virtual root. |
| `location:<normalized>` | A location: its text trimmed and lower-cased. `location:` (empty) is No location. |
| `location:<normalized>/uncontained` | That location's Uncontained items group. |
| `category:<id>` | A category, by id, so equal names never collide. |
| `location:<normalized>/category:<id>` | A category nested in a location (Location → Category). |
| `category:<id>/location:<normalized>` | A location nested in a category (Category → Location). |
| `item:<id>` | An item. |

A `/` or `%` in location text is escaped as `%2F` or `%25`, so the group's key stays inside its
location's path. A nested group's key is its whole path, so the Photography group of the Garage and
that of the Attic never collide, and neither collides with the top-level `category:<id>`. Keys are
display identities only: they are never stored, and a location or group key never becomes a value of
an item.

Length is checked per segment, never for the whole key: a normalized location of up to 1,000
characters (`MAX_LOCATION_LENGTH`) is accepted however much of it is escaped, and an id has at most
16 digits. So a location that opens in one grouping opens in all four, alone or nested. A longer
location is refused alike in every grouping, as before #122. The Hierarchy page starts a new
`branches` request before its address grows past 8,000 characters, so a batch of long keys always
fits the server's request-header limit; a single key longer than that is sent alone (the longest, 1,000
three-byte characters such as CJK, takes about 9,100 characters, below Node.js's 16 KB). **Expand
all** is charged the requests it really sends, so its request budget and its four requests in flight
hold however long the keys are.

## Errors

Errors use the usual `{ error: { code, params } }` body.

| Status | Code | When |
| --- | --- | --- |
| 400 | `HIERARCHY_GROUP_INVALID` | `group` is not one of the four groupings. |
| 400 | `ITEM_LIFECYCLE_FILTER_INVALID` | `lifecycle` is not `active`, `all`, or `retired`. |
| 400 | `HIERARCHY_PAGE_INVALID` | `offset` or `limit` is not a whole number in range (`params.max` is 200). |
| 400 | `HIERARCHY_QUERY_INVALID` | `empty` is not `include`, or is given for the Location grouping. |
| 400 | `HIERARCHY_NODE_INVALID` | `node` is missing, malformed, not normalized, a key of another grouping (a nested key in the other order, an Uncontained items group outside Location), or repeated more than 25 times in `branches` (`params.max`). |
| 400 | `HIERARCHY_SEARCH_INVALID` | `q` is missing, blank, or longer than 200 characters (`params.max`). |
| 404 | `HIERARCHY_NODE_NOT_FOUND` | The node has no items in this view: deleted, moved away, retired, or part of a damaged cycle. |

A client that receives `404` for a node it had listed should treat its cached pages as stale.

## Projection rules

- **Location.** A top-level item belongs to the location of its own saved text, trimmed and case
  folded (Unicode `toLowerCase`, so `Гараж` and `ГАРАЖ` are one location); empty, blank, or unset
  text is No location. Everything inside a top-level item stays in its branch, so a nested item's own
  saved location never moves it — its effective location is always its branch's. Containers come
  first in a location, then the Uncontained items group. Saved text is never rewritten.
- **Category.** An item is under its direct container only when the container has the same category
  and is in the view; otherwise it is a root of its own category. No relation is inferred across a
  container of another category, and every item appears exactly once.
- **Location → Category and Category → Location.** Every item belongs to exactly one nested group:
  that of its effective location (the outermost container's saved text, normalized as above; never a
  nested item's own text) and its category id. Within the group the Category rule applies, so an item
  is under its direct container only when both share the category; a container and its contents
  always share the effective location, so such a parent is always in the same group. A container of
  another category stays `stored_in` metadata, no container is duplicated, and no skipped parent is
  inferred. There are no Uncontained items groups. A location is named and ordered as in the
  Location grouping, by the top-level items of the whole view, at either level; No location is last
  among locations. Counts are real items only: a nested group counts its items, an outer group the
  items of its nested groups, and `total_items` the view.
- **Lifecycle.** Only items of the chosen lifecycle are listed or counted. A container and its
  contents always share one status, so each view is a complete forest.
- **Damaged cycles**, which the API cannot create, are neither listed, counted, nor matched, and no
  read loops over them.

## Reuse

| Need | Use |
| --- | --- |
| Hierarchy, all four groupings and both views | `groups`, `children`, `branches`, `search` (this API). |
| Category summary with counts, empty categories included (#118) | `groups?group=category&empty=include&lifecycle=…` |
| Items of one category as a tree (#118) | `children?group=category&node=category:<id>` and then `item:<id>` nodes. |
| All members of one category, flat (#118) | `GET /api/items?categoryId=<id>&lifecycle=…&pageSize=…`; its `pagination.total` equals the category's `item_count` from `groups` for the same lifecycle, and its pages list every member once, nested ones included. |
| A flat, filtered, sorted item index | `GET /api/items` with its filters, unchanged — this API does not duplicate it. |
| One item's details or photos | `GET /api/items/:id`, `GET /api/photos/:id`. |
| The whole flat forest at once (legacy) | `GET /api/items/hierarchy` — kept for compatibility; the Hierarchy page no longer uses it. |

Implications for drag-and-drop moves in the Location grouping (#83): only the physical Location
grouping can be a move target — Category and the two-level groupings stay read-only; a location or Uncontained items key identifies where something is
shown, never a value to store, so a drop resolves to an item id (`parent_item_id`) or a location
text edit through the existing item routes. After a move the client drops its cached pages, as it
does after any other write.

## Implementation

- `server/src/repositories/hierarchyRepository.js` holds the SQL. Group summaries walk the forest
  once from the roots with a recursive CTE (which also keeps damaged cycles out) and aggregate in the
  same statement; a page of children reads only `parent_item_id = ?` through its index; item nodes,
  ancestor chains, and search candidates are read for a whole page at once through `json_each` id
  lists; and a batch of branches reads the first page of every item parent, or of every location,
  in one statement ranked with `ROW_NUMBER() OVER (PARTITION BY …)`. No read issues a statement per item, per location, or per page row, and the number of
  statements per request does not grow with the inventory.
- The two-level groupings add `pairSummaries()`, one aggregate per saved top-level location
  spelling and category (the whole forest for the groups and the search; only the branches of one
  location, or only the items of one category walked up to their top-level item, for one outer
  group), and `pairRoots()`, which ranks the category roots of one or several nested groups with
  `ROW_NUMBER()` and counts them with `COUNT(*) OVER` in one statement. A nested group's page stays
  within its outer group and never walks the whole forest: in Location → Category it walks down from
  the top-level items of its location, in Category → Location up from the category roots of its
  category to their top-level item.
- `server/src/services/hierarchyService.js` validates the query, normalizes and names locations in
  JavaScript (SQLite folds only ASCII letters), applies the projection rules, and builds keys, pages,
  and paths. It is shared by the server routes in `server/src/routes/itemRoutes.js` and the demo's
  in-browser services.
- `shared/hierarchyKeys.js` builds and parses keys and holds the ordering helpers used by both sides.
- `scripts/hierarchy-benchmark.mjs` builds deterministic synthetic inventories and measures this API,
  the legacy endpoint, and the page in a browser; see
  [the change record](../changes/2026-12-16-scalable-hierarchy-data.md) for the numbers.

## Verification

`test/hierarchy.test.js` covers keys and their validation, item node fields against the item list,
pagination boundaries with equal names, the Uncontained items group as the last child, batches of
branches equal to their single pages in both groupings, every invalid
parameter and its code, lifecycle counts and empty categories, search pages without loss or
repetition, a fixed number of statements per read at two inventory sizes with nothing written,
damaged cycles, the item list of each category paging through exactly the members its summary
counts in every lifecycle view (#118), the two-level groupings (keys, a category spread across
locations and a location holding several categories, case-variant category names, effective and
nested saved locations, cross-category containers, same-category nesting, No location, counts that
add up and match the Category and Location summaries, search at both levels with full paths, paging
and batches equal to single pages, every refused key, a fixed statement count with no forest walk
for a nested page, and an independent derivation from the flat endpoint in three lifecycle views
with searches), parity of both groupings, three lifecycles, and several searches with the previous
whole-inventory projection on a synthetic inventory, and access over HTTP for an Admin, a Viewer,
and an `inventory:read` token. `test/auth.test.js` reads the routes as a Viewer.
