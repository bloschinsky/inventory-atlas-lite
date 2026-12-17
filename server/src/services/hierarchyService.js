import { httpError } from '../httpError.js';
import { presentLocation, readLifecycleFilter } from './itemService.js';
import {
  GROUPINGS, ROOT, categoryKey, compareItems, foldSearch, itemKey, locationDisplayName, locationKey, normalizeLocation,
  pairKey, parseNodeKey, uncontainedKey
} from '../../../shared/hierarchyKeys.js';

/*
  The shared read-only inventory browsing API: the Location, Category, Location → Category, and
  Category → Location projections of the Hierarchy page, served in bounded pages instead of one
  download of every item. The server owns every projection rule, count, and search; the browser only
  caches and expands what it was sent.

  Location: Inventory -> Location -> top-level containers, then that location's Uncontained items ->
  contents at any depth. A top-level item belongs to the location of its saved text, normalized
  (trimmed, case folded); everything inside it stays in its branch, so its effective location is
  always the branch's. Category: Inventory -> Category -> items without a same-category direct
  container -> their same-category contents; another category's container is only metadata.

  The two-level groupings nest both virtual levels, in either order, above the Category rules:
  Inventory -> Location -> Category (or Category -> Location) -> the category roots of that pair ->
  their same-category contents. An item belongs to the pair of its effective location and its
  category. A container and its contents always share the effective location, so a same-category
  parent is always in the same pair and the item levels are exactly the Category projection's,
  split by location.

  Every response carries `snapshot`, the database identity and its last modification, so a client
  can tell that pages it cached were read from data that has changed since.
*/

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;
export const MAX_SEARCH_LENGTH = 200;
export const MAX_BRANCHES = 25;

const COUNT = /^\d{1,9}$/;
function readPage(query) {
  const read = (value, fallback, min, max) => {
    if (value === undefined || value === '') return fallback;
    if (typeof value !== 'string' || !COUNT.test(value) || Number(value) < min || Number(value) > max) {
      throw httpError(400, 'HIERARCHY_PAGE_INVALID', { max: MAX_PAGE_SIZE });
    }
    return Number(value);
  };
  return { limit: read(query.limit, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE), offset: read(query.offset, 0, 0, 999999999) };
}

function readGroup(value) {
  if (value === undefined || value === '') return 'location';
  if (!GROUPINGS.includes(value)) throw httpError(400, 'HIERARCHY_GROUP_INVALID');
  return value;
}

const pageOf = (offset, limit, total) => ({ offset, limit, total, has_more: offset + limit < total });

// Group order: named locations or categories by name, No location last, the key breaking ties.
const byName = (a, b) => (a.name === null) - (b.name === null) || (a.name ?? '').localeCompare(b.name ?? '') || (a.key < b.key ? -1 : 1);
const positioned = list => {
  list.sort(byName).forEach((entry, position) => { entry.position = position; });
  return list;
};

// The groupings nesting a Location and a Category level; their item levels follow the Category rules.
const TWO_LEVEL = ['location-category', 'category-location'];
// The group level directly under Inventory in each grouping.
const OUTER = { location: 'location', category: 'category', 'location-category': 'location', 'category-location': 'category' };
// Item contents are listed by category in every grouping but Location.
const byCategory = group => group !== 'location';
// A group node of a two-level grouping as the API sends it: its entry without the service's own fields.
function twoLevelNode(entry) {
  const node = { ...entry };
  for (const internal of ['children', 'normalized', 'id']) delete node[internal];
  return node;
}

export class HierarchyService {
  constructor({ hierarchyRepository, categoryRepository, databaseMetadataRepository }) {
    this.repository = hierarchyRepository;
    this.categories = categoryRepository;
    this.metadata = databaseMetadataRepository;
  }

  snapshot() {
    const row = this.metadata.get();
    return row ? `${row.database_uuid}:${row.last_updated_at}` : null;
  }

