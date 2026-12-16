import { coverPhotoIdSql } from './itemPhotoRepository.js';

/*
  The SQL of the shared inventory browsing API: group summaries, pages of the direct children of one
  node, the light rows a search scans, and the nodes a page shows. Every statement is set-based and
  bound to parameters; ids travel as one JSON parameter. Statements are prepared when used, because a
  restore replaces the connection behind the `db` proxy.

  Only the summaries and the search scan walk the whole containment forest (once per request); a
  branch page reads the children of one node through idx_items_parent, idx_items_category, and the
  primary key, so opening a branch costs the same at 1,000 and at 100,000 items.
*/

// The lifecycle condition of a view on one table alias; only a known view ever selects SQL.
const LIFECYCLE = { active: "= 'active'", retired: "= 'retired'" };
const inView = (alias, lifecycle) => (LIFECYCLE[lifecycle] ? `${alias}.lifecycle_status ${LIFECYCLE[lifecycle]}` : '1');

/*
  Every item reachable from a top-level item, with that root. Items of a damaged cycle, which the API
  cannot create, are never reached, so no projection counts or lists them, and the walk always ends.
*/
const ROOTS = `
  WITH RECURSIVE roots(id, root_id) AS (
    SELECT id, id FROM items WHERE parent_item_id IS NULL
    UNION ALL SELECT i.id, r.root_id FROM items i JOIN roots r ON i.parent_item_id = r.id
  )
`;

const hasChildIn = (lifecycle, alias = 'i') =>
  `EXISTS (SELECT 1 FROM items k WHERE k.parent_item_id = ${alias}.id AND ${inView('k', lifecycle)})`;

// A category root: no container, or a container of another category or outside the view.
const categoryRoot = lifecycle => `(p.id IS NULL OR p.category_id != i.category_id OR NOT (${inView('p', lifecycle)}))`;

const SIBLING_ORDER = 'ORDER BY i.name COLLATE NOCASE, i.id LIMIT @limit OFFSET @offset';

export class HierarchyRepository {
  constructor(db) {
    this.db = db;
  }

  /*
    One row per saved spelling of a top-level location (NULL included): the items in all of its
    branches, its top-level items, and those of them that hold nothing in this view. The spellings are
    merged into locations by the service, because SQLite folds the case of ASCII letters only.
  */
  locationSummaries(lifecycle) {
    return this.db.prepare(`
      ${ROOTS}
      SELECT root.location AS location, COUNT(*) AS item_count, SUM(i.id = root.id) AS root_count,
        SUM(i.id = root.id AND NOT ${hasChildIn(lifecycle)}) AS leaf_count
      FROM roots JOIN items i ON i.id = roots.id JOIN items root ON root.id = roots.root_id
      WHERE ${inView('i', lifecycle)}
      GROUP BY root.location
    `).all();
  }

  // The same per-spelling root and leaf counts without the walk, which a Location branch needs.
  rootLocations(lifecycle) {
    return this.db.prepare(`
      SELECT i.location AS location, COUNT(*) AS root_count, SUM(NOT ${hasChildIn(lifecycle)}) AS leaf_count
      FROM items i WHERE i.parent_item_id IS NULL AND ${inView('i', lifecycle)}
      GROUP BY i.location
    `).all();
  }

  // One row per category with items in this view: every item of it, and its category roots.
  categorySummaries(lifecycle) {
    return this.db.prepare(`
      ${ROOTS}
      SELECT i.category_id AS category_id, COUNT(*) AS item_count, SUM(${categoryRoot(lifecycle)}) AS root_count
      FROM roots JOIN items i ON i.id = roots.id LEFT JOIN items p ON p.id = i.parent_item_id
      WHERE ${inView('i', lifecycle)}
      GROUP BY i.category_id
    `).all();
  }

