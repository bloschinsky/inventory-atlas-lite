import { httpError } from '../httpError.js';
import { errorBody } from '../../../shared/appError.js';
import { itemImportRequestBody, readItemImportDocument } from '../../../shared/itemImport.js';
import { readBatchPhotos, verifyBatchPhotos } from '../../../shared/batchPhotos.js';
import { isCustomColumnKey } from '../../../shared/itemColumns.js';
import { buildItemColumns } from './itemColumns.js';
import { readFieldValues, readItemDetails, requiredText, validateIsNew, validateQuantity, validateSourceUrl } from '../../../shared/itemValidation.js';
import { isConditionGrade } from '../../../shared/conditionGrades.js';
import { COLOR_KEYS } from '../../../shared/colors.js';
import { LIFECYCLE_FILTERS } from '../../../shared/itemLifecycle.js';
import { MAX_ITEM_EDIT_RELATIONS, itemEditRevision, itemEditSchema } from '../../../shared/itemEdit.js';

const RETIREMENT_COLUMNS = ['retired_at', 'retired_reason', 'retired_recipient', 'retired_note', 'retired_location_snapshot',
  'retired_location_detail_snapshot', 'retired_parent_uuid_snapshot', 'retired_parent_name_snapshot'];

/*
  The retirement columns as one object, or null for an active item. The location, the Specific
  location, and the former container are snapshots taken when the item was retired; they never follow
  later changes.
*/
const retirementResponse = row => (row.lifecycle_status === 'retired' ? {
  reason: row.retired_reason,
  retired_at: row.retired_at,
  recipient: row.retired_recipient,
  note: row.retired_note,
  last_location: row.retired_location_snapshot,
  last_location_detail: row.retired_location_detail_snapshot,
  former_parent: row.retired_parent_name_snapshot === null ? null
    : { uuid: row.retired_parent_uuid_snapshot, name: row.retired_parent_name_snapshot }
} : null);

// The stored purchase price columns are presented as one object, exactly as the API always has, the
// stored 0/1 New flag as a boolean, and the retirement columns as one `retirement` object.
const itemResponse = item => {
  if (!item) return item;
  const { purchase_price_amount: amount, purchase_price_currency: currency, ...rest } = item;
  for (const column of RETIREMENT_COLUMNS) delete rest[column];
  return {
    ...rest, is_new: Boolean(rest.is_new), purchase_price: amount === null ? null : { amount, currency },
    retirement: retirementResponse(item)
  };
};

/*
  The lifecycle view of a list request: active by default, so retired items never appear unless
  asked for. An unknown view is refused rather than silently widened.
*/
export const readLifecycleFilter = value => {
  if (value === undefined || value === '') return 'active';
  if (!LIFECYCLE_FILTERS.includes(value)) throw httpError(400, 'ITEM_LIFECYCLE_FILTER_INVALID');
  return value;
};

// The page of a list request: 1-based, with 1..100 items per page (12 by default).
export const readListPage = query => ({
  page: Math.max(1, Number.parseInt(query.page) || 1),
  pageSize: Math.min(100, Math.max(1, Number.parseInt(query.pageSize) || 12))
});

export const presentLocation = value => (value && value.trim() ? value : null);

/*
  A nested item is displayed at the location and Specific location of the top-most container that
  holds it, while its own saved values stay untouched in the database. `root` is that container, or
  the item itself. Both come from the same root, so a root without a Specific location shows none,
  even when an item between them has one; `effective_location_source` names that root for both.
*/
const withEffectiveLocation = (item, root) => ({
  ...item,
  effective_location: presentLocation(root ? root.location : item.location),
  effective_location_detail: presentLocation(root ? root.location_detail : item.location_detail),
  effective_location_source: root && root.id !== item.id ? { id: root.id, uuid: root.uuid, name: root.name } : null
});

// The list query labels every row with its root in one pass, so no extra query is made per item.
export const listedItemResponse = row => {
  const { root_id: id, root_uuid: uuid, root_name: name, root_location: location, root_location_detail: detail, ...rest } = row;
  return withEffectiveLocation(itemResponse(rest), id ? { id, uuid, name, location, location_detail: detail } : null);
};