  /*
    The locations of a view, sorted, with the saved spellings each one stands for. With `counts` they
    carry every item of their branches (one walk of the forest); without, only their top-level items.
  */
  locations(lifecycle, counts) {
    const groups = new Map();
    for (const row of counts ? this.repository.locationSummaries(lifecycle) : this.repository.rootLocations(lifecycle)) {
      const normalized = normalizeLocation(row.location);
      if (!groups.has(normalized)) {
        groups.set(normalized, { normalized, spellings: [], includeNull: false, names: new Map(), item_count: 0, root_count: 0, leaf_count: 0 });
      }
      const group = groups.get(normalized);
      if (row.location === null) group.includeNull = true;
      else group.spellings.push(row.location);
      const spelling = row.location?.trim();
      if (spelling) group.names.set(spelling, (group.names.get(spelling) || 0) + row.root_count);
      group.item_count += row.item_count ?? 0;
      group.root_count += row.root_count;
      group.leaf_count += row.leaf_count;
    }
    const sorted = [...groups.values()].map(group => ({ ...group, key: locationKey(group.normalized), name: locationDisplayName(group.names) }))
      .sort(byName);
    sorted.forEach((group, position) => { group.position = position; });
    return sorted;
  }

  // The categories of a view, sorted; `includeEmpty` keeps the categories without items in it.
  categoryGroups(lifecycle, includeEmpty) {
    const counts = new Map(this.repository.categorySummaries(lifecycle).map(row => [row.category_id, row]));
    const sorted = this.categories.listNames()
      .filter(category => includeEmpty || counts.has(category.id))
      .map(category => ({
        key: categoryKey(category.id), id: category.id, name: category.name,
        item_count: counts.get(category.id)?.item_count ?? 0, root_count: counts.get(category.id)?.root_count ?? 0
      }))
      .sort(byName);
    sorted.forEach((group, position) => { group.position = position; });
    return sorted;
  }

  groupList(group, lifecycle, { counts = true, includeEmpty = false } = {}) {
    if (TWO_LEVEL.includes(group)) return this.pairGroups(group, lifecycle);
    return group === 'location' ? this.locations(lifecycle, counts) : this.categoryGroups(lifecycle, includeEmpty);
  }

  /*
    The groups of a two-level grouping, sorted, each with its sorted `children`: the (location,
    category) pairs that hold items in this view. Locations are named and ordered as in the Location
    grouping (by the top-level items of the whole view, No location last), so one location has the
    same name at either level; categories by id and name. A pair counts the items of its category
    whose effective location it is; an outer group the items of all its pairs; `child_count` is what
    expanding a group lists. `scope` is pairSummaries()'s: the groups of one outer group only.
  */
  pairGroups(group, lifecycle, scope = null) {
    const locations = new Map(this.locations(lifecycle, false).map(entry => [entry.normalized, entry]));
    const categories = new Map(this.categories.listNames().map(category => [category.id, category]));
    const pairs = new Map();
    for (const row of this.repository.pairSummaries(lifecycle, scope)) {
      const normalized = normalizeLocation(row.location);
      const key = pairKey(group, normalized, row.category_id);
      if (!pairs.has(key)) pairs.set(key, { normalized, id: row.category_id, item_count: 0, root_count: 0 });
      const pair = pairs.get(key);
      pair.item_count += row.item_count;
      pair.root_count += row.root_count;
    }
    const locationFirst = group === 'location-category';
    const outer = new Map();
    for (const [key, pair] of pairs) {
      const location = { key: locationKey(pair.normalized), name: locations.get(pair.normalized)?.name ?? null };
      const category = { key: categoryKey(pair.id), name: categories.get(pair.id)?.name ?? '' };
      const parent = locationFirst ? location : category;
      if (!outer.has(parent.key)) {
        outer.set(parent.key, {
          key: parent.key, type: OUTER[group], ...(locationFirst ? {} : { category_id: pair.id }), name: parent.name,
          item_count: 0, child_count: 0, normalized: pair.normalized, id: pair.id, children: []
        });
      }
      const entry = outer.get(parent.key);
      entry.item_count += pair.item_count;
      entry.child_count += 1;
      entry.children.push({
        key, type: locationFirst ? 'category' : 'location', category_id: pair.id, location_key: location.key, parent_key: parent.key,
        name: (locationFirst ? category : location).name, item_count: pair.item_count, child_count: pair.root_count,
        normalized: pair.normalized, id: pair.id
      });
    }
    const sorted = positioned([...outer.values()]);
    for (const entry of sorted) positioned(entry.children);
    return sorted;
  }

  // A group node as the API sends it; `child_count` is what expanding it lists.
  static groupNode(group) {
    if (group.children || group.parent_key) return twoLevelNode(group);
    if (group.normalized !== undefined) {
      return {
        key: group.key, type: 'location', name: group.name, item_count: group.item_count,
        child_count: group.root_count - group.leaf_count + (group.leaf_count ? 1 : 0), position: group.position
      };
    }
    return {
      key: group.key, type: 'category', category_id: group.id, name: group.name, item_count: group.item_count,
      child_count: group.root_count, position: group.position
    };
  }