  /*
    A page of the top-level items saved with one of the given location spellings (`includeNull` adds
    those without any), either the ones holding something (`leaves: false`) or the loose ones. Their
    counts come from rootLocations(), so no count query is needed.
  */
  pageLocationRoots({ spellings, includeNull, leaves, lifecycle, limit, offset }) {
    return this.db.prepare(`
      SELECT i.id FROM items i
      WHERE i.parent_item_id IS NULL AND ${inView('i', lifecycle)}
        AND (i.location IN (SELECT value FROM json_each(@spellings)) OR (@includeNull AND i.location IS NULL))
        AND ${leaves ? 'NOT ' : ''}${hasChildIn(lifecycle)}
      ${SIBLING_ORDER}
    `).all({ spellings: JSON.stringify(spellings), includeNull: includeNull ? 1 : 0, limit, offset }).map(row => row.id);
  }

  /*
    The first `limit` top-level items of several locations at once, as pageLocationRoots() reads them
    for one: each slot is { slot, spellings, includeNull, leaves }. One statement for all of them.
  */
  firstLocationRoots({ slots, lifecycle, limit }) {
    if (!slots.length) return [];
    const pairs = slots.flatMap(({ slot, spellings, includeNull, leaves }) =>
      [...spellings, ...(includeNull ? [null] : [])].map(spelling => ({ spelling, slot, leaves: leaves ? 1 : 0 })));
    // The roots of the view are read once and matched to the wanted spellings through an index.
    return this.db.prepare(`
      WITH wanted AS MATERIALIZED (
        SELECT json_extract(value, '$.spelling') AS spelling, json_extract(value, '$.slot') AS slot, json_extract(value, '$.leaves') AS leaves
        FROM json_each(@pairs)
      ),
      tops AS MATERIALIZED (SELECT i.id, i.name, i.location FROM items i WHERE i.parent_item_id IS NULL AND ${inView('i', lifecycle)}),
      matched AS (
        SELECT w.slot, w.leaves, t.id, t.name FROM tops t JOIN wanted w ON w.spelling = t.location
        UNION ALL
        SELECT w.slot, w.leaves, t.id, t.name FROM tops t JOIN wanted w ON w.spelling IS NULL AND t.location IS NULL
      )
      SELECT slot, id FROM (
        SELECT m.slot, m.id, ROW_NUMBER() OVER (PARTITION BY m.slot ORDER BY m.name COLLATE NOCASE, m.id) AS position
        FROM matched m WHERE m.leaves = (CASE WHEN ${hasChildIn(lifecycle, 'm')} THEN 0 ELSE 1 END)
      ) WHERE position <= @limit ORDER BY slot, position`).all({ pairs: JSON.stringify(pairs), limit });
  }

  // A page of the category roots of one category, and how many there are.
  pageCategoryRoots({ categoryId, lifecycle, limit, offset }) {
    const from = `FROM items i LEFT JOIN items p ON p.id = i.parent_item_id
      WHERE i.category_id = @categoryId AND ${inView('i', lifecycle)} AND ${categoryRoot(lifecycle)}`;
    return {
      ids: this.db.prepare(`SELECT i.id ${from} ${SIBLING_ORDER}`).all({ categoryId, limit, offset }).map(row => row.id),
      total: this.db.prepare(`SELECT COUNT(*) AS count ${from}`).get({ categoryId }).count
    };
  }

  // A page of the direct contents of one item, only those of its own category when `sameCategory`.
  pageChildren({ parentId, sameCategory, lifecycle, limit, offset }) {
    const from = `FROM items i WHERE i.parent_item_id = @parentId AND ${inView('i', lifecycle)}
      ${sameCategory ? 'AND i.category_id = (SELECT category_id FROM items WHERE id = @parentId)' : ''}`;
    return {
      ids: this.db.prepare(`SELECT i.id ${from} ${SIBLING_ORDER}`).all({ parentId, limit, offset }).map(row => row.id),
      total: this.db.prepare(`SELECT COUNT(*) AS count ${from}`).get({ parentId }).count
    };
  }

