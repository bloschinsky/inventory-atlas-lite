<script>
import { ref } from 'vue';

// While the dialog is open the shell makes the page underneath inert and hidden from assistive technology.
export const reportGeneratorOpen = ref(false);
</script>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { IconArrowDown, IconArrowUp, IconCopy, IconDownload, IconRefresh, IconX } from '@tabler/icons-vue';
import { aboutOpen, versionHistoryOpen } from '../about.js';
import { api, onDataChanged, readOnlyPost } from '../api.js';
import { reauthPending } from '../auth.js';
import { formatDateTime, formatFileSize } from '../i18n/index.js';
import { wrapFocus } from '../modalFocus.js';
import { isSettingsRoute } from '../settingsOverlay.js';
import { downloadText, writeClipboard } from '../textExport.js';
import { whatsNewReleases } from '../whatsNew.js';
import { NAME_FIELD, REPORT_CORE_FIELDS, REPORT_LIMITS, coreFieldLabelKey, reportQueryOf } from '../../../shared/reportOptions.js';

/*
  The Report Generator: a text or Markdown report of every record an inventory query matches, made
  by the server's report engine (docs/features/item-reports.md). The dialog is given the query
  context of the screen that opened it — search, filters, lifecycle view, and sort, never rows or
  visible columns — and, optionally, the page that screen shows, for the Current page scope.

  Everything the dialog shows belongs to one settings key (the exact request): the preview, its
  error, and the result of an export are kept with the key they were made for and shown only while
  it is current, so an answer to older settings is never presented as the current report. Copy and
  Download ask the server for the complete report and use exactly its text; the settings are locked
  while one runs, and closing the dialog, the end of the session, or a data reset cancels it before
  any of its text reaches the clipboard or a file. Nothing is stored: Phase 03 presets join through
  the `presets` slot, which receives the current configuration and a function that applies one.
*/
const props = defineProps({
  context: { type: Object, required: true },
  // { page, pageSize } of the list behind the dialog, or null when it has no pages.
  page: { type: Object, default: null }
});
const emit = defineEmits(['close']);
const { t, te, locale } = useI18n();
const router = useRouter();

const PREVIEW_LIMIT = REPORT_LIMITS.defaultPreviewRecords;
const query = reportQueryOf(props.context);
const timeZone = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
})();

const panel = ref(null);
const closeButton = ref(null);
const titleInput = ref(null);
const manualField = ref(null);

const catalog = ref(null);
const catalogError = ref('');
const catalogLoading = ref(false);
const config = reactive({
  title: '', preset: 'standard', fields: [], format: 'txt', layout: 'table', width: 80, scope: 'all',
  header: true, footer: true, includeFilters: false, numbering: false, hideEmpty: false, groupByCategory: false
});
// The newest preview answer, success or failure, with the settings key it was made for.
const previewResult = ref(null);
const busy = ref('');
// The message, manual-copy text, and downloaded text of the last export, with its settings key.
const exported = ref(null);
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
// Settings can be sent once the field catalog is read and current and every chosen field exists.
const ready = computed(() => Boolean(catalog.value) && !catalogLoading.value && !catalogError.value && !unavailable.value);
// The exact current request: what a preview or an export is made for. Empty while nothing can be sent.
const settingsKey = computed(() => (ready.value ? JSON.stringify(requestBody(0)) : ''));

/*
  The field catalog. Each read is numbered and only the newest is applied. A failed read keeps the
  fields on screen for reference but stops the preview and export until a read succeeds, since the
  fields may no longer be those of the matching items.
*/
let catalogRequest = 0;
async function loadCatalog() {
  const current = ++catalogRequest;
  catalogLoading.value = true;
  catalogError.value = '';
  try {
    const result = await api('/api/items/report/fields', readOnlyPost({ query }));
    if (closed || current !== catalogRequest) return;
    catalog.value = result;
  } catch (error) {
    if (!closed && current === catalogRequest) catalogError.value = t('reportGenerator.fieldsFailed', { reason: error.message });
  } finally {
    if (!closed && current === catalogRequest) catalogLoading.value = false;
  }
}

/*
  The preview. A change of the settings key aborts the request in flight at once and hides its
  answer, so nothing made for older settings — a field just removed, among them — is shown as
  current; the next request starts 300 ms after the last change.
*/
let previewAbort = null;
let previewTimer;
const previewLoading = computed(() => Boolean(settingsKey.value) && previewResult.value?.key !== settingsKey.value);
const preview = computed(() => (previewResult.value?.key === settingsKey.value ? previewResult.value.report : null));
const previewError = computed(() => (previewResult.value?.key === settingsKey.value ? previewResult.value.error : null));