// Generous enough for a whole shelf of boxes, small enough that the browser can still lay out and
// print every page of the job without locking up.
export const MAX_LABELS_PER_PRINT = 500;

export class ItemService {
  // `imageVerifier(buffer, type)` decodes uploaded batch photos; see shared/batchPhotos.js. `writeGate`
  // (DatabaseMaintenance on the server, absent in the demo) keeps that wait from crossing a restore or reset.
  // `itemRelationRepository` gives item details the count of its Related Items.
  constructor({
    itemRepository, customFieldRepository, itemPhotoRepository, categoryRepository, itemHistoryService, itemRelationRepository, imageVerifier, writeGate
  }) {
    this.items = itemRepository;
    this.relations = itemRelationRepository;
    this.imageVerifier = imageVerifier;
    this.writeGate = writeGate;
    this.history = itemHistoryService;
    this.fields = customFieldRepository;
    this.photos = itemPhotoRepository;
    this.categories = categoryRepository;
  }

  requireItem(id) {
    const item = this.items.findDetailed(id);
    if (!item) throw httpError(404, 'ITEM_NOT_FOUND');
    return item;
  }

  // Single-item responses resolve the chain upwards from the item itself.
  present(item) {
    return withEffectiveLocation(itemResponse(item), this.items.findRoot(item.id));
  }

  // Every column the Items view can show, including the merged custom field columns.
  columns() {
    return { fields: buildItemColumns(this.fields.listAll()) };
  }

  /*
    The filter and sort of an Items request, without its page or its columns: the one query contract
    that the list and the report share. `sort` carries a column key from the columns catalog and is
    only ever resolved to known field ids here; an unknown sort falls back to the name. `condition`
    filters by one grade key, or by "unset" for items without a grade; anything else is ignored.
    `colorField` names a Color column and `color` one of its group keys, or "unset" for the items of
    its categories without a color; an unknown column or group applies no color filter. `customColumns`
    is the merged custom column catalog, when the caller already has it.
  */
  listCriteria(query = {}, customColumns = null) {
    const columns = customColumns ?? (isCustomColumnKey(query.sort) || isCustomColumnKey(query.colorField) ? this.customColumns() : new Map());
    const sortColumn = columns.get(query.sort);
    const colorColumn = columns.get(query.colorField);
    const colorKey = query.color === 'unset' ? null : COLOR_KEYS.includes(query.color) ? query.color : undefined;
    return {
      search: String(query.search || '').trim(),
      categoryId: Number.parseInt(query.categoryId) || null,
      conditionGrade: query.condition === 'unset' ? null : isConditionGrade(query.condition) ? query.condition : undefined,
      color: colorColumn?.type === 'color' && colorKey !== undefined ? { fieldIds: colorColumn.fieldIds, key: colorKey } : null,
      lifecycle: readLifecycleFilter(query.lifecycle),
      sort: sortColumn ? { fieldIds: sortColumn.fieldIds, type: sortColumn.type } : { core: query.sort },
      direction: query.direction
    };
  }

  // The merged custom columns of the Items view by key.
  customColumns() {
    return new Map(buildItemColumns(this.fields.listAll()).filter(column => !column.core).map(column => [column.key, column]));
  }

  /*
    One page of the Items view. `fields` lists the custom column keys to load; an unknown key is
    ignored. Only the requested custom columns get values, loaded for the whole page in one query.
  */
  list(query = {}) {
    const { page, pageSize } = readListPage(query);
    const requestedKeys = String(query.fields || '').split(',').filter(isCustomColumnKey);
    const customColumns = requestedKeys.length || isCustomColumnKey(query.sort) || isCustomColumnKey(query.colorField)
      ? this.customColumns()
      : new Map();
    const { rows, total } = this.items.search({ ...this.listCriteria(query, customColumns), limit: pageSize, offset: (page - 1) * pageSize });
    const columnByFieldId = new Map(requestedKeys.map(key => customColumns.get(key)).filter(Boolean)
      .flatMap(column => column.fieldIds.map(id => [id, column.key])));
    const values = new Map(rows.map(row => [row.id, {}]));
    if (columnByFieldId.size && rows.length) {
      for (const value of this.items.listColumnValues(rows.map(row => row.id), [...columnByFieldId.keys()])) {
        values.get(value.item_id)[columnByFieldId.get(value.field_id)] = value.value;
      }
    }
    return {
      items: rows.map(row => ({ ...listedItemResponse(row), custom_values: values.get(row.id) })),
      pagination: { page, pageSize, total, pages: Math.max(1, Math.ceil(total / pageSize)) }
    };
  }

