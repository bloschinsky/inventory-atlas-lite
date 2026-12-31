import { coverPhotoIdSql } from './itemPhotoRepository.js';
import { containsLike, startsWithLike } from './sql.js';
import { relatedNamesLengthSql } from './itemRelationRepository.js';
import { CONDITION_GRADES } from '../../../shared/conditionGrades.js';
import { COLOR_KEYS } from '../../../shared/colors.js';

// Every item is walked down from its top-level container, so one pass labels the whole table with
// the root that provides its effective location. Items inside a cycle are simply never reached.
export const ROOTS_CTE = `
  WITH RECURSIVE roots(id, root_id) AS (
    SELECT id, id FROM items WHERE parent_item_id IS NULL
    UNION ALL SELECT i.id, r.root_id FROM items i JOIN roots r ON i.parent_item_id = r.id
  )
`;

const ROOT_JOINS = 'LEFT JOIN roots ON roots.id = i.id LEFT JOIN items root ON root.id = roots.root_id';

// The effective value of a placement column of `i` joined to its root: the root container's, or the
// item's own when no root was found. Both the Location and the Specific location follow this rule.
const effective = column => `CASE WHEN root.id IS NULL THEN i.${column} ELSE root.${column} END`;

/*
  The free-text item search matches any of these columns, plus every text-type custom field value.
  The Specific location is the effective one, so an item inside a box matches the box's spot; the
  item's own saved value, hidden while it is stored inside something, never matches.
*/
const SEARCH_COLUMNS = ['i.name', 'i.description', 'i.serial_number', 'i.transferred_to', effective('location_detail')];
const CUSTOM_TEXT_SEARCH = `EXISTS (
  SELECT 1 FROM item_field_values sv JOIN custom_fields sf ON sf.id = sv.field_id
  WHERE sv.item_id = i.id AND sf.type = 'text' AND sv.value LIKE @search ESCAPE '\\'
)`;

// The semantic rank of the structured Condition (1 = broken … 5 = excellent); an unset grade is NULL.
const CONDITION_RANK = `CASE i.condition_grade ${CONDITION_GRADES.map((grade, index) => `WHEN '${grade}' THEN ${index + 1}`).join(' ')} END`;

// The whitelist of core sort expressions. A request only ever selects a key here, never SQL. The
// location and the Specific location are the effective ones: the root container's, or the item's own.
// Condition sorts by rank, never by its key or label; Condition Notes is plain text.
const CORE_SORT = {
  name: 'i.name COLLATE NOCASE',
  category: 'c.name COLLATE NOCASE',
  condition: CONDITION_RANK,
  conditionNotes: "NULLIF(TRIM(i.condition_notes), '') COLLATE NOCASE",
  isNew: 'i.is_new',
  quantity: 'i.quantity',
  location: `NULLIF(TRIM(${effective('location')}), '') COLLATE NOCASE`,
  locationDetail: `NULLIF(TRIM(${effective('location_detail')}), '') COLLATE NOCASE`,
  purchaseDate: 'i.purchase_date',
  purchasePrice: 'CAST(i.purchase_price_amount AS REAL)',
  serialNumber: 'i.serial_number COLLATE NOCASE',
  transferredTo: 'i.transferred_to COLLATE NOCASE',
  created: 'i.created_at',
  updated: 'i.updated_at'
};

// A merged custom column sorts by the value of whichever of its fields belongs to the item's
// category. The field ids are bound as one JSON parameter; the type only selects a fixed wrapper.
const CUSTOM_SORT_VALUE = `(
  SELECT NULLIF(TRIM(sv.value), '') FROM item_field_values sv
  WHERE sv.item_id = i.id AND sv.field_id IN (SELECT value FROM json_each(@sortFieldIds))
  ORDER BY sv.field_id LIMIT 1
)`;
/*
  A color sorts by its group in the semantic preset order, then Custom, and inside a group by its
  HEX, so custom shades stay together and in a fixed order. The rank is a two-digit prefix of the
  HEX; an unknown group or text that is not JSON reads as unset, like an empty value.
*/
const COLOR_RANK = `CASE json_extract(sv.value, '$.key') ${COLOR_KEYS
  .map((key, index) => `WHEN '${key}' THEN '${String(index + 1).padStart(2, '0')}'`).join(' ')} END`;
