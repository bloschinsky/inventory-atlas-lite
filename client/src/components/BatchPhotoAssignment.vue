<script setup>
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { IconArrowBackUp, IconFileText, IconListNumbers, IconPhoto, IconPhotoPlus, IconSortAscendingLetters, IconTrash } from '@tabler/icons-vue';
import { BATCH_PHOTO_TYPES, MAX_BATCH_PHOTOS, MAX_BATCH_PHOTO_TOTAL_BYTES } from '../../../shared/batchPhotos.js';
import { proposeByName, proposeByOrder } from '../batchPhotoAssignments.js';

/*
  Batch Photo Assignment in the Batch Add preview: the tray of unassigned photos, manual assignment
  with a select and a button (no dragging), the two automatic proposals reviewed before they are
  applied, Undo of the last applied proposal, and a compact list of the drafts with their covers.
  The dialog owns every photo; this panel only asks it to move, add, or discard them.
*/
const props = defineProps({
  entries: { type: Array, required: true },
  tray: { type: Array, required: true },
  disabled: { type: Boolean, default: false },
  error: { type: String, default: '' },
  notice: { type: String, default: '' },
  // Chosen files are still being compared with the photos the batch holds.
  checking: { type: Boolean, default: false }
});
const emit = defineEmits(['add', 'assign', 'remove', 'discard', 'sort', 'apply', 'undo', 'close']);
const { t } = useI18n();
const photoAccept = BATCH_PHOTO_TYPES.join(',');

const position = entry => props.entries.indexOf(entry) + 1;
const itemLabel = entry => t('batchPhotoAssign.itemOption', {
  n: position(entry), name: entry.draft.name.trim() || t('batchItems.unnamed'), photos: t('batchItems.photoCount', entry.photos.length)
});
const covered = computed(() => props.entries.filter(entry => entry.photos.length).length);
const counts = computed(() => t('batchPhotoAssign.counts', {
  unassigned: t('batchPhotoAssign.unassignedCount', props.tray.length),
  covered: covered.value,
  uncovered: props.entries.length - covered.value
}));

// The item chosen for each tray photo, by photo key, until its Assign button is pressed.
const choices = ref({});
function assign(photo) {
  const entry = props.entries.find(candidate => String(candidate.id) === choices.value[photo.key]);
  if (!entry) return;
  delete choices.value[photo.key];
  emit('assign', { photo, entry });
}

// The proposal is recalculated from the current tray and drafts, so Apply never uses a stale mapping.
const mode = ref(null);
const proposal = computed(() => {
  if (!mode.value) return null;
  return (mode.value === 'order' ? proposeByOrder : proposeByName)(props.tray, props.entries);
});
/*
  The last applied proposal, kept only as photo keys and draft ids: it never holds a photo that was
  removed, replaced, or discarded since. Undo offers only the pairs that still hold, and disappears
  when none do.
*/
const lastApplied = ref(null);
const undoable = computed(() => (lastApplied.value ?? []).filter(pair => props.entries
  .find(entry => entry.id === pair.entry)?.photos.some(photo => photo.key === pair.photo)));
const appliedText = computed(() => {
  const applied = t('batchPhotoAssign.applied', lastApplied.value.length);
  return undoable.value.length < lastApplied.value.length ? `${applied} ${t('batchPhotoAssign.undoable', undoable.value.length)}` : applied;
});
function propose(next) {
  mode.value = next;
  lastApplied.value = null;
}
function apply() {
  const { pairs } = proposal.value;
  lastApplied.value = pairs.map(({ photo, entry }) => ({ photo: photo.key, entry: entry.id }));
  mode.value = null;
  emit('apply', pairs);
}
function undo() {
  emit('undo', undoable.value);
  lastApplied.value = null;
}
// A proposal with nothing left to propose closes on its own.
watch(() => props.tray.length, length => { if (!length) mode.value = null; });

const dragging = ref(false);
const hasFiles = event => Array.from(event.dataTransfer?.types ?? []).includes('Files');
function onDragOver(event) {
  if (!hasFiles(event) || props.disabled) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  dragging.value = true;
}
function onDragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) dragging.value = false;
}
function onDrop(event) {
  if (!hasFiles(event) || props.disabled) return;
  event.preventDefault();
  dragging.value = false;
  emit('add', Array.from(event.dataTransfer.files));
}
function onFileInput(event) {
  emit('add', Array.from(event.target.files ?? []));
  event.target.value = '';
}
const cover = entry => entry.photos[0];
</script>

