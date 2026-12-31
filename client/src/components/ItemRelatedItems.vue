<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { IconLinkPlus, IconUnlink } from '@tabler/icons-vue';
import { api } from '../api.js';
import { can } from '../auth.js';
import { PERMISSIONS } from '../../../shared/permissions.js';
import { placementText } from '../itemColumns.js';
import ItemDialogLayer from './ItemDialogLayer.vue';
import ItemLifecycleBadge from './ItemLifecycleBadge.vue';
import ItemQuantityBadge from './ItemQuantityBadge.vue';
import ItemThumbnail from './ItemThumbnail.vue';
import RelatedItemPickerDialog from './RelatedItemPickerDialog.vue';

/*
  The Related Items card of Item details: the item's direct, user-made associations, separate from
  its physical Contents. It reads them page by page (Load more), never the neighbours' own relations.
  Writers add relations through the picker and remove one association at a time; removing never
  changes either item. Every visit reads the relations again, so both sides always agree.

  Reads, removals, and adding never overlap: Load more is the next page at the offset of the rows
  shown, which is only right while no removal changes the list under it, so Remove waits for a page
  and Load more for a removal, and Add relation (whose success reloads the card) waits for both; while
  the picker is open, nothing else of the card can start. Every answer belongs to the item and generation it was asked for; one for an item
  the page no longer shows, or for an older reload, is dropped and never touches the card.
*/
const props = defineProps({
  item: { type: Object, required: true }
});
const { t } = useI18n();
const PAGE_SIZE = 20;

const rows = ref([]);
const total = ref(props.item.related_count ?? 0);
const hasMore = ref(false);
const loading = ref(false);
const loaded = ref(false);
const error = ref('');
const notice = ref('');
const removing = ref(null);
const pickerOpen = ref(false);
const heading = ref(null);
const addButton = ref(null);
let generation = 0;

// A page read or a removal is on its way.
const busy = computed(() => loading.value || removing.value !== null);

const placement = row => placementText(row.effective_location, row.effective_location_detail);

async function loadPage(reset = false) {
  if (!reset && busy.value) return;
  if (reset) {
    generation += 1;
    rows.value = []; loaded.value = false; hasMore.value = false;
  }
  const current = generation;
  loading.value = true; error.value = '';
  try {
    const page = await api(`/api/items/${props.item.id}/relations?limit=${PAGE_SIZE}&offset=${rows.value.length}`);
    if (current !== generation) return;
    const known = new Set(rows.value.map(row => row.id));
    rows.value = [...rows.value, ...page.items.filter(row => !known.has(row.id))];
    total.value = page.total;
    hasMore.value = page.has_more;
    loaded.value = true;
  } catch (e) {
    if (current === generation) error.value = e.message;
  } finally {
    if (current === generation) loading.value = false;
  }
}

async function remove(row) {
  if (busy.value || pickerOpen.value) return;
  const current = generation;
  removing.value = row.id; error.value = ''; notice.value = '';
  try {
    const result = await api(`/api/items/${props.item.id}/relations/${row.id}`, { method: 'DELETE' });
    if (current !== generation) return;
    // The server's list lost this row too, so the rows shown stay the offset of the next page.
    rows.value = rows.value.filter(entry => entry.id !== row.id);
    total.value = result.total;
    hasMore.value = rows.value.length < result.total;
    notice.value = t('relations.removed', { name: row.name });
    // The removed row took the focus with it; the card heading keeps the keyboard in place.
    await nextTick();
    heading.value?.focus();
  } catch (e) {
    if (current === generation) error.value = e.message;
  } finally {
    if (current === generation) removing.value = null;
  }
}

function openPicker() {
  if (busy.value) return;
  notice.value = '';
  pickerOpen.value = true;
}

// Closing the picker gives the focus back to Add relation, also on a standalone page.
async function closePicker() {
  pickerOpen.value = false;
  await nextTick();
  if (document.activeElement === document.body) addButton.value?.focus({ preventScroll: true });
}

async function added(result) {
  notice.value = t('relations.added', { n: result.added_count }, result.added_count);
  await closePicker();
  await loadPage(true);
}

watch(() => props.item.id, () => {
  pickerOpen.value = false; notice.value = ''; error.value = '';
  removing.value = null;
  total.value = props.item.related_count ?? 0;
  loadPage(true);
});
onMounted(() => loadPage(true));
</script>

