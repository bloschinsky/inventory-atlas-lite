<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { aboutOpen, versionHistoryOpen } from '../about.js';
import { reauthPending } from '../auth.js';
import { closeItemOverlay, dialogLayers, isEditRoute, itemOverlayKey, overlayOpener } from '../itemOverlay.js';
import { wrapFocus } from '../modalFocus.js';
import { isSettingsRoute } from '../settingsOverlay.js';
import { whatsNewReleases } from '../whatsNew.js';
import { itemHistoryOpen } from './ItemHistoryDialog.vue';
import PageView from './PageView.vue';

/*
  The contextual item view (see itemOverlay.js): the ordinary Item details and edit pages in a dialog
  over the Items list. The pages put their heading into the dialog's fixed header, and
  the form its Save and Cancel into the fixed footer, which stays empty for the details.
*/
const props = defineProps({ route: { type: Object, required: true } });
const router = useRouter();
const panel = ref(null);
const header = ref(null);
const body = ref(null);
const footer = ref(null);
const closeButton = ref(null);
const titleId = 'item-overlay-title';
provide(itemOverlayKey, { header, footer, titleId });

const close = () => closeItemOverlay(router);

// The full history, the page's own dialogs, Settings, and the shell's dialogs open above this one and own the keyboard.
const covered = computed(() => isSettingsRoute(router.currentRoute.value) || itemHistoryOpen.value || dialogLayers.length > 0
  || aboutOpen.value || versionHistoryOpen.value || whatsNewReleases.value.length > 0 || Boolean(reauthPending.value));

function onKeydown(event) {
  if (covered.value || !panel.value) return;
  if (event.key === 'Tab') wrapFocus(panel.value, event);
  // An open menu inside the dialog takes Escape first.
  else if (event.key === 'Escape' && !event.defaultPrevented && (event.target === document.body || panel.value.contains(event.target))) close();
}
function onFocusIn(event) {
  if (!covered.value && panel.value && !panel.value.contains(event.target)) closeButton.value?.focus();
}
// Whoever closed or replaced the focused control may place the focus first.
async function keepFocus() {
  await nextTick();
  if (!covered.value && panel.value && !panel.value.contains(document.activeElement)) closeButton.value?.focus();
}
watch(covered, value => { if (!value) keepFocus(); }, { flush: 'post' });

// Another item, or the form instead of the details, starts at its top; the full history over the details does not.
const content = computed(() => `${isEditRoute(props.route) ? 'edit' : 'details'}/${props.route.params.id}`);
watch(content, () => {
  body.value.scrollTop = 0;
  keepFocus();
}, { flush: 'post' });

/*
  The page's scroll lock is a class of its own: every dialog above removes the shared `modal-open`
  when it closes. Closing returns the focus to the link in the list, or, when the item left the list,
  to the list itself.
*/
onMounted(() => {
  document.body.classList.add('app-item-overlay-open');
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('focusin', onFocusIn);
  keepFocus();
});
onBeforeUnmount(() => {
  document.body.classList.remove('app-item-overlay-open');
  document.removeEventListener('keydown', onKeydown);
  document.removeEventListener('focusin', onFocusIn);
  const opener = overlayOpener();
  if (opener) nextTick(() => (opener.isConnected ? opener : document.getElementById('items-results'))?.focus({ preventScroll: true }));
});
</script>

<template>
  <!-- Tabler's modal markup driven by the route, like Settings: no Bootstrap JavaScript. -->
  <div
    ref="panel"
    class="modal modal-blur d-block app-item-overlay"
    role="dialog"
    aria-modal="true"
    :aria-labelledby="titleId"
    :aria-label="$t('itemOverlay.label')"
    :inert="covered"
    :aria-hidden="covered ? 'true' : undefined"
    @click.self="close"
  >
    <div class="modal-dialog modal-dialog-centered modal-dialog-scrollable modal-fullscreen-md-down app-item-overlay-dialog">
      <div class="modal-content">
        <div class="modal-header">
          <div
            ref="header"
            class="app-item-overlay-heading"
          />
          <button
            ref="closeButton"
            type="button"
            class="btn-close"
            :aria-label="$t('itemOverlay.close')"
            @click="close"
          />
        </div>
        <div
          ref="body"
          class="modal-body"
        >
          <!-- After the header exists, which the pages teleport their heading into. -->
          <PageView
            v-if="header"
            :route="route"
          />
        </div>
        <div
          ref="footer"
          class="app-item-overlay-footer"
        />
      </div>
    </div>
  </div>
  <div class="modal-backdrop show app-item-overlay-backdrop" />
</template>
