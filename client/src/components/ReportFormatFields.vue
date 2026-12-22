<script setup>
import { computed } from 'vue';
import { REPORT_FORMATS, REPORT_LAYOUTS, REPORT_WIDTHS } from '../../../shared/reportOptions.js';

/*
  The format, layout, width, and options of a report, shared by the Report Generator and the preset
  editor. Every change is emitted as the settings it changes.
*/
const props = defineProps({
  idPrefix: { type: String, required: true },
  settings: { type: Object, required: true }
});
const emit = defineEmits(['change']);

const setting = key => computed({ get: () => props.settings[key], set: value => emit('change', { [key]: value }) });
const format = setting('format');
const layout = setting('layout');
const width = setting('width');
const flags = Object.fromEntries(['header', 'footer', 'numbering', 'hideEmpty', 'groupByCategory', 'includeFilters'].map(key => [key, setting(key)]));
</script>

<template>
  <div class="row g-3 mb-3">
    <div class="col-6">
      <label
        class="form-label"
        :for="`${idPrefix}-format`"
      >{{ $t('reportGenerator.format.label') }}</label>
      <select
        :id="`${idPrefix}-format`"
        v-model="format"
        class="form-select"
      >
        <option
          v-for="option in REPORT_FORMATS"
          :key="option"
          :value="option"
        >
          {{ $t(`reportGenerator.format.${option}`) }}
        </option>
      </select>
    </div>
    <div class="col-6">
      <label
        class="form-label"
        :for="`${idPrefix}-layout`"
      >{{ $t('reportGenerator.layout.label') }}</label>
      <select
        :id="`${idPrefix}-layout`"
        v-model="layout"
        class="form-select"
      >
        <option
          v-for="option in REPORT_LAYOUTS"
          :key="option"
          :value="option"
        >
          {{ $t(`reportGenerator.layout.${option}`) }}
        </option>
      </select>
    </div>
    <div
      v-if="format === 'txt'"
      class="col-12"
    >
      <label
        class="form-label"
        :for="`${idPrefix}-width`"
      >{{ $t('reportGenerator.width.label') }}</label>
      <select
        :id="`${idPrefix}-width`"
        v-model="width"
        class="form-select"
        :aria-describedby="`${idPrefix}-width-hint`"
      >
        <option
          v-for="option in REPORT_WIDTHS"
          :key="option"
          :value="option"
        >
          {{ $t(`reportGenerator.width.${option === 'auto' ? 'auto' : `w${option}`}`) }}
        </option>
      </select>
      <div
        :id="`${idPrefix}-width-hint`"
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
      v-for="(flag, option) in flags"
      :key="option"
      class="form-check"
    >
      <input
        v-model="flag.value"
        class="form-check-input"
        type="checkbox"
      >
      <span class="form-check-label">{{ $t(`reportGenerator.options.${option}`) }}</span>
    </label>
  </fieldset>
</template>