function cancelPreview() {
  clearTimeout(previewTimer);
  previewAbort?.abort();
  previewAbort = null;
}
async function loadPreview() {
  cancelPreview();
  const key = settingsKey.value;
  if (!key) return;
  const controller = new AbortController();
  previewAbort = controller;
  try {
    const report = await api('/api/items/report', { ...readOnlyPost(requestBody(PREVIEW_LIMIT)), signal: controller.signal });
    if (!closed && previewAbort === controller) previewResult.value = { key, report };
  } catch (error) {
    if (!closed && previewAbort === controller) previewResult.value = { key, error };
  }
}
watch(settingsKey, key => {
  cancelPreview();
  // A new key makes the previous export's message and texts belong to other settings.
  exported.value = null;
  if (key) previewTimer = setTimeout(loadPreview, 300);
});

// Refresh reads the catalog and the preview again: the settings key is empty while the catalog loads.
function refresh() {
  previewResult.value = null;
  loadCatalog();
}

const tooWide = computed(() => previewError.value?.code === 'REPORT_LAYOUT_TOO_WIDE');
// An export needs the current preview: it shows what the export will contain and that it can be made.
const exportable = computed(() => Boolean(preview.value) && preview.value.preview?.exportable !== false);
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
  if (busy.value) return;
  for (const key of PRESET_SETTINGS) if (settings[key] !== undefined) config[key] = key === 'fields' ? [...settings[key]] : settings[key];
}

/*
  One export at a time. It owns an abort controller and stays live only while it is the dialog's
  current export: closing the dialog, a data change or lapsed session (onDataChanged), or a newer
  export ends it, and an ended export neither hands its text to the clipboard nor saves a file nor
  shows anything. The settings are locked while it runs, so its result always matches them.
*/
let exportRun = null;
const isLive = run => !closed && exportRun === run;
function beginExport(action) {
  exportRun?.controller.abort();
  const run = { controller: new AbortController(), key: settingsKey.value };
  exportRun = run;
  busy.value = action;
  exported.value = null;
  return run;
}
function endExport(run) {
  if (exportRun !== run) return;
  exportRun = null;
  busy.value = '';
}
function cancelExport() {
  exportRun?.controller.abort();
  exportRun = null;
  if (!closed) busy.value = '';
}
const generateFull = run => api('/api/items/report', { ...readOnlyPost(requestBody(0)), signal: run.controller.signal });
function show(run, values) {
  exported.value = { key: run.key, ...values };
}
// The message of a finished export; a record count other than the preview's means the inventory changed.
function finish(run, result, message, kind) {
  const changed = Boolean(preview.value) && preview.value.count !== result.count;
  show(run, { notice: changed ? `${message} ${t('reportGenerator.changed')}` : message, kind, text: result.content });
  if (changed) loadPreview();
}
async function showManual(run, values) {
  show(run, { ...values, manual: true });
  await nextTick();
  manualField.value?.focus();
  manualField.value?.select();
}
const current = computed(() => (exported.value?.key === settingsKey.value ? exported.value : null));

async function copyReport() {
  const run = beginExport('copy');
  const generating = generateFull(run);
  // The text the clipboard waits for; an export that ended meanwhile refuses it instead of supplying it.
  const text = generating.then(result => {
    if (!isLive(run)) throw new Error('The report export was cancelled.');
    return result.content;
  });
  // The clipboard write starts inside the click, before the report is generated (see writeClipboard()).
  const writing = writeClipboard(text);
  writing.catch(() => {});
  try {
    let result;
    try {
      result = await generating;
    } catch (error) {
      if (isLive(run)) show(run, { error: t('reportGenerator.exportFailed', { reason: error.message }) });
      return;
    }
    try {
      await writing;
      if (isLive(run)) finish(run, result, t('reportGenerator.copied', { n: result.count }, result.count), 'copy');
    } catch {
      if (isLive(run)) await showManual(run, { error: t('reportGenerator.copyFailed'), text: result.content });
    }
  } finally {
    endExport(run);
  }
}

async function downloadReport() {
  const run = beginExport('download');
  try {
    const result = await generateFull(run);
    if (!isLive(run)) return;
    try {
      downloadText(result.content, result.fileName, result.mimeType);
    } catch {
      await showManual(run, { error: t('reportGenerator.downloadFailed'), text: result.content });
      return;
    }
    finish(run, result, t('reportGenerator.downloaded', { file: result.fileName, n: result.count }, result.count), 'download');
  } catch (error) {
    if (isLive(run)) show(run, { error: t('reportGenerator.exportFailed', { reason: error.message }) });
  } finally {
    endExport(run);
  }
}
// After a download, the same text can be opened for copying by hand where a browser saves nothing.
const showDownloadedText = () => showManual({ key: exported.value.key }, { ...exported.value });

// Closing ends a running export, whose text then goes nowhere.
function close() {
  cancelExport();
  emit('close');
}

