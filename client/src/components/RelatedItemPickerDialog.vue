<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, jsonOptions } from '../api.js';
import { placementText } from '../itemColumns.js';
import ItemLifecycleBadge from './ItemLifecycleBadge.vue';
import ItemQuantityBadge from './ItemQuantityBadge.vue';

/*
  Add relation: a searchable multi-select of existing items, then a review of the chosen ones before
  anything is saved. The server offers only items that are neither this one nor already related, from
  every category and lifecycle (each candidate shows its status), a page at a time. The relations are
  added in one request, all or none; a failure keeps the dialog and the selection.
*/
const props = defineProps({
  item: { type: Object, required: true }
});
const emit = defineEmits(['close', 'added']);
const PAGE_SIZE = 20;

const step = ref('select');
const search = ref('');
const candidates = ref([]);
const hasMore = ref(false);
const loading = ref(true);
const saving = ref(false);
const error = ref('');
// The chosen items by id, in the order they were chosen; a new search keeps them.
const selected = ref(new Map());
const searchInput = ref(null);
const reviewHeading = ref(null);
let timer;
let request = 0;

const chosen = computed(() => [...selected.value.values()]);
const placement = row => placementText(row.effective_location, row.effective_location_detail);
const shortUuid = row => row.uuid.slice(0, 8);

async function loadCandidates(more = false) {
  const current = ++request;
  loading.value = true; error.value = '';
  const offset = more ? candidates.value.length : 0;
  try {
    const page = await api(`/api/items/${props.item.id}/relation-candidates?${new URLSearchParams({
      search: search.value, limit: PAGE_SIZE, offset
    })}`);
    // A slower answer to an earlier search never replaces the newer one.
    if (current !== request) return;
    const known = new Set(more ? candidates.value.map(row => row.id) : []);
    candidates.value = more ? [...candidates.value, ...page.items.filter(row => !known.has(row.id))] : page.items;
    hasMore.value = page.has_more;
  } catch (e) {
    if (current === request) error.value = e.message;
  } finally {
    if (current === request) loading.value = false;
  }
}
watch(search, () => {
  clearTimeout(timer);
  timer = setTimeout(() => loadCandidates(), 250);
});

function toggle(row) {
  const next = new Map(selected.value);
  if (next.has(row.id)) next.delete(row.id); else next.set(row.id, row);
  selected.value = next;
}

async function review() {
  step.value = 'review'; error.value = '';
  await nextTick();
  reviewHeading.value?.focus();
}
async function back() {
  step.value = 'select'; error.value = '';
  await nextTick();
  searchInput.value?.focus();
}

async function save() {
  saving.value = true; error.value = '';
  try {
    emit('added', await api(`/api/items/${props.item.id}/relations`, jsonOptions('POST', { item_ids: chosen.value.map(row => row.uuid) })));
  } catch (e) { error.value = e.message; } finally { saving.value = false; }
}