  /*
    The flat node list of the Hierarchy page. Each view derives its own structure from `parent_id`;
    the response never nests items, and the location is the same inherited one the list shows.
    `lifecycle` selects the active (default), retired, or all items; every view stays a valid forest.
  */
  hierarchy(query = {}) {
    return {
      items: this.items.listHierarchy(readLifecycleFilter(query.lifecycle)).map(row => {
        const { location, location_detail: detail, root_id: rootId, root_location: rootLocation, root_location_detail: rootDetail, ...node } = row;
        return {
          ...node,
          effective_location: presentLocation(rootId ? rootLocation : location),
          effective_location_detail: presentLocation(rootId ? rootDetail : detail)
        };
      })
    };
  }

  /*
    An item may never be stored inside itself or inside anything it already contains, and only inside
    a container of its own lifecycle status: `lifecycle=retired` lists the retired containers a
    retired item may be kept in; every other value lists the active ones.
  */
  parentCandidates(query = {}) {
    const excludeId = Number.parseInt(query.excludeId) || null;
    return this.items.listParentCandidates({
      search: String(query.search || '').trim(),
      excludedIds: excludeId ? this.items.listSubtreeIds([excludeId]) : [],
      lifecycle: query.lifecycle === 'retired' ? 'retired' : 'active'
    });
  }

  // Previously saved Transferred To values for the free-text autocomplete in the item form.
  transferredToSuggestions(query = {}) {
    return this.items.listTransferredToSuggestions(
      String(query.search || '').trim(),
      Math.min(20, Math.max(1, Number.parseInt(query.limit) || 10))
    );
  }

  /*
    Locations already in use, for the Location autocomplete in the item form: a case-insensitive prefix
    match, most used first, then alphabetical. Spellings that differ only in case are one suggestion
    shown in its most used spelling. The grouping and matching happen here rather than in SQL because
    SQLite folds the case of ASCII letters only, and locations are often Cyrillic. There are only as
    many rows as distinct top-level locations, so reading them all stays cheap.
  */
  locationSuggestions(query = {}) {
    const search = String(query.search || '').trim().toLocaleLowerCase();
    const limit = Math.min(20, Math.max(1, Number.parseInt(query.limit) || 10));
    const groups = new Map();
    for (const { value, usage_count: count } of this.items.listRootLocations()) {
      const key = value.toLocaleLowerCase();
      if (!key.startsWith(search)) continue;
      const group = groups.get(key) || { value, usage_count: 0, top: 0 };
      if (count > group.top || (count === group.top && value < group.value)) Object.assign(group, { value, top: count });
      group.usage_count += count;
      groups.set(key, group);
    }
    return [...groups.values()]
      .sort((a, b) => b.usage_count - a.usage_count || a.value.localeCompare(b.value) || (a.value < b.value ? -1 : 1))
      .slice(0, limit)
      .map(({ value, usage_count }) => ({ value, usage_count }));
  }

