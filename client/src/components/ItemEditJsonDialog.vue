<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { IconCopy, IconDownload, IconFileUpload, IconRefresh, IconRobot, IconWand } from '@tabler/icons-vue';
import { api, jsonOptions } from '../api.js';
import { formatMoney, translateError } from '../i18n/index.js';
import { downloadJson } from '../inventorySchema.js';
import ColorValue from './ColorValue.vue';
import ItemEditValueInput from './ItemEditValueInput.vue';
import ItemLifecycleBadge from './ItemLifecycleBadge.vue';
import { placementText } from '../itemColumns.js';
import { AppError, errorBody } from '../../../shared/appError.js';
import { isConditionGrade } from '../../../shared/conditionGrades.js';
import {
  MAX_ITEM_EDIT_JSON_LENGTH, itemEditAiPrompt, itemEditChange, itemEditDocument, itemEditFileName, itemEditRelationDiff, itemEditRelationRows,
  itemEditRowError, itemEditRows, itemEditValues, parseItemEditDocument, readItemEditJson, serializeItemEdit
} from '../../../shared/itemEdit.js';

/*
  Edit as JSON over the item form, in two steps. JSON: the form's current values as a versioned
  document to copy, download, revise, paste, or load. Preview changes reads it against the item as
  the server holds it now; Review: the normalized changes grouped as added, modified, and cleared,
  each with its current value, an editable proposal, and a checkbox. Apply emits only the chosen
  valid changes; the form owns the draft, and Save item stays the only write. `identity` is the
  persisted item the form was opened from ({ id, uuid, revision, schema, categoryId, categoryName })
  and `baseline` the form values it was opened with, as JSON text. `relations` are the summaries of
  the item's Related Items as the form will save them, or null when the form does not hold the
  complete set (`relationSet` then says why); relation changes are reviewed one row each.
*/
const props = defineProps({
  form: { type: Object, required: true },
  fields: { type: Array, required: true },
  identity: { type: Object, required: true },
  baseline: { type: String, required: true },
  relations: { type: Array, default: null },
  relationSet: { type: Object, default: null }
});
const emit = defineEmits(['apply', 'close']);
const { t } = useI18n();

const formValues = () => itemEditValues(props.form, props.fields, props.relations?.map(item => item.uuid) ?? null);
// An item with more related items than a document carries is exported without them.
const relationsLeftOut = Boolean(props.relationSet && !props.relationSet.complete);
const generate = () => serializeItemEdit(itemEditDocument(props.identity, formValues(), props.fields));
const categoryChanged = String(props.form.category_id) !== String(props.identity.categoryId);
const unsavedForm = !categoryChanged && JSON.stringify(formValues()) !== props.baseline;

const step = ref('json');
const exported = ref(categoryChanged ? '' : generate());
const text = ref(exported.value);
const dirty = computed(() => text.value !== exported.value);
const error = ref('');
const notice = ref('');
const manual = ref('');
const manualField = ref(null);
const fileInput = ref(null);
const checking = ref(false);
const say = (message = '', failure = '') => { notice.value = message; error.value = failure; manual.value = ''; };
const problem = caught => (caught?.code ? translateError(errorBody(caught)) : caught?.message || String(caught));

// Plain HTTP has no clipboard API, so the text is then offered selected for copying by hand.
async function copyText(value, done) {
  say();
  try {
    if (typeof navigator.clipboard?.writeText !== 'function') throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(value);
    notice.value = done;
  } catch {
    error.value = t('editJson.copyFailed');
    manual.value = value;
    await nextTick();
    manualField.value?.focus();
    manualField.value?.select();
  }
}
const copyJson = () => copyText(text.value, t('editJson.copied'));
const copyForAi = () => copyText(itemEditAiPrompt(text.value, props.fields), t('editJson.copiedForAi'));
function download() {
  const file = itemEditFileName(props.identity.uuid);
  downloadJson(text.value, file);
  say(t('editJson.downloaded', { file }));
}

