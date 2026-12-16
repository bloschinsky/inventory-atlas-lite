import { ROOT } from '../../shared/hierarchyKeys.js';

/*
  The rows of the Hierarchy page, shared by the Tree and Graph views. The server owns both projections
  (see server/src/services/hierarchyService.js); these rules only walk what was loaded, so neither
  view knows which grouping it shows or which branches are still on the server.

  Every row is a node under the row of its parent: a group (`location` or `category`), a location's
  `uncontained` group, or an `item`. A branch that is open but not complete ends in one status row:
  `loading`, `error` (with Retry), or `more` (its next page). Keys are the API's typed node keys.
*/
export { ROOT };

// What expanding a node lists: the API's count of its children in this projection.
const childTotal = node => (node.type === 'item' ? node.content_count : node.child_count);

/*
  The rows currently on screen, in order, with their depth and the key of the row they sit in (ROOT
  for the group level). `view` is a hierarchySource context; `expanded` the opened keys. Only open
  branches are walked, so collapsed descendants are never rendered. With a `search` result, a node on
  the path to a match lists only the children leading to matches, while a match and everything below
  it (and a matching group) list their loaded children in full, as when browsing.
*/
export function visibleRows(view, expanded, search = null) {
  const rows = [];
  const nodeOf = key => search?.nodes.get(key) ?? view.node(key);

  // The status row of an open branch that is not complete, if any.
  const status = (key, branch, total, depth) => {
    if (!branch || branch.status === 'idle' || branch.status === 'loading') {
      rows.push({ key: `${key}#loading`, type: 'loading', branchKey: key, parent: key, depth, requested: branch?.status === 'loading' });
    } else if (branch.status === 'error') {
      rows.push({ key: `${key}#error`, type: 'error', branchKey: key, parent: key, depth, error: branch.error });
    } else if (branch.keys.length < total) {
      rows.push({ key: `${key}#more`, type: 'more', branchKey: key, parent: key, depth, remaining: total - branch.keys.length });
    }
  };

  const walk = (key, parent, depth, group, full) => {
    const node = nodeOf(key);
    if (!node) return;
    const own = node.type === 'location' || node.type === 'category' ? node : group;
    // Below a match (or a matching group) every child is shown, exactly as when browsing.
    const complete = !search || full || search.matches.has(key);
    const branch = complete ? view.branch(key) : null;
    const children = complete ? branch?.keys ?? [] : search.children.get(key) ?? [];
    const total = complete ? childTotal(node) : children.length;
    const open = expanded.has(key) && total > 0;
    const row = { key, type: node.type, node, group: own, depth, parent, childCount: total, expanded: open };
    if (node.type === 'item') Object.assign(row, { item: node, contentCount: node.content_count, storedIn: node.stored_in });
    else if (node.type !== 'uncontained') row.itemCount = node.item_count;
    rows.push(row);
    if (!open) return;
    for (const child of children) walk(child, key, depth + 1, own, complete && Boolean(search));
    if (complete) status(key, branch, total, depth + 1);
  };

  if (search) {
    for (const key of search.children.get(ROOT) ?? []) walk(key, ROOT, 0, null, false);
    return rows;
  }
  const root = view.branch(ROOT);
  for (const key of root?.keys ?? []) walk(key, ROOT, 0, null, false);
  if (root?.status === 'ready') status(ROOT, root, root.total, 0);
  return rows;
}

// The name a row is announced by, for its expand/collapse button; `t` is the vue-i18n translate function.
export function rowName(row, t) {
  if (row.type === 'item') return row.item.name;
  const name = row.group.name ?? t('hierarchy.noLocation');
  return row.type === 'uncontained' ? t('hierarchy.uncontainedIn', { location: name }) : name;
}

/*
  The secondary line of an item row: Retired for a retired item, the category (redundant under a
  category, so left out there), the effective location and Specific location, and the physical
  container the projection does not already show as the parent.
*/
export function itemMeta(row, t) {
  const { item, group, storedIn } = row;
  return [item.lifecycle_status === 'retired' ? t('lifecycle.statuses.retired') : null,
    group.type === 'category' ? null : item.category_name, item.effective_location, item.effective_location_detail,
    storedIn ? t('hierarchy.storedIn', { name: storedIn.name }) : null].filter(Boolean).join(' · ');
}
