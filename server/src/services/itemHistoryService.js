import { httpError } from '../httpError.js';

// The timeline filters and the event types each one shows. Every event type appears under All.
export const HISTORY_FILTERS = {
  all: ['location_changed', 'container_changed', 'recipient_changed', 'transferred', 'returned', 'retired', 'restored',
    'new_status_changed', 'condition_changed', 'quantity_changed'],
  location: ['location_changed', 'container_changed'],
  transfer: ['recipient_changed', 'transferred', 'returned'],
  lifecycle: ['retired', 'restored'],
  condition_usage: ['new_status_changed', 'condition_changed'],
  quantity: ['quantity_changed']
};

// The New flag as a stable, language-neutral history value.
const usage = isNew => (Number(isNew) === 1 ? 'new' : 'used');

export const HISTORY_PAGE_SIZE = 20;
export const MAX_HISTORY_PAGE_SIZE = 50;

/*
  Free-text locations, Specific locations, and recipients are compared without surrounding whitespace
  and letter case, like the Hierarchy groups them, so a formatting edit is never reported as a move.
  Blank is no value.
  The stored snapshots keep the exact text.
*/
export const historyKey = value => (value ?? '').trim().toLowerCase();
const present = value => (value && value.trim() ? value : null);

/*
  One snapshot row per item. An item reached from several of the given ids (a bulk replacement can
  match a box and its contents) keeps the highest one above it: its visible location comes from
  that direction, so that is the item it moved with.
*/
const byItem = rows => {
  const items = new Map();
  for (const row of rows) {
    const known = items.get(row.id);
    if (!known || row.depth > known.depth) items.set(row.id, row);
  }
  return items;
};

/*
  The events one change produced, from the snapshots taken before and after it in the same
  transaction. An item records a container change only when its own direct container changed, a
  location change only when its effective location or effective Specific location did, wherever that
  came from, and a recipient change only when its Transferred To did. One location change carries both
  values, so editing the Location and the Specific location together is one move, and a saved value
  hidden behind an inherited one is never reported as a move. An item below a changed one names that
  item as the one it moved with. The New flag (`new` / `used`) and the Condition grade (a grade key,
  or null when unset) belong to the item alone: each records an event only when the item's own value
  changed, never for its contents and never inferred from the other; the Quantity follows the same rule. Nothing is recorded for an item
  whose visible state stayed the same.
*/
export function detectChanges(beforeRows, afterRows) {
  const before = byItem(beforeRows);
  const events = [];
  for (const [id, after] of byItem(afterRows)) {
    const previous = before.get(id);
    if (!previous) continue;
    if (previous.parent_item_id !== after.parent_item_id) {
      events.push({
        item_id: id, event_type: 'container_changed',
        from_item_id: previous.parent_item_id, from_item_name: previous.parent_name,
        to_item_id: after.parent_item_id, to_item_name: after.parent_name
      });
    }
    if (['location', 'location_detail'].some(key => historyKey(previous[key]) !== historyKey(after[key]))) {
      events.push({
        item_id: id, event_type: 'location_changed', from_value: present(previous.location), to_value: present(after.location),
        from_detail: present(previous.location_detail), to_detail: present(after.location_detail),
        ...(after.depth > 0 && { via_item_id: after.top_id, via_item_name: after.top_name })
      });
    }
    if (historyKey(previous.transferred_to) !== historyKey(after.transferred_to)) {
      events.push({
        item_id: id, event_type: 'recipient_changed',
        from_value: present(previous.transferred_to), to_value: present(after.transferred_to)
      });
    }
    if (usage(previous.is_new) !== usage(after.is_new)) {
      events.push({ item_id: id, event_type: 'new_status_changed', from_value: usage(previous.is_new), to_value: usage(after.is_new) });
    }
    if ((previous.condition_grade ?? null) !== (after.condition_grade ?? null)) {
      events.push({
        item_id: id, event_type: 'condition_changed',
        from_value: previous.condition_grade ?? null, to_value: after.condition_grade ?? null
      });
    }
    if (previous.quantity !== after.quantity) {
      events.push({ item_id: id, event_type: 'quantity_changed', from_value: String(previous.quantity), to_value: String(after.quantity) });
    }
  }
  return events;
}

const reference = (id, name, exists) => (id || name ? { id, name, exists: Boolean(exists) } : null);

