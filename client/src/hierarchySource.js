import { reactive, shallowReactive } from 'vue';
import { ROOT, compareItems } from '../../shared/hierarchyKeys.js';

/*
  The browser side of the shared inventory browsing API: one cache per projection (grouping and
  lifecycle view) of the nodes and branch pages the page has loaded, shared by the Tree and Graph
  views, so switching views never fetches again. Nothing is loaded until a branch is opened; a page
  is at most PAGE_SIZE children.

  Every response names the data snapshot it was read from. A cache keeps only one snapshot: an answer
  from another one, a branch that is gone, any change this browser makes through the API, a demo
  reset, and a lapsed session all clear it, and the page then reloads what is open. Requests of a
  cleared cache are cancelled, and their late answers are ignored, so stale and fresh data never mix.
*/

export const PAGE_SIZE = 50;
// The most branches one request opens together; the server's MAX_BRANCHES.
export const BRANCH_BATCH = 25;
/*
  The longest query of a batch request, in characters of the encoded address. Long location keys
  start a new request below BRANCH_BATCH, so a batch always fits the server's request-header limit
  (16 KB in Node.js); one key alone is far below it (see MAX_LOCATION_LENGTH).
*/
export const BRANCH_QUERY_LIMIT = 8000;
// The projections kept at once: one lifecycle view of each of the four groupings.
const MAX_CONTEXTS = 4;
/*
  The most nodes one projection's cache keeps once its loads have settled. Past it, trim() keeps only
  what the rows show: a branch that is not open on screen is dropped, and an open branch keeps only
  the loaded children shown before the first one the row limit leaves out (its next page then starts
  there). What stays is at most the rows shown (TREE_ROW_LIMIT, below this budget) plus the first
  page of groups, so the cache is bounded however wide or deep the browsing goes; only the pages of
  requests still in flight can briefly add to it, one page each.
*/
export const MAX_CACHED_NODES = 5000;
// The most matches a search loads; past it, the page asks for a narrower search instead of Load more.
export const SEARCH_MATCH_LIMIT = 500;

const query = params => new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined)).toString();