const confirmReplace = () => !dirty.value || confirm(t('editJson.confirmReplace'));
function replaceText(value) {
  text.value = value;
  exported.value = value;
}
function reset() {
  if (!confirmReplace()) return;
  replaceText(generate());
  say();
}
function formatJson() {
  say();
  // Read as strictly as Preview reads it, so formatting never drops a repeated member silently.
  try {
    text.value = serializeItemEdit(readItemEditJson(text.value));
  } catch (caught) {
    error.value = problem(caught);
  }
}
async function loadFile(event) {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  say();
  // Measured before reading, so an oversized file is never read into the page.
  if (file.size > MAX_ITEM_EDIT_JSON_LENGTH * 4) {
    error.value = translateError({ code: 'ITEM_EDIT_TOO_LARGE', params: { max: MAX_ITEM_EDIT_JSON_LENGTH } });
    return;
  }
  try {
    const content = await file.text();
    if (!confirmReplace()) return;
    text.value = content;
  } catch (caught) {
    error.value = t('editJson.loadFailed', { reason: caught.message });
  }
}

/*
  The review rows. `change` and `error` follow every edit of a proposal; the group stays the one the
  row was previewed in, so a row never jumps away while it is being edited. `snapshot` is the form at
  the preview: if the form differs at Apply, the review is refused instead of overwriting it.
*/
const rows = ref([]);
const relationRows = ref([]);
const snapshot = ref('');
const originals = ref('');
const showUnchanged = ref(false);
const reviewHeading = ref(null);
const liveChange = row => itemEditChange(row, row.proposed);
const liveError = row => itemEditRowError(row, row.proposed);
const applicable = row => liveChange(row) !== 'unchanged' && !liveError(row);
const groups = computed(() => ['added', 'modified', 'cleared']
  .map(kind => ({ kind, rows: rows.value.filter(row => row.group === kind) }))
  .filter(group => group.rows.length));
const unchanged = computed(() => rows.value.filter(row => row.group === 'unchanged'));
// Relation changes count as added and cleared values.
const counts = computed(() => Object.fromEntries(['added', 'modified', 'cleared']
  .map(kind => [kind, rows.value.filter(row => liveChange(row) === kind).length + relationRows.value.filter(row => row.change === kind).length])));
const chosen = computed(() => [...rows.value.filter(row => row.selected && applicable(row)), ...relationRows.value.filter(row => row.selected)]);
const hasChanges = computed(() => groups.value.length > 0 || relationRows.value.length > 0);
const reviewEdited = () => JSON.stringify(rows.value.map(row => row.proposed)) !== originals.value;
const selectAll = value => {
  for (const row of rows.value) if (row.group !== 'unchanged') row.selected = value && applicable(row);
  for (const row of relationRows.value) row.selected = value;
};

/*
  The items the relation changes name, read from the server: an added UUID that names no item refuses
  the document, so a relation is never made to an item that does not exist. A removed relation is
  shown with the summary the form holds.
*/
async function relationReview(proposals, current) {
  const diff = itemEditRelationDiff(proposals, current);
  if (!diff.add.length && !diff.remove.length) return [];
  const summaries = new Map((props.relations ?? []).map(item => [item.uuid, item]));
  if (diff.add.length) {
    const found = await api(`/api/items/${props.identity.id}/relation-set/lookup`, jsonOptions('POST', { uuids: diff.add }));
    if (found.missing.length) throw new AppError('ITEM_EDIT_RELATED_ITEM_NOT_FOUND', { uuid: found.missing[0] }, 400);
    for (const item of found.items) summaries.set(item.uuid, item);
  }
  return itemEditRelationRows(diff, summaries);
}

async function preview() {
  say();
  checking.value = true;
  try {
    // The item as the server holds it now: a form opened before a newer write must be reloaded first.
    const fresh = await api(`/api/items/${props.identity.id}`);
    if (fresh.uuid !== props.identity.uuid || fresh.edit_revision !== props.identity.revision || fresh.edit_schema !== props.identity.schema) {
      error.value = translateError({ code: 'ITEM_EDIT_FORM_STALE', params: {} });
      return;
    }
    const current = formValues();
    const proposals = parseItemEditDocument(text.value, { expected: props.identity, current, fields: props.fields });
    const relationChanges = await relationReview(proposals, current);
    rows.value = itemEditRows(proposals, current, props.fields).map(row => ({ ...row, group: itemEditChange(row, row.proposed) }));
    relationRows.value = relationChanges;
    snapshot.value = JSON.stringify(current);
    originals.value = JSON.stringify(rows.value.map(row => row.proposed));
    showUnchanged.value = false;
    step.value = 'review';
    await nextTick();
    reviewHeading.value?.focus();
  } catch (caught) {
    error.value = problem(caught);
  } finally {
    checking.value = false;
  }
}

function back() {
  if (reviewEdited() && !confirm(t('editJson.confirmBack'))) return;
  say();
  rows.value = [];
  relationRows.value = [];
  step.value = 'json';
}

