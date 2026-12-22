<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { api, onDataChanged } from '../api.js';
import { capabilities } from '../capabilities.js';
import { can } from '../auth.js';
import { PERMISSIONS } from '../../../shared/permissions.js';
import { CORE_ITEM_COLUMNS, DEFAULT_ITEM_SORT, ITEMS_VIEW_STORAGE_KEY, labelColumns } from '../itemColumns.js';
import { isListRoute, itemOverlay } from '../itemOverlay.js';
import { labelSelection, printLabelsRoute, toggleLabelSelection } from '../labelSelection.js';
import { CONDITION_GRADES_BEST_FIRST } from '../conditionGrades.js';
import { colorLabelKey } from '../colors.js';
import { COLOR_KEYS } from '../../../shared/colors.js';
import { LIFECYCLE_FILTERS } from '../../../shared/itemLifecycle.js';
import { useTablePreferences } from '../useTablePreferences.js';
import AddItemMenu from '../components/AddItemMenu.vue';
import BatchAddItemsDialog from '../components/BatchAddItemsDialog.vue';
import BulkMoveDialog from '../components/BulkMoveDialog.vue';
import ItemResults from '../components/ItemResults.vue';
import PageHeader from '../components/PageHeader.vue';
import ReportGeneratorDialog from '../components/ReportGeneratorDialog.vue';
import TableColumnPicker from '../components/TableColumnPicker.vue';
import { IconArrowDown, IconArrowUp, IconFileText, IconFolderSymlink, IconPrinter, IconSparkles } from '@tabler/icons-vue';

const route = useRoute();
const router = useRouter();
const { t } = useI18n();

const categories = ref([]);
const result = ref({ items: [], pagination: { page: 1, pages: 1, total: 0 } });
const loading = ref(true);
const error = ref('');
// The list itself could not be read; the alert then offers to read it again.
const loadFailed = ref(false);
const notice = ref('');
const batchOpen = ref(false);
const moveOpen = ref(false);
const moveButton = ref(null);
const report = ref(null);
const reportButton = ref(null);
const addMenu = ref(null);
const noticeBox = ref(null);
/*
  The lifecycle view (Active, All, or Retired) is kept for the browser session, so it survives normal
  navigation while every new session starts with the active inventory. A link may ask for a view
  through ?lifecycle=, as the Dashboard's retired count does; it never replaces the kept choice.
*/
const LIFECYCLE_STORAGE_KEY = 'inventory-atlas.items.lifecycle';
const storedLifecycle = () => {
  try { return sessionStorage.getItem(LIFECYCLE_STORAGE_KEY); } catch { return null; }
};
let chosenLifecycle = storedLifecycle();
const requestedLifecycle = () => [route.query.lifecycle, chosenLifecycle].find(value => LIFECYCLE_FILTERS.includes(value)) ?? 'active';
/*
  `condition` is a grade key, "unset" for items without a grade, or empty for every item. `color` is
  "<Color column key>|<group key or unset>", or empty for every item; the server filters by the group
  key, so Custom matches every custom shade.
*/
const filters = reactive({ search: '', condition: '', color: '', lifecycle: requestedLifecycle(), page: 1 });
let timer;
let ready = false;
let lastRequest = 0;

const setQuery = values => router.replace({ query: { ...route.query, ...values } });
/*
  The category filter lives in the address (?categoryId=), so links, reloads, and Back/Forward always
  agree with the picker. An ID that is not a known category, or not known yet, means every category.
*/
const categoryId = computed({
  get: () => categories.value.find(category => String(category.id) === route.query.categoryId)?.id ?? '',
  set: value => setQuery({ categoryId: value || undefined })
});
// While the person leaves for another page, its address reaches this page just before it is unmounted.
const onListRoute = () => isListRoute(route);
// These run at once, so an address change and the first page it leads to are one request.
watch(categoryId, () => { filters.page = 1; }, { flush: 'sync' });
watch(() => route.query.lifecycle, () => {
  const requested = requestedLifecycle();
  if (!onListRoute() || requested === filters.lifecycle) return;
  filters.lifecycle = requested;
  filters.page = 1;
}, { flush: 'sync' });