/*
  `request(url, { signal })` answers the JSON of a GET; api() in the application. A branch is
  `{ keys, total, status, error }`: `status` is idle, loading, ready, or error; `keys` the loaded
  children in order and `total` all of them.
*/
export function createHierarchyContext({ group, lifecycle, request }) {
  const state = reactive({ snapshot: null, totalItems: null, revision: 0 });
  const nodes = shallowReactive(new Map());
  const branches = shallowReactive(new Map());
  const pending = new Map();
  let generation = 0;
  let controller = new AbortController();

  function invalidate() {
    generation += 1;
    controller.abort();
    controller = new AbortController();
    pending.clear();
    nodes.clear();
    branches.clear();
    state.snapshot = null;
    state.totalItems = null;
    state.revision += 1;
  }

  // True when the answer belongs to the cached snapshot; an answer from newer data clears the cache.
  function accept(snapshot) {
    if (state.snapshot === null || state.snapshot === snapshot) {
      state.snapshot = snapshot;
      return true;
    }
    invalidate();
    return false;
  }

  const ignored = (error, started) => started !== generation || error?.name === 'AbortError';

  function entry(key) {
    if (!branches.has(key)) branches.set(key, reactive({ keys: [], total: null, status: 'idle', error: null }));
    return branches.get(key);
  }

  // Keeps one answered page of a branch.
  function store(branch, answer, more) {
    for (const node of answer.nodes) nodes.set(node.key, node);
    const keys = answer.nodes.map(node => node.key);
    // A page never repeats a key already shown, even if the data moved between two pages.
    branch.keys = more ? [...new Set([...branch.keys, ...keys])] : keys;
    branch.total = Math.max(answer.page.total, branch.keys.length);
    branch.status = 'ready';
  }

  /*
    Sends one request for the given branches and settles each of them; `read(body)` gives the
    answer of each key. A branch that no longer exists means the cache is stale: it starts again
    from fresh data. Any other failure marks the branches failed, for Retry.
  */
  function send(keys, url, read, more = false) {
    const started = generation;
    for (const key of keys) Object.assign(entry(key), { status: 'loading', error: null });
    const promise = request(url, { signal: controller.signal }).then(body => {
      if (started !== generation || !accept(body.snapshot)) return;
      for (const [key, answer] of read(body)) store(entry(key), answer, more);
      if (keys.includes(ROOT)) state.totalItems = body.total_items;
    }).catch(error => {
      if (ignored(error, started)) return;
      if (error.code === 'HIERARCHY_NODE_NOT_FOUND') return invalidate();
      for (const key of keys) Object.assign(entry(key), { status: 'error', error: error.message });
    }).finally(() => {
      for (const key of keys) if (pending.get(key) === promise) pending.delete(key);
    });
    for (const key of keys) pending.set(key, promise);
    return promise;
  }

  /*
    Loads the first page of a branch, or with `more` its next page; a failed next page can be
    retried the same way. Concurrent calls for one branch share one request, and a loaded page is
    not fetched again.
  */
  function load(key, { more = false } = {}) {
    if (pending.has(key)) return pending.get(key);
    const branch = entry(key);
    const next = more && branch.keys.length > 0 && ['ready', 'error'].includes(branch.status) && branch.keys.length < branch.total;
    if (more ? !next : branch.status === 'ready') return Promise.resolve();
    const params = { group, lifecycle, offset: String(next ? branch.keys.length : 0), limit: String(PAGE_SIZE) };
    const url = key === ROOT ? `/api/items/hierarchy/groups?${query(params)}`
      : `/api/items/hierarchy/children?${query({ ...params, node: key })}`;
    return send([key], url, body => [[key, body]], next);
  }

  /*
    Loads the first page of many branches with one request per BRANCH_BATCH of them (fewer when their
    keys are long, see BRANCH_QUERY_LIMIT), for opening several branches at once. Branches already
    loaded or loading are not requested again.
  */
  function loadMany(keys) {
    const wanted = [...new Set(keys)];
    const loading = wanted.filter(key => pending.has(key)).map(key => pending.get(key));
    const missing = wanted.filter(key => key !== ROOT && !pending.has(key) && entry(key).status !== 'ready');
    const requests = [];
    const base = new URLSearchParams({ group, lifecycle, limit: String(PAGE_SIZE) }).toString();
    let batch = [];
    let length = base.length;
    const flush = () => {
      if (!batch.length) return;
      const params = new URLSearchParams(base);
      for (const key of batch) params.append('node', key);
      const keys = batch;
      requests.push(send(keys, `/api/items/hierarchy/branches?${params}`, body => body.branches.map(answer => [answer.node, answer])));
      batch = [];
      length = base.length;
    };
    for (const key of missing) {
      const size = new URLSearchParams({ node: key }).toString().length + 1;
      if (batch.length === BRANCH_BATCH || (batch.length && length + size > BRANCH_QUERY_LIMIT)) flush();
      batch.push(key);
      length += size;
    }
    flush();
    if (wanted.includes(ROOT)) requests.push(load(ROOT));
    return Promise.all([...new Set(loading), ...requests]);
  }

  /*
    Keeps the cache within MAX_CACHED_NODES once past it: `open` are the open branches on screen and
    `visible` the keys of the rows shown. A branch that is not open is dropped; an open one keeps the
    longest first part of its loaded children that is shown, so a page boundary is never left with a
    gap and its next page starts right after it (an open branch with none shown is dropped and loads
    again). The groups keep at least their first page, so the page and a search never lose them. A
    branch with a request in flight is left whole. Answers whether anything was dropped.
  */
  function trim({ open, visible }) {
    if (nodes.size <= MAX_CACHED_NODES) return false;
    for (const [key, branch] of [...branches]) {
      if (pending.has(key)) continue;
      if (key !== ROOT && !open.has(key)) { branches.delete(key); continue; }
      let shown = 0;
      while (shown < branch.keys.length && visible.has(branch.keys[shown])) shown += 1;
      if (key === ROOT) shown = Math.max(shown, Math.min(PAGE_SIZE, branch.keys.length));
      if (shown === branch.keys.length) continue;
      if (shown === 0) branches.delete(key);
      else branch.keys = branch.keys.slice(0, shown);
    }
    const listed = new Set();
    for (const branch of branches.values()) for (const key of branch.keys) listed.add(key);
    for (const key of [...nodes.keys()]) if (!listed.has(key)) nodes.delete(key);
    return true;
  }

  // Checks that a kept cache still matches the data, with the smallest groups page; a change clears it.
  async function revalidate() {
    if (state.snapshot === null) return;
    const started = generation;
    try {
      const body = await request(`/api/items/hierarchy/groups?${query({ group, lifecycle, limit: '1' })}`, { signal: controller.signal });
      if (started === generation) accept(body.snapshot);
    } catch (error) {
      if (!ignored(error, started)) invalidate();
    }
  }

  /*
    One page of a search over the whole view, loaded or not. The answer is checked against the
    snapshot like a branch; `signal` lets the page cancel a search the user typed past. Resolves to
    the response, or null when it was cancelled or belongs to cleared data.
  */
  async function search(text, { offset = 0, signal } = {}) {
    const started = generation;
    // Cancelled by the page or by clearing the cache, whichever comes first.
    const signals = [controller.signal, signal].filter(Boolean);
    const combined = signals.length > 1 && AbortSignal.any ? AbortSignal.any(signals) : signals.at(-1);
    try {
      const body = await request(`/api/items/hierarchy/search?${query({ group, lifecycle, q: text, offset: String(offset), limit: String(PAGE_SIZE) })}`,
        { signal: combined });
      return started === generation && !signal?.aborted && accept(body.snapshot) ? body : null;
    } catch (error) {
      if (ignored(error, started) || signal?.aborted) return null;
      throw error;
    }
  }

  return {
    group, lifecycle, state, load, loadMany, revalidate, search, invalidate, trim,
    size: () => nodes.size,
    node: key => nodes.get(key),
    branch: key => branches.get(key) ?? null
  };
}