  // Label data for a print job, in the order the items were selected. Items deleted since they were
  // selected are reported back instead of failing the whole job.
  labels(body) {
    const uuids = body?.uuids;
    if (!Array.isArray(uuids) || !uuids.length) throw httpError(400, 'LABELS_NO_ITEMS');
    if (uuids.some(uuid => typeof uuid !== 'string')) throw httpError(400, 'LABELS_INVALID_UUIDS');
    const requested = [...new Set(uuids.map(uuid => uuid.trim().toLowerCase()))];
    if (requested.length > MAX_LABELS_PER_PRINT) {
      throw httpError(400, 'LABELS_TOO_MANY', { max: MAX_LABELS_PER_PRINT, count: requested.length });
    }
    const found = new Map(this.items.findLabels(requested).map(row => [row.uuid, {
      uuid: row.uuid,
      name: row.name,
      description: row.description,
      category_name: row.category_name,
      effective_location: presentLocation(row.root_id ? row.root_location : row.location),
      effective_location_detail: presentLocation(row.root_id ? row.root_location_detail : row.location_detail)
    }]));
    return {
      items: requested.filter(uuid => found.has(uuid)).map(uuid => found.get(uuid)),
      missing: requested.filter(uuid => !found.has(uuid))
    };
  }

  get(id) {
    const item = this.requireItem(id);
    item.fields = this.items.listFieldValues(item.id, item.category_id);
    item.photos = this.photos.listMetadata(item.id);
    item.parent = item.parent_item_id ? this.items.findRef(item.parent_item_id) : null;
    item.children = this.items.listChildren(item.id);
    // What a nested audit of this container would check: every item below it, not the item itself.
    item.descendant_count = item.children.length ? this.items.listSubtreeIds([item.id]).filter(id => id !== item.id).length : 0;
    item.open_transfer = this.history.openTransfer(item.id);
    // Only the count: the related items themselves are read page by page from /api/items/:id/relations.
    const relations = this.relationState(item.id);
    item.related_count = relations.count;
    // The persisted revision and field schema that Edit as JSON exports and a conditional save checks.
    item.edit_revision = itemEditRevision(item, item.fields, relations);
    item.edit_schema = itemEditSchema(item.category_id, item.category_name, item.fields);
    return this.present(item);
  }

  // One page of the item's activity history, by numeric id or UUID like every item route.
  activity(id, query) {
    return this.history.list(this.requireItem(id).id, query);
  }

  // `item` is the edited item, or null for a new one, which is always active.
  resolveParentId(raw, item = null) {
    if (raw === null || raw === undefined || raw === '') return null;
    const parentId = Number.parseInt(raw);
    const parent = Number.isInteger(parentId) ? this.items.findRef(parentId) : null;
    if (!parent) throw httpError(400, 'PARENT_ITEM_NOT_FOUND');
    this.assertSameLifecycle(parent, item?.lifecycle_status ?? 'active');
    this.assertSingleUnit(parent);
    if (item) this.assertCanContain(parentId, [item.id]);
    return parentId;
  }

  // A container and its contents always share one lifecycle status.
  assertSameLifecycle(parent, status) {
    if (parent.lifecycle_status !== status) throw httpError(400, 'ITEM_PARENT_LIFECYCLE_MISMATCH');
  }

  /*
    A record of several units stands for all of them at once, so it can lie inside a container but is
    never one itself: which unit would hold the contents is unknown. This is the destination side of the
    rule, for every way of storing something; assertQuantityFits() is the other side.
  */
  assertSingleUnit(parent) {
    if (parent.quantity > 1) throw httpError(409, 'ITEM_GROUP_CANNOT_CONTAIN', { name: parent.name, quantity: parent.quantity });
  }

  // An item that holds others, active or retired, stays one unit until its contents are moved out.
  assertQuantityFits(item, quantity) {
    const contained = quantity > 1 ? this.items.countChildren(item.id) : 0;
    if (contained) throw httpError(409, 'ITEM_CONTAINER_QUANTITY', { count: contained });
  }

  /*
    The one containment rule of every move, single or bulk: the moved items may go inside `parentId`
    only when it is none of them and none of them is a container above it, which would make the
    destination part of what is being moved.
  */
  assertCanContain(parentId, movedIds) {
    if (movedIds.includes(parentId)) throw httpError(400, 'ITEM_CANNOT_CONTAIN_ITSELF');
    const above = new Set(this.items.listAncestorIds(parentId));
    if (movedIds.some(id => above.has(id))) throw httpError(400, 'ITEM_PARENT_CYCLE');
  }

