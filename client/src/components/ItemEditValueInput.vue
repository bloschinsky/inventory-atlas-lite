<script setup>
import ColorPicker from './ColorPicker.vue';
import LocationAutocomplete from './LocationAutocomplete.vue';
import { CONDITION_GRADES_BEST_FIRST } from '../conditionGrades.js';

/*
  The editable proposed value of one Edit as JSON review row, with the same kind of control the item
  form uses for it: the Location suggestions, the grade list, the price with its currency, the yes/no
  choice, and the color picker. The model holds the value in the item form's shape.
*/
const props = defineProps({
  row: { type: Object, required: true },
  inputId: { type: String, required: true },
  invalid: { type: Boolean, default: false }
});
// A string, the New flag's boolean, a grade or null, or the price's { amount, currency }.
const model = defineModel({ type: null, default: '' });
const currencies = Intl.supportedValuesOf('currency');
const setPrice = (part, value) => { model.value = { ...model.value, [part]: value }; };
const kind = props.row.kind;
</script>

<template>
  <LocationAutocomplete
    v-if="kind === 'location'"
    v-model="model"
    :input-id="inputId"
  />
  <textarea
    v-else-if="kind === 'longText'"
    :id="inputId"
    v-model="model"
    class="form-control"
    :class="{ 'is-invalid': invalid }"
    rows="2"
  />
  <label
    v-else-if="kind === 'boolean'"
    class="form-check form-switch mb-0"
  >
    <input
      :id="inputId"
      v-model="model"
      class="form-check-input"
      type="checkbox"
    >
    <span class="form-check-label">{{ model ? $t('common.yes') : $t('common.no') }}</span>
  </label>
  <select
    v-else-if="kind === 'grade'"
    :id="inputId"
    v-model="model"
    class="form-select"
    :class="{ 'is-invalid': invalid }"
  >
    <option :value="null">
      {{ $t('condition.notSet') }}
    </option>
    <option
      v-if="model && !CONDITION_GRADES_BEST_FIRST.includes(model)"
      :value="model"
    >
      {{ model }}
    </option>
    <option
      v-for="grade in CONDITION_GRADES_BEST_FIRST"
      :key="grade"
      :value="grade"
    >
      {{ $t(`condition.grades.${grade}`) }}
    </option>
  </select>
  <div
    v-else-if="kind === 'price'"
    class="input-group"
  >
    <input
      :id="inputId"
      :value="model.amount"
      class="form-control"
      :class="{ 'is-invalid': invalid }"
      type="text"
      inputmode="decimal"
      placeholder="0.00"
      @input="setPrice('amount', $event.target.value)"
    ><select
      :value="model.currency"
      class="form-select"
      :aria-label="$t('itemForm.currency')"
      @change="setPrice('currency', $event.target.value)"
    >
      <option
        v-if="!currencies.includes(model.currency)"
        :value="model.currency"
      >
        {{ model.currency || '—' }}
      </option>
      <option
        v-for="currency in currencies"
        :key="currency"
        :value="currency"
      >
        {{ currency }}
      </option>
    </select>
  </div>
  <select
    v-else-if="kind === 'custom:boolean'"
    :id="inputId"
    v-model="model"
    class="form-select"
    :class="{ 'is-invalid': invalid }"
  >
    <option
      v-if="model !== '' && model !== '0' && model !== '1'"
      :value="model"
      disabled
    >
      {{ model }}
    </option>
    <option value="">
      {{ $t('templates.notSet') }}
    </option>
    <option value="0">
      {{ $t('common.no') }}
    </option>
    <option value="1">
      {{ $t('common.yes') }}
    </option>
  </select>
  <ColorPicker
    v-else-if="kind === 'custom:color'"
    v-model="model"
    :name="inputId"
    :labelledby="`${inputId}-label`"
    :invalid="invalid"
  />
  <input
    v-else
    :id="inputId"
    v-model="model"
    class="form-control"
    :class="{ 'is-invalid': invalid }"
    :type="(kind === 'date' || kind === 'custom:date') && !invalid ? 'date' : kind === 'url' ? 'url' : 'text'"
    :inputmode="kind === 'custom:number' ? 'decimal' : kind === 'integer' ? 'numeric' : undefined"
  >
</template>
