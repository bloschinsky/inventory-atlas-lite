import { computed, reactive, ref, watch } from 'vue';
import { ROOT, openingGrowth, pendingGrowth, visibleRows } from './hierarchyTree.js';
import { GROUPINGS } from '../../shared/hierarchyKeys.js';

// Expand all stops before showing more rows than this in the Tree, or after this many requests.
export const TREE_EXPAND_BUDGET = 2000;
export const EXPAND_REQUEST_BUDGET = 250;
const CONCURRENCY = 4;
// How often a running Expand all shows what it has opened so far.
const PUBLISH_MS = 1000;

// The most rows the Tree shows at once; the Graph has its own, smaller limit (see the page).
export const TREE_ROW_LIMIT = 3000;

/*
  The opened branches of the Hierarchy page, shared by the Tree and Graph views so switching views
  keeps them. Each of the four groupings keeps its own browsing set, because the same item can sit at
  a different place in each projection, so switching Location -> Category -> Location restores both. A search
  keeps a separate set, so clearing it returns to the branches the user had opened before it.
  `view` and `search` are refs of the page (a hierarchySource context and a search result or null);
  `rowLimit()` the most rows the current view shows, whatever is open.

  Every open branch that is not loaded yet is requested here, and only those that show within the row
  limit: nothing is prefetched, and nothing past the limit is loaded.
*/
export function useHierarchyExpansion(view, search, { rowLimit = () => TREE_ROW_LIMIT } = {}) {
  const browseExpanded = Object.fromEntries(GROUPINGS.map(group => [group, ref(new Set())]));
  const searchExpanded = ref(new Set());
  const expansion = () => (search.value ? searchExpanded : browseExpanded[view.value.group]);
  const expanded = computed(() => expansion().value);
  const progress = reactive({ running: false, partial: false });
  const rows = computed(() => visibleRows(view.value, expansion().value, search.value, { limit: rowLimit() }));
  // True when open rows are left out because the view shows its most rows; with a search, how many
  // of its loaded matches are shown and how many did not fit (only when its paths alone pass the limit).
  const truncated = computed(() => rows.value.truncated);
  const shownMatches = computed(() => rows.value.shownMatches ?? 0);
  const hiddenMatches = computed(() => rows.value.hiddenMatches ?? 0);

  // A new search opens its paths; a further page of the same search adds its paths to what is open.
  let shownScope = null;
  watch(search, value => {
    if (!value) { shownScope = null; return; }
    const kept = value.scope === shownScope ? searchExpanded.value : [];
    searchExpanded.value = new Set([...kept, ...value.expanded]);
    shownScope = value.scope;
  });

  /*
    The root (the group summary, also behind the page's total and loading state) and every open branch
    without its first page load as soon as they show, during a search as well. Then the cache is kept
    within its budget around the rows shown, whenever they change and whenever a load settles, a
    load whose rows are not shown included; not while Expand all works on branches it has not shown
    yet.
  */
  watch([rows, () => view.value.branch(ROOT)?.status, () => progress.running, () => view.value.size()], () => {
    const context = view.value;
    if (!context.branch(ROOT)) context.load(ROOT);
    for (const row of rows.value) if (row.type === 'loading' && !row.requested) context.load(row.branchKey);
    if (!progress.running) {
      const open = new Set([ROOT]);
      const visible = new Set();
      for (const row of rows.value) {
        visible.add(row.key);
        if (row.expanded) open.add(row.key);
      }
      context.trim({ open, visible });
    }
  }, { immediate: true });

  // Sets are replaced rather than mutated, so the computed rows always follow.
  function setExpanded(next) { expansion().value = next; }
  function toggle(key) {
    const next = new Set(expansion().value);
    if (next.has(key)) next.delete(key); else next.add(key);
    setExpanded(next);
  }

  /*
    Expand all within a budget: open every branch and load every page, breadth first in row order,
    at most CONCURRENCY requests in flight, requests already in flight included (closed branches in
    the batches of the source's planBatches(), so a step is charged the requests it really sends,
    however long its keys are), until nothing is left (a
    small inventory opens completely, as before) or the next step could pass `budget` rows or
    `requestBudget` requests. A step is counted on the cached data (a cached branch opens with all
    of its loaded pages and the branches left open below it) plus the most its loads can add. It
    works on its own copy of the opened set and shows it every PUBLISH_MS and at the end, so the
    views do not redraw every row after every step. The result says whether it stopped early, so the
    page can say that some branches stayed closed. Collapse all, a new Expand all, a new search, or
    `stop()` cancels a running one.
  */
  let run = 0;
  async function expandAll({ budget = TREE_EXPAND_BUDGET, requestBudget = EXPAND_REQUEST_BUDGET } = {}) {
    const token = ++run;
    Object.assign(progress, { running: true, partial: false });
    let requests = 0;
    let partial = false;
    const context = view.value;
    const target = expansion();
    const searched = search.value;
    const opening = new Set(target.value);
    let shown = Date.now();
    const publish = () => {
      target.value = new Set([...target.value, ...opening]);
      shown = Date.now();
    };
    const current = () => (token === run && view.value === context && expansion() === target && search.value === searched
      ? visibleRows(context, opening, searched, { limit: budget + 1 }) : null);
    try {
      for (;;) {
        const visible = current();
        if (!visible) return;
        if (visible.truncated) { partial = true; break; }
        if (Date.now() - shown >= PUBLISH_MS) publish();
        // The requests this step may start: what is already in flight counts against CONCURRENCY.
        const slots = CONCURRENCY - context.inFlight();
        // Branches that are still loading, or failed to start, load first, if what they bring fits.
        const waiting = visible.filter(row => row.type === 'loading');
        if (waiting.length) {
          if (visible.length + waiting.reduce((sum, row) => sum + pendingGrowth(row), 0) > budget) { partial = true; break; }
          // Only a branch nobody has requested yet costs a request; the others are already on their way.
          const plan = context.planBatches();
          for (const row of waiting) {
            if (row.requested) continue;
            if (plan.costWith(row.branchKey) > Math.min(slots, requestBudget - requests)) break;
            plan.add(row.branchKey);
          }
          const requested = waiting.filter(row => row.requested);
          if (!plan.batches.length && !requested.length) {
            if (slots > 0) { partial = true; break; }
            await context.idle();
            continue;
          }
          requests += plan.batches.length;
          await Promise.all([...requested.map(row => context.load(row.branchKey)), context.loadMany(plan.batches.flat())]);
          continue;
        }
        if (slots <= 0) { await context.idle(); continue; }
        // The next closed branches and further pages, in row order, while they fit both budgets.
        let size = visible.length;
        const opened = [];
        const pages = [];
        const plan = context.planBatches();
        for (const row of visible) {
          if (row.type !== 'more' && !(row.childCount > 0 && !row.expanded)) continue;
          const next = pages.length + (row.type === 'more' ? 1 + plan.batches.length : plan.costWith(row.key));
          if (next > slots) break;
          const growth = row.type === 'more' ? pendingGrowth(row) : openingGrowth(context, opening, searched, row);
          if (size + growth > budget || requests + next > requestBudget) { partial = true; break; }
          size += growth;
          if (row.type === 'more') pages.push(row);
          else { opened.push(row); plan.add(row.key); }
        }
        if (!opened.length && !pages.length) {
          partial = partial || visible.some(row => row.type === 'error');
          break;
        }
        requests += pages.length + plan.batches.length;
        for (const row of opened) opening.add(row.key);
        await Promise.all([context.loadMany(opened.map(row => row.key)), ...pages.map(row => context.load(row.branchKey, { more: true }))]);
      }
      if (!current()) return;
      publish();
      progress.partial = partial;
    } finally {
      if (token === run) progress.running = false;
    }
  }
  const stop = () => { run += 1; progress.running = false; };
  const collapseAll = () => { stop(); progress.partial = false; setExpanded(new Set()); };

  // How many rows opening the closed `row` would add, cached branches below it included.
  const growthOf = row => openingGrowth(view.value, expansion().value, search.value, row);

  return { rows, expanded, truncated, shownMatches, hiddenMatches, toggle, expandAll, collapseAll, stop, progress, growthOf };
}