  /*
    The distinct items a bulk request names, by numeric id or UUID. Every one must still exist, so
    a stale selection is refused as a whole instead of being moved in part.
  */
  resolveSelection(itemIds) {
    if (!Array.isArray(itemIds) || !itemIds.length) throw httpError(400, 'BULK_MOVE_NO_ITEMS');
    const keys = itemIds.map(key => (typeof key === 'string' ? key.trim().toLowerCase() : key));
    const ids = keys.filter(key => Number.isInteger(key) || /^\d+$/.test(key)).map(Number);
    const uuids = keys.filter(key => typeof key === 'string' && !/^\d+$/.test(key));
    if (ids.length + uuids.length !== keys.length) throw httpError(400, 'BULK_MOVE_INVALID_ITEMS');
    const rows = this.items.findRefs({ ids, uuids });
    const found = new Set(rows.flatMap(row => [row.id, row.uuid]));
    const missing = new Set([...ids, ...uuids].filter(key => !found.has(key))).size;
    if (missing) throw httpError(404, 'BULK_MOVE_ITEMS_NOT_FOUND', { count: missing });
    return rows;
  }

  // The selected items without a selected container above them. Moving these carries every other
  // selected item along inside its own subtree, so the internal structure is preserved.
  selectionRoots(selected) {
    const selectedIds = new Set(selected.map(item => item.id));
    const nested = new Set(this.items.listAncestorLinks([...selectedIds])
      .filter(link => selectedIds.has(link.ancestor_id)).map(link => link.item_id));
    return selected.filter(item => !nested.has(item.id));
  }

  // What the Move dialog shows: how the selection reduces to roots, and the destinations that remain
  // valid for all of them. It never writes; the move checks everything again when it runs.
  bulkMovePreview(body) {
    const selected = this.resolveSelection(body?.item_ids);
    const roots = this.selectionRoots(selected);
    return {
      selected_count: selected.length,
      root_count: roots.length,
      candidates: this.items.listParentCandidates({
        search: String(body.search || '').trim(),
        excludedIds: this.items.listSubtreeIds(roots.map(root => root.id)),
        lifecycle: 'active'
      })
    };
  }

  /*
    Moves the selection roots inside one destination in a single transaction, reading the hierarchy
    as it is now rather than as the browser last saw it. Any refusal leaves every item where it was.
    Roots already inside the destination are reported as unchanged and not written. Only active
    items move into an active container: a selection with retired items is refused as a whole.
  */
  bulkMove(body) {
    return this.items.transaction(() => {
      const selected = this.resolveSelection(body?.item_ids);
      const raw = body.parent_item_id;
      if (raw === null || raw === undefined || raw === '') throw httpError(400, 'BULK_MOVE_PARENT_REQUIRED');
      const parentId = Number.parseInt(raw);
      const parent = Number.isInteger(parentId) ? this.items.findRef(parentId) : null;
      if (!parent) throw httpError(400, 'PARENT_ITEM_NOT_FOUND');
      this.assertSameLifecycle(parent, 'active');
      this.assertSingleUnit(parent);
      const retired = selected.filter(item => item.lifecycle_status !== 'active').length;
      if (retired) throw httpError(409, 'BULK_MOVE_RETIRED_ITEMS', { count: retired });
      const roots = this.selectionRoots(selected);
      this.assertCanContain(parent.id, roots.map(root => root.id));
      const moved = roots.filter(root => root.parent_item_id !== parent.id).map(root => root.id);
      if (moved.length) this.history.track('bulk_move', moved, () => this.items.setParent(moved, parent.id));
      return {
        selected_count: selected.length,
        root_count: roots.length,
        moved_count: moved.length,
        unchanged_count: roots.length - moved.length,
        parent,
        moved_root_ids: moved
      };
    });
  }

  // Shared attribute rules of create and update. The field values are returned separately because
  // they are written to their own table once the item row exists.
  readAttributes(body, item = null) {
    const name = requiredText(body?.name, 'ITEM_NAME_REQUIRED');
    const categoryId = Number.parseInt(body?.category_id);
    if (!this.categories.findById(categoryId)) throw httpError(400, 'CATEGORY_REQUIRED');
    const values = readFieldValues(body.field_values, this.fields.listTypesByCategory(categoryId));
    const quantity = validateQuantity(body.quantity, item?.quantity);
    if (item) this.assertQuantityFits(item, quantity);
    const parentId = this.resolveParentId(body.parent_item_id, item);
    return {
      values,
      attributes: {
        name, categoryId, quantity, isNew: validateIsNew(body.is_new), ...readItemDetails(body, item),
        sourceUrl: validateSourceUrl(body.source_url), parentId
      }
    };
  }

