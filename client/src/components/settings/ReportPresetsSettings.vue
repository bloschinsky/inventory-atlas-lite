<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { REPORT_LIMITS, presetFields } from '../../../../shared/reportOptions.js';
import { REPORT_PRESET_DEFAULTS, REPORT_PRESET_LIMITS, presetNameKey, presetSettings } from '../../../../shared/reportPresets.js';
import { coreReportFields, customFieldGroups, savedReportField } from '../../reportFields.js';
import { deleteReportPreset, listReportPresets, saveReportPreset } from '../../reportPresets.js';
import { useUnsavedChanges } from '../../unsavedChanges.js';
import ReportFieldPicker from '../ReportFieldPicker.vue';
import ReportFormatFields from '../ReportFormatFields.vue';

/*
  Settings → General → Report Presets: the shared configurations of the Report Generator. The two
  system configurations are listed only to be duplicated. Editing replaces the list with one form,
  whose fields come from every category of the inventory; a field this database does not have stays in
  the form, marked, until it is removed. A save or delete of an outdated version is refused by the
  server, and the person chooses between the latest version and their own.
*/
const { t, te } = useI18n();
const data = ref(null);
const error = ref('');
const loadError = ref('');
const notice = ref('');
const busy = ref(false);
// The preset being edited ({ id: null } for a new one) and its state when the form opened.
const draft = ref(null);
const opened = ref('');
// 'changed' or 'deleted' after the server refused a save of an outdated version.
const conflict = ref('');
const nameInput = ref(null);
const newButton = ref(null);
let closed = false;

const dirty = computed(() => Boolean(draft.value) && JSON.stringify(draft.value) !== opened.value);
useUnsavedChanges(() => (busy.value && draft.value ? 'busy' : dirty.value));

const builtIns = computed(() => ['quick', 'standard'].map(key => ({
  ...REPORT_PRESET_DEFAULTS, key, name: t(`reportGenerator.configuration.${key}`), fields: presetFields(key).map(ref => ({ ref, available: true }))
})));
const summary = preset => t('reportPresets.summary', {
  format: t(`reportGenerator.format.${preset.format}`), layout: t(`reportGenerator.layout.${preset.layout}`), n: preset.fields.length
}, preset.fields.length);
const missingCount = preset => preset.fields.filter(field => !field.available).length;

const core = computed(() => coreReportFields(t));
const groups = computed(() => customFieldGroups(data.value?.customFields ?? [], { t, te }));
const offered = computed(() => new Map([...core.value, ...groups.value.flatMap(group => group.fields)].map(field => [field.ref, field])));
// What the form shows for a field nobody can choose now: its description as some preset saved it.
const saved = ref(new Map());
const draftFields = computed(() => (draft.value?.fields ?? []).map(ref => offered.value.get(ref)
  ?? savedReportField({ ref, ...saved.value.get(ref), available: false }, { t, te })));

async function load() {
  loadError.value = '';
  try {
    const result = await listReportPresets();
    if (closed) return;
    data.value = result;
    for (const field of result.presets.flatMap(preset => preset.fields)) if (field.name) saved.value.set(field.ref, field);
  } catch (caught) {
    if (!closed) loadError.value = t('reportPresets.loadFailed', { reason: caught.message });
  }
}

async function open(preset, { id = null, revision = null, name = '' } = {}) {
  error.value = ''; notice.value = ''; conflict.value = '';
  draft.value = { id, revision, name, ...presetSettings(preset) };
  opened.value = JSON.stringify(draft.value);
  await nextTick();
  nameInput.value?.focus();
}
const edit = preset => open(preset, preset);
const create = () => open(builtIns.value[1]);
function duplicate(preset) {
  const taken = new Set(data.value.presets.map(item => presetNameKey(item.name)));
  const base = [...preset.name].slice(0, REPORT_PRESET_LIMITS.maxNameLength - 15).join('');
  let name = t('reportPresets.copyName', { name: base });
  for (let n = 2; taken.has(presetNameKey(name)); n++) name = t('reportPresets.copyNameNumbered', { name: base, n });
  open(preset, { name });
}
async function closeForm() {
  draft.value = null;
  conflict.value = '';
  error.value = '';
  await nextTick();
  newButton.value?.focus();
}
function cancel() {
  if (!dirty.value || confirm(t('settings.discardChanges'))) closeForm();
}

