<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { IconArrowDown, IconArrowUp, IconCopy, IconDownload, IconRefresh, IconX } from '@tabler/icons-vue';
import { api, jsonOptions } from '../api.js';
import { formatDateTime, formatFileSize } from '../i18n/index.js';
import { downloadText, writeClipboard } from '../textExport.js';
import { NAME_FIELD, REPORT_CORE_FIELDS, REPORT_LIMITS, coreFieldLabelKey, reportQueryOf } from '../../../shared/reportOptions.js';

/*
  The Report Generator: a text or Markdown report of every record an inventory query matches, made
  by the server's report engine (docs/features/item-reports.md). The dialog is given the query
  context of the screen that opened it — search, filters, lifecycle view, and sort, never rows or
  visible columns — and, optionally, the page that screen shows, for the Current page scope.

  The preview is a bounded server render of the first records, requested again (debounced, the
  older request cancelled and its late answer ignored) whenever a setting changes. Copy and Download
  ask the server for the complete report at that moment and use exactly its text; the preview is
  never copied. Nothing is stored: Phase 03 presets join through the `presets` slot, which receives
  the current configuration and a function that applies one.
*/
const props = defineProps({
  context: { type: Object, required: true },
  // { page, pageSize } of the list behind the dialog, or null when it has no pages.
  page: { type: Object, default: null }
});
const emit = defineEmits(['close']);
const { t, te, locale } = useI18n();

const PREVIEW_LIMIT = REPORT_LIMITS.defaultPreviewRecords;
const query = reportQueryOf(props.context);
const timeZone = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
})();

const catalog = ref(null);
const catalogError = ref('');
const config = reactive({
  title: '', preset: 'standard', fields: [], format: 'txt', layout: 'table', width: 80, scope: 'all',
  header: true, footer: true, includeFilters: false, numbering: false, hideEmpty: false, groupByCategory: false
});
const preview = ref(null);
const previewError = ref(null);
const previewLoading = ref(false);
const busy = ref('');
const exportError = ref('');
const notice = ref('');
// 'download' after a started download, which can then also show its text for copying by hand.
const noticeKind = ref('');
const manual = ref('');
const manualField = ref(null);
const titleInput = ref(null);
let closed = false;

// Field descriptors by key: core fields first, then the custom fields of the matching categories.
const coreFields = computed(() => REPORT_CORE_FIELDS.map(field => ({
  key: field.key, label: t(coreFieldLabelKey(field.attribute)), sensitive: field.sensitive, required: Boolean(field.required)
})));
const customGroups = computed(() => {
  const groups = new Map();
  for (const field of catalog.value?.customFields ?? []) {
    if (!groups.has(field.categoryId)) groups.set(field.categoryId, { id: field.categoryId, name: field.categoryName, itemCount: field.itemCount, fields: [] });
    groups.get(field.categoryId).fields.push({
      key: field.key, label: field.name, sensitive: false,
      meta: t('reportGenerator.fields.meta', { category: field.categoryName, type: te(`fieldTypes.${field.type}`) ? t(`fieldTypes.${field.type}`) : field.type })
    });
  }
  return [...groups.values()];
});
const fieldsByKey = computed(() => new Map([...coreFields.value, ...customGroups.value.flatMap(group => group.fields)].map(field => [field.key, field])));

const custom = computed(() => config.preset === 'custom');
const presetKeys = preset => catalog.value?.presets[preset] ?? [];
const selectedKeys = computed(() => (custom.value ? config.fields : presetKeys(config.preset)));
const selectedFields = computed(() => selectedKeys.value.map(key => fieldsByKey.value.get(key) ?? { key, label: key, unavailable: true }));
const unavailable = computed(() => selectedFields.value.some(field => field.unavailable));
const sensitiveLabels = computed(() => [
  ...selectedFields.value.filter(field => field.sensitive).map(field => field.label),
  ...(config.includeFilters ? [t('reportGenerator.filtersSensitive')] : [])
]);

const total = computed(() => catalog.value?.total ?? 0);
const pageCount = computed(() => (props.page ? Math.max(1, Math.ceil(total.value / props.page.pageSize)) : 1));
const pageRecords = computed(() => (props.page ? Math.max(0, Math.min(props.page.pageSize, total.value - (props.page.page - 1) * props.page.pageSize)) : 0));

