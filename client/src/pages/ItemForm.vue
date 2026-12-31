<script setup>
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { IconChevronLeft, IconChevronRight, IconStar, IconStarFilled, IconTrash } from '@tabler/icons-vue';
import { api, apiBlob, jsonOptions, photoUrl } from '../api.js';
import ItemDialogLayer from '../components/ItemDialogLayer.vue';
import ItemDraftFields from '../components/ItemDraftFields.vue';
import ItemEditJsonDialog from '../components/ItemEditJsonDialog.vue';
import PageHeader from '../components/PageHeader.vue';
import TranslateItemDialog from '../components/TranslateItemDialog.vue';
import UrlImportDialog from '../components/UrlImportDialog.vue';
import { takePendingAiDraft } from '../aiDraft.js';
import { capabilities, loadCapabilities } from '../capabilities.js';
import { draftFromItem, useItemDraftForm } from '../itemDraft.js';
import { closeItemOverlay, itemOverlay, itemOverlayKey } from '../itemOverlay.js';
import { applyTranslations } from '../itemTranslation.js';
import { placementText } from '../itemColumns.js';
import { useKeyboardInset } from '../keyboardInset.js';
import { isSettingsRoute } from '../settingsOverlay.js';
import { useUnsavedChanges } from '../unsavedChanges.js';
import { applyItemEdit, itemEditValues } from '../../../shared/itemEdit.js';

const route = useRoute(); const router = useRouter(); const { t } = useI18n();
const editing = computed(() => Boolean(route.params.id));
// Set when an existing item is edited over the Items list it was opened from.
const overlay = inject(itemOverlayKey, null);
const formId = 'item-edit-form';
const { form, categories, fields, start, fieldValues } = useItemDraftForm();
form.parent_item_id = null;
const error = ref(''); const saving = ref(false);
// The categories are empty until start() loads them, so only a loaded empty list means there are none.
const categoriesLoaded = ref(false);
const aiDraft = ref(null); const templateDraft = ref(null); const duplicateSource = ref(null);
const photoWarning = ref('');
// A retired item can only be kept inside a retired container, so its picker offers those instead.
const itemLifecycle = ref('active');
const itemId = ref(null); const parent = ref(null); const parentSearch = ref(''); const parentResults = ref([]);

async function searchParents() {
  const query = new URLSearchParams({ search: parentSearch.value });
  if (itemId.value) query.set('excludeId', itemId.value);
  if (itemLifecycle.value === 'retired') query.set('lifecycle', 'retired');
  parentResults.value = await api(`/api/items/parent-candidates?${query}`);
}
function selectParent(candidate) {
  parent.value = candidate; form.parent_item_id = candidate ? candidate.id : null;
  parentSearch.value = ''; parentResults.value = [];
  placement.value = '';
}

/*
  Taking an item out of its container ends the inherited location and Specific location, and its own
  saved values may be long out of date. Saving then requires an explicit choice of where the item
  physically is, and the choice sets both fields together, so a stale value never silently becomes
  the new truth. `stored` is what the item had when it was loaded: `effective` and `own` are each a
  { location, detail } pair.
*/
const stored = ref(null); const placement = ref('');
const detaching = computed(() => Boolean(stored.value?.parent && !form.parent_item_id));
const placementKey = ({ location, detail }) => [location, detail].map(value => (value ?? '').trim().toLowerCase()).join('\n');
const placementOptions = computed(() => {
  if (!detaching.value) return [];
  const { effective, own } = stored.value;
  const effectiveText = placementText(effective.location, effective.detail);
  const ownText = placementText(own.location?.trim(), own.detail?.trim());
  return [
    effectiveText && { value: 'keep', label: t('itemForm.detach.keep', { location: effectiveText }) },
    ownText && placementKey(own) !== placementKey(effective) && { value: 'saved', label: t('itemForm.detach.saved', { location: ownText }) },
    { value: 'other', label: t('itemForm.detach.other') },
    { value: 'none', label: t('itemForm.detach.none') }
  ].filter(Boolean);
});
async function choosePlacement(value) {
  placement.value = value;
  const chosen = { keep: stored.value.effective, saved: stored.value.own }[value];
  form.location = chosen?.location ?? '';
  form.location_detail = chosen?.detail ?? '';
  if (value === 'other') {
    await nextTick();
    document.getElementById('item-location')?.focus();
  }
}