async function save() {
  if (busy.value) return;
  busy.value = true; error.value = ''; conflict.value = '';
  const { id, revision, ...settings } = draft.value;
  try {
    const result = await saveReportPreset(id ? { id, revision, ...settings } : settings);
    await load();
    if (closed) return;
    busy.value = false;
    await closeForm();
    notice.value = t(id ? 'reportPresets.updated' : 'reportPresets.created', { name: result.name });
  } catch (caught) {
    if (closed) return;
    if (caught.code === 'REPORT_PRESET_CHANGED' || caught.code === 'REPORT_PRESET_NOT_FOUND') {
      await load();
      conflict.value = caught.code === 'REPORT_PRESET_CHANGED' ? 'changed' : 'deleted';
    } else error.value = caught.message;
  } finally { busy.value = false; }
}
const latest = computed(() => data.value?.presets.find(preset => preset.id === draft.value?.id));
function replaceLatest() {
  draft.value.revision = latest.value.revision;
  save();
}
function saveAsNew() {
  draft.value.id = null;
  save();
}

async function remove(preset) {
  if (!confirm(t('reportPresets.confirmDelete', { name: preset.name }))) return;
  busy.value = true; error.value = ''; notice.value = '';
  try {
    await deleteReportPreset(preset);
    if (!closed) notice.value = t('reportPresets.deleted', { name: preset.name });
  } catch (caught) {
    if (!closed) error.value = caught.message;
  }
  await load();
  busy.value = false;
  await nextTick();
  if (!closed) newButton.value?.focus();
}

onMounted(load);
onBeforeUnmount(() => { closed = true; });
</script>