const COLOR_SORT_VALUE = `(
  SELECT ${COLOR_RANK} || json_extract(sv.value, '$.hex') FROM item_field_values sv
  WHERE sv.item_id = i.id AND sv.field_id IN (SELECT value FROM json_each(@sortFieldIds)) AND json_valid(sv.value)
  ORDER BY sv.field_id LIMIT 1
)`;
const CUSTOM_SORT = {
  text: `${CUSTOM_SORT_VALUE} COLLATE NOCASE`,
  number: `CAST(${CUSTOM_SORT_VALUE} AS REAL)`,
  date: CUSTOM_SORT_VALUE,
  boolean: CUSTOM_SORT_VALUE,
  color: COLOR_SORT_VALUE
};

// The valid color values of a merged Color column; @colorFieldIds binds its field ids as one JSON parameter.
const COLOR_VALUES = `SELECT 1 FROM item_field_values cv
  WHERE cv.item_id = i.id AND cv.field_id IN (SELECT value FROM json_each(@colorFieldIds)) AND json_valid(cv.value)`;

// The condition of a lifecycle view (`active`, `retired`, or `all`); only a known key ever selects SQL.
const LIFECYCLE_WHERE = {
  active: "i.lifecycle_status = 'active'",
  retired: "i.lifecycle_status = 'retired'",
  all: null
};
const lifecycleWhere = lifecycle => (Object.hasOwn(LIFECYCLE_WHERE, lifecycle) ? LIFECYCLE_WHERE[lifecycle] : LIFECYCLE_WHERE.active);

/*
  The free-text columns whose length no item rule bounds tightly (or at all). The Items page always
  reads them; a report reads each one only when it shows it, so a report that does not show a
  long description never loads it.
*/
const LONG_TEXT_COLUMNS = ['description', 'condition_notes', 'source_url', 'retired_note'];
const LONG_TEXT_BY_ATTRIBUTE = { description: 'description', conditionNotes: 'condition_notes', sourceUrl: 'source_url', retiredNote: 'retired_note' };
// The long text columns a report of these core attributes shows.
const longTextFor = attributes => attributes.filter(attribute => Object.hasOwn(LONG_TEXT_BY_ATTRIBUTE, attribute))
  .map(attribute => LONG_TEXT_BY_ATTRIBUTE[attribute]);

// The columns and joins of a listed item, shared by the Items page and the report; it needs ROOTS_CTE.
// The retirement columns are folded into one `retirement` object by the service.
const LISTED_BASE = `i.id, i.uuid, i.name, i.quantity, i.is_new, i.condition_grade, i.location, i.location_detail, i.purchase_date,
  i.purchase_price_amount, i.purchase_price_currency, i.serial_number, i.transferred_to, i.created_at, i.updated_at,
  i.lifecycle_status, i.retired_at, i.retired_reason, i.retired_recipient, i.retired_location_snapshot,
  i.retired_location_detail_snapshot, i.retired_parent_uuid_snapshot, i.retired_parent_name_snapshot,
  c.id AS category_id, c.name AS category_name,
  parent.id AS parent_id, parent.name AS parent_name,
  root.id AS root_id, root.uuid AS root_uuid, root.name AS root_name, root.location AS root_location,
  root.location_detail AS root_location_detail`;
