import { httpError } from '../httpError.js';
import { presentLocation } from './itemService.js';
import { MAX_ITEM_EDIT_RELATIONS } from '../../../shared/itemEdit.js';

// The most related items or candidates one page returns, and the most items one request may link.
export const MAX_RELATION_PAGE = 50;
export const DEFAULT_RELATION_PAGE = 20;
export const MAX_RELATIONS_PER_REQUEST = 50;

const readPage = query => ({
  limit: Math.min(MAX_RELATION_PAGE, Math.max(1, Number.parseInt(query.limit) || DEFAULT_RELATION_PAGE)),
  offset: Math.max(0, Number.parseInt(query.offset) || 0)
});

// A lightweight summary of one related item or candidate, with the effective location every list shows.
const summary = row => ({
  id: row.id,
  uuid: row.uuid,
  name: row.name,
  quantity: row.quantity,
  category_id: row.category_id,
  category_name: row.category_name,
  lifecycle_status: row.lifecycle_status,
  serial_number: row.serial_number,
  effective_location: presentLocation(row.root_location),
  effective_location_detail: presentLocation(row.root_location_detail),
  effective_location_source: row.root_id !== row.id ? { id: row.root_id, uuid: row.root_uuid, name: row.root_name } : null,
  thumbnail_id: row.thumbnail_id
});

/*
  Related Items: explicit, symmetric, many-to-many associations between existing items, independent
  of containment, category, location, and lifecycle. Only direct relations exist; nothing is inferred
  or transitive. A relation never changes either item, so it records no history event.
*/
export class ItemRelationService {
  constructor({ itemRelationRepository, itemRepository }) {
    this.relations = itemRelationRepository;
    this.items = itemRepository;
  }

  // By numeric id or UUID, like every item route.
  requireItem(id) {
    const item = this.items.findDetailed(id);
    if (!item) throw httpError(404, 'ITEM_NOT_FOUND');
    return item;
  }

  // One page of the item's related items, by name; `total` counts every one of them.
  list(id, query = {}) {
    const item = this.requireItem(id);
    const page = readPage(query);
    const total = this.relations.count(item.id);
    const items = this.relations.listPage(item.id, page).map(summary);
    return { total, ...page, has_more: page.offset + items.length < total, items };
  }

  /*
    One page of the items the item could be related to: never itself or an item already related to
    it, from any category and lifecycle, so the picker shows each one's status instead of hiding it.
  */
  candidates(id, query = {}) {
    const item = this.requireItem(id);
    const page = readPage(query);
    const rows = this.relations.listCandidates(item.id, { search: String(query.search ?? '').trim(), limit: page.limit + 1, offset: page.offset });
    return { ...page, has_more: rows.length > page.limit, items: rows.slice(0, page.limit).map(summary) };
  }

  /*
    The distinct items a request names, by numeric id or UUID. Every one must exist and none may be
    the item itself, so an invalid selection is refused as a whole and nothing is linked.
  */
  resolveTargets(item, itemIds) {
    if (!Array.isArray(itemIds) || !itemIds.length) throw httpError(400, 'ITEM_RELATION_NO_ITEMS');
    const keys = itemIds.map(key => (typeof key === 'string' ? key.trim().toLowerCase() : key));
    const ids = keys.filter(key => Number.isSafeInteger(key) || (typeof key === 'string' && /^\d{1,15}$/.test(key))).map(Number);
    const uuids = keys.filter(key => typeof key === 'string' && /^[0-9a-f-]{36}$/.test(key));
    if (ids.length + uuids.length !== keys.length) throw httpError(400, 'ITEM_RELATION_INVALID_ITEMS');
    const requested = new Set([...ids, ...uuids]);
    if (requested.size > MAX_RELATIONS_PER_REQUEST) {
      throw httpError(400, 'ITEM_RELATION_TOO_MANY', { max: MAX_RELATIONS_PER_REQUEST, count: requested.size });
    }
    const rows = this.items.findRefs({ ids, uuids });
    const found = new Set(rows.flatMap(row => [row.id, row.uuid]));
    const missing = [...requested].filter(key => !found.has(key)).length;
    if (missing) throw httpError(404, 'ITEM_RELATION_ITEMS_NOT_FOUND', { count: missing });
    if (rows.some(row => row.id === item.id)) throw httpError(400, 'ITEM_RELATION_SELF');
    return rows.map(row => row.id);
  }

  /*
    Relates the item to every named item in one transaction. Linking is idempotent: a pair that
    already exists, in either direction, is counted as already related instead of failing or being
    stored twice.
  */
  add(id, body) {
    return this.relations.transaction(() => {
      const item = this.requireItem(id);
      const targets = this.resolveTargets(item, body?.item_ids);
      const added = this.relations.insertPairs(item.id, targets);
      return { added_count: added, already_related_count: targets.length - added, total: this.relations.count(item.id) };
    });
  }

  /*
    The complete relation set Edit as JSON exports, read in one snapshot: every related item by name,
    unless the item has more than a document carries (`complete` false, no items).
  */
  set(id) {
    return this.relations.transaction(() => {
      const item = this.requireItem(id);
      const total = this.relations.count(item.id);
      const complete = total <= MAX_ITEM_EDIT_RELATIONS;
      const items = complete ? this.relations.listPage(item.id, { limit: MAX_ITEM_EDIT_RELATIONS, offset: 0 }).map(summary) : [];
      return { total, max: MAX_ITEM_EDIT_RELATIONS, complete, items };
    });
  }

  /*
    The summaries of the items a reviewed document names, by UUID, in the order asked, and the UUIDs
    that name no item. Nothing is linked: the review shows what each change would do.
  */
  lookup(id, body) {
    this.requireItem(id);
    const uuids = body?.uuids;
    if (!Array.isArray(uuids) || uuids.some(uuid => typeof uuid !== 'string' || !/^[0-9a-f-]{36}$/i.test(uuid.trim()))) {
      throw httpError(400, 'ITEM_RELATION_INVALID_ITEMS');
    }
    const requested = [...new Set(uuids.map(uuid => uuid.trim().toLowerCase()))];
    if (requested.length > 2 * MAX_ITEM_EDIT_RELATIONS) {
      throw httpError(400, 'ITEM_RELATION_TOO_MANY', { max: 2 * MAX_ITEM_EDIT_RELATIONS, count: requested.length });
    }
    const found = new Map(this.relations.listByUuids(requested).map(row => [row.uuid, summary(row)]));
    return { items: requested.filter(uuid => found.has(uuid)).map(uuid => found.get(uuid)), missing: requested.filter(uuid => !found.has(uuid)) };
  }

  // Removes only the association; both items stay exactly as they are. Removing it twice is not an error.
  remove(id, relatedId) {
    return this.relations.transaction(() => {
      const item = this.requireItem(id);
      const related = this.items.findDetailed(relatedId);
      if (!related) throw httpError(404, 'RELATED_ITEM_NOT_FOUND');
      const removed = related.id === item.id ? 0 : this.relations.deletePair(item.id, related.id);
      return { removed: removed > 0, total: this.relations.count(item.id) };
    });
  }
}