  /*
    The first `limit` children of each of several items in one statement, in sibling order, with each
    parent's total: Expand all opens many branches at once without a query per branch.
  */
  firstChildren({ parentIds, sameCategory, lifecycle, limit }) {
    if (!parentIds.length) return [];
    return this.db.prepare(`
      SELECT parent_id, id, total FROM (
        SELECT i.parent_item_id AS parent_id, i.id,
          ROW_NUMBER() OVER (PARTITION BY i.parent_item_id ORDER BY i.name COLLATE NOCASE, i.id) AS position,
          COUNT(*) OVER (PARTITION BY i.parent_item_id) AS total
        FROM items i ${sameCategory ? 'JOIN items p ON p.id = i.parent_item_id AND p.category_id = i.category_id' : ''}
        WHERE i.parent_item_id IN (SELECT value FROM json_each(@ids)) AND ${inView('i', lifecycle)}
      ) WHERE position <= @limit ORDER BY parent_id, position`).all({ ids: JSON.stringify(parentIds), limit });
  }

  /*
    What a node shows, for the given items only: the root that provides the effective location (walked
    up from each item; UNION ends the walk over a damaged cycle, whose items then have no root), the
    cover photo, the direct contents in this view, physical and of the same category, and the direct
    container. The rows come back in no particular order.
  */
  nodes(ids, lifecycle) {
    if (!ids.length) return [];
    return this.db.prepare(`
      WITH RECURSIVE up(id, cur) AS (
        SELECT value, value FROM json_each(@ids)
        UNION SELECT up.id, p.parent_item_id FROM up JOIN items p ON p.id = up.cur WHERE p.parent_item_id IS NOT NULL
      ),
      tops AS (SELECT up.id, r.id AS root_id, r.location, r.location_detail FROM up JOIN items r ON r.id = up.cur WHERE r.parent_item_id IS NULL)
      SELECT i.id, i.uuid, i.name, i.parent_item_id AS parent_id, i.lifecycle_status, c.id AS category_id, c.name AS category_name,
        ${coverPhotoIdSql('i.id')} AS thumbnail_id,
        tops.root_id, tops.location AS root_location, tops.location_detail AS root_location_detail,
        (SELECT COUNT(*) FROM items k WHERE k.parent_item_id = i.id AND ${inView('k', lifecycle)}) AS children_count,
        (SELECT COUNT(*) FROM items k WHERE k.parent_item_id = i.id AND k.category_id = i.category_id AND ${inView('k', lifecycle)})
          AS category_children_count,
        p.uuid AS parent_uuid, p.name AS parent_name, p.category_id AS parent_category_id, ${inView('p', lifecycle)} AS parent_in_view
      FROM items i JOIN categories c ON c.id = i.category_id
      LEFT JOIN items p ON p.id = i.parent_item_id
      LEFT JOIN tops ON tops.id = i.id
      WHERE i.id IN (SELECT value FROM json_each(@ids)) AND ${inView('i', lifecycle)}
    `).all({ ids: JSON.stringify(ids) });
  }

  // The id, name, and category of every reachable item in this view: the rows the hierarchy search folds and matches.
  searchCandidates(lifecycle) {
    return this.db.prepare(`
      ${ROOTS}
      SELECT i.id, i.name, i.category_id FROM roots JOIN items i ON i.id = roots.id WHERE ${inView('i', lifecycle)}
    `).all();
  }

  /*
    Every container above the given items, nearest first (`depth` 1 is the direct container), with its
    category and whether it is in this view. The items come from searchCandidates(), so they are
    reachable and their chains end; the depth guard only bounds a damaged database.
  */
  ancestorChains(ids, lifecycle) {
    if (!ids.length) return [];
    return this.db.prepare(`
      WITH RECURSIVE chain(item_id, ancestor_id, depth) AS (
        SELECT id, parent_item_id, 1 FROM items WHERE id IN (SELECT value FROM json_each(@ids)) AND parent_item_id IS NOT NULL
        UNION ALL SELECT chain.item_id, a.parent_item_id, chain.depth + 1 FROM chain JOIN items a ON a.id = chain.ancestor_id
        WHERE a.parent_item_id IS NOT NULL AND chain.depth < 10000
      )
      SELECT chain.item_id, chain.ancestor_id, chain.depth, a.category_id, ${inView('a', lifecycle)} AS in_view
      FROM chain JOIN items a ON a.id = chain.ancestor_id
      ORDER BY chain.item_id, chain.depth
    `).all({ ids: JSON.stringify(ids) });
  }
}