function apply() {
  if (!chosen.value.length) return;
  if (JSON.stringify(formValues()) !== snapshot.value) {
    error.value = t('editJson.formChanged');
    return;
  }
  emit('apply', chosen.value.map(row => (row.key.startsWith('relation:')
    ? { key: row.key, change: row.change, item: row.item }
    : { key: row.key, value: row.proposed })));
}

// The revised text is the user's work until it is applied: neither closing nor leaving the form's page
// (which asks the form, and the form this dialog) drops it silently.
const hasUnsavedWork = () => dirty.value || (step.value === 'review' && reviewEdited());
defineExpose({ hasUnsavedWork });
function close() {
  if (hasUnsavedWork() && !confirm(t('editJson.confirmDiscard'))) return;
  emit('close');
}

const rowLabel = row => (row.field ? row.field.name : t(row.label));
const relationMeta = item => [item.category_name, placementText(item.effective_location, item.effective_location_detail),
  t('relations.picker.uuid', { value: item.uuid.slice(0, 8) })].filter(Boolean).join(' · ');
const rowId = row => `item-edit-${row.key.replace(':', '-')}`;
// The read-only face of a value; a color is shown by ColorValue instead.
function display(row, value) {
  const kind = row.kind;
  if (kind === 'boolean') return value ? t('common.yes') : t('common.no');
  if (kind === 'grade') return !value ? t('condition.notSet') : isConditionGrade(value) ? t(`condition.grades.${value}`) : value;
  if (kind === 'price') return String(value.amount ?? '').trim() ? attemptMoney(value) : t('editJson.empty');
  if (kind === 'custom:boolean') return { 1: t('common.yes'), 0: t('common.no') }[value] ?? (value || t('editJson.empty'));
  return String(value ?? '').trim() ? String(value) : t('editJson.empty');
}
function attemptMoney({ amount, currency }) {
  try {
    return formatMoney(amount, currency);
  } catch {
    return `${amount} ${currency}`;
  }
}