  static uncontainedNode(group) {
    return { key: uncontainedKey(group.normalized), type: 'uncontained', location_key: group.key, child_count: group.leaf_count };
  }

  /*
    An item node as the API sends it. `content_count` is what expanding it lists in this projection;
    `children_count` its physical contents. `stored_in` names the direct container when the projection
    does not show it as the parent, which every projection but Location does.
  */
  static itemNode(row, group) {
    const sameCategoryParent = row.parent_id !== null && row.parent_in_view && row.parent_category_id === row.category_id;
    return {
      key: itemKey(row.id), type: 'item', id: row.id, uuid: row.uuid, name: row.name, parent_id: row.parent_id,
      category_id: row.category_id, category_name: row.category_name, lifecycle_status: row.lifecycle_status, thumbnail_id: row.thumbnail_id,
      effective_location: presentLocation(row.root_location), effective_location_detail: presentLocation(row.root_location_detail),
      children_count: row.children_count,
      content_count: byCategory(group) ? row.category_children_count : row.children_count,
      stored_in: byCategory(group) && row.parent_id !== null && !sameCategoryParent
        ? { id: row.parent_id, uuid: row.parent_uuid, name: row.parent_name } : null
    };
  }

  // The item nodes of the given ids in that order; items of a damaged cycle (no root) are left out.
  itemNodes(ids, group, lifecycle) {
    const rows = new Map(this.repository.nodes(ids, lifecycle).map(row => [row.id, row]));
    return ids.map(id => rows.get(id)).filter(row => row?.root_id != null).map(row => HierarchyService.itemNode(row, group));
  }

  read(query) {
    return { group: readGroup(query.group), lifecycle: readLifecycleFilter(query.lifecycle) };
  }

  /*
    The top-level groups of a projection with their item counts and the total of the view. With
    `empty=include`, Category lists every category, including those without items in this view (the
    catalog of an immersive drawer wall); the Hierarchy page leaves them out, as it leaves out
    locations no item uses.
  */
  groups(query = {}) {
    const { group, lifecycle } = this.read(query);
    const { limit, offset } = readPage(query);
    if (![undefined, '', 'omit', 'include'].includes(query.empty)) throw httpError(400, 'HIERARCHY_QUERY_INVALID');
    const groups = this.groupList(group, lifecycle, { includeEmpty: group === 'category' && query.empty === 'include' });
    return {
      group, lifecycle, snapshot: this.snapshot(), node: ROOT,
      total_items: groups.reduce((total, entry) => total + entry.item_count, 0),
      nodes: groups.slice(offset, offset + limit).map(HierarchyService.groupNode),
      page: pageOf(offset, limit, groups.length)
    };
  }

