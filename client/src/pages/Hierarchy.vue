<script setup>
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { api, onDataChanged } from '../api.js';
import { ROOT, groupingText, pendingGrowth, rowName, rowsWithPending } from '../hierarchyTree.js';
import { GROUPINGS } from '../../../shared/hierarchyKeys.js';
import { SEARCH_MATCH_LIMIT, addSearchPage, clearHierarchyCache, emptySearch, hierarchyContext } from '../hierarchySource.js';
import { GRAPH_NODE_LIMIT } from '../hierarchyGraph.js';
import { TREE_ROW_LIMIT, useHierarchyExpansion } from '../useHierarchyExpansion.js';
import { LIFECYCLE_FILTERS } from '../../../shared/itemLifecycle.js';
import PageHeader from '../components/PageHeader.vue';
import HierarchyTree from '../components/HierarchyTree.vue';

// The graph library is only downloaded once the Graph view is opened.
const HierarchyGraph = defineAsyncComponent(() => import('../components/HierarchyGraph.vue'));

/*
  The hierarchy of the inventory, read from the shared browsing API one bounded page at a time and
  projected by the server by location (the storage tree of `Stored inside`), by category, or by both
  levels in either order (Location → Category, Category → Location). The page owns the grouping, the
  search, and the opened branches, which the Tree and Graph views both render from one cache, so
  switching views loads nothing. The grouping and the view are two independent choices kept in the
  address (`?group=category|location-category|category-location`, `?view=graph`), so Back from an
  item returns to them; Location and Tree are the defaults, and unknown values fall back to them. The
  lifecycle view (`?lifecycle=all|retired`) chooses which items are shown, the active ones by default.
*/
defineOptions({ name: 'ItemHierarchy' });
const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const query = ref('');

const VIEWS = ['tree', 'graph'];
const LIFECYCLES = LIFECYCLE_FILTERS;
// A choice in the address; the default is left out of it.
const choice = (name, options) => computed({
  get: () => (options.includes(route.query[name]) ? route.query[name] : options[0]),
  set: value => router.replace({ query: { ...route.query, [name]: value === options[0] ? undefined : value } })
});
const group = choice('group', GROUPINGS);
const view = choice('view', VIEWS);
const lifecycle = choice('lifecycle', LIFECYCLES);
// The i18n key part of the grouping, shared by the intro, the search texts, and the dropdown.
const groupText = computed(() => groupingText(group.value));
/*
  The independent switches beside the grouping dropdown: how the hierarchy is drawn, and which items
  it shows. Inside this plain array the template does not unwrap `model`, so it stays the
  address-backed ref.
*/
const controls = [
  { name: 'view', label: 'hierarchy.view', options: VIEWS, model: view, text: 'hierarchy.views' },
  { name: 'lifecycle', label: 'lifecycle.filter.label', options: LIFECYCLES, model: lifecycle, text: 'lifecycle.filter' }
];

// Any change made through the API, a demo reset, or a lapsed session clears every cached projection.
onDataChanged(clearHierarchyCache);
const source = computed(() => hierarchyContext(group.value, lifecycle.value, api));
const root = computed(() => source.value.branch(ROOT));
const loading = computed(() => !root.value || (root.value.status === 'loading' && !root.value.keys.length) || root.value.status === 'idle');
const error = computed(() => (root.value?.status === 'error' && !root.value.keys.length ? root.value.error : ''));
const subtitle = computed(() => (source.value.state.totalItems === null ? '' : t('items.count', source.value.state.totalItems)));

/*
  The search runs on the server over the whole view, a short pause after typing; a newer query, a
  cleared field, another grouping or lifecycle view, or cleared data cancels the one in flight and
  drops the result shown, which is only ever shown for the context, data revision, and query it was
  read from. A result may be incomplete: it says how many matches it shows of how many, and Load
  more matches adds the next page, up to SEARCH_MATCH_LIMIT. A failed first page shows an error with
  Retry; a failed further page keeps the matches already shown and offers Retry beside them.
*/
const search = shallowRef(null);
// `status`: idle, loading, more (a further page), ready, error, or moreError.
const searching = reactive({ text: '', status: 'idle', error: '' });
let timer = null;
let controller = null;
let token = 0;
watch(query, value => {
  clearTimeout(timer);
  const text = value.trim();
  if (!text) searching.text = '';
  else timer = setTimeout(() => { searching.text = text; }, 250);
});
// The result of the current context, data revision, and query; anything else is never shown.
const current = result => Boolean(result && searching.text && result.query === searching.text
  && result.scope.context === source.value && result.scope.revision === source.value.state.revision);