  // Callers wrap it in a transaction, so the item row and its field values are written together.
  insertItem(body) {
    const { values, attributes } = this.readAttributes(body);
    const itemId = this.items.insert(attributes);
    for (const [fieldId, value] of values) this.items.saveFieldValue(itemId, fieldId, value);
    return itemId;
  }

  create(body) {
    const id = this.items.transaction(() => this.insertItem(body));
    return this.present(this.items.findDetailed(id));
  }

  /*
    The import document is read again here: the client preview is convenience, not the authority.
    Every item then goes through the regular create rules inside one transaction, so a single
    refusal or failure leaves the database exactly as it was.
  */
  readBatch(body) {
    const category = this.categories.findById(Number.parseInt(body?.categoryId));
    if (!category) throw httpError(400, 'CATEGORY_REQUIRED');
    const fields = this.fields.listByCategory(category.id);
    try {
      return { category, fields, drafts: readItemImportDocument(body.document, { categoryName: category.name, fields }) };
    } catch (error) {
      throw error.status ? error : httpError(400, 'INVALID_REQUEST');
    }
  }

  // A batch without photos: the JSON request. It has no files, so a photo manifest that lists any
  // (or is malformed) is refused rather than ignored; an absent or empty one is the plain batch.
  createBatch(body) {
    const batch = this.readBatch(body);
    return this.writeBatch(batch, readBatchPhotos(body.photos, [], batch.drafts.length));
  }

  /*
    A batch with photos: the uploaded `files` of a multipart request, mapped to the items by
    `body.photos` (shared/batchPhotos.js). The mapping is checked and every photo is decoded by the
    injected `imageVerifier` before anything is written; the photos are then stored in the batch's
    transaction in their submitted order, so the first photo of an item is its cover.

    Decoding awaits, so the database may change meanwhile. After it, with nothing awaited until the
    transaction ends, the write gate refuses if a restore or reset ran or is running, and the
    document is read again against the category and fields as they are now: a renamed or deleted
    category or field refuses the batch instead of writing values checked against old names.
  */
  async createBatchWithPhotos(body, files) {
    const ticket = this.writeGate?.writeTicket();
    const { drafts } = this.readBatch(body);
    const photos = readBatchPhotos(body.photos, files, drafts.length);
    await verifyBatchPhotos(photos, this.imageVerifier);
    this.writeGate?.assertWriteTicket(ticket);
    return this.writeBatch(this.readBatch(body), photos);
  }

  /*
    The response, each item with its photo metadata, is built inside the transaction too: once it
    commits, nothing is left that could fail and report an error for a batch that was created.
  */
  writeBatch({ category, fields, drafts }, photos) {
    return this.items.transaction(() => drafts.map((draft, index) => {
      let itemId;
      try {
        itemId = this.insertItem(itemImportRequestBody(draft, category.id, fields));
      } catch (error) {
        // The refusal of one draft names its position; the original reason travels as a nested error.
        if (error.code && error.status) throw httpError(error.status, 'BATCH_ITEM_INVALID', { index: index + 1, reason: errorBody(error) });
        throw error;
      }
      if (photos[index].length) this.photos.insertMany(itemId, photos[index]);
      return itemId;
    }).map(id => ({ ...this.present(this.items.findDetailed(id)), photos: this.photos.listMetadata(id) })));
  }

  /*
    An optional conditional save: `expected_revision` is the revision (shared/itemEdit.js) the client
    reviewed its changes against. It is compared inside the update's transaction, so a newer write,
    a changed field definition, or another item at this address refuses the save as a whole.
  */
  relationState(itemId) {
    return this.relations ? this.relations.revisionState(itemId) : { count: 0, last: null };
  }