  /*
    One page of the direct children of `node` in the projection, in sibling order (name without case,
    then id); a Location lists its containers, then its Uncontained items group last. The parent must
    exist in this view and belong to this projection: an unknown key is refused, and a node that is
    gone is not found, so a client knows its cached branch is stale.
  */
  children(query = {}) {
    const { group, lifecycle } = this.read(query);
    const page = readPage(query);
    const parsed = parseNodeKey(query.node);
    if (!parsed) throw httpError(400, 'HIERARCHY_NODE_INVALID');
    if (parsed.type === 'root') return { ...this.groups({ ...query, empty: undefined }), total_items: undefined };
    HierarchyService.checkNode(parsed, group);
    const snapshot = this.snapshot();
    const answer = (nodes, total) => ({ group, lifecycle, snapshot, node: query.node, nodes, page: pageOf(page.offset, page.limit, total) });

    if (TWO_LEVEL.includes(group) && parsed.type !== 'item') {
      if (parsed.type !== 'pair') {
        const [outer] = this.pairGroups(group, lifecycle, this.outerScope(parsed, lifecycle));
        if (!outer) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
        return answer(outer.children.slice(page.offset, page.offset + page.limit).map(HierarchyService.groupNode), outer.children.length);
      }
      const slot = this.pairSlot(parsed, lifecycle);
      let rows = this.repository.pairRoots({ slots: [slot], lifecycle, from: OUTER[group], ...page });
      // A page past the end has no rows to carry the total, so the first one is read for it.
      if (!rows.length && page.offset) rows = this.repository.pairRoots({ slots: [slot], lifecycle, from: OUTER[group], limit: 1 }).map(row => ({ ...row, id: null }));
      if (!rows.length) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
      return answer(this.itemNodes(rows.map(row => row.id).filter(Boolean), group, lifecycle), rows[0].total);
    }

    if (parsed.type === 'location' || parsed.type === 'uncontained') {
      const location = this.locations(lifecycle, false).find(entry => entry.normalized === parsed.location);
      if (!location) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
      const roots = { spellings: location.spellings, includeNull: location.includeNull, lifecycle };
      if (parsed.type === 'uncontained') {
        if (!location.leaf_count) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
        const ids = this.repository.pageLocationRoots({ ...roots, leaves: true, ...page });
        return answer(this.itemNodes(ids, group, lifecycle), location.leaf_count);
      }
      const branches = location.root_count - location.leaf_count;
      const ids = page.offset < branches ? this.repository.pageLocationRoots({ ...roots, leaves: false, ...page }) : [];
      const nodes = this.itemNodes(ids, group, lifecycle);
      // The Uncontained items group follows the last container, on whichever page reaches it.
      if (location.leaf_count && page.offset <= branches && page.offset + page.limit > branches) nodes.push(HierarchyService.uncontainedNode(location));
      return answer(nodes, branches + (location.leaf_count ? 1 : 0));
    }

    if (parsed.type === 'category') {
      if (!this.categories.findById(parsed.id)) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
      const { ids, total } = this.repository.pageCategoryRoots({ categoryId: parsed.id, lifecycle, ...page });
      return answer(this.itemNodes(ids, group, lifecycle), total);
    }

    const [parent] = this.itemNodes([parsed.id], group, lifecycle);
    if (!parent) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
    const { ids, total } = this.repository.pageChildren({ parentId: parsed.id, sameCategory: byCategory(group), lifecycle, ...page });
    return answer(this.itemNodes(ids, group, lifecycle), total);
  }

  // Refuses a key that is not a node of this grouping: a group of another grouping, or a pair in the other order.
  static checkNode(parsed, group) {
    const fits = parsed.type === 'item'
      || (parsed.type === 'pair' ? parsed.group === group
        : parsed.type === 'uncontained' ? group === 'location' : OUTER[group] === parsed.type);
    if (!fits) throw httpError(400, 'HIERARCHY_NODE_INVALID');
  }

  // The pairSummaries() scope that reads only one outer group of a two-level grouping.
  outerScope(parsed, lifecycle) {
    if (parsed.type === 'category') return { categoryId: parsed.id };
    const location = this.locations(lifecycle, false).find(entry => entry.normalized === parsed.location);
    if (!location) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
    return { spellings: location.spellings, includeNull: location.includeNull };
  }

  // The pairRoots() slot of a pair key, with the saved spellings of its location in this view.
  pairSlot(parsed, lifecycle, slot = 0, locations = null) {
    const location = (locations ?? this.locations(lifecycle, false)).find(entry => entry.normalized === parsed.location);
    if (!location) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
    return { slot, categoryId: parsed.id, spellings: location.spellings, includeNull: location.includeNull };
  }

  /*
    The first page of several branches at once (repeated `node`, at most MAX_BRANCHES), for opening
    many branches together such as Expand all. Each branch is answered exactly as `children` answers
    its first page. The item branches are read together, so the statements do not grow with their
    number; a location or category node is read as `children` reads it. A node that is gone makes the
    whole answer not found, like `children`.
  */
  branches(query = {}) {
    const { group, lifecycle } = this.read(query);
    const { limit } = readPage({ limit: query.limit });
    const keys = typeof query.node === 'string' ? [query.node] : query.node;
    if (!Array.isArray(keys) || !keys.length || keys.length > MAX_BRANCHES || keys.some(key => typeof key !== 'string')) {
      throw httpError(400, 'HIERARCHY_NODE_INVALID', { max: MAX_BRANCHES });
    }
    const unique = [...new Set(keys)];
    const parsed = unique.map(key => [key, parseNodeKey(key)]);
    if (parsed.some(([, node]) => !node)) throw httpError(400, 'HIERARCHY_NODE_INVALID', { max: MAX_BRANCHES });
    for (const [, node] of parsed) if (node.type !== 'root') HierarchyService.checkNode(node, group);
    const items = parsed.filter(([, node]) => node.type === 'item').map(([, node]) => node.id);
    const parents = new Map(this.itemNodes(items, group, lifecycle).map(node => [node.id, node]));
    if (parents.size < items.length) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
    const rows = this.repository.firstChildren({ parentIds: items, sameCategory: byCategory(group), lifecycle, limit });
    const nodes = new Map(this.itemNodes(rows.map(row => row.id), group, lifecycle).map(node => [node.id, node]));
    const byParent = new Map(items.map(id => [id, { ids: [], total: 0 }]));
    for (const row of rows) {
      const entry = byParent.get(row.parent_id);
      entry.ids.push(row.id);
      entry.total = row.total;
    }
    const placed = TWO_LEVEL.includes(group) ? this.twoLevelBranches(parsed, group, lifecycle, limit) : this.locationBranches(parsed, group, lifecycle, limit);
    const branches = parsed.map(([key, node]) => {
      if (placed.has(key)) return { node: key, ...placed.get(key) };
      if (node.type !== 'item') {
        const answer = this.children({ group, lifecycle, node: key, limit: String(limit) });
        return { node: key, nodes: answer.nodes, page: answer.page };
      }
      const { ids, total } = byParent.get(node.id);
      return { node: key, nodes: ids.map(id => nodes.get(id)).filter(Boolean), page: pageOf(0, limit, total) };
    });
    return { group, lifecycle, snapshot: this.snapshot(), branches };
  }

