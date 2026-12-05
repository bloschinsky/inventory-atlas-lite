<script setup>
import { nextTick, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { IconChevronDown, IconCopy, IconDownload } from '@tabler/icons-vue';
import { api } from '../api.js';
import { downloadJson, loadInventorySchema } from '../inventorySchema.js';
import { INVENTORY_SCHEMA_FILE_NAME } from '../../../shared/inventorySchemaExport.js';

/*
  The Export inventory schema disclosure of the Batch Add editor. It never touches the dialog's draft,
  category, or preview: each action reads the current categories and fields again and either copies
  or downloads the same serialized document. It starts folded every time the dialog opens.
*/
const { t } = useI18n();

const open = ref(false);
const count = ref(null);
const countError = ref('');
const busy = ref('');
const error = ref('');
const notice = ref('');
// The schema shown for copying by hand when the browser refuses clipboard access (plain HTTP, for example).
const manual = ref('');
const manualField = ref(null);

/*
  The count line shows the result of the latest request that reads the categories, whether the count
  read or an export: each takes a number when it starts, and a slower, older request that finishes
  later can no longer replace a newer count or error.
*/
let countRequest = 0;

function showCount(request, value, reason = '') {
  if (request !== countRequest) return;
  count.value = value;
  countError.value = reason;
}

async function loadCount() {
  const request = ++countRequest;
  count.value = null;
  countError.value = '';
  try {
    showCount(request, (await api('/api/categories')).length);
  } catch (loadError) {
    showCount(request, null, loadError.message);
  }
}

function toggle() {
  open.value = !open.value;
  if (open.value) loadCount();
}

function start(action) {
  busy.value = action;
  error.value = '';
  notice.value = '';
  manual.value = '';
}

/*
  A failed export keeps a count that is already shown; only a count still pending, which the export
  has replaced, turns into the count error with its Retry.
*/
function fail(request, loadError) {
  error.value = t('inventorySchema.loadFailed', { reason: loadError.message });
  if (count.value === null) showCount(request, null, loadError.message);
}

/*
  The clipboard write starts inside the click, before the schema is read, because Safari refuses a
  write that comes after an awaited request; the browser waits for the promised text instead. The
  clipboard is checked before the promised text is made, and that promise is always handled, so a
  failed read never becomes an unhandled rejection when the browser refuses or never reads it.
*/
function writeClipboard(loading) {
  const clipboard = navigator.clipboard;
  try {
    if (typeof ClipboardItem === 'function' && typeof clipboard?.write === 'function') {
      const blob = loading.then(result => new Blob([result.json], { type: 'text/plain' }));
      blob.catch(() => {});
      return clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
    }
    if (typeof clipboard?.writeText === 'function') return loading.then(result => clipboard.writeText(result.json));
    return Promise.reject(new Error('Clipboard unavailable'));
  } catch (clipboardError) {
    return Promise.reject(clipboardError);
  }
}

async function copy() {
  start('copy');
  const request = ++countRequest;
  const loading = loadInventorySchema();
  const writing = writeClipboard(loading);
  writing.catch(() => {});
  try {
    let result;
    try {
      result = await loading;
    } catch (loadError) {
      fail(request, loadError);
      return;
    }
    showCount(request, result.count);
    try {
      await writing;
      notice.value = t('inventorySchema.copied', result.count);
    } catch {
      error.value = t('inventorySchema.copyFailed');
      manual.value = result.json;
      await nextTick();
      manualField.value?.focus();
      manualField.value?.select();
    }
  } finally {
    busy.value = '';
  }
}

async function download() {
  start('download');
  const request = ++countRequest;
  try {
    const result = await loadInventorySchema();
    showCount(request, result.count);
    downloadJson(result.json, INVENTORY_SCHEMA_FILE_NAME);
    notice.value = t('inventorySchema.downloaded', { file: INVENTORY_SCHEMA_FILE_NAME, count: t('inventorySchema.count', result.count) });
  } catch (loadError) {
    fail(request, loadError);
  } finally {
    busy.value = '';
  }
}
</script>

<template>
  <div class="mt-3 border-top pt-2">
    <button
      type="button"
      class="btn btn-ghost-secondary w-100 justify-content-start app-touch-target"
      :aria-expanded="open ? 'true' : 'false'"
      aria-controls="inventory-schema-panel"
      @click="toggle"
    >
      <IconChevronDown
        :size="16"
        class="me-2 app-batch-chevron"
        :class="{ 'app-batch-chevron-open': open }"
        aria-hidden="true"
      />
      {{ $t('inventorySchema.toggle') }}
    </button>
    <div
      v-if="open"
      id="inventory-schema-panel"
      class="pt-2 px-1"
    >
      <p class="text-secondary mb-2">
        {{ $t('inventorySchema.explanation') }}
      </p>
      <p class="text-secondary small mb-2">
        {{ $t('inventorySchema.privacy') }}
      </p>
      <div class="d-flex flex-wrap align-items-center gap-2">
        <span
          v-if="countError"
          class="text-danger"
          role="alert"
        >
          {{ $t('inventorySchema.countFailed', { reason: countError }) }}
          <button
            type="button"
            class="btn btn-link p-0 align-baseline"
            @click="loadCount"
          >{{ $t('common.retry') }}</button>
        </span>
        <span
          v-else
          class="fw-medium"
          aria-live="polite"
        >{{ count === null ? $t('inventorySchema.counting') : $t('inventorySchema.count', count) }}</span>
        <div class="btn-list ms-sm-auto">
          <button
            type="button"
            class="btn app-touch-target"
            :disabled="Boolean(busy)"
            @click="copy"
          >
            <span
              v-if="busy === 'copy'"
              class="spinner-border spinner-border-sm me-2"
              aria-hidden="true"
            />
            <IconCopy
              v-else
              :size="16"
              class="me-2"
              aria-hidden="true"
            />
            {{ $t('inventorySchema.copy') }}
          </button>
          <button
            type="button"
            class="btn app-touch-target"
            :disabled="Boolean(busy)"
            @click="download"
          >
            <span
              v-if="busy === 'download'"
              class="spinner-border spinner-border-sm me-2"
              aria-hidden="true"
            />
            <IconDownload
              v-else
              :size="16"
              class="me-2"
              aria-hidden="true"
            />
            {{ $t('inventorySchema.download') }}
          </button>
        </div>
      </div>
      <div
        v-if="error"
        class="text-danger small mt-2"
        role="alert"
      >
        {{ error }}
      </div>
      <div
        v-else
        class="text-success small mt-2"
        role="status"
      >
        {{ notice }}
      </div>
      <div
        v-if="manual"
        class="mt-2"
      >
        <label
          class="form-label"
          for="inventory-schema-manual"
        >{{ $t('inventorySchema.manualLabel') }}</label>
        <textarea
          id="inventory-schema-manual"
          ref="manualField"
          class="form-control font-monospace"
          rows="8"
          readonly
          spellcheck="false"
          :value="manual"
        />
      </div>
    </div>
  </div>
</template>