// The core columns are known at once; the merged custom field columns arrive from the server.
const columns = ref(CORE_ITEM_COLUMNS.map(column => ({ ...column, core: true })));
const { state: view, reconcile, reset, toggleSort } = useTablePreferences(ITEMS_VIEW_STORAGE_KEY, { columns: CORE_ITEM_COLUMNS, defaultSort: DEFAULT_ITEM_SORT });
const labeledColumns = computed(() => labelColumns(columns.value));
const visibleColumns = computed(() => labeledColumns.value.filter(column => column.required || view.visible.includes(column.key)));
// Only the custom columns on screen are requested, so the list never carries every field of every item.
const customFields = computed(() => visibleColumns.value.filter(column => !column.core).map(column => column.key).join(','));
// The phone sort offers the visible sortable columns, plus the active one when it is hidden.
const mobileSortColumns = computed(() => labeledColumns.value.filter(column => column.sortable
  && (column.key === view.sort || visibleColumns.value.includes(column))));

// Every Color column (merged across categories) offers its groups, Custom, and Not set.
const colorColumns = computed(() => labeledColumns.value.filter(column => column.type === 'color'));
const colorFilterGroups = computed(() => colorColumns.value.map(column => ({
  key: column.key,
  label: column.label,
  options: [...COLOR_KEYS, 'unset'].map(key => ({
    value: `${column.key}|${key}`,
    label: t(key === 'unset' ? 'colors.notSet' : colorLabelKey(key))
  }))
})));

const filtered = computed(() => Boolean(filters.search.trim() || categoryId.value || filters.condition || filters.color
  || filters.lifecycle !== 'active'));
const countLabel = computed(() => t('items.count', result.value.pagination.total));

// The inventory query of the list: its search, filters, lifecycle view, and sort, without the page.
function listQuery() {
  const { search, condition, color, lifecycle } = filters;
  const [colorField, colorKey] = color ? color.split('|') : ['', ''];
  return { search, categoryId: categoryId.value, condition, colorField, color: colorKey, lifecycle, sort: view.sort, direction: view.direction };
}
/*
  Only the newest request is shown; it already carries the typed search, so a pending debounce is
  dropped. A `quiet` load keeps the shown items, and with them the scroll position, until the answer
  arrives. A page that no longer exists, because its last items are gone, gives way to the last one.
*/
let clamping = false;
async function load({ quiet = false } = {}) {
  clearTimeout(timer);
  clearTimeout(refreshTimer);
  outdated = false;
  const request = ++lastRequest;
  if (!quiet) loading.value = true;
  error.value = ''; loadFailed.value = false;
  const params = new URLSearchParams(Object.entries({
    ...listQuery(), page: filters.page, fields: customFields.value
  }).filter(([, value]) => value !== ''));
  try {
    const body = await api(`/api/items?${params}`);
    if (request !== lastRequest) return;
    if (filters.page > body.pagination.pages) {
      clamping = quiet;
      filters.page = body.pagination.pages;
      return;
    }
    await show(body);
  } catch (e) {
    if (request !== lastRequest) return;
    error.value = e.message;
    loadFailed.value = true;
  } finally {
    if (request === lastRequest) loading.value = false;
  }
}
watch(() => [categoryId.value, filters.condition, filters.color, filters.lifecycle, filters.page, view.sort, view.direction, customFields.value], () => {
  const quiet = clamping;
  clamping = false;
  if (ready && onListRoute()) load({ quiet });
});
// The row that held the focus may be gone from the new results; the focus then stays with the list.
async function show(body) {
  const focused = resultsBox.value?.contains(document.activeElement);
  result.value = body;
  loading.value = false;
  await nextTick();
  if (focused && document.activeElement === document.body) resultsBox.value?.focus({ preventScroll: true });
}