  /*
    The first pages of the group nodes of a two-level batch: the outer groups from one summary of the
    whole view, the pairs with one pairRoots() statement for all of them. A group that is gone makes
    the whole answer not found, as in children().
  */
  twoLevelBranches(parsed, group, lifecycle, limit) {
    const answers = new Map();
    const outer = parsed.filter(([, node]) => node.type === 'location' || node.type === 'category');
    if (outer.length) {
      const groups = new Map(this.pairGroups(group, lifecycle).map(entry => [entry.key, entry]));
      for (const [key] of outer) {
        const entry = groups.get(key);
        if (!entry) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
        answers.set(key, { nodes: entry.children.slice(0, limit).map(HierarchyService.groupNode), page: pageOf(0, limit, entry.children.length) });
      }
    }
    const pairs = parsed.filter(([, node]) => node.type === 'pair');
    if (pairs.length) {
      const locations = this.locations(lifecycle, false);
      const slots = pairs.map(([, node], slot) => this.pairSlot(node, lifecycle, slot, locations));
      const found = pairs.map(() => ({ ids: [], total: 0 }));
      for (const row of this.repository.pairRoots({ slots, lifecycle, from: OUTER[group], limit })) {
        found[row.slot].ids.push(row.id);
        found[row.slot].total = row.total;
      }
      if (found.some(entry => !entry.total)) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
      const nodes = new Map(this.itemNodes(found.flatMap(entry => entry.ids), group, lifecycle).map(node => [node.id, node]));
      pairs.forEach(([key], slot) => answers.set(key, {
        nodes: found[slot].ids.map(id => nodes.get(id)).filter(Boolean), page: pageOf(0, limit, found[slot].total)
      }));
    }
    return answers;
  }

  // The first pages of the location and Uncontained items nodes of a batch, read together.
  locationBranches(parsed, group, lifecycle, limit) {
    const wanted = parsed.filter(([, node]) => node.type === 'location' || node.type === 'uncontained');
    if (!wanted.length) return new Map();
    const locations = new Map(this.locations(lifecycle, false).map(entry => [entry.normalized, entry]));
    const slots = wanted.map(([, node], slot) => {
      const location = locations.get(node.location);
      if (!location || (node.type === 'uncontained' && !location.leaf_count)) throw httpError(404, 'HIERARCHY_NODE_NOT_FOUND');
      return { slot, location, spellings: location.spellings, includeNull: location.includeNull, leaves: node.type === 'uncontained' };
    });
    const ids = slots.map(() => []);
    for (const row of this.repository.firstLocationRoots({ slots, lifecycle, limit })) ids[row.slot].push(row.id);
    const nodes = new Map(this.itemNodes(ids.flat(), group, lifecycle).map(node => [node.id, node]));
    return new Map(wanted.map(([key], slot) => {
      const { location, leaves } = slots[slot];
      const shown = ids[slot].map(id => nodes.get(id)).filter(Boolean);
      if (leaves) return [key, { nodes: shown, page: pageOf(0, limit, location.leaf_count) }];
      const containers = location.root_count - location.leaf_count;
      // As in children(): the Uncontained items group follows the last container on the first page that reaches it.
      if (location.leaf_count && limit > containers) shown.push(HierarchyService.uncontainedNode(location));
      return [key, { nodes: shown, page: pageOf(0, limit, containers + (location.leaf_count ? 1 : 0)) }];
    }));
  }

