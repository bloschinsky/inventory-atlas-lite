<script setup>
import { inject } from 'vue';
import { itemOverlayKey } from '../itemOverlay.js';

// In the contextual item view the title belongs to the dialog's fixed header.
const overlay = inject(itemOverlayKey, null);
defineProps({
  title: { type: String, required: true },
  subtitle: { type: String, default: '' }
});
</script>

<template>
  <div class="page-header d-print-none mb-3">
    <div class="row g-2 align-items-center">
      <div class="col min-w-0">
        <Teleport
          :to="overlay?.header.value"
          :disabled="!overlay"
        >
          <h1
            :id="overlay?.titleId"
            class="page-title text-break"
          >
            {{ title }}
          </h1>
        </Teleport>
        <div
          v-if="subtitle"
          class="page-subtitle"
        >
          {{ subtitle }}
        </div>
      </div>
      <div class="col-auto ms-auto d-flex flex-wrap gap-2">
        <slot name="actions" />
      </div>
    </div>
  </div>
</template>