// The request of the current settings; `limit` asks for a preview of the first records.
function requestBody(limit) {
  return {
    query: config.scope === 'page' ? { ...query, page: props.page.page, pageSize: props.page.pageSize } : query,
    scope: config.scope,
    preset: config.preset,
    ...(custom.value ? { fields: [...config.fields] } : {}),
    format: config.format,
    layout: config.layout,
    width: config.width,
    ...(config.title.trim() ? { title: config.title.trim() } : {}),
    header: config.header,
    footer: config.footer,
    includeFilters: config.includeFilters,
    numbering: config.numbering,
    hideEmpty: config.hideEmpty,
    groupByCategory: config.groupByCategory,
    locale: locale.value,
    timeZone,
    ...(limit ? { preview: { limit } } : {})
  };
}
const ready = computed(() => Boolean(catalog.value) && !unavailable.value);
// The records a request covers: a preview and an export of the same source count the same records.
const sourceOf = body => JSON.stringify([body.query, body.scope]);
let previewSource = '';

async function loadCatalog() {
  catalogError.value = '';
  try {
    const result = await api('/api/items/report/fields', jsonOptions('POST', { query }));
    if (closed) return;
    catalog.value = result;
  } catch (error) {
    if (!closed) catalogError.value = error.message;
  }
}

/*
  Preview requests are numbered; only the newest may change the preview, and the one it replaces
  is aborted. A failed preview keeps no stale text that could be mistaken for the new settings.
*/
let previewRequest = 0;
let previewAbort = null;
let previewTimer;
async function loadPreview() {
  clearTimeout(previewTimer);
  if (!ready.value) return;
  const current = ++previewRequest;
  previewAbort?.abort();
  previewAbort = new AbortController();
  previewLoading.value = true;
  const body = requestBody(PREVIEW_LIMIT);
  try {
    const result = await api('/api/items/report', { ...jsonOptions('POST', body), signal: previewAbort.signal });
    if (closed || current !== previewRequest) return;
    preview.value = result;
    previewSource = sourceOf(body);
    previewError.value = null;
  } catch (error) {
    if (closed || current !== previewRequest) return;
    preview.value = null;
    previewError.value = error;
  } finally {
    if (!closed && current === previewRequest) previewLoading.value = false;
  }
}
const previewKey = computed(() => (ready.value ? JSON.stringify(requestBody(PREVIEW_LIMIT)) : ''));
watch(previewKey, key => {
  clearTimeout(previewTimer);
  if (!key) {
    // A field that is no longer available stops the preview instead of leaving an older one shown.
    previewRequest++;
    previewAbort?.abort();
    preview.value = null;
    previewError.value = null;
    previewLoading.value = false;
    return;
  }
  previewLoading.value = true;
  previewTimer = setTimeout(loadPreview, 300);
});

async function refresh() {
  await loadCatalog();
  await loadPreview();
}

const tooWide = computed(() => previewError.value?.code === 'REPORT_LAYOUT_TOO_WIDE');
const exportable = computed(() => ready.value && !previewError.value && preview.value?.preview?.exportable !== false);
const extension = computed(() => `.${config.format}`);

// Custom fields: start from the configuration shown, then add, remove, and reorder.
function customize() {
  config.fields = [...selectedKeys.value];
  config.preset = 'custom';
}
watch(() => config.preset, (preset, previous) => {
  if (preset === 'custom' && !config.fields.length) config.fields = [...presetKeys(previous)];
});
function toggleField(key, checked) {
  if (checked && !config.fields.includes(key)) config.fields.push(key);
  if (!checked && key !== NAME_FIELD) config.fields = config.fields.filter(item => item !== key);
}
async function moveField(index, offset, control) {
  const fields = [...config.fields];
  [fields[index], fields[index + offset]] = [fields[index + offset], fields[index]];
  config.fields = fields;
  // Focus follows the moved field, or stays in the list when it reached an end.
  await nextTick();
  const target = document.getElementById(`report-field-${control}-${index + offset}`);
  (target && !target.disabled ? target : document.getElementById(`report-field-${control === 'up' ? 'down' : 'up'}-${index + offset}`))?.focus();
}
const removeField = key => toggleField(key, false);
const resetFields = () => { config.fields = [...presetKeys('standard')]; };
const nameOnly = () => { config.fields = [NAME_FIELD]; };
const atLimit = computed(() => config.fields.length >= REPORT_LIMITS.maxFields);