  /*
    Item and group names containing the query, ignoring case, across the whole view, loaded or not.
    Matching groups come first in group order, then items by name and id; `page` counts them all.
    Each match carries its `path`: the keys from its group down to its parent in this projection
    (with the Uncontained items group of a loose top-level item), and `nodes` holds every node a path
    or a match names, so a client can show each match in context without loading its branches.
  */
  search(query = {}) {
    const { group, lifecycle } = this.read(query);
    const page = readPage(query);
    const text = typeof query.q === 'string' ? query.q.trim() : '';
    if (!text || text.length > MAX_SEARCH_LENGTH) throw httpError(400, 'HIERARCHY_SEARCH_INVALID', { max: MAX_SEARCH_LENGTH });
    const folded = foldSearch(text);
    const groups = this.groupList(group, lifecycle);
    // Every group of the grouping in group order; a two-level grouping lists each outer group, then its pairs.
    const allGroups = groups.flatMap(entry => [entry, ...(entry.children ?? [])]);
    const groupMatches = allGroups.filter(entry => entry.name !== null && foldSearch(entry.name).includes(folded));
    const itemMatches = this.repository.searchCandidates(lifecycle)
      .filter(row => foldSearch(row.name).includes(folded)).sort(compareItems);
    const total = groupMatches.length + itemMatches.length;
    const shown = [...groupMatches.map(entry => ({ group: entry })), ...itemMatches]
      .slice(page.offset, page.offset + page.limit);

    // The projection path of each item match: physical containers, or only same-category ones in view.
    const matched = shown.filter(match => !match.group);
    const ancestors = new Map(matched.map(match => [match.id, []]));
    const category = new Map(matched.map(match => [match.id, match.category_id]));
    const broken = new Set();
    for (const link of this.repository.ancestorChains([...ancestors.keys()], lifecycle)) {
      if (broken.has(link.item_id)) continue;
      if (!byCategory(group) || (link.in_view && link.category_id === category.get(link.item_id))) ancestors.get(link.item_id).push(link.ancestor_id);
      else broken.add(link.item_id);
    }
    const rows = new Map(this.repository.nodes([...new Set([...ancestors.keys(), ...[...ancestors.values()].flat()])], lifecycle)
      .filter(row => row.root_id != null).map(row => [row.id, row]));
    const items = new Map([...rows.values()].map(row => [row.id, HierarchyService.itemNode(row, group)]));
    const byKey = new Map(allGroups.map(entry => [entry.key, entry]));

    const nodes = new Map();
    const matches = [];
    for (const match of shown) {
      if (match.group) {
        const parent = match.group.parent_key ? byKey.get(match.group.parent_key) : null;
        if (parent) nodes.set(parent.key, HierarchyService.groupNode(parent));
        nodes.set(match.group.key, HierarchyService.groupNode(match.group));
        matches.push({ key: match.group.key, path: parent ? [parent.key] : [] });
        continue;
      }
      const item = items.get(match.id);
      if (!item) continue;
      const chain = ancestors.get(match.id).slice().reverse();
      const top = chain.length ? items.get(chain[0]) : item;
      const location = normalizeLocation(rows.get(top.id).root_location);
      const owners = group === 'location' ? [locationKey(location)] : group === 'category' ? [categoryKey(item.category_id)]
        : [OUTER[group] === 'location' ? locationKey(location) : categoryKey(item.category_id), pairKey(group, location, item.category_id)];
      const path = [];
      for (const key of owners) {
        const owner = byKey.get(key);
        nodes.set(owner.key, HierarchyService.groupNode(owner));
        path.push(owner.key);
      }
      const owner = byKey.get(owners[0]);
      if (group === 'location' && !chain.length && !item.content_count) {
        nodes.set(uncontainedKey(owner.normalized), HierarchyService.uncontainedNode(owner));
        path.push(uncontainedKey(owner.normalized));
      }
      for (const id of chain) {
        nodes.set(itemKey(id), items.get(id));
        path.push(itemKey(id));
      }
      nodes.set(item.key, item);
      matches.push({ key: item.key, path });
    }
    return {
      group, lifecycle, snapshot: this.snapshot(), query: text, matches, nodes: [...nodes.values()],
      page: pageOf(page.offset, page.limit, total)
    };
  }
}