/*
  An item opened over the list may change it. The list follows with its own query while it is still
  covered; the writes of one save are close together and become one request. Closing the item earlier
  reads the list at once, and a write still running then is followed when it finishes. The list's own
  dialogs load it themselves after their write, which replaces this request. Leaving for another page
  reads nothing.
*/
const REFRESH_DELAY = 250;
const resultsBox = ref(null);
let refreshTimer;
let outdated = false;
const refresh = () => load({ quiet: true });
const stopListening = onDataChanged(() => {
  if (!ready) return;
  outdated = true;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, REFRESH_DELAY);
});
watch(itemOverlay, open => { if (!open && outdated && isListRoute(router.currentRoute.value)) refresh(); });
// The person's own choice takes over from the view a link asked for.
function changeLifecycle(value) {
  chosenLifecycle = value;
  filters.lifecycle = value;
  filters.page = 1;
  if (route.query.lifecycle !== undefined) setQuery({ lifecycle: undefined });
  try { sessionStorage.setItem(LIFECYCLE_STORAGE_KEY, value); } catch { /* the view simply starts as Active next time */ }
}
watch(() => filters.search, () => { clearTimeout(timer); filters.page = 1; timer = setTimeout(load, 250); });
function changed() { filters.page = 1; }
function sortBy(key) {
  toggleSort(key);
  filters.page = 1;
}
function resetView() {
  reset();
  reconcile(columns.value);
  filters.page = 1;
}
const selectedLabel = computed(() => t('items.selected', labelSelection.size));
const printLabels = () => router.push(printLabelsRoute(labelSelection));
// The phone cards have no header checkbox, so the same page-only selection is offered as a button.
const selectPage = () => result.value.items.forEach(item => toggleLabelSelection(item.uuid, true));
function closeMove() {
  moveOpen.value = false;
  nextTick(() => moveButton.value?.focus());
}
// The list is loaded again, so Stored inside and the inherited locations show the new containers.
async function moved({ selected_count: count, moved_count: movedCount, parent }) {
  moveOpen.value = false;
  labelSelection.clear();
  notice.value = movedCount ? t('items.bulkMove.done', { n: count, name: parent.name }, count) : t('items.bulkMove.unchanged', { name: parent.name });
  await load();
  noticeBox.value?.focus();
}
/*
  The report is made from the query the list shows, captured when the dialog opens: the search
  typed so far counts even while its debounced request is still pending, and the server counts the
  records itself, so the dialog never repeats a count the list has not caught up with yet.
*/
function openReport() {
  notice.value = '';
  report.value = { context: listQuery(), page: { page: filters.page, pageSize: result.value.pagination.pageSize ?? 12 } };
}
function closeReport() {
  report.value = null;
  nextTick(() => reportButton.value?.focus());
}
// Cancelling returns focus to the menu that opened the dialog.
function closeBatch() {
  batchOpen.value = false;
  nextTick(() => addMenu.value?.focus());
}
// The new items are shown by switching the list to their category; the list reloads through its watcher.
function batchCreated({ items, category }) {
  batchOpen.value = false;
  notice.value = t('items.batchCreated', { n: items.length, category: category.name }, items.length);
  filters.search = '';
  filters.page = 1;
  if (categoryId.value === category.id) load();
  else categoryId.value = category.id;
}
// A search still waiting for its debounce is not sent from the next page.
onBeforeUnmount(() => {
  stopListening();
  clearTimeout(timer);
  clearTimeout(refreshTimer);
});
onMounted(async () => {
  try {
    const [categoryList, catalog] = await Promise.all([api('/api/categories'), api('/api/items/columns')]);
    categories.value = categoryList;
    columns.value = catalog.fields;
    reconcile(catalog.fields);
  } catch (e) { error.value = e.message; }
  // The saved view is corrected before the first request, so the list loads exactly once.
  await nextTick();
  ready = true;
  await load();
});
</script>

