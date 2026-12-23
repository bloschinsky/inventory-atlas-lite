<script setup>
import { formatNumber } from '../i18n/index.js';

/*
  The compact ×N beside the name of a record that stands for several identical units. A single unit,
  and a deleted item or an older checklist run whose quantity is unknown, shows nothing.
*/
defineProps({ quantity: { type: Number, default: null } });
</script>

<template>
  <span
    v-if="quantity > 1"
    class="badge bg-secondary-lt"
  ><span aria-hidden="true">×{{ formatNumber(quantity) }}</span><span class="visually-hidden">{{ $t('quantity.badge', { n: formatNumber(quantity) }) }}</span></span>
</template>