// The Phase 03 preset slot reads and applies only these settings.
const PRESET_SETTINGS = ['preset', 'fields', 'format', 'layout', 'width', 'header', 'footer', 'includeFilters', 'numbering', 'hideEmpty', 'groupByCategory'];
const configuration = computed(() => Object.fromEntries(PRESET_SETTINGS.map(key => [key, key === 'fields' ? [...selectedKeys.value] : config[key]])));
function applyConfiguration(settings) {
  for (const key of PRESET_SETTINGS) if (settings[key] !== undefined) config[key] = key === 'fields' ? [...settings[key]] : settings[key];
}

function startExport(action) {
  busy.value = action;
  exportError.value = '';
  notice.value = '';
  noticeKind.value = '';
  manual.value = '';
}
let exportSource = '';
function generateFull() {
  const body = requestBody(0);
  exportSource = sourceOf(body);
  return api('/api/items/report', jsonOptions('POST', body));
}
// A complete report that counts other records than the preview of the same source means the inventory changed.
function finishExport(result, message, kind) {
  const changed = Boolean(preview.value) && previewSource === exportSource && preview.value.count !== result.count;
  notice.value = changed ? `${message} ${t('reportGenerator.changed')}` : message;
  noticeKind.value = kind;
  if (changed) loadPreview();
}
async function showManual(text) {
  manual.value = text;
  await nextTick();
  manualField.value?.focus();
  manualField.value?.select();
}

async function copyReport() {
  startExport('copy');
  const generating = generateFull();
  // The clipboard write starts inside the click, before the report is generated (see writeClipboard()).
  const writing = writeClipboard(generating.then(result => result.content));
  writing.catch(() => {});
  try {
    let result;
    try {
      result = await generating;
    } catch (error) {
      if (!closed) exportError.value = t('reportGenerator.exportFailed', { reason: error.message });
      return;
    }
    if (closed) return;
    try {
      await writing;
      finishExport(result, t('reportGenerator.copied', { n: result.count }, result.count), 'copy');
    } catch {
      exportError.value = t('reportGenerator.copyFailed');
      await showManual(result.content);
    }
  } finally {
    if (!closed) busy.value = '';
  }
}

let downloaded = '';
async function downloadReport() {
  startExport('download');
  try {
    const result = await generateFull();
    if (closed) return;
    downloaded = result.content;
    try {
      downloadText(result.content, result.fileName, result.mimeType);
    } catch {
      exportError.value = t('reportGenerator.downloadFailed');
      await showManual(result.content);
      return;
    }
    finishExport(result, t('reportGenerator.downloaded', { file: result.fileName, n: result.count }, result.count), 'download');
  } catch (error) {
    if (!closed) exportError.value = t('reportGenerator.exportFailed', { reason: error.message });
  } finally {
    if (!closed) busy.value = '';
  }
}
// After a download, the same text can be opened for copying by hand where a browser saves nothing.
const showDownloadedText = () => showManual(downloaded);