/*
  Modality, as in the Item History dialog: the shell makes the page inert, Tab wraps inside the
  dialog, and focus that lands outside it comes back. Dialogs of the shell that open above it (About,
  What's New, the password confirmation, Settings by its address or by Back and Forward) own the
  keyboard meanwhile. The dialog lives inside the page, whose useRoute() is the page route kept under
  Settings, so whether Settings is open is read from the router's actual current route.
*/
const coveredBySettings = computed(() => isSettingsRoute(router.currentRoute.value));
const covered = computed(() => coveredBySettings.value || aboutOpen.value || versionHistoryOpen.value || whatsNewReleases.value.length > 0 || Boolean(reauthPending.value));
function onKeydown(event) {
  if (covered.value || !panel.value) return;
  if (event.key === 'Tab') wrapFocus(panel.value, event);
  else if (event.key === 'Escape' && (event.target === document.body || panel.value.contains(event.target))) close();
}
function onFocusIn(event) {
  if (!covered.value && panel.value && !panel.value.contains(event.target)) closeButton.value?.focus();
}
watch(covered, value => {
  if (value) return;
  document.body.classList.add('modal-open');
  if (!panel.value?.contains(document.activeElement)) closeButton.value?.focus();
}, { flush: 'post' });

/*
  Data that changed elsewhere, a demo reset, or a lapsed session: what the dialog read may be stale.
  The export ends, the preview and the catalog are set aside, and the dialog asks to read them again
  instead of doing it by itself, which a lapsed session would only refuse again.
*/
const stopListening = onDataChanged(() => {
  cancelExport();
  cancelPreview();
  catalogRequest++;
  catalogLoading.value = false;
  exported.value = null;
  previewResult.value = null;
  catalogError.value = t('reportGenerator.stale');
});

onMounted(async () => {
  reportGeneratorOpen.value = true;
  document.body.classList.add('modal-open');
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('focusin', onFocusIn);
  // Focus is inside the dialog at once, while the fields load; the title takes it once it appears.
  await nextTick();
  if (!covered.value) closeButton.value?.focus();
  await loadCatalog();
  await nextTick();
  // A dialog opened above meanwhile keeps the focus; this one takes it back when that dialog closes.
  if (!closed && !covered.value && (document.activeElement === closeButton.value || !panel.value?.contains(document.activeElement))) titleInput.value?.focus();
});
onBeforeUnmount(() => {
  closed = true;
  reportGeneratorOpen.value = false;
  stopListening();
  cancelPreview();
  cancelExport();
  if (!coveredBySettings.value) document.body.classList.remove('modal-open');
  document.removeEventListener('keydown', onKeydown);
  document.removeEventListener('focusin', onFocusIn);
});
</script>

<template>
  <!-- Outside the page, which the shell makes inert while the dialog is open. -->
  <Teleport to="body">
    <div
      ref="panel"
      class="modal modal-blur d-block"
      :class="{ 'd-none': coveredBySettings }"
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-generator-title"
      :inert="covered"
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
              ref="closeButton"
              type="button"
              class="btn-close"
              :aria-label="$t('common.close')"
              @click="close"
            />
          </div>
          <div class="modal-body">
            <div
              v-if="catalogError"
              class="alert alert-danger d-flex flex-wrap align-items-center gap-2"
              role="alert"
            >
              <span>{{ catalogError }}</span>
              <button
                type="button"
                class="btn btn-sm ms-auto"
                :disabled="catalogLoading"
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
              <!-- The settings are locked while an export runs, so its result always matches them. -->
              <fieldset
                class="col-12 col-lg-5"
                :disabled="Boolean(busy)"
              >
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
              </fieldset>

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
                    :disabled="catalogLoading || Boolean(busy)"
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
                    tabindex="0"
                    role="region"
                    aria-labelledby="report-preview-heading"
                    data-testid="report-preview"
                  >{{ preview.content }}</pre>
                </template>
                <div
                  v-else-if="previewLoading"
                  class="app-report-preview d-flex align-items-center gap-2 text-secondary"
                  aria-hidden="true"
                >
                  <span class="spinner-border spinner-border-sm" />
                </div>
                <div
                  v-else-if="unavailable"
                  class="text-secondary"
                >
                  {{ $t('reportGenerator.fields.unavailableHelp') }}
                </div>

                <div
                  v-if="current?.error"
                  class="alert alert-danger mt-3 mb-0"
                  role="alert"
                >
                  {{ current.error }}
                </div>
                <div
                  v-else-if="current?.notice"
                  class="alert alert-success mt-3 mb-0 d-flex flex-wrap align-items-center gap-2"
                  role="status"
                >
                  <span>{{ current.notice }}</span>
                  <button
                    v-if="current.kind === 'download' && !current.manual"
                    type="button"
                    class="btn btn-sm btn-link p-0 ms-auto"
                    @click="showDownloadedText"
                  >
                    {{ $t('reportGenerator.showText') }}
                  </button>
                </div>
                <div
                  v-if="current?.manual"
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
                    :value="current.text"
                  />
                </div>
              </div>
            </div>
          </div>
          <div class="modal-footer">
            <button
              type="button"
              class="btn me-auto"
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
    <div
      class="modal-backdrop show"
      :class="{ 'd-none': coveredBySettings }"
    />
  </Teleport>
</template>