const onKeydown = event => { if (event.key === 'Escape' && !saving.value) emit('close'); };
onMounted(() => {
  document.body.classList.add('modal-open');
  document.addEventListener('keydown', onKeydown);
  nextTick(() => searchInput.value?.focus());
  loadCandidates();
});
onBeforeUnmount(() => {
  clearTimeout(timer);
  document.body.classList.remove('modal-open');
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div
    class="modal modal-blur d-block"
    role="dialog"
    aria-modal="true"
    aria-labelledby="relation-picker-title"
    @click.self="saving || emit('close')"
  >
    <div class="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable modal-fullscreen-sm-down">
      <form
        class="modal-content"
        @submit.prevent="step === 'select' ? review() : save()"
      >
        <div class="modal-header">
          <h2
            id="relation-picker-title"
            class="modal-title text-break"
          >
            {{ $t('relations.picker.title', { name: item.name }) }}
          </h2>
          <button
            type="button"
            class="btn-close"
            :aria-label="$t('common.close')"
            :disabled="saving"
            @click="emit('close')"
          />
        </div>
        <div
          v-if="step === 'select'"
          class="modal-body"
        >
          <label
            class="form-label"
            for="relation-picker-search"
          >{{ $t('relations.picker.search') }}</label>
          <input
            id="relation-picker-search"
            ref="searchInput"
            v-model="search"
            type="search"
            class="form-control mb-2"
            autocomplete="off"
            :placeholder="$t('relations.picker.searchPlaceholder')"
            @keydown.enter.prevent
          >
          <p
            class="meta-text mb-2"
            aria-live="polite"
          >
            {{ $t('relations.picker.selected', { n: selected.size }, selected.size) }}
          </p>
          <div
            v-if="loading && !candidates.length"
            class="d-flex align-items-center gap-2 text-secondary"
          >
            <span
              class="spinner-border spinner-border-sm"
              aria-hidden="true"
            />
            {{ $t('relations.picker.loading') }}
          </div>
          <p
            v-else-if="!candidates.length && !error"
            class="text-secondary mb-0"
          >
            {{ $t('relations.picker.none') }}
          </p>
          <div
            v-else
            class="list-group"
            role="group"
            :aria-label="$t('relations.picker.candidates')"
          >
            <label
              v-for="row in candidates"
              :key="row.id"
              class="list-group-item list-group-item-action d-flex align-items-center gap-2"
              :class="{ active: selected.has(row.id) }"
            >
              <input
                type="checkbox"
                class="form-check-input m-0 flex-shrink-0"
                :checked="selected.has(row.id)"
                @change="toggle(row)"
              >
              <span class="min-w-0 flex-grow-1">
                <span class="d-block text-break">
                  {{ row.name }}
                  <ItemQuantityBadge
                    class="ms-1"
                    :quantity="row.quantity"
                  />
                  <ItemLifecycleBadge
                    class="ms-1"
                    :status="row.lifecycle_status"
                  />
                </span>
                <small class="d-block text-secondary text-break">
                  {{ row.category_name }}<template v-if="placement(row)"> · {{ placement(row) }}</template>
                </small>
                <!-- Same names stay apart by their serial number and the start of their UUID. -->
                <small class="d-block text-secondary text-break">
                  <template v-if="row.serial_number">{{ $t('relations.picker.serial', { value: row.serial_number }) }} · </template>{{ $t('relations.picker.uuid', { value: shortUuid(row) }) }}
                </small>
              </span>
            </label>
          </div>
          <button
            v-if="hasMore"
            type="button"
            class="btn btn-sm w-100 mt-2"
            :disabled="loading"
            @click="loadCandidates(true)"
          >
            {{ loading ? $t('relations.picker.loading') : $t('relations.loadMore') }}
          </button>
          <div
            v-if="error"
            class="alert alert-danger mt-3 mb-0"
            role="alert"
          >
            {{ error }}
          </div>
        </div>
        <div
          v-else
          class="modal-body"
        >
          <h3
            ref="reviewHeading"
            class="h4 mb-2"
            tabindex="-1"
          >
            {{ $t('relations.picker.reviewTitle') }}
          </h3>
          <p class="text-secondary">
            {{ $t('relations.picker.reviewIntro', { name: item.name }) }}
          </p>
          <ul class="list-group">
            <li
              v-for="row in chosen"
              :key="row.id"
              class="list-group-item d-flex align-items-center gap-2"
            >
              <span class="min-w-0 flex-grow-1">
                <span class="d-block text-break">
                  {{ row.name }}
                  <ItemQuantityBadge
                    class="ms-1"
                    :quantity="row.quantity"
                  />
                  <ItemLifecycleBadge
                    class="ms-1"
                    :status="row.lifecycle_status"
                  />
                </span>
                <small class="d-block text-secondary text-break">
                  {{ row.category_name }}<template v-if="placement(row)"> · {{ placement(row) }}</template>
                  · {{ $t('relations.picker.uuid', { value: shortUuid(row) }) }}
                </small>
              </span>
              <button
                type="button"
                class="btn btn-sm btn-ghost-secondary flex-shrink-0"
                :aria-label="$t('relations.picker.unselect', { name: row.name })"
                :disabled="saving"
                @click="toggle(row)"
              >
                {{ $t('common.remove') }}
              </button>
            </li>
          </ul>
          <div
            v-if="error"
            class="alert alert-danger mt-3 mb-0"
            role="alert"
          >
            {{ error }}
          </div>
        </div>
        <div class="modal-footer">
          <button
            v-if="step === 'review'"
            type="button"
            class="btn me-auto"
            :disabled="saving"
            @click="back"
          >
            {{ $t('relations.picker.back') }}
          </button>
          <button
            type="button"
            class="btn"
            :disabled="saving"
            @click="emit('close')"
          >
            {{ $t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn-primary"
            :disabled="!selected.size || saving"
          >
            <template v-if="step === 'select'">
              {{ $t('relations.picker.review', { n: selected.size }, selected.size) }}
            </template>
            <template v-else>
              {{ saving ? $t('relations.picker.saving') : $t('relations.picker.confirm', { n: selected.size }, selected.size) }}
            </template>
          </button>
        </div>
      </form>
    </div>
  </div>
  <div class="modal-backdrop show" />
</template>