/*
  Saved photos ({ id }) and newly selected files ({ file, url }) share one visible order; its first
  photo is the cover. `savedOrder` is the order the server holds, so Save sends an order only when
  the visible one differs from it. New files are uploaded in their visible order, which appends them
  after the saved photos, and the combined order is then stored with the ids the upload returned.
*/
const photos = ref([]); const savedOrder = ref([]);
let photoKey = 0;
const savedPhoto = photo => ({ key: `photo-${photo.id}`, id: photo.id, name: photo.filename, url: photoUrl(photo.id), file: null });
const selectedPhoto = file => ({ key: `file-${photoKey++}`, id: null, name: file.name, url: URL.createObjectURL(file), file });
const photoHelp = computed(() => {
  const selected = photos.value.filter(photo => photo.file).length;
  return [selected && t('itemForm.photosReady', selected), photos.value.length > 1 && t('itemForm.photoOrderHelp'), t('itemForm.photoLimits')]
    .filter(Boolean).join(' ');
});
const releasePreview = photo => { if (photo.file) URL.revokeObjectURL(photo.url); };

function addPhotos(event) {
  photos.value = [...photos.value, ...Array.from(event.target.files).map(selectedPhoto)];
  event.target.value = '';
}
// Focus follows the moved photo, so the arrows can be pressed again from the keyboard.
async function movePhoto(index, target) {
  const list = [...photos.value];
  const [photo] = list.splice(index, 1);
  list.splice(target, 0, photo);
  photos.value = list;
  await nextTick();
  const control = document.getElementById(`${photo.key}-${target < index ? 'left' : 'right'}`);
  (control && !control.disabled ? control : document.getElementById(`${photo.key}-delete`))?.focus();
}
// Saved photos whose deletion is still running; the form stays open and unsaved until they are gone.
const removing = ref(0);
async function removePhoto(photo) {
  if (photo.id) {
    if (!confirm(t('photos.confirmDelete'))) return;
    removing.value++;
    try { await api(`/api/photos/${photo.id}`, { method: 'DELETE' }); } catch (e) { error.value = e.message; return; } finally { removing.value--; }
    savedOrder.value = savedOrder.value.filter(id => id !== photo.id);
  }
  releasePreview(photo);
  photos.value = photos.value.filter(entry => entry !== photo);
}
onBeforeUnmount(() => photos.value.forEach(releasePreview));

/*
  Smart URL import fills this form, never the database: the dialog hands back only the values the
  user selected, and they are saved with the form like any other edit. Selected product images join
  the photo list as unsaved photos after the existing ones, so the cover stays as it is. Refresh from
  Source is the same dialog over the Source URL the item has saved, not the one being edited.
*/
const importOpen = ref(false); const importNotice = ref('');
const refreshing = ref(false); const savedSourceUrl = ref('');
function openImport(refresh) {
  refreshing.value = refresh;
  importOpen.value = true;
}
const MAX_PHOTOS_PER_SAVE = 10;
const photoSlots = computed(() => Math.max(0, MAX_PHOTOS_PER_SAVE - photos.value.filter(photo => photo.file).length));
function applyImport({ categoryId, base, fieldValues, purchasePrice, photos: files }) {
  // Values first: the category watcher only fills fields that have no value yet.
  Object.assign(form.field_values, fieldValues);
  if (categoryId) form.category_id = categoryId;
  Object.assign(form, base);
  if (purchasePrice) form.purchase_price = { ...purchasePrice };
  photos.value = [...photos.value, ...files.map(selectedPhoto)];
  importOpen.value = false;
  importNotice.value = t('urlImport.appliedNotice');
}

/*
  Translate Item with AI works on this form the same way: the dialog reads the current values and
  hands back only the approved translations by key, which replace those values and nothing else.
  ?translate=item opens it over the form, from Item details; nothing is sent until Preview.
*/
const translateOpen = ref(false); const translateNotice = ref('');
function applyItemTranslation(translations) {
  applyTranslations(form, translations);
  translateOpen.value = false;
  translateNotice.value = t('translateItem.appliedNotice', Object.keys(translations).length);
}