const LISTED_COLUMNS = `${LISTED_BASE}, i.condition_notes, i.retired_note`;
// The text columns of LISTED_BASE that no rule bounds to a few characters, which a report always reads.
const READ_TEXT_COLUMNS = ['i.name', 'i.location', 'i.location_detail', 'i.serial_number', 'i.transferred_to',
  'i.retired_recipient', 'i.retired_location_snapshot', 'i.retired_location_detail_snapshot', 'i.retired_parent_name_snapshot',
  'c.name', 'parent.name', 'root.name', 'root.location', 'root.location_detail'];

/*
  The text a report column prints, by core attribute, for measuring a report before it is read
  (in stored bytes; see measureReportText).
  The location is the effective one, as printed.
*/
const REPORT_TEXT_LENGTH = {
  name: 'i.name',
  category: 'c.name',
  description: 'i.description',
  conditionNotes: 'i.condition_notes',
  location: effective('location'),
  locationDetail: effective('location_detail'),
  storedInside: 'parent.name',
  serialNumber: 'i.serial_number',
  transferredTo: 'i.transferred_to',
  sourceUrl: 'i.source_url',
  retiredRecipient: 'i.retired_recipient',
  retiredNote: 'i.retired_note'
};
const LISTED_FROM = `FROM items i JOIN categories c ON c.id = i.category_id
  LEFT JOIN items parent ON parent.id = i.parent_item_id
  ${ROOT_JOINS}`;

export class ItemRepository {
  constructor(db) {
    this.db = db;
  }

  // Lets a service keep a multi-statement use case atomic without knowing the driver.
  transaction(work) {
    return this.db.transaction(work)();
  }

  // Accepts either the numeric id or the public UUID, exactly as the API always has.
  findDetailed(id) {
    return this.db.prepare(`
      SELECT i.*, c.name AS category_name FROM items i
      JOIN categories c ON c.id = i.category_id WHERE i.id = ? OR i.uuid = ?
    `).get(id, id);
  }

  findRef(id) {
    return this.db.prepare('SELECT id, uuid, name, lifecycle_status, quantity FROM items WHERE id = ?').get(id);
  }

  // The top-most container of the chain, or the item itself when it is top-level. The depth guard
  // keeps a damaged row from looping forever even though cycles cannot be created through the API.
  findRoot(id) {
    return this.db.prepare(`
      WITH RECURSIVE chain(id, uuid, name, location, location_detail, parent_item_id, depth) AS (
        SELECT id, uuid, name, location, location_detail, parent_item_id, 0 FROM items WHERE id = @id
        UNION ALL SELECT p.id, p.uuid, p.name, p.location, p.location_detail, p.parent_item_id, chain.depth + 1
        FROM items p JOIN chain ON p.id = chain.parent_item_id WHERE chain.depth < 100
      ) SELECT id, uuid, name, location, location_detail FROM chain ORDER BY depth DESC LIMIT 1
    `).get({ id });
  }

  /*
    The hierarchy walks of the containment rules. The ids travel as one JSON parameter, so a large
    selection never runs into SQLite's bound-parameter limit, and UNION (not UNION ALL) ends every
    walk even over a damaged row that forms a cycle.
  */
  // The given items and everything stored in them, at any depth.
  listSubtreeIds(ids) {
    return this.db.prepare(`
      WITH RECURSIVE tree(id) AS (
        SELECT id FROM items WHERE id IN (SELECT value FROM json_each(?))
        UNION SELECT i.id FROM items i JOIN tree t ON i.parent_item_id = t.id
      ) SELECT id FROM tree
    `).all(JSON.stringify(ids)).map(row => row.id);
  }

  // The item itself and every container above it.
  listAncestorIds(id) {
    return this.db.prepare(`
      WITH RECURSIVE chain(id) AS (
        SELECT @id UNION SELECT i.parent_item_id FROM items i JOIN chain ON i.id = chain.id
        WHERE i.parent_item_id IS NOT NULL
      ) SELECT id FROM chain
    `).all({ id }).map(row => row.id);
  }

