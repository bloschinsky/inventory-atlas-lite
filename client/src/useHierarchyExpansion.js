import { computed, reactive, ref, watch } from 'vue';
import { ROOT, visibleRows } from './hierarchyTree.js';
import { BRANCH_BATCH, PAGE_SIZE } from './hierarchySource.js';

// Expand all stops before showing more rows than this in the Tree, or after this many requests.
export const TREE_EXPAND_BUDGET = 2000;
export const EXPAND_REQUEST_BUDGET = 250;
const CONCURRENCY = 4;
// How often a running Expand all shows what it has opened so far.
const PUBLISH_MS = 1000;

// How many rows opening a row (or loading its next page) adds at most: one page and a status row.
const growth = row => (row.type === 'more' ? Math.min(row.remaining, PAGE_SIZE) + 1
  : Math.min(row.childCount, PAGE_SIZE) + (row.childCount > PAGE_SIZE ? 1 : 0));

/*
  The opened branches of the Hierarchy page, shared by the Tree and Graph views so switching views
  keeps them. Each grouping keeps its own browsing set, because the same item can sit at a different
  place in each projection, so switching Location -> Category -> Location restores both. A search
  keeps a separate set, so clearing it returns to the branches the user had opened before it.
  `view` and `search` are refs of the page (a hierarchySource context and a search result or null).

  Every open branch that is not loaded yet is requested here, and only those: nothing is prefetched.
*/
export function useHierarchyExpansion(view, search) {
  const browseExpanded = { location: ref(new Set()), category: ref(new Set()) };
  const searchExpanded = ref(new Set());
  const expansion = () => (search.value ? searchExpanded : browseExpanded[view.value.group]);
  const rows = computed(() => visibleRows(view.value, expansion().value, search.value));

  // A new search opens its paths; a further page of the same search adds its paths to what is open.
  let shownQuery = null;
  watch(search, value => {
    if (!value) { shownQuery = null; return; }
    const kept = value.query === shownQuery ? searchExpanded.value : [];
    searchExpanded.value = new Set([...kept, ...value.expanded]);
    shownQuery = value.query;
  });

  // The root (the group summary, also behind the page's total and loading state) and every open branch
  // without its first page load as soon as they show, during a search as well.
  watch([rows, () => view.value.branch(ROOT)?.status], () => {
    const context = view.value;
    if (!context.branch(ROOT)) context.load(ROOT);
    for (const row of rows.value) if (row.type === 'loading' && !row.requested) context.load(row.branchKey);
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
    a few requests at a time (closed branches BRANCH_BATCH to a request), until nothing is left (a
    small inventory opens completely, as before) or the next step would pass `budget` rows or
    `requestBudget` requests. It works on its own copy of the opened set and shows it every
    PUBLISH_MS and at the end, so the views do not redraw every row after every step. The result says
    whether it stopped early, so the page can say that some branches stayed closed. Collapse all, a
    new Expand all, a new search, or `stop()` cancels a running one.
  */
  const progress = reactive({ running: false, partial: false });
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
      ? visibleRows(context, opening, search.value) : null);
    try {
      for (;;) {
        const visible = current();
        if (!visible) return;
        if (Date.now() - shown >= PUBLISH_MS) publish();
        // Branches that are still loading, or failed to start, load first.
        const waiting = visible.filter(row => row.type === 'loading');
        if (waiting.length) {
          // Only a branch nobody has requested yet costs a request; the others are already on their way.
          const fresh = waiting.filter(row => !row.requested).length;
          if (requests + fresh > requestBudget) { partial = true; break; }
          requests += fresh;
          await Promise.all(waiting.map(row => context.load(row.branchKey)));
          continue;
        }
        // The next closed branches and further pages, in row order, while they fit both budgets.
        let size = visible.length;
        const opened = [];
        const pages = [];
        const cost = (branches, more) => more + Math.ceil(branches / BRANCH_BATCH);
        for (const row of visible) {
          if (row.type !== 'more' && !(row.childCount > 0 && !row.expanded)) continue;
          const next = row.type === 'more' ? cost(opened.length, pages.length + 1) : cost(opened.length + 1, pages.length);
          if (next > CONCURRENCY) break;
          if (size + growth(row) > budget || requests + next > requestBudget) { partial = true; break; }
          size += growth(row);
          (row.type === 'more' ? pages : opened).push(row);
        }
        if (!opened.length && !pages.length) {
          partial = partial || visible.some(row => row.type === 'error');
          break;
        }
        requests += cost(opened.length, pages.length);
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

  return { rows, toggle, expandAll, collapseAll, stop, progress };
}