/*
  Edit as JSON works on this form too: the dialog exports the form's values with the identity and
  revision of the item as it was loaded, and hands back only the reviewed changes the user chose.
  Once any are applied, Save item sends that revision, so the server refuses the save as a whole if
  the item or its fields changed meanwhile. ?edit=json opens it over the form, from Item details.
  `baseline` is the form as loaded, to tell unsaved form edits apart from the saved item.
*/
const editIdentity = ref(null); const baseline = ref('');
const jsonOpen = ref(false); const jsonNotice = ref(''); const expectedRevision = ref(null);

/*
  Related Items in Edit as JSON. `relationSet` is the item's complete relation set as loaded or last
  saved ({ total, max, complete, items: summaries }), or null when it could not be read. Reviewed
  relation changes are not form values: they wait in `pendingRelations` (summaries to add and to
  remove) and are sent with Save item, under the same expected revision, so they are saved together
  with the item or not at all. The document always shows the set as it will be after that save.
*/
const relationSet = ref(null);
const pendingRelations = ref({ add: [], remove: [] });
const relatedItems = computed(() => {
  if (!relationSet.value?.complete) return null;
  const removed = new Set(pendingRelations.value.remove.map(item => item.uuid));
  return [...relationSet.value.items.filter(item => !removed.has(item.uuid)), ...pendingRelations.value.add];
});
const relatedUuids = () => relatedItems.value?.map(item => item.uuid) ?? null;
const editValues = () => itemEditValues(form, fields.value, relatedUuids());
function applyRelationEdit(entries) {
  const { add, remove } = pendingRelations.value;
  for (const { change, item } of entries) {
    const other = change === 'added' ? remove : add;
    const index = other.findIndex(entry => entry.uuid === item.uuid);
    if (index >= 0) other.splice(index, 1);
    else (change === 'added' ? add : remove).push(item);
  }
}
function applyJsonEdit(entries) {
  applyItemEdit(form, entries);
  applyRelationEdit(entries.filter(entry => entry.key.startsWith('relation:')));
  expectedRevision.value = editIdentity.value.revision;
  jsonOpen.value = false;
  jsonNotice.value = t('editJson.appliedNotice', entries.length);
}
const pendingRelationCount = computed(() => pendingRelations.value.add.length + pendingRelations.value.remove.length);

