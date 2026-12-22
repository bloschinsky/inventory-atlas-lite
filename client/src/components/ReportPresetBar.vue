<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { PERMISSIONS } from '../../../shared/permissions.js';
import { REPORT_PRESET_LIMITS, presetSettings, samePresetSettings } from '../../../shared/reportPresets.js';
import { can } from '../auth.js';
import { listReportPresets, saveReportPreset } from '../reportPresets.js';

/*
  The saved presets inside the Report Generator: anyone applies one to the current report, and an
  administrator saves the current configuration as a new preset or over the applied one. The list is
  read when the dialog opens and on Refresh; a save made from an outdated version is refused by the
  server, the latest version is loaded, and the person decides.

  `base` is the version the current configuration came from. Reading the list again never moves it:
  only applying, saving, or the refusal the person was told about does, so Update can not replace a
  newer version unseen.
*/
const props = defineProps({ configuration: { type: Object, required: true } });
const emit = defineEmits(['apply']);
const { t } = useI18n();

const presets = ref(null);
const appliedId = ref('');
const base = ref(null);
const error = ref('');
const loadError = ref('');
const notice = ref('');
const saving = ref(false);
const naming = ref(false);
const name = ref('');
const nameInput = ref(null);
const saveAsButton = ref(null);
let closed = false;
let loads = 0;

const mayManage = can(PERMISSIONS.settingsManage);
const latest = computed(() => presets.value?.find(preset => preset.id === appliedId.value) ?? null);
const changed = computed(() => Boolean(base.value) && !samePresetSettings(base.value, props.configuration));
const outdated = computed(() => Boolean(base.value && latest.value) && latest.value.revision !== base.value.revision);

// Whether the list was read; a preset that is gone is no longer the applied one.
async function load() {
  const current = ++loads;
  loadError.value = '';
  try {
    const result = await listReportPresets();
    if (closed || current !== loads) return false;
    presets.value = result.presets;
    if (!latest.value) { appliedId.value = ''; base.value = null; }
    return true;
  } catch (caught) {
    if (!closed && current === loads) loadError.value = t('reportPresets.loadFailed', { reason: caught.message });
    return false;
  }
}

function apply() {
  error.value = ''; notice.value = '';
  base.value = latest.value;
  if (base.value) emit('apply', base.value);
}

async function save(preset, message) {
  if (saving.value) return false;
  saving.value = true; error.value = ''; notice.value = '';
  try {
    const saved = await saveReportPreset(preset);
    if (closed) return false;
    // A list read before this save must not bring the old version back.
    loads++;
    presets.value = [...(presets.value ?? []).filter(item => item.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name));
    appliedId.value = saved.id;
    base.value = saved;
    notice.value = t(message, { name: saved.name });
    return true;
  } catch (caught) {
    if (closed) return false;
    if (caught.code === 'REPORT_PRESET_CHANGED' || caught.code === 'REPORT_PRESET_NOT_FOUND') {
      // From here on the person knows about the latest version, so a second Update may replace it.
      if (await load() && latest.value) base.value = latest.value;
      error.value = t(caught.code === 'REPORT_PRESET_CHANGED' ? 'reportPresets.conflict' : 'reportPresets.deletedMeanwhile');
    } else error.value = caught.message;
    return false;
  } finally { saving.value = false; }
}
const update = () => save({ id: base.value.id, revision: base.value.revision, name: base.value.name, ...presetSettings(props.configuration) }, 'reportPresets.updated');

async function startNaming() {
  name.value = '';
  naming.value = true;
  await nextTick();
  nameInput.value?.focus();
}
async function stopNaming() {
  naming.value = false;
  await nextTick();
  saveAsButton.value?.focus();
}
async function saveAs() {
  if (await save({ name: name.value, ...presetSettings(props.configuration) }, 'reportPresets.created')) stopNaming();
}

onMounted(load);
onBeforeUnmount(() => { closed = true; });
defineExpose({ load });
</script>

<template>
  <div class="mb-3">
    <label
      class="form-label"
      for="report-saved-preset"
    >{{ $t('reportPresets.label') }}</label>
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
    <select
      id="report-saved-preset"
      v-model="appliedId"
      class="form-select"
      :disabled="!presets?.length || saving"
      @change="apply"
    >
      <option value="">
        {{ $t(presets && !presets.length ? 'reportPresets.empty' : 'reportPresets.none') }}
      </option>
      <option
        v-for="preset in presets ?? []"
        :key="preset.id"
        :value="preset.id"
      >
        {{ preset.name }}
      </option>
    </select>
    <div
      v-if="changed || outdated"
      class="d-flex flex-wrap align-items-center gap-2 mt-2"
    >
      <small class="text-secondary text-break">{{ $t(outdated ? 'reportPresets.outdated' : 'reportPresets.changed', { name: base.name }) }}</small>
      <button
        type="button"
        class="btn btn-sm"
        :disabled="saving"
        @click="apply"
      >
        {{ $t('reportPresets.revert') }}
      </button>
    </div>
    <template v-if="mayManage && presets">
      <form
        v-if="naming"
        class="mt-2"
        @submit.prevent="saveAs"
        @keydown.esc.stop="stopNaming"
      >
        <label
          class="form-label"
          for="report-preset-name"
        >{{ $t('reportPresets.name') }}</label>
        <input
          id="report-preset-name"
          ref="nameInput"
          v-model="name"
          type="text"
          class="form-control"
          autocomplete="off"
          :maxlength="REPORT_PRESET_LIMITS.maxNameLength"
          required
        >
        <div class="btn-list mt-2">
          <button
            type="submit"
            class="btn btn-sm btn-primary"
            :disabled="saving || !name.trim()"
          >
            {{ $t('reportPresets.savePreset') }}
          </button>
          <button
            type="button"
            class="btn btn-sm"
            :disabled="saving"
            @click="stopNaming"
          >
            {{ $t('common.cancel') }}
          </button>
        </div>
      </form>
      <div
        v-else
        class="btn-list mt-2"
      >
        <button
          v-if="changed"
          type="button"
          class="btn btn-sm text-wrap text-break"
          :disabled="saving"
          @click="update"
        >
          {{ $t('reportPresets.update', { name: base.name }) }}
        </button>
        <button
          ref="saveAsButton"
          type="button"
          class="btn btn-sm"
          :disabled="saving"
          @click="startNaming"
        >
          {{ $t('reportPresets.saveAs') }}
        </button>
      </div>
    </template>
    <div
      v-if="error"
      class="alert alert-danger mt-2 mb-0"
      role="alert"
    >
      {{ error }}
    </div>
    <div
      v-if="notice"
      class="alert alert-success mt-2 mb-0"
      role="status"
    >
      {{ notice }}
    </div>
  </div>
</template>
