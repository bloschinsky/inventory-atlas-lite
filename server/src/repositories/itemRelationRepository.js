import { coverPhotoIdSql } from './itemPhotoRepository.js';
import { containsLike, startsWithLike } from './sql.js';

/*
  Related Items: the symmetric, user-made associations of item_relations. One row is one unordered
  pair, stored with the smaller item id first, so every lookup asks for either endpoint. Nothing here
  touches the items themselves: a relation never changes a location, a container, or history.
*/

// The other endpoint of every relation of @itemId.
const RELATED_IDS = `SELECT CASE WHEN item_a_id = @itemId THEN item_b_id ELSE item_a_id END AS id
  FROM item_relations WHERE item_a_id = @itemId OR item_b_id = @itemId`;

/*
  The summary rows of one page of items. `pageSql` selects the ids of the page (already ordered and
  limited), so the container chain is walked upwards from those few items only, never the whole
  table; the top of each chain provides the effective location, as everywhere else. The depth guard
  ends a damaged chain that loops. SQLite returns the bare root_id of the row with the greatest depth.
*/
const summarySql = pageSql => `
  WITH RECURSIVE page(id) AS (${pageSql}),
  chain(item_id, id, parent_item_id, depth) AS (
    SELECT i.id, i.id, i.parent_item_id, 0 FROM items i WHERE i.id IN (SELECT id FROM page)
    UNION ALL SELECT chain.item_id, p.id, p.parent_item_id, chain.depth + 1
    FROM items p JOIN chain ON p.id = chain.parent_item_id WHERE chain.depth < 100
  ),
  tops AS (SELECT item_id, id AS root_id, MAX(depth) AS depth FROM chain GROUP BY item_id)
  SELECT i.id, i.uuid, i.name, i.lifecycle_status, i.serial_number, c.id AS category_id, c.name AS category_name,
    root.id AS root_id, root.uuid AS root_uuid, root.name AS root_name,
    root.location AS root_location, root.location_detail AS root_location_detail,
    ${coverPhotoIdSql('i.id')} AS thumbnail_id
  FROM items i JOIN categories c ON c.id = i.category_id
  JOIN tops ON tops.item_id = i.id JOIN items root ON root.id = tops.root_id
  ORDER BY i.name COLLATE NOCASE, i.id
`;

export class ItemRelationRepository {
  constructor(db) {
    this.db = db;
  }

  transaction(work) {
    return this.db.transaction(work)();
  }

  count(itemId) {
    return this.db.prepare('SELECT COUNT(*) AS count FROM item_relations WHERE item_a_id = @itemId OR item_b_id = @itemId')
      .get({ itemId }).count;
  }

  // One page of the item's related items, by name and then id, so pages never repeat or skip a row.
  listPage(itemId, { limit, offset }) {
    return this.db.prepare(summarySql(`
      SELECT i.id FROM items i JOIN (${RELATED_IDS}) related ON related.id = i.id
      ORDER BY i.name COLLATE NOCASE, i.id LIMIT @limit OFFSET @offset
    `)).all({ itemId, limit, offset });
  }

  // The ids among `ids` that are already related to the item.
  listRelatedAmong(itemId, ids) {
    return this.db.prepare(`SELECT id FROM (${RELATED_IDS}) WHERE id IN (SELECT value FROM json_each(@ids))`)
      .all({ itemId, ids: JSON.stringify(ids) }).map(row => row.id);
  }

  /*
    Items that could be related: any lifecycle and category, never the item itself or one already
    related to it. `search` matches the name or the serial number anywhere, or the start of the UUID.
    One row more than `limit` tells the caller whether another page exists.
  */
  listCandidates(itemId, { search, limit, offset }) {
    const where = ['i.id != @itemId', `i.id NOT IN (${RELATED_IDS})`];
    const params = { itemId, limit, offset };
    if (search) {
      where.push("(i.name LIKE @search ESCAPE '\\' OR i.serial_number LIKE @search ESCAPE '\\' OR i.uuid LIKE @uuid ESCAPE '\\')");
      params.search = containsLike(search);
      params.uuid = startsWithLike(search.toLowerCase());
    }
    return this.db.prepare(summarySql(`
      SELECT i.id FROM items i WHERE ${where.join(' AND ')}
      ORDER BY i.name COLLATE NOCASE, i.id LIMIT @limit OFFSET @offset
    `)).all(params);
  }

  /*
    Stores each pair once. The unique pair makes a duplicate, even one written by a concurrent
    request, a no-op instead of a second row; the number of rows actually written is returned.
  */
  insertPairs(itemId, relatedIds) {
    const insert = this.db.prepare(`
      INSERT INTO item_relations (item_a_id, item_b_id) VALUES (@a, @b) ON CONFLICT (item_a_id, item_b_id) DO NOTHING
    `);
    return relatedIds.reduce((count, relatedId) => count
      + insert.run({ a: Math.min(itemId, relatedId), b: Math.max(itemId, relatedId) }).changes, 0);
  }

  deletePair(itemId, relatedId) {
    return this.db.prepare('DELETE FROM item_relations WHERE item_a_id = @a AND item_b_id = @b')
      .run({ a: Math.min(itemId, relatedId), b: Math.max(itemId, relatedId) }).changes;
  }
}