<template>
  <section
    class="card mb-3"
    aria-labelledby="batch-assign-title"
  >
    <div class="card-header">
      <h3
        id="batch-assign-title"
        class="card-title"
      >
        {{ $t('batchPhotoAssign.title') }}
      </h3>
      <div
        v-if="!tray.length && !checking"
        class="card-actions"
      >
        <button
          type="button"
          class="btn btn-sm app-touch-target"
          :disabled="disabled"
          @click="emit('close')"
        >
          {{ $t('batchPhotoAssign.hide') }}
        </button>
      </div>
    </div>
    <fieldset
      class="card-body"
      :disabled="disabled"
    >
      <p
        class="mb-3"
        aria-live="polite"
        :class="tray.length ? 'text-warning' : 'text-secondary'"
      >
        {{ counts }}
      </p>
      <div
        class="app-batch-tray mb-3"
        :class="{ 'app-batch-drop': dragging }"
        role="group"
        :aria-label="$t('batchPhotoAssign.tray')"
        aria-describedby="batch-assign-help"
        @dragover="onDragOver"
        @dragleave="onDragLeave"
        @drop="onDrop"
      >
        <div class="d-flex flex-wrap align-items-center gap-2">
          <span class="fw-medium me-2">{{ $t('batchPhotoAssign.tray') }}</span>
          <label class="btn btn-sm app-touch-target app-file-button">
            <IconPhotoPlus
              :size="16"
              class="me-1"
              aria-hidden="true"
            />
            {{ $t('batchPhotoAssign.selectPhotos') }}
            <input
              class="visually-hidden"
              type="file"
              multiple
              :accept="photoAccept"
              :aria-label="$t('batchPhotoAssign.selectPhotosLabel')"
              @change="onFileInput"
            >
          </label>
          <button
            type="button"
            class="btn btn-sm app-touch-target"
            :disabled="tray.length < 2"
            @click="emit('sort')"
          >
            <IconSortAscendingLetters
              :size="16"
              class="me-1"
              aria-hidden="true"
            />
            {{ $t('batchPhotoAssign.sortByName') }}
          </button>
          <button
            type="button"
            class="btn btn-sm btn-outline-danger app-touch-target"
            :disabled="!tray.length"
            @click="emit('discard')"
          >
            {{ $t('batchPhotoAssign.discardAll', tray.length) }}
          </button>
        </div>
        <p
          id="batch-assign-help"
          class="form-hint mt-1 mb-0"
        >
          {{ $t('batchPhotoAssign.help', { max: MAX_BATCH_PHOTOS, total: MAX_BATCH_PHOTO_TOTAL_BYTES / 1024 / 1024 }) }}
        </p>
        <div
          v-if="error"
          class="text-danger small mt-1"
          role="alert"
        >
          {{ error }}
        </div>
        <div
          v-if="checking"
          class="text-secondary small mt-1"
          role="status"
        >
          {{ $t('batchPhotoAssign.checking') }}
        </div>
        <div
          v-else-if="notice"
          class="text-secondary small mt-1"
          role="status"
        >
          {{ notice }}
        </div>
        <ol
          v-if="tray.length"
          class="list-unstyled d-flex flex-column gap-2 mt-2 mb-0"
          :aria-label="$t('batchPhotoAssign.tray')"
        >
          <li
            v-for="(photo, index) in tray"
            :key="photo.key"
            class="d-flex flex-wrap align-items-center gap-2"
          >
            <span class="text-secondary small app-batch-tray-number">{{ index + 1 }}.</span>
            <div class="app-photo-tile-frame app-batch-photo-frame">
              <img
                :src="photo.url"
                :alt="photo.file.name"
              >
            </div>
            <div class="app-batch-photo-name text-truncate small">
              {{ photo.file.name }}
            </div>
            <div class="d-flex gap-1 app-batch-tray-assign">
              <select
                v-model="choices[photo.key]"
                class="form-select app-touch-target"
                :aria-label="$t('batchPhotoAssign.assignTo', { name: photo.file.name })"
              >
                <option
                  :value="undefined"
                  disabled
                >
                  {{ $t('batchPhotoAssign.chooseItem') }}
                </option>
                <option
                  v-for="entry in entries"
                  :key="entry.id"
                  :value="String(entry.id)"
                >
                  {{ itemLabel(entry) }}
                </option>
              </select>
              <button
                type="button"
                class="btn app-touch-target"
                :disabled="!choices[photo.key]"
                :aria-label="$t('batchPhotoAssign.assignNamed', { name: photo.file.name })"
                @click="assign(photo)"
              >
                {{ $t('batchPhotoAssign.assign') }}
              </button>
              <button
                type="button"
                class="btn btn-icon btn-outline-danger app-photo-tile-action"
                :title="$t('batchItems.removePhoto')"
                :aria-label="$t('batchItems.removePhotoNamed', { name: photo.file.name })"
                @click="emit('remove', photo)"
              >
                <IconTrash
                  :size="18"
                  aria-hidden="true"
                />
              </button>
            </div>
          </li>
        </ol>
        <p
          v-else
          class="text-secondary small mt-2 mb-0"
        >
          {{ $t('batchPhotoAssign.trayEmpty') }}
        </p>
      </div>

      <h4 class="mb-2">
        {{ $t('batchPhotoAssign.automatic') }}
      </h4>
      <div class="btn-list mb-2">
        <button
          type="button"
          class="btn btn-sm app-touch-target"
          :class="{ active: mode === 'order' }"
          :aria-pressed="mode === 'order' ? 'true' : 'false'"
          :disabled="!tray.length"
          @click="propose('order')"
        >
          <IconListNumbers
            :size="16"
            class="me-1"
            aria-hidden="true"
          />
          {{ $t('batchPhotoAssign.byOrder') }}
        </button>
        <button
          type="button"
          class="btn btn-sm app-touch-target"
          :class="{ active: mode === 'name' }"
          :aria-pressed="mode === 'name' ? 'true' : 'false'"
          :disabled="!tray.length"
          @click="propose('name')"
        >
          <IconFileText
            :size="16"
            class="me-1"
            aria-hidden="true"
          />
          {{ $t('batchPhotoAssign.byName') }}
        </button>
      </div>
      <p class="form-hint">
        {{ $t('batchPhotoAssign.automaticHelp') }}
      </p>
      <div
        v-if="proposal"
        class="border rounded p-2 mb-3"
        role="region"
        :aria-label="$t('batchPhotoAssign.proposal')"
      >
        <p
          class="mb-2"
          aria-live="polite"
        >
          {{ $t('batchPhotoAssign.proposalSummary', {
            assigned: $t('batchItems.photoCount', proposal.pairs.length),
            unassigned: $t('batchPhotoAssign.unassignedCount', proposal.unmatched.length),
            left: $t('batchPhotoAssign.itemsLeft', proposal.itemsLeft.length)
          }) }}
        </p>
        <ol class="list-unstyled mb-2 small">
          <li
            v-for="pair in proposal.pairs"
            :key="pair.photo.key"
            class="app-batch-proposal-row"
          >
            {{ $t('batchPhotoAssign.proposedPair', { photo: pair.photo.file.name, item: itemLabel(pair.entry) }) }}
          </li>
          <li
            v-for="row in proposal.unmatched"
            :key="row.photo.key"
            class="app-batch-proposal-row text-warning"
          >
            {{ $t('batchPhotoAssign.proposedUnmatched', { photo: row.photo.file.name, reason: $t(`batchPhotoAssign.reasons.${row.reason}`) }) }}
          </li>
        </ol>
        <div class="btn-list">
          <button
            type="button"
            class="btn btn-primary btn-sm app-touch-target"
            :disabled="!proposal.pairs.length"
            @click="apply"
          >
            {{ $t('batchPhotoAssign.apply', proposal.pairs.length) }}
          </button>
          <button
            type="button"
            class="btn btn-sm app-touch-target"
            @click="mode = null"
          >
            {{ $t('common.cancel') }}
          </button>
        </div>
      </div>
      <div
        v-if="undoable.length"
        class="d-flex flex-wrap align-items-center gap-2 mb-3"
        role="status"
      >
        <span>{{ appliedText }}</span>
        <button
          type="button"
          class="btn btn-sm app-touch-target"
          @click="undo"
        >
          <IconArrowBackUp
            :size="16"
            class="me-1"
            aria-hidden="true"
          />
          {{ $t('batchPhotoAssign.undo') }}
        </button>
      </div>

      <h4 class="mb-2">
        {{ $t('batchPhotoAssign.items') }}
      </h4>
      <ol
        class="list-unstyled d-flex flex-column gap-1 mb-0"
        :aria-label="$t('batchPhotoAssign.items')"
      >
        <li
          v-for="entry in entries"
          :key="entry.id"
          class="d-flex align-items-center gap-2"
        >
          <div class="app-photo-tile-frame app-batch-cover-frame">
            <img
              v-if="cover(entry)?.file"
              :src="cover(entry).url"
              :alt="$t('batchPhotoAssign.coverOf', { n: position(entry), name: cover(entry).file.name })"
            >
            <IconPhoto
              v-else
              :size="18"
              class="text-secondary"
              aria-hidden="true"
            />
          </div>
          <span class="app-batch-photo-name text-truncate">{{ itemLabel(entry) }}</span>
          <span
            v-if="!entry.photos.length"
            class="badge bg-secondary-lt"
          >{{ $t('batchPhotoAssign.noPhoto') }}</span>
        </li>
      </ol>
    </fieldset>
  </section>
</template>