  assertRevision(current, expected) {
    if (expected === undefined) return;
    if (typeof expected !== 'string') throw httpError(400, 'ITEM_EDIT_METADATA_INVALID', { property: 'expected_revision' });
    if (itemEditRevision(current, this.items.listFieldValues(current.id, current.category_id), this.relationState(current.id)) !== expected) {
      throw httpError(409, 'ITEM_EDIT_CONFLICT');
    }
  }

  update(id, body) {
    const updated = this.items.transaction(() => {
      const current = this.requireItem(id);
      this.assertRevision(current, body?.expected_revision);
      const { values, attributes } = this.readAttributes(body, current);
      // History compares the item and everything inside it before and after the save.
      const relationChanges = this.readRelationChanges(current, body);
      this.history.track('item_update', [current.id], () => {
        this.items.update(current.id, attributes);
        for (const [fieldId, value] of values) this.items.saveFieldValue(current.id, fieldId, value);
      });
      // Relations are not item values and record no history; they are written in the same transaction.
      if (relationChanges) {
        this.relations.insertPairs(current.id, relationChanges.add);
        for (const relatedId of relationChanges.remove) this.relations.deletePair(current.id, relatedId);
      }
      // The revision this save committed, read in the same transaction: a client that goes on
      // editing (such as after a failed photo upload) checks its next save against this one.
      const item = this.items.findDetailed(current.id);
      item.edit_revision = itemEditRevision(item, this.items.listFieldValues(item.id, item.category_id), this.relationState(item.id));
      return item;
    });
    return this.present(updated);
  }

  /*
    The Related Items changes that Edit as JSON reviewed: `related_items` is { add, remove }, each a
    list of UUIDs. They are accepted only with `expected_revision`, which covers the relation set, so
    they apply to exactly the set the user reviewed. An added item must exist and cannot be the item
    itself; the whole save is refused otherwise. A removal of a relation that is already gone changes
    nothing. Returns item ids to link and unlink, or null without changes.
  */
  readRelationChanges(item, body) {
    const changes = body?.related_items;
    if (changes === undefined || changes === null) return null;
    if (body.expected_revision === undefined) throw httpError(400, 'ITEM_EDIT_METADATA_INVALID', { property: 'expected_revision' });
    const invalid = () => httpError(400, 'ITEM_RELATION_CHANGES_INVALID', { max: MAX_ITEM_EDIT_RELATIONS });
    if (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).some(key => !['add', 'remove'].includes(key))) throw invalid();
    const read = list => {
      if (list === undefined) return [];
      if (!Array.isArray(list) || list.length > MAX_ITEM_EDIT_RELATIONS
        || list.some(uuid => typeof uuid !== 'string' || !/^[0-9a-f-]{36}$/i.test(uuid.trim()))) throw invalid();
      return [...new Set(list.map(uuid => uuid.trim().toLowerCase()))];
    };
    const add = read(changes.add);
    const remove = read(changes.remove);
    if (add.some(uuid => remove.includes(uuid))) throw invalid();
    if (add.includes(item.uuid.toLowerCase())) throw httpError(400, 'ITEM_RELATION_SELF');
    if (!add.length && !remove.length) return null;
    const ids = new Map(this.items.findRefs({ ids: [], uuids: [...add, ...remove] }).map(row => [row.uuid, row.id]));
    const missing = add.filter(uuid => !ids.has(uuid)).length;
    if (missing) throw httpError(404, 'ITEM_RELATION_ITEMS_NOT_FOUND', { count: missing });
    return { add: add.map(uuid => ids.get(uuid)), remove: remove.filter(uuid => ids.has(uuid)).map(uuid => ids.get(uuid)) };
  }

  remove(id) {
    const item = this.requireItem(id);
    const contained = this.items.countChildren(item.id);
    if (contained) throw httpError(409, 'ITEM_HAS_CHILDREN', { count: contained });
    // A permanent delete removes the item's own history and loans with it, in one transaction.
    this.items.transaction(() => {
      this.history.forgetItem(item.id);
      this.items.deleteById(item.id);
    });
  }
}