/*
  The search result the rows show: the matches, every node their paths name, and for each node on a
  path the children leading to matches, in the projection's order. `addSearchPage` merges a further
  page without losing or repeating a path. `expanded` is what the result opens: each path, and each
  matching group one level, at either level of a two-level grouping. `scope` names what the result
  was read from (the page gives the context and its revision); every page of one search shares it,
  and a new search always has a new one, so a result is never shown for another projection,
  lifecycle view, or cleared data.
*/
export function emptySearch(text, scope = {}) {
  return { query: text, scope, total: 0, loaded: 0, hasMore: false, matches: new Set(), nodes: new Map(), children: new Map(), expanded: new Set() };
}

const siblingOrder = nodes => (a, b) => {
  const left = nodes.get(a);
  const right = nodes.get(b);
  if (left.position !== undefined || right.position !== undefined) return (left.position ?? 0) - (right.position ?? 0);
  return (left.type === 'uncontained') - (right.type === 'uncontained') || compareItems(left, right);
};

export function addSearchPage(result, body) {
  const next = { ...result, matches: new Set(result.matches), nodes: new Map(result.nodes), children: new Map(result.children), expanded: new Set(result.expanded) };
  for (const node of body.nodes) next.nodes.set(node.key, node);
  const touched = new Set();
  for (const match of body.matches) {
    next.matches.add(match.key);
    const chain = [ROOT, ...match.path, match.key];
    for (let index = 1; index < chain.length; index++) {
      const parent = chain[index - 1];
      const list = next.children.get(parent) ?? [];
      if (!list.includes(chain[index])) next.children.set(parent, [...list, chain[index]]);
      touched.add(parent);
    }
    for (const key of match.path) next.expanded.add(key);
    // A matching group, at either level, opens one level; a matching item stays closed.
    if (next.nodes.get(match.key)?.type !== 'item') next.expanded.add(match.key);
  }
  for (const parent of touched) next.children.set(parent, [...next.children.get(parent)].sort(siblingOrder(next.nodes)));
  next.total = body.page.total;
  next.loaded = result.loaded + body.matches.length;
  next.hasMore = body.page.has_more;
  next.offset = body.page.offset + body.page.limit;
  return next;
}

/*
  The caches of the open session, one per projection, the least recently used dropped beyond
  MAX_CONTEXTS. `clearHierarchyCache()` empties every one of them; the open page reloads.
*/
const contexts = new Map();
export function hierarchyContext(group, lifecycle, request) {
  const name = `${group}|${lifecycle}`;
  let context = contexts.get(name);
  if (context) contexts.delete(name);
  else context = createHierarchyContext({ group, lifecycle, request });
  contexts.set(name, context);
  while (contexts.size > MAX_CONTEXTS) {
    const [oldest] = contexts.keys();
    contexts.get(oldest).invalidate();
    contexts.delete(oldest);
  }
  return context;
}
export function clearHierarchyCache() {
  for (const context of contexts.values()) context.invalidate();
}