<template>
  <section
    class="card"
    aria-labelledby="related-items-title"
  >
    <div class="card-header">
      <h2
        id="related-items-title"
        ref="heading"
        class="card-title"
        tabindex="-1"
      >
        {{ $t('relations.title') }}
        <span class="badge bg-secondary-lt ms-1">{{ total }}</span>
      </h2>
      <div
        v-if="can(PERMISSIONS.itemsWrite)"
        class="card-actions"
      >
        <button
          ref="addButton"
          type="button"
          class="btn btn-sm"
          :disabled="busy"
          @click="openPicker"
        >
          <IconLinkPlus
            :size="16"
            class="me-1"
            aria-hidden="true"
          />{{ $t('relations.add') }}
        </button>
      </div>
    </div>
    <div
      v-if="notice"
      class="alert alert-success alert-dismissible m-3 mb-0"
      role="status"
    >
      {{ notice }}<button
        type="button"
        class="btn-close"
        :aria-label="$t('common.dismissMessage')"
        @click="notice = ''"
      />
    </div>
    <div
      v-if="error"
      class="alert alert-danger m-3 mb-0 d-flex flex-wrap align-items-center gap-2"
      role="alert"
    >
      <span class="flex-grow-1">{{ error }}</span>
      <button
        v-if="!loaded"
        type="button"
        class="btn btn-sm"
        @click="loadPage(true)"
      >
        {{ $t('common.retry') }}
      </button>
    </div>
    <div
      v-if="loading && !loaded"
      class="card-body d-flex align-items-center gap-2 text-secondary"
    >
      <span
        class="spinner-border spinner-border-sm"
        aria-hidden="true"
      />
      {{ $t('relations.loading') }}
    </div>
    <div
      v-else-if="loaded && !rows.length"
      class="card-body"
    >
      <p class="text-secondary mb-0">
        {{ $t('relations.empty') }}
      </p>
    </div>
    <ul
      v-if="rows.length"
      class="list-group list-group-flush"
      :aria-label="$t('relations.title')"
    >
      <li
        v-for="row in rows"
        :key="row.id"
        class="list-group-item d-flex align-items-center gap-3"
      >
        <ItemThumbnail
          :photo-id="row.thumbnail_id"
          :name="row.name"
        />
        <div class="min-w-0 flex-grow-1">
          <RouterLink
            :to="`/items/${row.id}`"
            class="item-card-link text-break"
          >
            {{ row.name }}
          </RouterLink>
          <ItemQuantityBadge
            class="ms-2"
            :quantity="row.quantity"
          />
          <ItemLifecycleBadge
            class="ms-2"
            :status="row.lifecycle_status"
          />
          <p class="meta-text mb-0 text-break">
            {{ row.category_name }}<template v-if="placement(row)">
              · {{ placement(row) }}
            </template>
          </p>
        </div>
        <button
          v-if="can(PERMISSIONS.itemsWrite)"
          type="button"
          class="btn btn-sm btn-ghost-danger flex-shrink-0"
          :aria-label="$t('relations.removeLabel', { name: row.name })"
          :title="$t('relations.removeLabel', { name: row.name })"
          :disabled="busy"
          @click="remove(row)"
        >
          <IconUnlink
            :size="16"
            aria-hidden="true"
          /><span class="d-none d-sm-inline ms-1">{{ $t('relations.remove') }}</span>
        </button>
      </li>
    </ul>
    <div
      v-if="loaded && hasMore"
      class="card-footer d-flex flex-wrap align-items-center justify-content-between gap-2"
    >
      <span class="meta-text">{{ $t('relations.showing', { shown: rows.length, total }) }}</span>
      <button
        type="button"
        class="btn btn-sm"
        :disabled="busy"
        @click="loadPage()"
      >
        {{ loading ? $t('relations.loading') : $t('relations.loadMore') }}
      </button>
    </div>
    <!-- In the contextual item view the layer moves the picker out of it, keeps Tab and Escape in the
         picker, makes the item underneath inert, and gives the focus back to Add relation. -->
    <ItemDialogLayer v-if="pickerOpen">
      <RelatedItemPickerDialog
        :item="item"
        @close="closePicker"
        @added="added"
      />
    </ItemDialogLayer>
  </section>
</template>