function close() {
  if (busy.value) return;
  emit('close');
}
const onKeydown = event => { if (event.key === 'Escape') close(); };
onMounted(async () => {
  document.body.classList.add('modal-open');
  document.addEventListener('keydown', onKeydown);
  await loadCatalog();
  // The settings appear with the field catalog; the title is the first of them.
  await nextTick();
  titleInput.value?.focus();
});
onBeforeUnmount(() => {
  closed = true;
  clearTimeout(previewTimer);
  previewAbort?.abort();
  document.body.classList.remove('modal-open');
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div
    class="modal modal-blur d-block"
    role="dialog"
    aria-modal="true"
    aria-labelledby="report-generator-title"
    @click.self="close"
  >
    <div class="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable modal-fullscreen-md-down">
      <div class="modal-content">
        <div class="modal-header">
          <h2
            id="report-generator-title"
            class="modal-title"
          >
            {{ $t('reportGenerator.title') }}
          </h2>
          <button
            type="button"
            class="btn-close"
            :aria-label="$t('common.close')"
            :disabled="Boolean(busy)"
            @click="close"
          />
        </div>
        <div class="modal-body">
          <div
            v-if="catalogError"
            class="alert alert-danger d-flex flex-wrap align-items-center gap-2"
            role="alert"
          >
            <span>{{ $t('reportGenerator.fieldsFailed', { reason: catalogError }) }}</span>
            <button
              type="button"
              class="btn btn-sm ms-auto"
              @click="refresh"
            >
              {{ $t('common.retry') }}
            </button>
          </div>
          <div
            v-else-if="!catalog"
            class="d-flex align-items-center gap-2 text-secondary"
            role="status"
          >
            <span
              class="spinner-border spinner-border-sm"
              aria-hidden="true"
            />
            {{ $t('reportGenerator.loadingFields') }}
          </div>

          <div
            v-if="catalog"
            class="row g-4"
          >
            <div class="col-12 col-lg-5">
              <p
                class="meta-text mb-3"
                data-testid="report-source"
              >
                {{ $t(`report.lifecycle.${catalog.lifecycle}`) }} · {{ $t('reportGenerator.source') }}
              </p>
              <div
                v-if="!catalog.total"
                class="alert alert-info"
                role="status"
              >
                {{ $t('reportGenerator.noMatches') }}
              </div>

              <slot
                name="presets"
                :configuration="configuration"
                :apply="applyConfiguration"
              />

              <div class="mb-3">
                <label
                  class="form-label"
                  for="report-title"
                >{{ $t('reportGenerator.reportTitle') }}</label>
                <input
                  id="report-title"
                  ref="titleInput"
                  v-model="config.title"
                  type="text"
                  class="form-control"
                  :maxlength="REPORT_LIMITS.maxTitleLength"
                  :placeholder="$t('report.defaultTitle')"
                >
              </div>

              <fieldset class="mb-3">
                <legend class="form-label">
                  {{ $t('reportGenerator.scope.label') }}
                </legend>
                <label class="form-check">
                  <input
                    v-model="config.scope"
                    class="form-check-input"
                    type="radio"
                    name="report-scope"
                    value="all"
                  >
                  <span class="form-check-label">{{ $t('reportGenerator.scope.all', { n: total }, total) }}</span>
                </label>
                <label
                  v-if="page"
                  class="form-check"
                >
                  <input
                    v-model="config.scope"
                    class="form-check-input"
                    type="radio"
                    name="report-scope"
                    value="page"
                  >
                  <span class="form-check-label">{{ $t('reportGenerator.scope.page', { page: page.page, pages: pageCount, n: pageRecords }, pageRecords) }}</span>
                </label>
              </fieldset>

              <div class="mb-3">
                <div
                  id="report-configuration-label"
                  class="form-label"
                >
                  {{ $t('reportGenerator.configuration.label') }}
                </div>
                <div
                  class="btn-group w-100"
                  role="group"
                  aria-labelledby="report-configuration-label"
                >
                  <template
                    v-for="option in ['quick', 'standard', 'custom']"
                    :key="option"
                  >
                    <input
                      :id="`report-preset-${option}`"
                      v-model="config.preset"
                      type="radio"
                      class="btn-check"
                      name="report-preset"
                      :value="option"
                    >
                    <label
                      class="btn"
                      :for="`report-preset-${option}`"
                    >{{ $t(`reportGenerator.configuration.${option}`) }}</label>
                  </template>
                </div>
              </div>

              <div class="row g-3 mb-3">
                <div class="col-6">
                  <label
                    class="form-label"
                    for="report-format"
                  >{{ $t('reportGenerator.format.label') }}</label>
                  <select
                    id="report-format"
                    v-model="config.format"
                    class="form-select"
                  >
                    <option
                      v-for="format in catalog.formats"
                      :key="format"
                      :value="format"
                    >
                      {{ $t(`reportGenerator.format.${format}`) }}
                    </option>
                  </select>
                </div>
                <div class="col-6">
                  <label
                    class="form-label"
                    for="report-layout"
                  >{{ $t('reportGenerator.layout.label') }}</label>
                  <select
                    id="report-layout"
                    v-model="config.layout"
                    class="form-select"
                  >
                    <option
                      v-for="layout in catalog.layouts"
                      :key="layout"
                      :value="layout"
                    >
                      {{ $t(`reportGenerator.layout.${layout}`) }}
                    </option>
                  </select>
                </div>
                <div
                  v-if="config.format === 'txt'"
                  class="col-12"
                >
                  <label
                    class="form-label"
                    for="report-width"
                  >{{ $t('reportGenerator.width.label') }}</label>
                  <select
                    id="report-width"
                    v-model="config.width"
                    class="form-select"
                    aria-describedby="report-width-hint"
                  >
                    <option
                      v-for="width in catalog.widths"
                      :key="width"
                      :value="width"
                    >
                      {{ $t(`reportGenerator.width.${width === 'auto' ? 'auto' : `w${width}`}`) }}
                    </option>
                  </select>
                  <div
                    id="report-width-hint"
                    class="form-hint"
                  >
                    {{ $t('reportGenerator.width.hint') }}
                  </div>
                </div>
              </div>

              <fieldset class="mb-3">
                <legend class="form-label">
                  {{ $t('reportGenerator.options.label') }}
                </legend>
                <label
                  v-for="option in ['header', 'footer', 'numbering', 'hideEmpty', 'groupByCategory', 'includeFilters']"
                  :key="option"
                  class="form-check"
                >
                  <input
                    v-model="config[option]"
                    class="form-check-input"
                    type="checkbox"
                  >
                  <span class="form-check-label">{{ $t(`reportGenerator.options.${option}`) }}</span>
                </label>
              </fieldset>

              <section aria-labelledby="report-fields-heading">
                <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
                  <h3
                    id="report-fields-heading"
                    class="form-label m-0"
                  >
                    {{ $t('reportGenerator.fields.selected', { n: selectedKeys.length, max: REPORT_LIMITS.maxFields }) }}
                  </h3>
                  <div
                    v-if="custom"
                    class="btn-list ms-auto"
                  >
                    <button
                      type="button"
                      class="btn btn-sm"
                      @click="resetFields"
                    >
                      {{ $t('reportGenerator.fields.reset') }}
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm"
                      @click="nameOnly"
                    >
                      {{ $t('reportGenerator.fields.nameOnly') }}
                    </button>
                  </div>
                  <button
                    v-else
                    type="button"
                    class="btn btn-sm ms-auto"
                    @click="customize"
                  >
                    {{ $t('reportGenerator.fields.customize') }}
                  </button>
                </div>
                <ol class="list-group list-group-numbered mb-3">
                  <li
                    v-for="(field, index) in selectedFields"
                    :key="field.key"
                    class="list-group-item d-flex align-items-center gap-2"
                    :class="{ 'list-group-item-warning': field.unavailable }"
                  >
                    <span class="min-w-0 flex-grow-1">
                      <span class="text-break">{{ field.label }}</span>
                      <small
                        v-if="field.meta"
                        class="d-block text-secondary text-break"
                      >{{ field.meta }}</small>
                      <small
                        v-if="field.unavailable"
                        class="d-block"
                      >{{ $t('reportGenerator.fields.unavailableHelp') }}</small>
                    </span>
                    <span
                      v-if="field.sensitive"
                      class="badge bg-warning-lt"
                    >{{ $t('reportGenerator.fields.sensitive') }}</span>
                    <span
                      v-if="field.unavailable"
                      class="badge bg-warning-lt"
                    >{{ $t('reportGenerator.fields.unavailable') }}</span>
                    <template v-if="custom">
                      <button
                        :id="`report-field-up-${index}`"
                        type="button"
                        class="btn btn-sm btn-icon btn-ghost-secondary"
                        :disabled="index === 0"
                        :aria-label="$t('reportGenerator.fields.moveUp', { name: field.label })"
                        :title="$t('reportGenerator.fields.moveUp', { name: field.label })"
                        @click="moveField(index, -1, 'up')"
                      >
                        <IconArrowUp
                          :size="16"
                          aria-hidden="true"
                        />
                      </button>
                      <button
                        :id="`report-field-down-${index}`"
                        type="button"
                        class="btn btn-sm btn-icon btn-ghost-secondary"
                        :disabled="index === selectedFields.length - 1"
                        :aria-label="$t('reportGenerator.fields.moveDown', { name: field.label })"
                        :title="$t('reportGenerator.fields.moveDown', { name: field.label })"
                        @click="moveField(index, 1, 'down')"
                      >
                        <IconArrowDown
                          :size="16"
                          aria-hidden="true"
                        />
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm btn-icon btn-ghost-secondary"
                        :disabled="field.key === NAME_FIELD"
                        :aria-label="$t('reportGenerator.fields.remove', { name: field.label })"
                        :title="$t('reportGenerator.fields.remove', { name: field.label })"
                        @click="removeField(field.key)"
                      >
                        <IconX
                          :size="16"
                          aria-hidden="true"
                        />
                      </button>
                    </template>
                  </li>
                </ol>

                <template v-if="custom">
                  <fieldset class="mb-3">
                    <legend class="form-label">
                      {{ $t('reportGenerator.fields.core') }}
                    </legend>
                    <div class="row row-cols-1 row-cols-sm-2 g-0">
                      <label
                        v-for="field in coreFields"
                        :key="field.key"
                        class="form-check col"
                      >
                        <input
                          class="form-check-input"
                          type="checkbox"
                          :checked="config.fields.includes(field.key)"
                          :disabled="field.required || (atLimit && !config.fields.includes(field.key))"
                          @change="toggleField(field.key, $event.target.checked)"
                        >
                        <span class="form-check-label">
                          {{ field.label }}
                          <span
                            v-if="field.sensitive"
                            class="badge bg-warning-lt ms-1"
                          >{{ $t('reportGenerator.fields.sensitive') }}</span>
                        </span>
                      </label>
                    </div>
                  </fieldset>
                  <fieldset
                    v-for="group in customGroups"
                    :key="group.id"
                    class="mb-3"
                  >
                    <legend class="form-label text-break">
                      {{ $t('reportGenerator.fields.categoryGroup', { name: group.name, n: group.itemCount }, group.itemCount) }}
                    </legend>
                    <label
                      v-for="field in group.fields"
                      :key="field.key"
                      class="form-check"
                    >
                      <input
                        class="form-check-input"
                        type="checkbox"
                        :checked="config.fields.includes(field.key)"
                        :disabled="atLimit && !config.fields.includes(field.key)"
                        @change="toggleField(field.key, $event.target.checked)"
                      >
                      <span class="form-check-label text-break">{{ field.label }} <small class="text-secondary">· {{ field.meta }}</small></span>
                    </label>
                  </fieldset>
                  <p
                    v-if="!customGroups.length"
                    class="text-secondary"
                  >
                    {{ $t('reportGenerator.fields.noCustom') }}
                  </p>
                  <p
                    v-if="atLimit"
                    class="text-secondary"
                  >
                    {{ $t('reportGenerator.fields.limit', { max: REPORT_LIMITS.maxFields }) }}
                  </p>
                </template>
              </section>
            </div>

            <div class="col-12 col-lg-7 app-report-output">
              <div
                v-if="sensitiveLabels.length"
                class="alert alert-warning"
                role="status"
              >
                {{ $t('reportGenerator.sensitiveWarning', { list: sensitiveLabels.join(', ') }) }}
              </div>
              <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
                <h3
                  id="report-preview-heading"
                  class="form-label m-0"
                >
                  {{ $t('reportGenerator.preview.label') }}
                </h3>
                <span
                  class="meta-text"
                  aria-live="polite"
                >
                  <template v-if="previewLoading">{{ $t('reportGenerator.preview.updating') }}</template>
                  <template v-else-if="preview">{{ $t('reportGenerator.preview.generatedAt', { time: formatDateTime(preview.generatedAt) }) }} · {{ formatFileSize(preview.bytes) }}</template>
                </span>
                <button
                  type="button"
                  class="btn btn-sm ms-auto"
                  :disabled="previewLoading"
                  @click="refresh"
                >
                  <IconRefresh
                    :size="16"
                    class="me-1"
                    aria-hidden="true"
                  />
                  {{ $t('reportGenerator.preview.refresh') }}
                </button>
              </div>
              <div
                v-if="previewError"
                class="alert alert-danger"
                role="alert"
              >
                <p class="mb-0">
                  {{ $t('reportGenerator.preview.failed', { reason: previewError.message }) }}
                </p>
                <div
                  v-if="tooWide"
                  class="btn-list mt-2"
                >
                  <button
                    v-if="config.width === 80"
                    type="button"
                    class="btn btn-sm"
                    @click="config.width = 132"
                  >
                    {{ $t('reportGenerator.wide.useWidth', { width: 132 }) }}
                  </button>
                  <button
                    v-if="config.width !== 'auto'"
                    type="button"
                    class="btn btn-sm"
                    @click="config.width = 'auto'"
                  >
                    {{ $t('reportGenerator.wide.useAuto') }}
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    @click="config.layout = 'records'"
                  >
                    {{ $t('reportGenerator.wide.useRecords') }}
                  </button>
                </div>
              </div>
              <template v-else-if="preview">
                <p
                  class="small mb-2"
                  data-testid="report-preview-status"
                >
                  {{ preview.preview?.truncated
                    ? $t('reportGenerator.preview.partial', { shown: preview.preview.shown, n: preview.count }, preview.count)
                    : $t('reportGenerator.preview.complete', { n: preview.count }, preview.count) }}
                </p>
                <div
                  v-if="preview.preview?.exportable === false"
                  class="alert alert-warning"
                  role="status"
                >
                  {{ $t('reportGenerator.preview.overLimit', { n: preview.count, max: REPORT_LIMITS.maxRecords }) }}
                </div>
                <pre
                  class="app-report-preview"
                  :class="{ 'opacity-50': previewLoading }"
                  tabindex="0"
                  role="region"
                  aria-labelledby="report-preview-heading"
                  data-testid="report-preview"
                >{{ preview.content }}</pre>
              </template>
              <div
                v-else-if="unavailable"
                class="text-secondary"
              >
                {{ $t('reportGenerator.fields.unavailableHelp') }}
              </div>

              <div
                v-if="exportError"
                class="alert alert-danger mt-3 mb-0"
                role="alert"
              >
                {{ exportError }}
              </div>
              <div
                v-else-if="notice"
                class="alert alert-success mt-3 mb-0 d-flex flex-wrap align-items-center gap-2"
                role="status"
              >
                <span>{{ notice }}</span>
                <button
                  v-if="noticeKind === 'download' && !manual"
                  type="button"
                  class="btn btn-sm btn-link p-0 ms-auto"
                  @click="showDownloadedText"
                >
                  {{ $t('reportGenerator.showText') }}
                </button>
              </div>
              <div
                v-if="manual"
                class="mt-3"
              >
                <label
                  class="form-label"
                  for="report-manual"
                >{{ $t('reportGenerator.manualLabel') }}</label>
                <textarea
                  id="report-manual"
                  ref="manualField"
                  class="form-control font-monospace app-report-manual"
                  rows="10"
                  readonly
                  spellcheck="false"
                  wrap="off"
                  :value="manual"
                />
              </div>
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <button
            type="button"
            class="btn me-auto"
            :disabled="Boolean(busy)"
            @click="close"
          >
            {{ $t('common.close') }}
          </button>
          <button
            type="button"
            class="btn"
            :disabled="!exportable || Boolean(busy)"
            @click="copyReport"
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
            {{ busy === 'copy' ? $t('reportGenerator.generating') : $t('reportGenerator.copy') }}
          </button>
          <button
            type="button"
            class="btn btn-primary"
            :disabled="!exportable || Boolean(busy)"
            @click="downloadReport"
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
            {{ busy === 'download' ? $t('reportGenerator.generating') : $t('reportGenerator.download', { extension }) }}
          </button>
        </div>
      </div>
    </div>
  </div>
  <div class="modal-backdrop show" />
</template>
