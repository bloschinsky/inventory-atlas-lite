<script setup>
import { IconMinus, IconPlus } from '@tabler/icons-vue';
import { MAX_ITEM_QUANTITY, isItemQuantity } from '../../../shared/itemQuantity.js';

/*
  The Quantity control of the item form, the template editor, and Batch Add: a native number input,
  so typing, the arrow keys, and the phone's numeric keyboard work, between touch-sized minus and
  plus buttons. The model is a number, or an empty string or null while nothing valid is entered.
  The buttons stop at the bounds instead of being disabled there, so keyboard focus is never lost.
*/
defineProps({
  inputId: { type: String, required: true },
  required: { type: Boolean, default: false },
  invalid: { type: Boolean, default: false },
  describedby: { type: String, default: undefined },
  placeholder: { type: String, default: undefined }
});
const model = defineModel({ type: null, default: 1 });
// From an empty or invalid value either button starts at 1.
const step = delta => {
  model.value = isItemQuantity(model.value) ? Math.min(MAX_ITEM_QUANTITY, Math.max(1, model.value + delta)) : 1;
};
</script>

<template>
  <div
    class="input-group app-quantity-input"
    :class="{ 'has-validation': invalid }"
  >
    <button
      type="button"
      class="btn btn-icon"
      :aria-label="$t('quantity.decrease')"
      :title="$t('quantity.decrease')"
      :aria-controls="inputId"
      @click="step(-1)"
    >
      <IconMinus
        :size="18"
        aria-hidden="true"
      />
    </button><input
      :id="inputId"
      v-model.number="model"
      class="form-control text-center"
      :class="{ 'is-invalid': invalid }"
      type="number"
      inputmode="numeric"
      min="1"
      :max="MAX_ITEM_QUANTITY"
      step="1"
      :required="required"
      :aria-describedby="describedby"
      :placeholder="placeholder"
    ><button
      type="button"
      class="btn btn-icon"
      :aria-label="$t('quantity.increase')"
      :title="$t('quantity.increase')"
      :aria-controls="inputId"
      @click="step(1)"
    >
      <IconPlus
        :size="18"
        aria-hidden="true"
      />
    </button>
  </div>
</template>
