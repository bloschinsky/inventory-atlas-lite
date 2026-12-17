import { ROOT } from '../../shared/hierarchyKeys.js';
import { PAGE_SIZE } from './hierarchySource.js';

/*
  The rows of the Hierarchy page, shared by the Tree and Graph views. The server owns both projections
  (see server/src/services/hierarchyService.js); these rules only walk what was loaded, so neither
  view knows which grouping it shows or which branches are still on the server.

  Every row is a node under the row of its parent: a group (`location` or `category`), a location's
  `uncontained` group, or an `item`. A branch that is open but not complete ends in one status row:
  `loading`, `error` (with Retry), or `more` (its next page). Keys are the API's typed node keys;
  a status row has a key of its own, see statusKey().
*/
export { ROOT };

/*
  The key of the status row of branch `key`. Row keys identify Tree rows and Graph nodes and edges, so
  it must never equal a node key: a node key is `inventory` or starts with a `location:`,
  `category:`, or `item:` segment, and location text may hold any character (a location
  `Garage#more` is a node of its own), so a suffix on the branch key could collide. The `status:`
  type is no node type, and parseNodeKey() refuses it.
*/
export const statusKey = (type, key) => `status:${type}/${key}`;

// The i18n key part of a grouping (`location-category` -> `locationCategory`).
export const groupingText = group => group.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());

// What expanding a node lists: the API's count of its children in this projection.
const childTotal = node => (node.type === 'item' ? node.content_count : node.child_count);

/*
  The rows of a projection, walked from a node down through its open branches; see visibleRows().
  Walking stops once `limit` rows are listed, and `truncated` then says that some open rows were left
  out. Rows come in tree order (a parent before its children), so any first part of them is still a
  whole tree.
*/
function projection(view, expanded, search, limit) {
  const rows = [];
  let truncated = false;
  const nodeOf = key => search?.nodes.get(key) ?? view.node(key);
  const add = row => {
    if (rows.length >= limit) { truncated = true; return false; }
    rows.push(row);
    return true;
  };

  // The status row of an open branch that is not complete, if any. `extra` are its unloaded children
  // already shown as the path to a match, which the next pages may bring again but never count twice.
  const status = (key, branch, total, depth, extra = 0) => {
    const base = { branchKey: key, parent: key, depth, total, loaded: (branch?.keys.length ?? 0) + extra };
    if (!branch || branch.status === 'idle' || branch.status === 'loading') {
      add({ ...base, key: statusKey('loading', key), type: 'loading', requested: branch?.status === 'loading' });
    } else if (branch.status === 'error') {
      add({ ...base, key: statusKey('error', key), type: 'error', error: branch.error });
    } else if (base.loaded < total) {
      add({ ...base, key: statusKey('more', key), type: 'more', remaining: total - base.loaded });
    }
  };

  /*
    `full` is true below a search match, where every child is listed as when browsing. With a search,
    a node on the path to a match lists only the children leading to matches; a match (or a node
    below one) lists its loaded pages and then any further children on the path to a match that
    those pages do not hold yet, so every match of the result shows without loading unrelated pages.
  */
  const walk = (key, parent, depth, group, full) => {
    if (truncated) return;
    const node = nodeOf(key);
    if (!node) return;
    const isGroup = node.type === 'location' || node.type === 'category';
    const own = isGroup ? node : group;
    const complete = !search || full || search.matches.has(key);
    const branch = complete ? view.branch(key) : null;
    const path = search?.children.get(key) ?? [];
    let children = path;
    let extra = 0;
    if (complete) {
      const loaded = branch?.keys ?? [];
      const listed = new Set(loaded);
      const beyond = path.filter(child => !listed.has(child));
      children = beyond.length ? [...loaded, ...beyond] : loaded;
      extra = beyond.length;
    }
    const total = complete ? childTotal(node) : children.length;
    const open = expanded.has(key) && total > 0;
    // A match, or a node on the path to one, is part of the search result itself.
    const required = Boolean(search) && (search.matches.has(key) || search.children.has(key));
    const row = { key, type: node.type, node, group: own, depth, parent, childCount: total, expanded: open, within: full, required };
    if (node.type === 'item') Object.assign(row, { item: node, contentCount: node.content_count, storedIn: node.stored_in });
    else if (node.type !== 'uncontained') row.itemCount = node.item_count;
    // A group nested in another one (Location → Category, Category → Location) is named with it.
    if (isGroup && group) row.outer = group;
    if (!add(row) || !open) return;
    for (const child of children) walk(child, key, depth + 1, own, complete && Boolean(search));
    if (complete) status(key, branch, total, depth + 1, extra);
  };

  return { rows, walk, status, isTruncated: () => truncated };
}