  // One row per (item, container above it) pair of the given items.
  listAncestorLinks(ids) {
    return this.db.prepare(`
      WITH RECURSIVE chain(item_id, ancestor_id) AS (
        SELECT id, parent_item_id FROM items
        WHERE id IN (SELECT value FROM json_each(?)) AND parent_item_id IS NOT NULL
        UNION SELECT chain.item_id, i.parent_item_id FROM chain JOIN items i ON i.id = chain.ancestor_id
        WHERE i.parent_item_id IS NOT NULL
      ) SELECT item_id, ancestor_id FROM chain
    `).all(JSON.stringify(ids));
  }

  // Items named by numeric id or by UUID, as the API accepts either.
  findRefs({ ids, uuids }) {
    return this.db.prepare(`
      SELECT id, uuid, name, parent_item_id, lifecycle_status FROM items
      WHERE id IN (SELECT value FROM json_each(?)) OR uuid IN (SELECT value FROM json_each(?))
    `).all(JSON.stringify(ids), JSON.stringify(uuids));
  }

  // Only the hierarchy link changes; every other column, and every descendant row, stays as it is.
  setParent(ids, parentId) {
    return this.db.prepare(`
      UPDATE items SET parent_item_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id IN (SELECT value FROM json_each(?))
    `).run(parentId, JSON.stringify(ids)).changes;
  }

  listChildren(id) {
    return this.db.prepare(`
      SELECT i.id, i.uuid, i.name, i.quantity, i.condition_grade, i.lifecycle_status, c.name AS category_name,
        ${coverPhotoIdSql('i.id')} AS thumbnail_id
      FROM items i JOIN categories c ON c.id = i.category_id
      WHERE i.parent_item_id = ? ORDER BY i.name COLLATE NOCASE
    `).all(id);
  }

  /*
    Every item with only what a hierarchy node shows, in one statement: the root that provides its
    effective location and its direct child count come from grouped joins rather than a query per
    item, and its cover photo from the indexed lookup that every thumbnail uses. Names order
    siblings, and the id keeps equal names stable. A container and its contents always share one
    lifecycle status, so a lifecycle view keeps every parent of the items it returns.
  */
  listHierarchy(lifecycle) {
    const where = lifecycleWhere(lifecycle);
    return this.db.prepare(`
      ${ROOTS_CTE}
      SELECT i.id, i.uuid, i.name, i.parent_item_id AS parent_id, i.location, i.location_detail, i.lifecycle_status,
        c.id AS category_id, c.name AS category_name,
        root.id AS root_id, root.location AS root_location, root.location_detail AS root_location_detail,
        ${coverPhotoIdSql('i.id')} AS thumbnail_id, COALESCE(kids.children_count, 0) AS children_count
      FROM items i JOIN categories c ON c.id = i.category_id
      ${ROOT_JOINS}
      LEFT JOIN (SELECT parent_item_id, COUNT(*) AS children_count FROM items
        WHERE parent_item_id IS NOT NULL GROUP BY parent_item_id) kids ON kids.parent_item_id = i.id
      ${where ? `WHERE ${where}` : ''}
      ORDER BY i.name COLLATE NOCASE, i.id
    `).all();
  }

  listFieldValues(itemId, categoryId) {
    return this.db.prepare(`
      SELECT f.id, f.name, f.type, v.value FROM custom_fields f
      LEFT JOIN item_field_values v ON v.field_id = f.id AND v.item_id = ?
      WHERE f.category_id = ? ORDER BY f.id
    `).all(itemId, categoryId);
  }