<template>
  <section
    class="card"
    aria-labelledby="report-presets-settings-title"
  >
    <div class="card-header">
      <h2
        id="report-presets-settings-title"
        class="card-title"
      >
        {{ $t('reportPresets.title') }}
      </h2>
      <div class="card-actions">
        <button
          v-if="data && !draft"
          ref="newButton"
          type="button"
          class="btn btn-primary btn-sm"
          :disabled="busy"
          @click="create"
        >
          {{ $t('reportPresets.new') }}
        </button>
      </div>
    </div>
    <div class="card-body">
      <p class="text-secondary">
        {{ $t('reportPresets.help') }}
      </p>
      <div
        v-if="loadError"
        class="alert alert-danger d-flex flex-wrap align-items-center gap-2"
        role="alert"
      >
        <span>{{ loadError }}</span>
        <button
          type="button"
          class="btn btn-sm ms-auto"
          @click="load"
        >
          {{ $t('common.retry') }}
        </button>
      </div>
      <div
        v-else-if="!data"
        class="text-secondary"
        role="status"
      >
        {{ $t('reportPresets.loading') }}
      </div>
      <div
        v-if="notice"
        class="alert alert-success"
        role="status"
      >
        {{ notice }}
      </div>

      <template v-if="data && !draft">
        <div
          v-if="error"
          class="alert alert-danger"
          role="alert"
        >
          {{ error }}
        </div>
        <ul class="list-group">
          <li
            v-for="preset in [...builtIns, ...data.presets]"
            :key="preset.key ?? preset.id"
            class="list-group-item d-flex flex-wrap align-items-center gap-2"
          >
            <div class="min-w-0 flex-grow-1">
              <span class="fw-bold text-break">{{ preset.name }}</span>
              <span
                v-if="preset.key"
                class="badge bg-secondary-lt ms-2"
              >{{ $t('reportPresets.builtIn') }}</span>
              <small class="d-block text-secondary">{{ summary(preset) }}</small>
              <small
                v-if="missingCount(preset)"
                class="badge bg-warning-lt text-wrap text-start mt-1"
              >{{ $t('reportPresets.missing', { n: missingCount(preset) }, missingCount(preset)) }}</small>
            </div>
            <div class="btn-list">
              <button
                v-if="!preset.key"
                type="button"
                class="btn btn-sm"
                :disabled="busy"
                :aria-label="$t('reportPresets.editFor', { name: preset.name })"
                @click="edit(preset)"
              >
                {{ $t('common.edit') }}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                :disabled="busy"
                :aria-label="$t('reportPresets.duplicateFor', { name: preset.name })"
                @click="duplicate(preset)"
              >
                {{ $t('reportPresets.duplicate') }}
              </button>
              <button
                v-if="!preset.key"
                type="button"
                class="btn btn-sm btn-outline-danger"
                :disabled="busy"
                :aria-label="$t('reportPresets.deleteFor', { name: preset.name })"
                @click="remove(preset)"
              >
                {{ $t('common.delete') }}
              </button>
            </div>
          </li>
        </ul>
        <p
          v-if="!data.presets.length"
          class="text-secondary mt-3 mb-0"
        >
          {{ $t('reportPresets.empty') }} {{ $t('reportPresets.emptyHelp') }}
        </p>
      </template>

      <form
        v-if="data && draft"
        aria-labelledby="report-preset-form-title"
        @submit.prevent="save"
      >
        <h3
          id="report-preset-form-title"
          class="h4 text-break"
        >
          {{ draft.id ? $t('reportPresets.editTitle', { name: JSON.parse(opened).name }) : $t('reportPresets.newTitle') }}
        </h3>
        <fieldset :disabled="busy">
          <div class="mb-3">
            <label
              class="form-label"
              for="preset-edit-name"
            >{{ $t('reportPresets.name') }}</label>
            <input
              id="preset-edit-name"
              ref="nameInput"
              v-model="draft.name"
              type="text"
              class="form-control"
              autocomplete="off"
              :maxlength="REPORT_PRESET_LIMITS.maxNameLength"
              required
            >
          </div>
          <div class="mb-3">
            <label
              class="form-label"
              for="preset-edit-title"
            >{{ $t('reportPresets.defaultTitle') }}</label>
            <input
              id="preset-edit-title"
              v-model="draft.title"
              type="text"
              class="form-control"
              :maxlength="REPORT_LIMITS.maxTitleLength"
              :placeholder="$t('report.defaultTitle')"
            >
          </div>
          <ReportFormatFields
            id-prefix="preset-edit"
            :settings="draft"
            @change="Object.assign(draft, $event)"
          />
          <p class="form-hint mb-3">
            {{ $t('reportPresets.filtersNote') }}
          </p>
          <ReportFieldPicker
            id-prefix="preset-edit"
            :fields="draftFields"
            :core="core"
            :groups="groups"
            :standard="presetFields('standard')"
            :empty-text="$t('reportPresets.noCustom')"
            @change="draft.fields = $event"
          />
        </fieldset>
        <div
          v-if="error"
          class="alert alert-danger"
          role="alert"
        >
          {{ error }}
        </div>
        <div
          v-if="conflict"
          class="alert alert-warning d-block"
          role="alert"
        >
          <p class="mb-2">
            {{ $t(conflict === 'changed' ? 'reportPresets.editorConflict' : 'reportPresets.deletedMeanwhile') }}
          </p>
          <div class="btn-list">
            <template v-if="conflict === 'changed' && latest">
              <button
                type="button"
                class="btn btn-sm"
                @click="edit(latest)"
              >
                {{ $t('reportPresets.loadLatest') }}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                @click="replaceLatest"
              >
                {{ $t('reportPresets.replaceLatest') }}
              </button>
            </template>
            <button
              v-else
              type="button"
              class="btn btn-sm"
              @click="saveAsNew"
            >
              {{ $t('reportPresets.saveAsNew') }}
            </button>
          </div>
        </div>
        <div class="btn-list">
          <button
            type="submit"
            class="btn btn-primary"
            :disabled="busy || !draft.name.trim()"
          >
            {{ $t('reportPresets.savePreset') }}
          </button>
          <button
            type="button"
            class="btn"
            :disabled="busy"
            @click="cancel"
          >
            {{ $t('common.cancel') }}
          </button>
        </div>
      </form>
    </div>
  </section>
</template>
