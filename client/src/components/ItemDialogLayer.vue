<script setup>
import { inject, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { dialogLayers, itemOverlayKey } from '../itemOverlay.js';
import { wrapFocus } from '../modalFocus.js';

/*
  Wraps a dialog of the item pages. On a standalone page it adds nothing. In the contextual item view
  the dialog moves out of that view, which is inert while a dialog is open over it, keeps Tab inside,
  and gives the focus back to the control that opened it.
*/
const contextual = Boolean(inject(itemOverlayKey, null));
const root = ref(null);
const layer = {};
const opener = document.activeElement;

function onKeydown(event) {
  if (event.key === 'Tab' && root.value && dialogLayers.at(-1) === layer) wrapFocus(root.value, event);
}

if (contextual) {
  onMounted(() => {
    dialogLayers.push(layer);
    document.addEventListener('keydown', onKeydown);
  });
  onBeforeUnmount(() => {
    dialogLayers.splice(dialogLayers.indexOf(layer), 1);
    document.removeEventListener('keydown', onKeydown);
    // A dialog that already moved the focus on, such as to a result message, keeps it there.
    nextTick(() => { if (document.activeElement === document.body && opener?.isConnected) opener.focus({ preventScroll: true }); });
  });
}
</script>

<template>
  <Teleport
    v-if="contextual"
    to="body"
  >
    <div ref="root">
      <slot />
    </div>
  </Teleport>
  <slot v-else />
</template>