async function runSearch(more = false) {
  const base = more ? search.value : null;
  if (more && !current(base)) return;
  controller?.abort();
  const text = searching.text;
  const context = source.value;
  const mine = ++token;
  if (!more) search.value = null;
  if (!text) {
    Object.assign(searching, { status: 'idle', error: '' });
    return;
  }
  controller = new AbortController();
  Object.assign(searching, { status: more ? 'more' : 'loading', error: '' });
  try {
    const body = await context.search(text, { offset: more ? base.offset : 0, signal: controller.signal });
    if (mine !== token || !body) return;
    search.value = addSearchPage(base ?? emptySearch(text, { context, revision: context.state.revision }), body);
    searching.status = 'ready';
  } catch (e) {
    if (mine !== token) return;
    Object.assign(searching, { status: more ? 'moreError' : 'error', error: e.message });
  }
}
// Cleared data (another tab or this one changed the inventory) runs the search again on fresh data.
watch([() => searching.text, source, () => source.value.state.revision], () => runSearch());
const shownSearch = computed(() => (current(search.value) ? search.value : null));
const searchCapped = computed(() => Boolean(shownSearch.value?.hasMore && shownSearch.value.loaded >= SEARCH_MATCH_LIMIT));

// The most rows each view shows; the Graph's root node is the one more.
const rowLimit = () => (view.value === 'graph' ? GRAPH_NODE_LIMIT - 1 : TREE_ROW_LIMIT);
const { rows, truncated, shownMatches, hiddenMatches, toggle, expandAll, collapseAll, stop, progress, growthOf } = useHierarchyExpansion(source, shownSearch, { rowLimit });

/*
  The Graph draws at most GRAPH_NODE_LIMIT nodes. Opening a branch, loading a page, or retrying one
  whose rows could pass it is refused with a hint, and the graph already drawn stays as it is. The
  rows are counted as they would be: a cached branch with all its loaded pages and open descendants,
  plus the most every loading branch can still add. Whatever grows past it anyway (search paths,
  pages answering together) is cut at the limit, with a notice, so the graph is never replaced.
*/
const graphNotice = ref('');
const graphRoom = adding => view.value !== 'graph' || rowsWithPending(rows.value) + 1 + adding <= GRAPH_NODE_LIMIT;
const statusRow = (key, type) => rows.value.find(candidate => candidate.branchKey === key && candidate.type === type);
function onToggle(key) {
  graphNotice.value = '';
  const row = rows.value.find(candidate => candidate.key === key);
  if (row && !row.expanded && view.value === 'graph' && !graphRoom(growthOf(row))) {
    graphNotice.value = t('hierarchy.graphBranchTooLarge', { name: rowName(row, t), limit: GRAPH_NODE_LIMIT });
    return;
  }
  toggle(key);
}
function onLoadMore(key) {
  graphNotice.value = '';
  const row = statusRow(key, 'more');
  if (row && !graphRoom(pendingGrowth(row))) {
    graphNotice.value = t('hierarchy.graphPageTooLarge', { limit: GRAPH_NODE_LIMIT });
    return;
  }
  source.value.load(key, { more: true });
}
function onRetry(key) {
  graphNotice.value = '';
  const row = statusRow(key, 'error');
  if (row && !graphRoom(pendingGrowth(row))) {
    graphNotice.value = t('hierarchy.graphPageTooLarge', { limit: GRAPH_NODE_LIMIT });
    return;
  }
  source.value.load(key, { more: (source.value.branch(key)?.keys.length ?? 0) > 0 });
}
const onExpandAll = () => { graphNotice.value = ''; expandAll(view.value === 'graph' ? { budget: GRAPH_NODE_LIMIT - 1 } : {}); };
const onCollapseAll = () => { graphNotice.value = ''; collapseAll(); };
watch([view, group, lifecycle, () => searching.text], () => { graphNotice.value = ''; stop(); progress.partial = false; });

const retryRoot = () => source.value.load(ROOT);
// A kept cache is checked against the data each time the page opens or the projection changes.
onMounted(() => source.value.revalidate());
watch(source, value => value.revalidate());
onBeforeUnmount(() => { clearTimeout(timer); controller?.abort(); stop(); });
</script>