const presentEvent = row => ({
  id: row.id,
  operation_id: row.operation_id,
  operation_type: row.operation_type,
  type: row.event_type,
  occurred_at: row.occurred_at,
  from: row.from_value,
  to: row.to_value,
  from_detail: row.from_detail,
  to_detail: row.to_detail,
  // The signed change of a Quantity event, whose values are stored as text like every other value.
  ...(row.event_type === 'quantity_changed' && { delta: Number(row.to_value) - Number(row.from_value) }),
  from_item: reference(row.from_item_id, row.from_item_name, row.from_item_exists),
  to_item: reference(row.to_item_id, row.to_item_name, row.to_item_exists),
  via_item: reference(row.via_item_id, row.via_item_name, row.via_item_exists),
  transfer: row.transfer_id ? {
    id: row.transfer_id, recipient: row.recipient, transferred_at: row.transferred_at, expected_return_on: row.expected_return_on,
    returned_at: row.returned_at, note: row.note, return_note: row.return_note
  } : null
});

/*
  The append-only activity history of items. Changes are recorded on the server, in the transaction
  of the write that caused them: `track()` compares the affected items before and after the write,
  and `record()` stores explicit events such as a loan. Either everything is written or nothing is.
  `now` returns the current time as an ISO string; it is a dependency so tests can fix the clock.
*/
export class ItemHistoryService {
  constructor({ itemHistoryRepository, now = () => new Date().toISOString() }) {
    this.history = itemHistoryRepository;
    this.now = now;
  }

  // Runs `mutate` for the items `ids` and everything inside them, recording what visibly changed.
  track(operationType, ids, mutate) {
    return this.history.transaction(() => {
      const before = this.history.snapshot(ids);
      const result = mutate();
      this.record(operationType, detectChanges(before, this.history.snapshot(ids)));
      return result;
    });
  }

  /*
    Retire and Restore of the subtree below `rootId`. Each item records one lifecycle event that
    carries its own context instead of separate location and container events: a retirement keeps
    the reason (a stable key, in `to`), the last effective location and Specific location, and, for
    the item itself, the container it was taken out of; a restoration keeps the location, Specific
    location, and container it came back to.
    The contents name the item they were retired or restored with. A retirement is dated when it
    happened (`occurredAt`), like a loan; a restoration when it is recorded.
  */
  trackLifecycle(operationType, rootId, mutate, { reason = null, occurredAt } = {}) {
    return this.history.transaction(() => {
      const retiring = operationType === 'retire';
      const before = retiring ? this.history.snapshot([rootId]) : null;
      const result = mutate();
      const rows = before ?? this.history.snapshot([rootId]);
      this.record(operationType, rows.map(row => ({
        item_id: row.id,
        event_type: retiring ? 'retired' : 'restored',
        ...(occurredAt && { occurred_at: occurredAt }),
        ...(retiring
          ? { from_value: present(row.location), from_detail: present(row.location_detail), to_value: reason }
          : { to_value: present(row.location), to_detail: present(row.location_detail) }),
        ...(row.depth === 0
          ? (retiring
            ? { from_item_id: row.parent_item_id, from_item_name: row.parent_name }
            : { to_item_id: row.parent_item_id, to_item_name: row.parent_name })
          : { via_item_id: row.top_id, via_item_name: row.top_name })
      })));
      return result;
    });
  }

  countOpenTransfers(ids) {
    return this.history.countOpenTransfers(ids);
  }

  // One operation groups the events; an action that changed nothing leaves no trace at all.
  record(operationType, events) {
    if (!events.length) return null;
    const recordedAt = this.now();
    return this.history.transaction(() => {
      const operationId = this.history.insertOperation(operationType, recordedAt);
      this.history.insertEvents(operationId, events.map(event => ({ occurred_at: recordedAt, ...event })));
      return operationId;
    });
  }

  // `type` is one of HISTORY_FILTERS; `cursor` is the id of the last event of the previous page.
  list(itemId, query = {}) {
    const filter = query.type ?? 'all';
    if (!Object.hasOwn(HISTORY_FILTERS, filter)) throw httpError(400, 'INVALID_HISTORY_FILTER');
    const limit = Math.min(MAX_HISTORY_PAGE_SIZE, Math.max(1, Number.parseInt(query.limit) || HISTORY_PAGE_SIZE));
    let after = null;
    if (query.cursor !== undefined && query.cursor !== '') {
      const cursor = /^\d+$/.test(String(query.cursor)) ? Number(query.cursor) : null;
      after = cursor && this.history.findEventPosition(itemId, cursor);
      if (!after) throw httpError(400, 'INVALID_HISTORY_CURSOR');
    }
    const rows = this.history.listEvents({ itemId, types: HISTORY_FILTERS[filter], after, limit: limit + 1 });
    const page = rows.slice(0, limit);
    return { events: page.map(presentEvent), next_cursor: rows.length > limit ? page.at(-1).id : null };
  }

  openTransfer(itemId) {
    return this.history.findOpenTransfer(itemId) ?? null;
  }

  // Called inside the transaction that permanently deletes the item.
  forgetItem(itemId) {
    this.history.deleteItemOperations(itemId);
  }
}