const onKeydown = event => { if (event.key === 'Escape' && !event.defaultPrevented) close(); };
onMounted(() => {
  document.body.classList.add('modal-open');
  document.addEventListener('keydown', onKeydown);
  nextTick(() => document.getElementById('item-edit-json-title')?.focus());
});
onBeforeUnmount(() => {
  document.body.classList.remove('modal-open');
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div
    class="modal modal-blur d-block"
    role="dialog"
    aria-modal="true"
    aria-labelledby="item-edit-json-title"
    @click.self="close"
  >
    <div class="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable modal-fullscreen-md-down">
      <form
        class="modal-content"
        novalidate
        @submit.prevent="step === 'json' ? preview() : apply()"
      >
        <div class="modal-header">
          <h2
            id="item-edit-json-title"
            class="modal-title"
            tabindex="-1"
          >
            {{ $t('editJson.title') }}
          </h2>
          <button
            type="button"
            class="btn-close"
            :aria-label="$t('common.close')"
            @click="close"
          />
        </div>
        <div class="modal-body">
          <div
            v-if="categoryChanged"
            class="alert alert-warning"
            role="alert"
          >
            {{ $t('editJson.categoryChanged') }}
          </div>
          <template v-else-if="step === 'json'">
            <p class="text-secondary">
              {{ $t('editJson.editorHelp') }}
            </p>
            <div
              v-if="unsavedForm"
              class="alert alert-info"
              role="status"
            >
              {{ $t('editJson.unsavedForm') }}
            </div>
            <div
              v-if="relationsLeftOut"
              class="alert alert-info"
              role="status"
            >
              {{ $t('editJson.relations.leftOut', { max: relationSet.max, total: relationSet.total }) }}
            </div>
            <div class="btn-list mb-2">
              <button
                type="button"
                class="btn app-touch-target"
                @click="copyJson"
              >
                <IconCopy
                  :size="16"
                  class="me-2"
                  aria-hidden="true"
                />{{ $t('editJson.copy') }}
              </button>
              <button
                type="button"
                class="btn app-touch-target"
                @click="copyForAi"
              >
                <IconRobot
                  :size="16"
                  class="me-2"
                  aria-hidden="true"
                />{{ $t('editJson.copyForAi') }}
              </button>
              <button
                type="button"
                class="btn app-touch-target"
                @click="download"
              >
                <IconDownload
                  :size="16"
                  class="me-2"
                  aria-hidden="true"
                />{{ $t('editJson.download') }}
              </button>
              <button
                type="button"
                class="btn app-touch-target"
                @click="fileInput.click()"
              >
                <IconFileUpload
                  :size="16"
                  class="me-2"
                  aria-hidden="true"
                />{{ $t('editJson.load') }}
              </button>
              <button
                type="button"
                class="btn app-touch-target"
                @click="formatJson"
              >
                <IconWand
                  :size="16"
                  class="me-2"
                  aria-hidden="true"
                />{{ $t('editJson.format') }}
              </button>
              <button
                type="button"
                class="btn app-touch-target"
                @click="reset"
              >
                <IconRefresh
                  :size="16"
                  class="me-2"
                  aria-hidden="true"
                />{{ $t('editJson.reset') }}
              </button>
            </div>
            <input
              ref="fileInput"
              class="d-none"
              type="file"
              accept=".json,application/json"
              tabindex="-1"
              aria-hidden="true"
              @change="loadFile"
            >
            <label
              class="form-label"
              for="item-edit-json-text"
            >{{ $t('editJson.jsonLabel') }}</label>
            <textarea
              id="item-edit-json-text"
              v-model="text"
              class="form-control font-monospace"
              rows="16"
              spellcheck="false"
              autocomplete="off"
              autocapitalize="off"
            />
            <div
              v-if="manual"
              class="mt-3"
            >
              <label
                class="form-label"
                for="item-edit-json-manual"
              >{{ $t('editJson.manualLabel') }}</label>
              <textarea
                id="item-edit-json-manual"
                ref="manualField"
                class="form-control font-monospace"
                rows="6"
                readonly
                spellcheck="false"
                :value="manual"
              />
            </div>
          </template>
          <template v-else>
            <h3
              ref="reviewHeading"
              class="mb-1"
              tabindex="-1"
            >
              {{ $t('editJson.reviewHeading') }}
            </h3>
            <p class="text-secondary mb-2">
              {{ $t('editJson.reviewHelp') }}
            </p>
            <p
              v-if="!hasChanges"
              class="alert alert-info"
              role="status"
            >
              {{ $t('editJson.noChanges') }}
            </p>
            <div
              v-else
              class="d-flex flex-wrap align-items-center gap-2 mb-3"
            >
              <span
                class="fw-medium"
                aria-live="polite"
              >{{ $t('editJson.summary', counts) }}</span>
              <div class="ms-auto d-flex gap-2">
                <button
                  type="button"
                  class="btn btn-sm"
                  @click="selectAll(true)"
                >
                  {{ $t('editJson.selectAll') }}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  @click="selectAll(false)"
                >
                  {{ $t('editJson.selectNone') }}
                </button>
              </div>
            </div>
            <section
              v-for="group in groups"
              :key="group.kind"
              class="mb-3"
              :aria-labelledby="`item-edit-group-${group.kind}`"
            >
              <h4
                :id="`item-edit-group-${group.kind}`"
                class="subheader mb-2"
              >
                {{ $t(`editJson.groups.${group.kind}`) }} ({{ group.rows.length }})
              </h4>
              <div
                v-for="row in group.rows"
                :key="row.key"
                class="border rounded p-3 mb-2"
                :class="{ 'border-danger': liveError(row) }"
              >
                <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
                  <label class="form-check mb-0 me-auto">
                    <input
                      v-model="row.selected"
                      class="form-check-input"
                      type="checkbox"
                      :disabled="!applicable(row)"
                    >
                    <span class="form-check-label fw-medium text-break">{{ $t('editJson.applyRow', { field: rowLabel(row) }) }}</span>
                  </label>
                  <span
                    v-if="liveChange(row) !== group.kind"
                    class="badge bg-secondary-lt"
                  >{{ liveChange(row) === 'unchanged' ? $t('editJson.unchangedGroup') : $t(`editJson.groups.${liveChange(row)}`) }}</span>
                </div>
                <div class="row g-2">
                  <div class="col-md-6 min-w-0">
                    <div class="form-label small text-secondary mb-1">
                      {{ $t('editJson.current') }}
                    </div>
                    <div class="form-control-plaintext text-break app-translate-preview py-0">
                      <ColorValue
                        v-if="row.kind === 'custom:color'"
                        :value="row.current"
                        :empty="$t('editJson.empty')"
                        show-hex
                      />
                      <template v-else>
                        {{ display(row, row.current) }}
                      </template>
                    </div>
                  </div>
                  <div class="col-md-6 min-w-0">
                    <label
                      :id="`${rowId(row)}-label`"
                      class="form-label small text-secondary mb-1"
                      :for="rowId(row)"
                    >{{ $t('editJson.proposed', { field: rowLabel(row) }) }}</label>
                    <ItemEditValueInput
                      v-model="row.proposed"
                      :row="row"
                      :input-id="rowId(row)"
                      :invalid="Boolean(liveError(row))"
                      @update:model-value="row.selected = true"
                    />
                  </div>
                </div>
                <ul
                  v-if="liveError(row) || row.sensitive || liveChange(row) === 'cleared'"
                  class="list-unstyled small mb-0 mt-2"
                >
                  <li
                    v-if="liveError(row)"
                    class="text-danger"
                  >
                    {{ translateError(liveError(row)) }}
                  </li>
                  <li v-if="liveChange(row) === 'cleared'">
                    {{ $t('editJson.clearing') }}
                  </li>
                  <li
                    v-if="row.sensitive"
                    class="text-secondary"
                  >
                    {{ $t('editJson.sensitive') }}
                  </li>
                </ul>
              </div>
            </section>
            <section
              v-if="relationRows.length"
              class="mb-3"
              aria-labelledby="item-edit-group-relations"
            >
              <h4
                id="item-edit-group-relations"
                class="subheader mb-2"
              >
                {{ $t('editJson.relations.group') }} ({{ relationRows.length }})
              </h4>
              <div
                v-for="row in relationRows"
                :key="row.key"
                class="border rounded p-3 mb-2"
              >
                <label class="form-check mb-1">
                  <input
                    v-model="row.selected"
                    class="form-check-input"
                    type="checkbox"
                  >
                  <span class="form-check-label fw-medium text-break">{{ $t(row.change === 'added' ? 'editJson.relations.add' : 'editJson.relations.remove', { name: row.item.name }) }}</span>
                  <ItemLifecycleBadge
                    class="ms-1"
                    :status="row.item.lifecycle_status"
                  />
                </label>
                <div class="small text-secondary text-break">
                  {{ relationMeta(row.item) }}
                </div>
                <div class="small mt-1">
                  {{ $t(row.change === 'added' ? 'editJson.relations.adding' : 'editJson.relations.removing') }}
                </div>
              </div>
            </section>
            <template v-if="unchanged.length">
              <button
                type="button"
                class="btn btn-ghost-secondary btn-sm"
                :aria-expanded="showUnchanged ? 'true' : 'false'"
                aria-controls="item-edit-unchanged"
                @click="showUnchanged = !showUnchanged"
              >
                {{ showUnchanged ? $t('editJson.hideUnchanged') : $t('editJson.showUnchanged', unchanged.length) }}
              </button>
              <ul
                v-if="showUnchanged"
                id="item-edit-unchanged"
                class="list-group mt-2"
              >
                <li
                  v-for="row in unchanged"
                  :key="row.key"
                  class="list-group-item d-flex flex-wrap gap-2"
                >
                  <span class="fw-medium">{{ rowLabel(row) }}</span>
                  <span class="text-secondary text-break min-w-0">
                    <ColorValue
                      v-if="row.kind === 'custom:color'"
                      :value="row.current"
                      :empty="$t('editJson.empty')"
                    />
                    <template v-else>{{ display(row, row.current) }}</template>
                  </span>
                </li>
              </ul>
            </template>
          </template>
          <div
            v-if="error"
            class="alert alert-danger mt-3 mb-0"
            role="alert"
          >
            {{ error }}
          </div>
          <div
            v-else-if="notice"
            class="text-success small mt-2"
            role="status"
          >
            {{ notice }}
          </div>
        </div>
        <div class="modal-footer">
          <button
            type="button"
            class="btn me-auto"
            @click="close"
          >
            {{ $t('common.cancel') }}
          </button>
          <button
            v-if="step === 'json'"
            type="submit"
            class="btn btn-primary"
            :disabled="categoryChanged || checking || !text.trim()"
          >
            {{ checking ? $t('editJson.checking') : $t('editJson.preview') }}
          </button>
          <template v-else>
            <button
              type="button"
              class="btn"
              @click="back"
            >
              {{ $t('editJson.back') }}
            </button>
            <button
              type="submit"
              class="btn btn-primary"
              :disabled="!chosen.length"
            >
              {{ $t('editJson.apply', chosen.length) }}
            </button>
          </template>
        </div>
      </form>
    </div>
  </div>
  <div class="modal-backdrop show" />
</template>
