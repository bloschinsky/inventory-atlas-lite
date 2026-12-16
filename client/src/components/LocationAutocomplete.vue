<script setup>
import FieldAutocomplete from './FieldAutocomplete.vue';

/*
  The item's own Location, wherever a form edits it directly: the shared item form, Batch Add from
  JSON, and Restore to inventory. It suggests the locations in use, so every one of them offers the
  same values; other attributes such as `placeholder` reach the input.
*/
const location = defineModel({ type: String, default: '' });
defineProps({ inputId: { type: String, required: true } });
</script>

<template>
  <FieldAutocomplete
    v-model="location"
    :input-id="inputId"
    source="/api/items/location-suggestions"
  />
</template>