/*
  The rows currently on screen, in order, with their depth and the key of the row they sit in (ROOT
  for the group level). `view` is a hierarchySource context; `expanded` the opened keys. Only open
  branches are walked, so collapsed descendants are never rendered. A branch that is open but not
  complete ends in one status row, the group level as well once its first page is shown, so a failed
  or further page of groups always keeps its Retry or Show more. With a `search` result only the
  matches and their paths are listed (see walk above). At most `limit` rows are returned; the array's
  `truncated` property says whether open rows were left out. With a search, the matches and their
  paths come first: the rows a limit leaves out are the other contents of matches, never a match,
  unless the matches and their paths alone pass the limit; `shownMatches` then says how many of the
  loaded matches are shown.
*/
export function visibleRows(view, expanded, search = null, { limit = Infinity } = {}) {
  if (search) {
    // The whole result is walked (it holds only cached rows and the result's paths), then cut.
    const { rows, walk } = projection(view, expanded, search, Infinity);
    for (const key of search.children.get(ROOT) ?? []) walk(key, ROOT, 0, null, false);
    return withinLimit(rows, search, limit);
  }
  const { rows, walk, status, isTruncated } = projection(view, expanded, search, limit);
  const root = view.branch(ROOT);
  for (const key of root?.keys ?? []) walk(key, ROOT, 0, null, false);
  if (root?.keys.length && !isTruncated()) status(ROOT, root, root.total, 0);
  // Not enumerable, so the rows still compare and spread as a plain list.
  return Object.defineProperty(rows, 'truncated', { value: isTruncated() });
}

/*
  The search rows that fit `limit`: every match and path row first (in tree order, the first ones if
  they alone pass the limit), then the other rows in tree order while room is left. A path row's
  parent is a path row, and the other rows kept are the first ones in tree order, so every row kept
  still has its parent: the result is a whole tree in the same order.
*/
function withinLimit(rows, search, limit) {
  const matchesIn = list => list.reduce((count, row) => count + (row.required && search.matches.has(row.key) ? 1 : 0), 0);
  const total = matchesIn(rows);
  let kept = rows;
  if (rows.length > limit) {
    const keep = new Set(rows.filter(row => row.required).slice(0, limit));
    let room = limit - keep.size;
    for (const row of rows) {
      if (room <= 0) break;
      if (!row.required) { keep.add(row); room -= 1; }
    }
    kept = rows.filter(row => keep.has(row));
  }
  const shown = kept === rows ? total : matchesIn(kept);
  return Object.defineProperties(kept, {
    truncated: { value: kept.length < rows.length },
    shownMatches: { value: shown },
    hiddenMatches: { value: total - shown }
  });
}

/*
  How many rows a status row may still add once its branch answers: a loading or failed branch its
  first page and a Show more row, a further page its next page. Cached contents are counted exactly
  by the rows themselves; this bounds only what is not loaded yet.
*/
export function pendingGrowth(row) {
  const left = row.total - row.loaded;
  if (row.type === 'more') return Math.min(left, PAGE_SIZE);
  if (row.type !== 'loading' && row.type !== 'error') return 0;
  return Math.min(left, PAGE_SIZE) + (left > PAGE_SIZE ? 1 : 0) - 1;
}

// The rows shown now plus what their loading branches may still add.
export const rowsWithPending = rows => rows.length + rows.reduce((sum, row) => sum + (row.type === 'loading' ? pendingGrowth(row) : 0), 0);

/*
  How many rows opening the closed `row` adds below it, counted on the cached data with every open
  branch below it (a cached branch with several pages, and descendants left open, count in full),
  plus what its loading branches may still add. Used to refuse or bound an opening before it is made.
*/
export function openingGrowth(view, expanded, search, row) {
  const opened = new Set(expanded).add(row.key);
  const { rows, walk } = projection(view, opened, search, Infinity);
  walk(row.key, row.parent, row.depth, row.group, row.within);
  return rowsWithPending(rows) - 1;
}

/*
  The name a row is announced by, for its expand/collapse button; `t` is the vue-i18n translate
  function. A nested group names its outer group too, because one category (or location) appears
  under many locations (or categories): *Photography — Garage*.
*/
export function rowName(row, t) {
  if (row.type === 'item') return row.item.name;
  const name = row.group.name ?? t('hierarchy.noLocation');
  if (row.type === 'uncontained') return t('hierarchy.uncontainedIn', { location: name });
  return row.outer ? t('hierarchy.groupIn', { name, group: row.outer.name ?? t('hierarchy.noLocation') }) : name;
}

// The visible name of a group row: its own name only, since it is drawn under its outer group.
export const groupLabel = (row, t) => row.group.name ?? t('hierarchy.noLocation');

/*
  The secondary line of an item row: Retired for a retired item, the category (redundant under a
  category group at either level, so left out there), the effective location and Specific location,
  and the physical container the projection does not already show as the parent.
*/
export function itemMeta(row, t) {
  const { item, group, storedIn } = row;
  return [item.lifecycle_status === 'retired' ? t('lifecycle.statuses.retired') : null,
    group.category_id !== undefined ? null : item.category_name, item.effective_location, item.effective_location_detail,
    storedIn ? t('hierarchy.storedIn', { name: storedIn.name }) : null].filter(Boolean).join(' · ');
}