<template>
  <PageHeader
    :title="$t('hierarchy.title')"
    :subtitle="subtitle"
  />

  <p class="text-secondary">
    {{ $t(`hierarchy.intro.${groupText}`) }}
  </p>

  <div
    class="card mb-3"
    data-tour="hierarchy-controls"
  >
    <div class="card-body d-flex flex-wrap align-items-end gap-3">
      <div class="flex-grow-1">
        <label
          class="form-label"
          for="hierarchy-search"
        >{{ $t('hierarchy.search') }}</label>
        <input
          id="hierarchy-search"
          v-model="query"
          type="search"
          class="form-control"
          :placeholder="$t(`hierarchy.searchPlaceholder.${groupText}`)"
        >
      </div>
      <div
        data-tour="hierarchy-group"
      >
        <label
          class="form-label"
          for="hierarchy-group"
        >{{ $t('hierarchy.groupBy') }}</label>
        <select
          id="hierarchy-group"
          v-model="group"
          class="form-select"
        >
          <option
            v-for="option in GROUPINGS"
            :key="option"
            :value="option"
          >
            {{ $t(`hierarchy.groups.${groupingText(option)}`) }}
          </option>
        </select>
      </div>
      <div
        v-for="control in controls"
        :key="control.name"
        :data-tour="`hierarchy-${control.name}`"
      >
        <div
          :id="`hierarchy-${control.name}-label`"
          class="form-label"
        >
          {{ $t(control.label) }}
        </div>
        <div
          class="btn-group"
          role="group"
          :aria-labelledby="`hierarchy-${control.name}-label`"
        >
          <template
            v-for="option in control.options"
            :key="option"
          >
            <input
              :id="`hierarchy-${control.name}-${option}`"
              type="radio"
              class="btn-check"
              :name="`hierarchy-${control.name}`"
              :value="option"
              :checked="control.model.value === option"
              @change="control.model.value = option"
            >
            <label
              class="btn"
              :for="`hierarchy-${control.name}-${option}`"
            >{{ $t(`${control.text}.${option}`) }}</label>
          </template>
        </div>
      </div>
    </div>
  </div>

  <!-- Polite status of the search and of Expand all, announced as they change. -->
  <div
    class="d-flex flex-wrap align-items-center gap-2 mb-3 hierarchy-status"
    aria-live="polite"
  >
    <span
      v-if="searching.status === 'loading' || searching.status === 'more'"
      class="text-secondary d-flex align-items-center gap-2"
    >
      <span
        class="spinner-border spinner-border-sm"
        aria-hidden="true"
      />
      {{ $t('hierarchy.searching') }}
    </span>
    <template v-if="shownSearch && shownSearch.total">
      <span class="text-secondary">
        {{ shownSearch.hasMore
          ? $t('hierarchy.searchPartial', { shown: shownSearch.loaded, count: shownSearch.total }, shownSearch.total)
          : $t('hierarchy.searchComplete', { count: shownSearch.total }, shownSearch.total) }}
      </span>
      <button
        v-if="shownSearch.hasMore && !searchCapped && searching.status !== 'moreError'"
        type="button"
        class="btn btn-sm"
        :disabled="searching.status === 'more'"
        @click="runSearch(true)"
      >
        {{ $t('hierarchy.searchMore') }}
      </button>
      <span
        v-if="searchCapped"
        class="text-secondary"
      >{{ $t('hierarchy.searchLimit') }}</span>
      <span
        v-if="searching.status === 'moreError'"
        class="text-danger d-flex align-items-center gap-2"
        role="alert"
      >
        {{ $t('hierarchy.searchMoreFailed', { error: searching.error }) }}
        <button
          type="button"
          class="btn btn-sm"
          @click="runSearch(true)"
        >
          {{ $t('common.retry') }}
        </button>
      </span>
    </template>
    <span
      v-if="progress.running"
      class="text-secondary d-flex align-items-center gap-2"
      data-expanding="true"
    >
      <span
        class="spinner-border spinner-border-sm"
        aria-hidden="true"
      />
      {{ $t('hierarchy.expanding') }}
      <button
        type="button"
        class="btn btn-sm"
        @click="stop"
      >
        {{ $t('hierarchy.stopExpanding') }}
      </button>
    </span>
  </div>
  <div
    v-if="progress.partial"
    class="alert alert-warning hierarchy-partial"
    role="status"
  >
    {{ $t(view === 'graph' ? 'hierarchy.expandPartialGraph' : 'hierarchy.expandPartial', { limit: GRAPH_NODE_LIMIT }) }}
  </div>
  <div
    v-if="graphNotice"
    class="alert alert-warning"
    role="status"
  >
    {{ graphNotice }}
  </div>
  <!-- A search always shows its matches first; this says so when even they do not all fit. -->
  <div
    v-if="shownSearch && hiddenMatches"
    class="alert alert-warning hierarchy-truncated"
    role="status"
  >
    {{ $t('hierarchy.searchMatchesCut', { shown: shownMatches, count: shownMatches + hiddenMatches }) }}
  </div>
  <div
    v-else-if="truncated"
    class="alert alert-warning hierarchy-truncated"
    role="status"
  >
    {{ $t(view === 'graph' ? 'hierarchy.graphTruncated' : 'hierarchy.treeTruncated', { limit: view === 'graph' ? GRAPH_NODE_LIMIT : TREE_ROW_LIMIT }) }}
  </div>

  <div
    v-if="loading"
    class="card"
  >
    <div class="card-body d-flex align-items-center gap-2 text-secondary">
      <span
        class="spinner-border spinner-border-sm"
        aria-hidden="true"
      />
      {{ $t('hierarchy.loading') }}
    </div>
  </div>
  <div
    v-else-if="error"
    class="alert alert-danger d-flex flex-wrap align-items-center gap-2"
    role="alert"
  >
    <span class="me-auto">{{ error }}</span>
    <button
      type="button"
      class="btn btn-sm"
      @click="retryRoot"
    >
      {{ $t('common.retry') }}
    </button>
  </div>
  <!-- The controls stay above an empty view, so another lifecycle view is always one click away. -->
  <div
    v-else-if="!root.keys.length"
    class="card"
  >
    <div class="empty">
      <p class="empty-title">
        {{ lifecycle === 'active' ? $t('hierarchy.emptyTitle') : $t(`lifecycle.filter.empty.${lifecycle}`) }}
      </p>
      <template v-if="lifecycle === 'active'">
        <p class="empty-subtitle text-secondary">
          {{ $t('hierarchy.emptyText') }}
        </p>
        <div class="empty-action">
          <RouterLink
            to="/items/new"
            class="btn btn-primary"
          >
            {{ $t('items.add') }}
          </RouterLink>
        </div>
      </template>
    </div>
  </div>
  <div
    v-else-if="searching.status === 'error' && !shownSearch"
    class="alert alert-danger d-flex flex-wrap align-items-center gap-2"
    role="alert"
  >
    <span class="me-auto">{{ searching.error }}</span>
    <button
      type="button"
      class="btn btn-sm"
      @click="runSearch()"
    >
      {{ $t('common.retry') }}
    </button>
  </div>
  <div
    v-else-if="searching.text && !shownSearch"
    class="card"
  >
    <div class="card-body d-flex align-items-center gap-2 text-secondary">
      <span
        class="spinner-border spinner-border-sm"
        aria-hidden="true"
      />
      {{ $t('hierarchy.searching') }}
    </div>
  </div>
  <div
    v-else-if="shownSearch && !shownSearch.total"
    class="card"
  >
    <div class="empty">
      <p class="empty-title">
        {{ $t('hierarchy.noMatches') }}
      </p>
      <p class="empty-subtitle text-secondary">
        {{ $t(`hierarchy.noMatchesText.${groupText}`, { query: shownSearch.query }) }}
      </p>
    </div>
  </div>
  <HierarchyGraph
    v-else-if="view === 'graph'"
    :rows="rows"
    :search="shownSearch"
    :mode="group"
    @toggle="onToggle"
    @load-more="onLoadMore"
    @retry="onRetry"
    @expand-all="onExpandAll"
    @collapse-all="onCollapseAll"
  />
  <HierarchyTree
    v-else
    :rows="rows"
    :search="shownSearch"
    @toggle="onToggle"
    @load-more="onLoadMore"
    @retry="onRetry"
    @expand-all="onExpandAll"
    @collapse-all="onCollapseAll"
  />
</template>