/*
  An upload whose answer never arrived may or may not be stored. `pendingUpload` remembers it: the
  saved photo ids before it, and the keys and files it sent. Before anything is sent again, the item's
  photos are read back. No new photo means nothing was stored, and the files are uploaded as usual;
  exactly as many new photos as files, each with the same bytes in the same order, means the upload
  was stored, and those files become saved photos without a second upload. Anything else, such as
  photos added elsewhere meanwhile, cannot be matched safely: nothing is sent, and the files stay in
  the form; once the user removes them, nothing of that upload is sent again. Names are never
  compared: a name is neither unique nor kept exactly.
*/
let pendingUpload = null;
const sameBytes = async (blob, file) => {
  if (blob.size !== file.size) return false;
  const [a, b] = await Promise.all([blob.arrayBuffer(), file.arrayBuffer()]).then(buffers => buffers.map(buffer => new Uint8Array(buffer)));
  return a.every((byte, index) => byte === b[index]);
};
function becomeSaved(entries) {
  const uploaded = new Map(entries.map(({ key, photo }) => [key, savedPhoto(photo)]));
  const kept = photos.value.map(photo => {
    if (!uploaded.has(photo.key)) return photo;
    releasePreview(photo);
    const saved = uploaded.get(photo.key);
    uploaded.delete(photo.key);
    return saved;
  });
  // A stored file the user removed from the form meanwhile is shown again, to be deleted on purpose.
  photos.value = [...kept, ...uploaded.values()];
}
async function settleUpload(id) {
  const { before, files } = pendingUpload;
  const stored = (await api(`/api/items/${id}`)).photos;
  const added = stored.filter(photo => !before.includes(photo.id));
  if (added.length === files.length) {
    const matches = await Promise.all(added.map(async (photo, index) => sameBytes(await apiBlob(`/api/photos/${photo.id}`), files[index].file)));
    if (matches.every(Boolean)) {
      becomeSaved(files.map(({ key }, index) => ({ key, photo: added[index] })));
      savedOrder.value = stored.map(photo => photo.id);
      pendingUpload = null;
      return;
    }
  }
  const queued = files.some(({ key }) => photos.value.some(photo => photo.key === key));
  if (added.length && queued) throw new Error(t('itemForm.photosUncertain'));
  pendingUpload = null;
}
async function savePhotos(id) {
  if (pendingUpload) await settleUpload(id);
  const selected = photos.value.filter(photo => photo.file);
  if (selected.length) {
    const data = new FormData(); for (const photo of selected) data.append('photos', photo.file);
    pendingUpload = { before: [...savedOrder.value], files: selected.map(({ key, file }) => ({ key, file })) };
    const created = await api(`/api/items/${id}/photos`, { method: 'POST', body: data });
    pendingUpload = null;
    // An uploaded file becomes a saved photo, so a failed reorder never uploads it twice.
    becomeSaved(selected.map((photo, index) => ({ key: photo.key, photo: created[index] })));
    savedOrder.value = [...savedOrder.value, ...created.map(photo => photo.id)];
  }
  const order = photos.value.map(photo => photo.id);
  if (order.join() !== savedOrder.value.join()) {
    await api(`/api/items/${id}/photos/order`, jsonOptions('PUT', { photo_ids: order }));
    savedOrder.value = order;
  }
}
/*
  Save writes the item first and its new photos and photo order after it, in separate requests. When
  an edited item was saved but its photos were not, the form says so and stays open with its photo
  work: uploaded files are already saved photos, an upload whose answer was lost is settled first
  (see pendingUpload), so another Save never uploads a file twice, and a conditional save
  continues from the revision that this save committed, never from one a newer write replaced. A
  later Save of the form then writes the same values again, which changes nothing, and retries the
  photos.
*/
async function save() {
  if (saving.value || removing.value) return;
  saving.value = true; error.value = '';
  const sent = formState();
  let item = null;
  try {
    const url = editing.value ? `/api/items/${route.params.id}` : '/api/items';
    const body = { ...form, field_values: fieldValues() };
    if (editing.value && expectedRevision.value) body.expected_revision = expectedRevision.value;
    if (editing.value && pendingRelationCount.value) {
      body.related_items = { add: pendingRelations.value.add.map(item => item.uuid), remove: pendingRelations.value.remove.map(item => item.uuid) };
    }
    item = await api(url, jsonOptions(editing.value ? 'PUT' : 'POST', body));
    if (editing.value) {
      committed(item);
      cleanState.value = sent;
    }
    await savePhotos(item.id);
    // Whatever was changed while the save was running is not saved yet, so the form stays open with it.
    if (editing.value && dirty()) {
      await showError(t('itemForm.changedWhileSaving'));
      return;
    }
    leaving = true;
    // Over the list the details take the form's place in the history, so Back never reopens a saved form.
    await (overlay ? router.replace(`/items/${item.id}`) : router.push(`/items/${item.id}`));
  } catch (e) {
    await showError(item && editing.value ? t('itemForm.photosNotSaved', { error: e.message }) : e.message);
  } finally { saving.value = false; leaving = false; }
}
// Save stays in reach at the bottom of a phone's edit form, far from the message at its top.
async function showError(message) {
  error.value = message;
  await nextTick();
  if (editing.value) errorBox.value?.scrollIntoView({ block: 'center' });
}
// Cancel returns to where the form was opened: the item's details or, directly from the list, that list.
function cancel() {
  if (!overlay) return editing.value && !router.options.history.state.back ? router.replace(`/items/${route.params.id}`) : router.back();
  return itemOverlay.value.mark.editedFromDetails ? router.replace(`/items/${route.params.id}`) : closeItemOverlay(router);
}

