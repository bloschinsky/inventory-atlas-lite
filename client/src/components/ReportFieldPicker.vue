<script setup>
import { computed, nextTick } from 'vue';
import { IconArrowDown, IconArrowUp, IconX } from '@tabler/icons-vue';
import { NAME_FIELD, REPORT_LIMITS } from '../../../shared/reportOptions.js';

/*
  The ordered report fields and the picker that changes them, shared by the Report Generator and the
  preset editor. `fields` are the chosen descriptors in order (client/src/reportFields.js); every change
  is emitted as the new ordered list of references. Unavailable fields keep their place until removed.
*/
const props = defineProps({
  idPrefix: { type: String, required: true },
  fields: { type: Array, required: true },
  // A system configuration only shows its fields and offers to customize them.
  editable: { type: Boolean, default: true },
  core: { type: Array, required: true },
  groups: { type: Array, required: true },
  // The references that Reset to Standard chooses.
  standard: { type: Array, required: true },
  emptyText: { type: String, required: true }
});
const emit = defineEmits(['change', 'customize']);

const refs = computed(() => props.fields.map(field => field.ref));
const chosen = computed(() => new Set(refs.value));
const atLimit = computed(() => props.fields.length >= REPORT_LIMITS.maxFields);

function toggleField(ref, checked) {
  if (checked && !chosen.value.has(ref)) emit('change', [...refs.value, ref]);
  if (!checked && ref !== NAME_FIELD) emit('change', refs.value.filter(item => item !== ref));
}
async function moveField(index, offset, control) {
  const next = [...refs.value];
  [next[index], next[index + offset]] = [next[index + offset], next[index]];
  emit('change', next);
  // Focus follows the moved field, or stays in the list when it reached an end.
  await nextTick();
  const button = name => document.getElementById(`${props.idPrefix}-field-${name}-${index + offset}`);
  const target = button(control);
  (target && !target.disabled ? target : button(control === 'up' ? 'down' : 'up'))?.focus();
}
</script>

<template>
  <section :aria-labelledby="`${idPrefix}-fields-heading`">
    <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
      <h3
        :id="`${idPrefix}-fields-heading`"
        class="form-label m-0"
      >
        {{ $t('reportGenerator.fields.selected', { n: fields.length, max: REPORT_LIMITS.maxFields }) }}
      </h3>
      <div
        v-if="editable"
        class="btn-list ms-auto"
      >
        <button
          type="button"
          class="btn btn-sm"
          @click="emit('change', [...standard])"
        >
          {{ $t('reportGenerator.fields.reset') }}
        </button>
        <button
          type="button"
          class="btn btn-sm"
          @click="emit('change', [NAME_FIELD])"
        >
          {{ $t('reportGenerator.fields.nameOnly') }}
        </button>
      </div>
      <button
        v-else
        type="button"
        class="btn btn-sm ms-auto"
        @click="emit('customize')"
      >
        {{ $t('reportGenerator.fields.customize') }}
      </button>
    </div>
    <ol class="list-group list-group-numbered mb-3">
      <li
        v-for="(field, index) in fields"
        :key="field.ref"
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
          >{{ $t(field.missing ? 'reportGenerator.fields.missingHelp' : 'reportGenerator.fields.unavailableHelp') }}</small>
        </span>
        <span
          v-if="field.sensitive"
          class="badge bg-warning-lt"
        >{{ $t('reportGenerator.fields.sensitive') }}</span>
        <span
          v-if="field.unavailable"
          class="badge bg-warning-lt"
        >{{ $t(field.skipped ? 'reportGenerator.fields.skipped' : 'reportGenerator.fields.unavailable') }}</span>
        <template v-if="editable">
          <button
            :id="`${idPrefix}-field-up-${index}`"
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
            :id="`${idPrefix}-field-down-${index}`"
            type="button"
            class="btn btn-sm btn-icon btn-ghost-secondary"
            :disabled="index === fields.length - 1"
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
            :disabled="field.ref === NAME_FIELD"
            :aria-label="$t('reportGenerator.fields.remove', { name: field.label })"
            :title="$t('reportGenerator.fields.remove', { name: field.label })"
            @click="toggleField(field.ref, false)"
          >
            <IconX
              :size="16"
              aria-hidden="true"
            />
          </button>
        </template>
      </li>
    </ol>

    <template v-if="editable">
      <fieldset class="mb-3">
        <legend class="form-label">
          {{ $t('reportGenerator.fields.core') }}
        </legend>
        <div class="row row-cols-1 row-cols-sm-2 g-0">
          <label
            v-for="field in core"
            :key="field.ref"
            class="form-check col"
          >
            <input
              class="form-check-input"
              type="checkbox"
              :checked="chosen.has(field.ref)"
              :disabled="field.required || (atLimit && !chosen.has(field.ref))"
              @change="toggleField(field.ref, $event.target.checked)"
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
        v-for="group in groups"
        :key="group.id"
        class="mb-3"
      >
        <legend class="form-label text-break">
          {{ group.label }}
        </legend>
        <label
          v-for="field in group.fields"
          :key="field.ref"
          class="form-check"
        >
          <input
            class="form-check-input"
            type="checkbox"
            :checked="chosen.has(field.ref)"
            :disabled="atLimit && !chosen.has(field.ref)"
            @change="toggleField(field.ref, $event.target.checked)"
          >
          <span class="form-check-label text-break">{{ field.label }} <small class="text-secondary">· {{ field.meta }}</small></span>
        </label>
      </fieldset>
      <p
        v-if="!groups.length"
        class="text-secondary"
      >
        {{ emptyText }}
      </p>
      <p
        v-if="atLimit"
        class="text-secondary"
      >
        {{ $t('reportGenerator.fields.limit', { max: REPORT_LIMITS.maxFields }) }}
      </p>
    </template>
  </section>
</template>