<template>
  <PageHeader
    :title="$t('items.title')"
    :subtitle="countLabel"
  >
    <template #actions>
      <RouterLink
        v-if="capabilities.ai.enabled && can(PERMISSIONS.toolsUse)"
        to="/items/ai"
        class="btn btn-outline-primary"
      >
        <IconSparkles
          :size="18"
          aria-hidden="true"
        />
        {{ $t('aiAddItem.title') }}
      </RouterLink>
      <AddItemMenu
        v-if="can(PERMISSIONS.itemsWrite)"
        ref="addMenu"
        :batch-disabled="!categories.length"
        @batch-add="notice = ''; batchOpen = true"
      />
    </template>
  </PageHeader>

  <div
    class="card mb-3"
    data-tour="item-filters"
  >
    <div class="card-body row g-3 align-items-end">
      <div class="col-12 col-lg-3">
        <label
          class="form-label"
          for="items-search"
        >{{ $t('common.search') }}</label>
        <input
          id="items-search"
          v-model="filters.search"
          type="search"
          class="form-control"
          :placeholder="$t('items.searchPlaceholder')"
        >
      </div>
      <div class="col-12 col-sm-4 col-lg-2">
        <label
          class="form-label"
          for="items-category"
        >{{ $t('items.fields.category') }}</label>
        <select
          id="items-category"
          v-model="categoryId"
          class="form-select"
        >
          <option value="">
            {{ $t('common.allCategories') }}
          </option>
          <option
            v-for="c in categories"
            :key="c.id"
            :value="c.id"
          >
            {{ c.name }}
          </option>
        </select>
      </div>
      <div class="col-12 col-sm-4 col-lg-2">
        <label
          class="form-label"
          for="items-condition"
        >{{ $t('items.fields.condition') }}</label>
        <select
          id="items-condition"
          v-model="filters.condition"
          class="form-select"
          @change="changed"
        >
          <option value="">
            {{ $t('condition.allConditions') }}
          </option>
          <option
            v-for="grade in CONDITION_GRADES_BEST_FIRST"
            :key="grade"
            :value="grade"
          >
            {{ $t(`condition.grades.${grade}`) }}
          </option>
          <option value="unset">
            {{ $t('condition.notSet') }}
          </option>
        </select>
      </div>
      <div
        v-if="colorColumns.length"
        class="col-12 col-sm-4 col-lg-2"
      >
        <label
          class="form-label"
          for="items-color"
        >{{ colorColumns.length === 1 ? colorColumns[0].label : $t('colors.filterLabel') }}</label>
        <select
          id="items-color"
          v-model="filters.color"
          class="form-select"
          @change="changed"
        >
          <option value="">
            {{ $t('colors.allColors') }}
          </option>
          <optgroup
            v-for="group in colorFilterGroups"
            :key="group.key"
            :label="group.label"
          >
            <option
              v-for="option in group.options"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </option>
          </optgroup>
        </select>
      </div>
      <div class="col-12 col-sm-8 col-lg-auto">
        <div
          id="items-lifecycle-label"
          class="form-label"
        >
          {{ $t('lifecycle.filter.label') }}
        </div>
        <div
          class="btn-group w-100"
          role="group"
          aria-labelledby="items-lifecycle-label"
        >
          <template
            v-for="option in LIFECYCLE_FILTERS"
            :key="option"
          >
            <input
              :id="`items-lifecycle-${option}`"
              type="radio"
              class="btn-check"
              name="items-lifecycle"
              :value="option"
              :checked="filters.lifecycle === option"
              @change="changeLifecycle(option)"
            >
            <label
              class="btn"
              :for="`items-lifecycle-${option}`"
            >{{ $t(`lifecycle.filter.${option}`) }}</label>
          </template>
        </div>
      </div>
      <div class="col-12 col-sm-4 col-lg-2">
        <TableColumnPicker
          v-model:visible="view.visible"
          :columns="labeledColumns"
          @reset="resetView"
        />
      </div>
      <!-- Wide screens sort from the table headers; the cards get this compact equivalent. -->
      <div class="col-12 d-lg-none">
        <label
          class="form-label"
          for="items-sort"
        >{{ $t('tableView.sort') }}</label>
        <div class="input-group">
          <select
            id="items-sort"
            class="form-select"
            :value="view.sort"
            @change="sortBy($event.target.value)"
          >
            <option
              v-for="column in mobileSortColumns"
              :key="column.key"
              :value="column.key"
            >
              {{ column.label }}
            </option>
          </select>
          <button
            type="button"
            class="btn"
            :aria-label="$t(view.direction === 'asc' ? 'tableView.ascending' : 'tableView.descending')"
            :title="$t(view.direction === 'asc' ? 'tableView.ascending' : 'tableView.descending')"
            @click="sortBy(view.sort)"
          >
            <component
              :is="view.direction === 'asc' ? IconArrowUp : IconArrowDown"
              :size="18"
              aria-hidden="true"
            />
          </button>
        </div>
      </div>
    </div>
  </div>

  <!-- The selection spans pages and filters, so its count and actions stay outside the result list. -->
  <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
    <span
      class="meta-text"
      aria-live="polite"
    >{{ selectedLabel }}</span>
    <button
      v-if="labelSelection.size"
      type="button"
      class="btn btn-sm btn-link px-1"
      @click="labelSelection.clear()"
    >
      {{ $t('items.clearSelection') }}
    </button>
    <button
      v-if="result.items.length"
      type="button"
      class="btn btn-sm btn-link px-1 d-lg-none"
      @click="selectPage"
    >
      {{ $t('items.selectPage') }}
    </button>
    <!-- Every reader may make a report of the matching items; it never uses the selection. -->
    <button
      ref="reportButton"
      type="button"
      class="btn btn-sm ms-auto"
      :aria-label="$t('reportGenerator.open')"
      :title="$t('reportGenerator.openHint')"
      @click="openReport"
    >
      <IconFileText
        :size="18"
        aria-hidden="true"
      />
      <span
        class="d-none d-sm-inline"
        aria-hidden="true"
      >{{ $t('reportGenerator.open') }}</span>
    </button>
    <button
      v-if="can(PERMISSIONS.itemsWrite)"
      ref="moveButton"
      type="button"
      class="btn btn-sm"
      :disabled="!labelSelection.size"
      @click="notice = ''; moveOpen = true"
    >
      <IconFolderSymlink
        :size="18"
        aria-hidden="true"
      />
      {{ $t('items.bulkMove.action') }}
    </button>
    <button
      type="button"
      class="btn btn-sm"
      :disabled="!labelSelection.size"
      @click="printLabels"
    >
      <IconPrinter
        :size="18"
        aria-hidden="true"
      />
      {{ $t('labels.title') }}
    </button>
  </div>

  <div
    v-if="error"
    class="alert alert-danger"
    role="alert"
  >
    {{ error }}
    <button
      v-if="loadFailed"
      type="button"
      class="btn btn-sm ms-2"
      @click="load({ quiet: result.items.length > 0 })"
    >
      {{ $t('common.retry') }}
    </button>
  </div>
  <div
    v-if="notice"
    ref="noticeBox"
    class="alert alert-success alert-dismissible"
    role="status"
    tabindex="-1"
  >
    {{ notice }}<button
      type="button"
      class="btn-close"
      :aria-label="$t('common.dismissMessage')"
      @click="notice = ''"
    />
  </div>

  <!-- Takes the focus when the item it belonged to has left the list. -->
  <section
    id="items-results"
    ref="resultsBox"
    class="app-items-results"
    tabindex="-1"
    :aria-label="$t('items.title')"
  >
    <div
      v-if="loading"
      class="card"
    >
      <div class="card-body d-flex align-items-center gap-2 text-secondary">
        <span
          class="spinner-border spinner-border-sm"
          aria-hidden="true"
        />
        {{ $t('items.loading') }}
      </div>
    </div>
    <div
      v-else-if="!result.items.length"
      class="card"
    >
      <div class="empty">
        <p class="empty-title">
          {{ filters.lifecycle === 'retired' && !filters.search.trim() && !categoryId && !filters.condition && !filters.color
            ? $t('lifecycle.filter.noRetired') : filtered ? $t('items.noMatches') : $t('items.emptyTitle') }}
        </p>
        <p class="empty-subtitle text-secondary">
          {{ filtered ? $t('items.noMatchesText') : $t(can(PERMISSIONS.itemsWrite) ? 'items.emptyText' : 'items.emptyTextReadOnly') }}
        </p>
        <div
          v-if="!filtered && can(PERMISSIONS.itemsWrite)"
          class="empty-action d-flex flex-wrap justify-content-center gap-2"
        >
          <RouterLink
            v-if="capabilities.ai.enabled && can(PERMISSIONS.toolsUse)"
            to="/items/ai"
            class="btn btn-outline-primary"
          >
            {{ $t('aiAddItem.title') }}
          </RouterLink>
          <RouterLink
            to="/items/new"
            class="btn btn-primary"
          >
            {{ $t('items.addFirst') }}
          </RouterLink>
        </div>
      </div>
    </div>
    <div
      v-else
      data-tour="item-results"
    >
      <ItemResults
        :items="result.items"
        :columns="visibleColumns"
        :sort="view.sort"
        :direction="view.direction"
        @sort="sortBy"
      />
    </div>
  </section>

  <nav
    v-if="result.pagination.pages > 1"
    class="mt-3 d-flex flex-wrap gap-2 align-items-center"
    :aria-label="$t('items.pagination')"
  >
    <ul class="pagination m-0">
      <li
        class="page-item"
        :class="{ disabled: filters.page <= 1 }"
      >
        <button
          type="button"
          class="page-link"
          :disabled="filters.page <= 1"
          @click="filters.page--"
        >
          {{ $t('common.previous') }}
        </button>
      </li>
      <li class="page-item disabled">
        <span class="page-link">{{ $t('items.page', { page: result.pagination.page, pages: result.pagination.pages }) }}</span>
      </li>
      <li
        class="page-item"
        :class="{ disabled: filters.page >= result.pagination.pages }"
      >
        <button
          type="button"
          class="page-link"
          :disabled="filters.page >= result.pagination.pages"
          @click="filters.page++"
        >
          {{ $t('common.next') }}
        </button>
      </li>
    </ul>
  </nav>
  <BulkMoveDialog
    v-if="moveOpen"
    :uuids="[...labelSelection]"
    @close="closeMove"
    @moved="moved"
  />
  <ReportGeneratorDialog
    v-if="report"
    :context="report.context"
    :page="report.page"
    @close="closeReport"
  />
  <BatchAddItemsDialog
    v-if="batchOpen"
    :categories="categories"
    :initial-category-id="categoryId"
    @close="closeBatch"
    @created="batchCreated"
  />
</template>