/*
  Unsaved edits of an existing item: its values, category, container, and placement choice against
  `cleanState`, the form as loaded or last saved, and new or reordered photos. A saved photo is
  deleted at once, so its removal is never discarded. While a save or that deletion runs, nothing closes
  the form. Edit as JSON over the form holds work of its own until it is applied; its Close asks by the
  same rule.
*/
const jsonDialog = ref(null);
const errorBox = ref(null); const cleanState = ref(null);
let leaving = false;
const formState = () => JSON.stringify([form.parent_item_id, form.category_id, placement.value, editValues()]);
const dirty = () => cleanState.value !== null && (formState() !== cleanState.value || photos.value.some(photo => photo.file)
  || photos.value.map(photo => photo.id).join() !== savedOrder.value.join());
useUnsavedChanges(to => {
  // Settings opens over the form and comes back to it.
  if (!editing.value || leaving || (to && (isSettingsRoute(to) || to.path === route.path))) return false;
  return saving.value || removing.value ? 'busy' : dirty() || Boolean(jsonDialog.value?.hasUnsavedWork());
}, { message: 'itemForm.discardChanges', unload: true });
useKeyboardInset();
// The saved item is now the form's baseline, and its revision the one a conditional save expects.
function committed(item) {
  if (expectedRevision.value) expectedRevision.value = item.edit_revision;
  if (editIdentity.value) editIdentity.value = { ...editIdentity.value, revision: item.edit_revision };
  // The saved relation changes are now the item's relation set.
  if (relationSet.value?.complete && pendingRelationCount.value) {
    const items = relatedItems.value;
    relationSet.value = { ...relationSet.value, total: items.length, items };
  }
  pendingRelations.value = { add: [], remove: [] };
  baseline.value = JSON.stringify(editValues());
}

/*
  Every way of opening the form ends in one draft: the item being edited, a pending AI suggestion,
  a template chosen through ?template=<id>, or an item duplicated through ?duplicate=<id>. A new item
  never keeps a link to its template or source item. A duplicate copies only the draft values: its
  container, photos, and identity stay with the source item, so it starts top-level and without photos.
*/
async function loadDraft() {
  if (editing.value) {
    const item = await api(`/api/items/${route.params.id}`);
    form.parent_item_id = item.parent_item_id;
    itemId.value = item.id; parent.value = item.parent; itemLifecycle.value = item.lifecycle_status;
    savedSourceUrl.value = item.source_url || '';
    editIdentity.value = {
      id: item.id, uuid: item.uuid, revision: item.edit_revision, schema: item.edit_schema,
      categoryId: item.category_id, categoryName: item.category_name
    };
    stored.value = {
      parent: item.parent,
      effective: { location: item.effective_location, detail: item.effective_location_detail },
      own: { location: item.location, detail: item.location_detail }
    };
    photos.value = item.photos.map(savedPhoto);
    savedOrder.value = item.photos.map(photo => photo.id);
    // Without the relation set, Edit as JSON neither shows nor accepts relations; the form still works.
    try {
      relationSet.value = await api(`/api/items/${item.id}/relation-set`);
    } catch {
      relationSet.value = null;
    }
    return draftFromItem(item);
  }
  const pending = takePendingAiDraft();
  if (pending) {
    aiDraft.value = pending.draft;
    photoWarning.value = pending.photoWarning;
    photos.value = pending.photo ? [selectedPhoto(pending.photo)] : [];
    return pending.draft;
  }
  if (route.query.template) {
    // A template that cannot be used, such as one whose category was deleted, leaves a blank form.
    try {
      templateDraft.value = await api(`/api/item-templates/${encodeURIComponent(route.query.template)}/item-draft`);
    } catch (e) {
      error.value = e.message;
    }
    return templateDraft.value;
  }
  if (route.query.duplicate) {
    // A source item that no longer exists leaves a blank form, like an unusable template.
    try {
      duplicateSource.value = await api(`/api/items/${encodeURIComponent(route.query.duplicate)}`);
    } catch (e) {
      error.value = e.message;
    }
    return duplicateSource.value && draftFromItem(duplicateSource.value);
  }
  return null;
}
onMounted(async () => {
  try {
    await start(await loadDraft());
    categoriesLoaded.value = true;
    baseline.value = JSON.stringify(editValues());
    cleanState.value = formState();
  } catch (e) { error.value = e.message; }
  if (route.query.edit === 'json' && editIdentity.value && categoriesLoaded.value) jsonOpen.value = true;
  // ?import=url opens the URL import as soon as the form is ready, from Add item or Item details;
  // ?import=refresh opens Refresh from Source for an item with a saved Source URL.
  await loadCapabilities();
  if (capabilities.urlImport && route.query.import === 'url') openImport(false);
  if (capabilities.urlImport && route.query.import === 'refresh' && savedSourceUrl.value) openImport(true);
  if (capabilities.ai.enabled && route.query.translate === 'item' && categoriesLoaded.value) translateOpen.value = true;
});
</script>