  /*
    The WHERE clause of the Items criteria, shared by the list, its count, and the report, so every
    reader of a filtered inventory applies exactly the same rules. `conditionGrade` is a grade key, or
    null for items whose Condition is not set; leaving it undefined applies no Condition filter.
    `lifecycle` is a lifecycle view. `color` is { fieldIds, key } of a merged Color column: a group key
    (`custom` matches every custom shade, whatever its HEX), or null for the items of the column's
    categories that have no color there.
  */
  #criteria({ search, categoryId, conditionGrade, color, lifecycle }) {
    const where = [lifecycleWhere(lifecycle)].filter(Boolean);
    const params = {};
    if (search) {
      where.push(`(${[...SEARCH_COLUMNS.map(column => `${column} LIKE @search ESCAPE '\\'`), CUSTOM_TEXT_SEARCH].join(' OR ')})`);
      params.search = containsLike(search);
    }
    if (categoryId) {
      where.push('i.category_id = @categoryId');
      params.categoryId = categoryId;
    }
    if (conditionGrade === null) where.push('i.condition_grade IS NULL');
    else if (conditionGrade) {
      where.push('i.condition_grade = @conditionGrade');
      params.conditionGrade = conditionGrade;
    }
    if (color) {
      params.colorFieldIds = JSON.stringify(color.fieldIds);
      if (color.key === null) {
        where.push(`i.category_id IN (SELECT category_id FROM custom_fields WHERE id IN (SELECT value FROM json_each(@colorFieldIds)))
          AND NOT EXISTS (${COLOR_VALUES})`);
      } else {
        where.push(`EXISTS (${COLOR_VALUES} AND json_extract(cv.value, '$.key') = @colorKey)`);
        params.colorKey = color.key;
      }
    }
    // Only a search reads the effective Specific location, so only a search needs the roots walk.
    return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params, roots: Boolean(search) };
  }

  /*
    `sort` is either { core: key } or { fieldIds, type } of a merged custom column; unknown keys fall
    back to the name. Empty values always come last, and the item id keeps equal values in a stable
    order, so pagination never repeats or skips a row.
  */
  #order({ sort = {}, direction }, params) {
    let column = CORE_SORT[sort.core] || CORE_SORT.name;
    if (sort.fieldIds) {
      column = CUSTOM_SORT[sort.type] || CUSTOM_SORT.text;
      params.sortFieldIds = JSON.stringify(sort.fieldIds);
    }
    return `ORDER BY (${column}) IS NULL, ${column} ${direction === 'desc' ? 'DESC' : 'ASC'}, i.id ASC`;
  }

  // How many items match the criteria.
  count(criteria) {
    const { clause, params, roots } = this.#criteria(criteria);
    return this.db.prepare(roots
      ? `${ROOTS_CTE} SELECT COUNT(*) AS count FROM items i ${ROOT_JOINS} ${clause}`
      : `SELECT COUNT(*) AS count FROM items i ${clause}`).get(params).count;
  }

  // One page of the Items list and the total it is cut from; see #criteria and #order.
  search({ limit, offset, ...criteria }) {
    const total = this.count(criteria);
    const { clause, params } = this.#criteria(criteria);
    const order = this.#order(criteria, params);
    const rows = this.db.prepare(`
      ${ROOTS_CTE}
      SELECT ${LISTED_COLUMNS}, ${coverPhotoIdSql('i.id')} AS thumbnail_id
      ${LISTED_FROM} ${clause}
      ${order} LIMIT @limit OFFSET @offset
    `).all({ ...params, limit, offset });
    return { rows, total };
  }

  /*
    One batch of a report: the rows of the list in the same order. Of the long text columns only
    those the core `attributes` show are read (the others are NULL), and no photo is read. A report reads
    its batches inside one transaction, so they all come from one snapshot of the data.
  */
  listReportRows({ limit, offset, attributes = [], ...criteria }) {
    const longText = longTextFor(attributes);
    const { clause, params } = this.#criteria(criteria);
    const order = this.#order(criteria, params);
    const optional = LONG_TEXT_COLUMNS.map(column => `${longText.includes(column) ? 'i.' : 'null AS '}${column}`).join(', ');
    return this.db.prepare(`
      ${ROOTS_CTE}
      SELECT ${LISTED_BASE}, ${optional}
      ${LISTED_FROM} ${clause}
      ${order} LIMIT @limit OFFSET @offset
    `).all({ ...params, limit, offset });
  }

  /*
    The size of one range of a report, measured in one statement without loading any text. `printed`
    counts the UTF-8 bytes of the chosen columns: `attributes` are core attributes (those without
    text are ignored) and `fieldIds` custom fields. `read` counts the bytes of every text a batch of
    this range reads (see listReportRows), printed or not. Sizes are stored bytes, LENGTH() of the
    value cast to a BLOB: LENGTH() of a TEXT counts characters only up to the first NUL, which stored
    text may contain, so it would undercount. A report measures itself first and refuses an
    oversized request before it reads a row.
  */
  measureReportText({ limit, offset, attributes, fieldIds, ...criteria }) {
    const { clause, params } = this.#criteria(criteria);
    const order = this.#order(criteria, params);
    const length = sql => `COALESCE(LENGTH(CAST(${sql} AS BLOB)), 0)`;
    const printed = attributes.filter(attribute => Object.hasOwn(REPORT_TEXT_LENGTH, attribute))
      .map(attribute => length(REPORT_TEXT_LENGTH[attribute]));
    const read = [...READ_TEXT_COLUMNS, ...longTextFor(attributes).map(column => `i.${column}`)].map(length);
    // Related Items are names of other items, already counted in bytes with their separators and labels.
    if (attributes.includes('relatedItems')) {
      printed.push(relatedNamesLengthSql('i.id'));
      read.push(relatedNamesLengthSql('i.id'));
    }
    if (fieldIds.length) {
      const values = `COALESCE((SELECT SUM(LENGTH(CAST(v.value AS BLOB))) FROM item_field_values v
        WHERE v.item_id = i.id AND v.field_id IN (SELECT value FROM json_each(@reportFieldIds))), 0)`;
      printed.push(values);
      read.push(values);
    }
    return this.db.prepare(`
      ${ROOTS_CTE}
      SELECT COALESCE(SUM(printed), 0) AS printed, COALESCE(SUM(read), 0) AS read FROM (
        SELECT ${printed.length ? printed.join(' + ') : '0'} AS printed, ${read.join(' + ')} AS read
        ${LISTED_FROM} ${clause}
        ${order} LIMIT @limit OFFSET @offset
      )
    `).get({ ...params, reportFieldIds: JSON.stringify(fieldIds), limit, offset });
  }

  // The categories of the matching items, with how many match in each, in one grouped statement.
  listMatchingCategoryCounts(criteria) {
    const { clause, params, roots } = this.#criteria(criteria);
    return this.db.prepare(`
      ${roots ? ROOTS_CTE : ''}
      SELECT i.category_id, COUNT(*) AS item_count FROM items i ${roots ? ROOT_JOINS : ''} ${clause}
      GROUP BY i.category_id
    `).all(params);
  }

  // The values of the requested custom fields for one page of items, in a single statement.
  listColumnValues(itemIds, fieldIds) {
    return this.db.prepare(`
      SELECT item_id, field_id, value FROM item_field_values
      WHERE item_id IN (SELECT value FROM json_each(?)) AND field_id IN (SELECT value FROM json_each(?))
    `).all(JSON.stringify(itemIds), JSON.stringify(fieldIds));
  }

  // Only what a printed label shows, for any number of items in one statement. The UUIDs travel as a
  // single JSON parameter, so a large selection never runs into SQLite's bound-parameter limit.
  findLabels(uuids) {
    return this.db.prepare(`
      ${ROOTS_CTE}
      SELECT i.uuid, i.name, i.description, i.location, i.location_detail, c.name AS category_name,
        root.id AS root_id, root.location AS root_location, root.location_detail AS root_location_detail
      FROM items i JOIN categories c ON c.id = i.category_id
      ${ROOT_JOINS}
      WHERE i.uuid IN (SELECT value FROM json_each(?))
    `).all(JSON.stringify(uuids));
  }

  // Only single-unit items of the given lifecycle status qualify, so a move never mixes the two
  // statuses and never offers a group, which cannot contain anything.
  listParentCandidates({ search, excludedIds, lifecycle = 'active' }) {
    const where = [lifecycle === 'retired' ? LIFECYCLE_WHERE.retired : LIFECYCLE_WHERE.active, 'i.quantity = 1'];
    const params = {};
    if (search) {
      where.push("i.name LIKE @search ESCAPE '\\'");
      params.search = containsLike(search);
    }
    if (excludedIds.length) {
      where.push('i.id NOT IN (SELECT value FROM json_each(@excludedIds))');
      params.excludedIds = JSON.stringify(excludedIds);
    }
    const clause = `WHERE ${where.join(' AND ')}`;
    // The direct container tells apart candidates that share a name.
    return this.db.prepare(`
      SELECT i.id, i.uuid, i.name, c.name AS category_name, parent.name AS parent_name FROM items i
      JOIN categories c ON c.id = i.category_id
      LEFT JOIN items parent ON parent.id = i.parent_item_id ${clause}
      ORDER BY i.name COLLATE NOCASE, i.id LIMIT 20
    `).all(params);
  }

  insert(attributes) {
    return this.db.prepare(`
      INSERT INTO items (uuid, name, category_id, description, is_new, condition_grade, condition_notes, location, location_detail,
        purchase_date, purchase_price_amount, purchase_price_currency, serial_number, transferred_to, parent_item_id, source_url,
        quantity)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), attributes.name, attributes.categoryId, attributes.description, attributes.isNew ? 1 : 0,
      attributes.conditionGrade, attributes.conditionNotes, attributes.location, attributes.locationDetail, attributes.purchaseDate,
      attributes.purchasePriceAmount,
      attributes.purchasePriceCurrency, attributes.serialNumber, attributes.transferredTo, attributes.parentId, attributes.sourceUrl,
      attributes.quantity).lastInsertRowid;
  }

  update(id, attributes) {
    this.db.prepare(`
      UPDATE items SET name = ?, category_id = ?, description = ?, is_new = ?, condition_grade = ?, condition_notes = ?, location = ?,
        location_detail = ?, purchase_date = ?, purchase_price_amount = ?, purchase_price_currency = ?, serial_number = ?,
        transferred_to = ?, parent_item_id = ?, source_url = ?, quantity = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(attributes.name, attributes.categoryId, attributes.description, attributes.isNew ? 1 : 0,
      attributes.conditionGrade, attributes.conditionNotes, attributes.location, attributes.locationDetail,
      attributes.purchaseDate, attributes.purchasePriceAmount, attributes.purchasePriceCurrency,
      attributes.serialNumber, attributes.transferredTo, attributes.parentId, attributes.sourceUrl, attributes.quantity, id);
  }

  // A loan writes only the current recipient; every other column stays as it is.
  setTransferredTo(id, value) {
    this.db.prepare('UPDATE items SET transferred_to = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(value, id);
  }

  // Distinct saved destinations, most used first. Case and surrounding whitespace do not split them.
  listTransferredToSuggestions(search, limit) {
    return this.db.prepare(`
      SELECT MIN(TRIM(transferred_to)) AS value, COUNT(*) AS usage_count FROM items
      WHERE transferred_to IS NOT NULL AND TRIM(transferred_to) != ''
        AND TRIM(transferred_to) LIKE @search ESCAPE '\\'
      GROUP BY TRIM(transferred_to) COLLATE NOCASE
      ORDER BY usage_count DESC, value COLLATE NOCASE LIMIT @limit
    `).all({ search: startsWithLike(search), limit });
  }

  /*
    The Locations of active top-level items with how many use each exact trimmed spelling: the only
    saved locations anyone sees. A nested item shows its outermost container's Location, so its own
    saved value is hidden and never counted, and each root placement counts once however many items
    it holds. Retired items are left out.
  */
  listRootLocations() {
    return this.db.prepare(`
      SELECT TRIM(location) AS value, COUNT(*) AS usage_count FROM items
      WHERE parent_item_id IS NULL AND lifecycle_status = 'active' AND TRIM(COALESCE(location, '')) != ''
      GROUP BY TRIM(location)
    `).all();
  }

  saveFieldValue(itemId, fieldId, value) {
    this.db
      .prepare('INSERT INTO item_field_values (item_id, field_id, value) VALUES (?, ?, ?) ON CONFLICT(item_id, field_id) DO UPDATE SET value = excluded.value')
      .run(itemId, fieldId, value);
  }

  /*
    Retires the given subtree in one statement. Each item keeps a text snapshot of its effective
    location, Specific location, and direct container as they are right now (an UPDATE reads the rows
    before it writes them); the subtree root alone leaves its container, so the contents stay nested
    inside it. The saved `location` and `location_detail` of every item are left exactly as they were.
  */
  retire(ids, rootId, { retiredAt, reason, recipient, note }) {
    return this.db.prepare(`
      ${ROOTS_CTE}
      UPDATE items SET lifecycle_status = 'retired', retired_at = @retiredAt, retired_reason = @reason,
        retired_recipient = @recipient, retired_note = @note,
        retired_location_snapshot = snapshot.location, retired_location_detail_snapshot = snapshot.location_detail,
        retired_parent_uuid_snapshot = snapshot.parent_uuid, retired_parent_name_snapshot = snapshot.parent_name,
        parent_item_id = CASE WHEN items.id = @rootId THEN NULL ELSE items.parent_item_id END,
        updated_at = CURRENT_TIMESTAMP
      FROM (
        SELECT i.id, NULLIF(TRIM(${effective('location')}), '') AS location,
          NULLIF(TRIM(${effective('location_detail')}), '') AS location_detail,
          parent.uuid AS parent_uuid, parent.name AS parent_name
        FROM items i
        ${ROOT_JOINS}
        LEFT JOIN items parent ON parent.id = i.parent_item_id
        WHERE i.id IN (SELECT value FROM json_each(@ids))
      ) snapshot
      WHERE items.id = snapshot.id
    `).run({ ids: JSON.stringify(ids), rootId, retiredAt, reason, recipient, note }).changes;
  }

  /*
    Makes the given retired subtree active again and clears its retirement data. Only the subtree
    root changes its container (`parentId`, or none) and, when `location` or `locationDetail` is given,
    its saved location or Specific location; the nesting inside the subtree and every other column stay
    as they are.
  */
  restore(ids, rootId, { parentId, location, locationDetail }) {
    return this.db.prepare(`
      UPDATE items SET lifecycle_status = 'active', retired_at = NULL, retired_reason = NULL, retired_recipient = NULL,
        retired_note = NULL, retired_location_snapshot = NULL, retired_location_detail_snapshot = NULL,
        retired_parent_uuid_snapshot = NULL, retired_parent_name_snapshot = NULL,
        parent_item_id = CASE WHEN id = @rootId THEN @parentId ELSE parent_item_id END,
        location = CASE WHEN id = @rootId AND @setLocation THEN @location ELSE location END,
        location_detail = CASE WHEN id = @rootId AND @setLocationDetail THEN @locationDetail ELSE location_detail END,
        updated_at = CURRENT_TIMESTAMP
      WHERE id IN (SELECT value FROM json_each(@ids)) AND lifecycle_status = 'retired'
    `).run({
      ids: JSON.stringify(ids), rootId, parentId, setLocation: location === undefined ? 0 : 1, location: location ?? null,
      setLocationDetail: locationDetail === undefined ? 0 : 1, locationDetail: locationDetail ?? null
    }).changes;
  }

  countChildren(id) {
    return this.db.prepare('SELECT COUNT(*) AS count FROM items WHERE parent_item_id = ?').get(id).count;
  }

  deleteById(id) {
    return this.db.prepare('DELETE FROM items WHERE id = ?').run(id).changes;
  }
}