<template>
  <div
    class="form-card"
    :class="{ 'app-item-edit-form': editing }"
  >
    <PageHeader :title="editing ? $t('itemForm.editTitle') : (aiDraft ? $t('itemForm.reviewTitle') : $t('items.add'))">
      <template #actions>
        <button
          v-if="editIdentity"
          type="button"
          class="btn"
          @click="jsonNotice = ''; jsonOpen = true"
        >
          {{ $t('editJson.action') }}
        </button>
        <button
          v-if="capabilities.ai.enabled"
          type="button"
          class="btn"
          @click="translateNotice = ''; translateOpen = true"
        >
          {{ $t('translateItem.action') }}
        </button>
        <button
          v-if="capabilities.urlImport && savedSourceUrl"
          type="button"
          class="btn"
          @click="openImport(true)"
        >
          {{ $t('urlImport.refreshAction') }}
        </button>
        <button
          v-if="capabilities.urlImport"
          type="button"
          class="btn"
          @click="openImport(false)"
        >
          {{ $t('urlImport.fillAction') }}
        </button>
      </template>
    </PageHeader>
    <div
      v-if="importNotice"
      class="alert alert-info"
      role="status"
    >
      {{ importNotice }}
    </div>
    <div
      v-if="jsonNotice"
      class="alert alert-info"
      role="status"
    >
      {{ jsonNotice }}
    </div>
    <section
      v-if="pendingRelationCount"
      class="alert alert-info"
      aria-labelledby="item-form-relations-title"
    >
      <h2
        id="item-form-relations-title"
        class="h4 mb-1"
      >
        {{ $t('editJson.relations.pendingTitle', pendingRelationCount) }}
      </h2>
      <p class="mb-1">
        {{ $t('editJson.relations.pendingHelp') }}
      </p>
      <ul class="mb-0">
        <li
          v-for="item in pendingRelations.add"
          :key="`add-${item.uuid}`"
        >
          {{ $t('editJson.relations.add', { name: item.name }) }}
        </li>
        <li
          v-for="item in pendingRelations.remove"
          :key="`remove-${item.uuid}`"
        >
          {{ $t('editJson.relations.remove', { name: item.name }) }}
        </li>
      </ul>
    </section>
    <div
      v-if="translateNotice"
      class="alert alert-info"
      role="status"
    >
      {{ translateNotice }}
    </div>
    <div
      v-if="aiDraft"
      class="alert alert-info"
      role="status"
    >
      {{ $t('itemForm.reviewNotice') }}
      <span v-if="aiDraft.confidence !== null">{{ $t('itemForm.confidence', { percent: Math.round(aiDraft.confidence * 100) }) }}</span>
      <ul
        v-if="aiDraft.warnings?.length"
        class="mb-0 mt-2"
      >
        <li
          v-for="warning in aiDraft.warnings"
          :key="warning"
        >
          {{ warning }}
        </li>
      </ul>
    </div>
    <div
      v-if="templateDraft"
      class="alert alert-info"
      role="status"
    >
      {{ $t('itemForm.templateNotice', { name: templateDraft.templateName }) }}
    </div>
    <div
      v-if="templateDraft?.ignoredFieldCount"
      class="alert alert-warning"
      role="alert"
    >
      {{ $t('templates.ignoredFields') }}
    </div>
    <div
      v-if="duplicateSource"
      class="alert alert-info"
      role="status"
    >
      {{ $t('itemForm.duplicateNotice', { name: duplicateSource.name }) }}
    </div>
    <div
      v-if="photoWarning"
      class="alert alert-warning"
      role="alert"
    >
      {{ photoWarning }}
    </div>
    <div
      v-if="categoriesLoaded && !categories.length"
      class="alert alert-warning"
      role="alert"
    >
      {{ $t('itemForm.noCategories') }} <RouterLink to="/categories">
        {{ $t('itemForm.manageCategories') }}
      </RouterLink>
    </div>
    <div
      v-if="error"
      ref="errorBox"
      class="alert alert-danger"
      role="alert"
    >
      {{ error }}
    </div>
    <form
      :id="formId"
      class="card"
      data-tour="item-form"
      @submit.prevent="save"
    >
      <div class="card-body">
        <ItemDraftFields
          v-model:form="form"
          :categories="categories"
          :fields="fields"
          :duplicate="Boolean(duplicateSource)"
          :quantity-suggestion="aiDraft?.quantitySuggestion"
          :translatable="capabilities.ai.enabled"
        >
          <div
            class="mb-3"
            data-tour="item-parent"
          >
            <label class="form-label">{{ $t('items.fields.storedInside') }}</label>
            <div
              v-if="parent"
              class="d-flex align-items-center gap-2 mb-2"
            >
              <span class="badge bg-blue-lt">{{ parent.name }}</span><button
                type="button"
                class="btn btn-link btn-sm p-0"
                @click="selectParent(null)"
              >
                {{ $t('common.clear') }}
              </button>
            </div>
            <div class="input-group">
              <input
                v-model="parentSearch"
                data-tour="item-parent-search"
                class="form-control"
                :placeholder="$t('itemForm.parentPlaceholder')"
                @keydown.enter.prevent="searchParents"
              ><button
                type="button"
                class="btn btn-outline-secondary"
                @click="searchParents"
              >
                {{ $t('common.search') }}
              </button>
            </div>
            <ul
              v-if="parentResults.length"
              data-tour="item-parent-results"
              class="list-group mt-2"
            >
              <li
                v-for="candidate in parentResults"
                :key="candidate.id"
                class="list-group-item list-group-item-action d-flex justify-content-between"
                role="button"
                @click="selectParent(candidate)"
              >
                <span>{{ candidate.name }}</span><small class="text-secondary">{{ candidate.category_name }}</small>
              </li>
            </ul>
            <div class="form-text">
              {{ $t('itemForm.parentHelp') }}
            </div>
          </div>
          <fieldset
            v-if="detaching"
            class="alert alert-warning d-block"
          >
            <legend class="alert-title fs-4">
              {{ $t('itemForm.detach.title') }}
            </legend>
            <p class="mb-2">
              {{ $t('itemForm.detach.help', { name: stored.parent.name }) }}
            </p>
            <label
              v-for="option in placementOptions"
              :key="option.value"
              class="form-check"
            >
              <input
                class="form-check-input"
                type="radio"
                name="item-placement"
                :value="option.value"
                :checked="placement === option.value"
                required
                @change="choosePlacement(option.value)"
              >
              <span class="form-check-label text-break">{{ option.label }}</span>
            </label>
          </fieldset>
        </ItemDraftFields>
        <hr>
        <h2 class="card-title mb-3">
          {{ $t('photos.title') }}
        </h2>
        <ol
          v-if="photos.length"
          class="list-unstyled d-flex flex-wrap gap-3 mb-3"
          :aria-label="$t('photos.title')"
        >
          <li
            v-for="(photo, index) in photos"
            :key="photo.key"
            class="app-photo-tile"
          >
            <div class="app-photo-tile-frame">
              <img
                :src="photo.url"
                :alt="photo.name"
              >
              <span
                v-if="index === 0"
                class="badge bg-yellow text-yellow-fg app-photo-tile-badge"
              >
                <IconStarFilled
                  :size="12"
                  aria-hidden="true"
                />
                {{ $t('photos.cover') }}
              </span>
              <span
                v-if="photo.file"
                class="badge bg-blue text-blue-fg app-photo-tile-badge app-photo-tile-badge-end"
              >{{ $t('itemForm.unsavedPhoto') }}</span>
            </div>
            <div class="d-flex justify-content-between gap-1 mt-1">
              <button
                :id="`${photo.key}-left`"
                type="button"
                class="btn btn-icon app-photo-tile-action"
                :disabled="index === 0"
                :title="$t('photos.moveLeft')"
                :aria-label="$t('itemForm.movePhotoLeft', { name: photo.name })"
                @click="movePhoto(index, index - 1)"
              >
                <IconChevronLeft
                  :size="18"
                  aria-hidden="true"
                />
              </button>
              <button
                v-if="index > 0"
                type="button"
                class="btn btn-icon app-photo-tile-action"
                :title="$t('photos.makeCover')"
                :aria-label="$t('itemForm.makeCover', { name: photo.name })"
                @click="movePhoto(index, 0)"
              >
                <IconStar
                  :size="18"
                  aria-hidden="true"
                />
              </button>
              <button
                :id="`${photo.key}-right`"
                type="button"
                class="btn btn-icon app-photo-tile-action"
                :disabled="index === photos.length - 1"
                :title="$t('photos.moveRight')"
                :aria-label="$t('itemForm.movePhotoRight', { name: photo.name })"
                @click="movePhoto(index, index + 1)"
              >
                <IconChevronRight
                  :size="18"
                  aria-hidden="true"
                />
              </button>
              <button
                :id="`${photo.key}-delete`"
                type="button"
                class="btn btn-icon btn-outline-danger app-photo-tile-action"
                :title="$t('photos.delete')"
                :aria-label="$t('itemForm.deletePhoto', { name: photo.name })"
                @click="removePhoto(photo)"
              >
                <IconTrash
                  :size="18"
                  aria-hidden="true"
                />
              </button>
            </div>
          </li>
        </ol>
        <input
          class="form-control"
          type="file"
          data-tour="item-photos"
          :aria-label="$t('itemForm.addPhotos')"
          accept="image/*"
          multiple
          @change="addPhotos"
        >
        <div class="form-text">
          {{ photoHelp }}
        </div>
      </div>
      <!-- Over the list the actions belong to the dialog's fixed footer; Save submits this same form. -->
      <Teleport
        :to="overlay?.footer.value"
        :disabled="!overlay"
      >
        <div
          class="d-flex flex-wrap gap-2 justify-content-end app-item-form-actions"
          :class="overlay ? 'modal-footer' : 'card-footer'"
        >
          <button
            type="button"
            class="btn btn-outline-secondary"
            :disabled="editing && (saving || removing > 0)"
            @click="cancel"
          >
            {{ $t('common.cancel') }}
          </button><button
            class="btn btn-primary"
            data-tour="item-save"
            :form="formId"
            :disabled="saving || removing > 0 || !categories.length"
          >
            {{ saving ? $t('common.saving') : $t('itemForm.save') }}
          </button>
        </div>
      </Teleport>
    </form>
    <ItemDialogLayer v-if="importOpen">
      <UrlImportDialog
        :form="form"
        :categories="categories"
        :fields="fields"
        :editing="editing"
        :refresh-url="refreshing ? savedSourceUrl : ''"
        :photo-slots="photoSlots"
        @apply="applyImport"
        @close="importOpen = false"
      />
    </ItemDialogLayer>
    <ItemDialogLayer v-if="jsonOpen">
      <ItemEditJsonDialog
        ref="jsonDialog"
        :form="form"
        :fields="fields"
        :identity="editIdentity"
        :baseline="baseline"
        :relations="relatedItems"
        :relation-set="relationSet"
        @apply="applyJsonEdit"
        @close="jsonOpen = false"
      />
    </ItemDialogLayer>
    <ItemDialogLayer v-if="translateOpen">
      <TranslateItemDialog
        :form="form"
        :fields="fields"
        @apply="applyItemTranslation"
        @close="translateOpen = false"
      />
    </ItemDialogLayer>
  </div>
</template>
