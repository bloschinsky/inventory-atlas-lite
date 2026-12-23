<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import {
  IconArrowBackUp, IconCamera, IconChevronDown, IconChevronLeft, IconChevronRight, IconPhoto, IconPhotoPlus, IconRefresh, IconReplace, IconStar,
  IconStarFilled, IconTrash, IconWorld, IconWorldDownload
} from '@tabler/icons-vue';
import { ApiError, api, apiBlob } from '../api.js';
import { translateError } from '../i18n/index.js';
import { CONDITION_GRADES_BEST_FIRST } from '../conditionGrades.js';
import ColorPicker from './ColorPicker.vue';
import LocationAutocomplete from './LocationAutocomplete.vue';
import QuantityInput from './QuantityInput.vue';
import BatchPhotoAssignment from './BatchPhotoAssignment.vue';
import InventorySchemaExport from './InventorySchemaExport.vue';
import {
  MAX_BATCH_ITEMS, hasDraftErrors, itemImportDocument, itemImportTemplate, parseItemImportDocumentWithPhotos,
  reviewItemDraft
} from '../../../shared/itemImport.js';
import {
  BATCH_PHOTO_TYPES, MAX_BATCH_PHOTOS, MAX_BATCH_PHOTO_TOTAL_BYTES, MAX_PHOTOS_PER_BATCH_ITEM, batchPhotoLimitError
} from '../../../shared/batchPhotos.js';
import { withSourceKeys } from '../../../shared/importPhotoSources.js';
import { AppError } from '../../../shared/appError.js';
import {
  batchCreateOptions, byFileName, carryPhotos, draftMatchKey, draftSignature, photoAdditionError, trayAdditionError, withoutDuplicateFiles
} from '../batchPhotoAssignments.js';
import {
  canLoad, decodeSlot, decoderBusy, detachedPhoto, downloadSlot, isSlot, reconcileSources, sourceHost, sourceSlots, useDecoder
} from '../batchPhotoSources.js';
import { verifyImageInBrowser } from '../demo/imageVerifier.js';

const props = defineProps({
  categories: { type: Array, required: true },
  // Preselects the category the item list is filtered by; the user can still pick another one.
  initialCategoryId: { type: [Number, String], default: '' }
});
const emit = defineEmits(['close', 'created']);
const { t } = useI18n();
// The list opens in a new tab, so the drafts here stay as they are while it is checked.
const itemsListHref = useRouter().resolve('/items').href;

const currencies = Intl.supportedValuesOf('currency');
const photoAccept = BATCH_PHOTO_TYPES.join(',');

const categoryId = ref(props.initialCategoryId);
const fields = ref([]);
const source = ref('');
/*
  The previewed drafts, each an entry with a client id that never changes: { id, draft, categoryId,
  signature, matchKey, photos, sourceList, dismissed, open, photoError }. Vue keys, control ids, and photos follow the id, never the position.
  `sourceList` holds the image sources its document listed and `dismissed` those the user removed (reconcileSources).
  `held` keeps the entries of the last preview while the JSON is edited, so their photos can return.
*/
const entries = ref(null);
const held = ref([]);
const pendingPreview = ref(null);
const error = ref('');
const saving = ref(false);
// The last create may or may not have reached the database: another try needs an explicit check first.
const uncertain = ref(false);
const checkedList = ref(false);
const dragTarget = ref(null);
const editor = ref(null);
/*
  Batch Photo Assignment: `tray` holds the photos chosen for the batch but not assigned to a draft,
  as { key, file, url } like a draft's photos, in their shown order. They are never sent: Create waits
  until each one is assigned or discarded. The panel is shown on request and whenever the tray holds a photo.
*/
const tray = ref([]);
const trayError = ref('');
const trayNotice = ref('');
/*
  A selection whose files are being compared with the held ones before they join the tray. Only one
  is checked at a time, and while it is, every control that changes the batch is locked like during a
  create, so the comparison never decides against a photo that changed meanwhile. Cancel stays
  available and stops the check.
*/
const checking = ref(false);
const locked = computed(() => saving.value || checking.value);
const assignOpen = ref(false);
const showAssignment = computed(() => assignOpen.value || tray.value.length > 0 || checking.value);
let nextId = 0;

const category = computed(() => props.categories.find(c => c.id === categoryId.value) || null);

// The selected category is authoritative: its current fields drive the template, parsing, and review.
async function loadFields() {
  fields.value = [];
  if (!category.value) return;
  try {
    fields.value = await api(`/api/categories/${category.value.id}/fields`);
  } catch (loadError) {
    error.value = loadError.message;
  }
}
watch(categoryId, loadFields, { immediate: true });

// Recalculated on every edit or removal, so the inline errors always describe the current batch.
const reviews = computed(() => new Map((entries.value ?? []).map(entry => [entry.id, reviewItemDraft(entry.draft, fields.value)])));
const review = entry => reviews.value.get(entry.id);
const invalid = entry => hasDraftErrors(review(entry));
const invalidCount = computed(() => (entries.value ?? []).filter(invalid).length);
const allPhotos = computed(() => (entries.value ?? []).flatMap(entry => entry.photos));
// Every file the dialog holds, assigned or not, including the drafts held while the JSON is edited:
// the batch limits bound all of them.
const heldFiles = computed(() => [...allPhotos.value, ...held.value.flatMap(entry => entry.photos), ...tray.value]
  .filter(photo => photo.file).map(photo => photo.file));
/*
  Image sources of the document that are not local photos yet (batchPhotoSources.js). Create waits
  until every one is loaded, replaced with a local file, or removed. Web addresses are downloaded only
  after Load images or a slot's own Load button; `loads` holds the cancel of each running download.
*/
const slots = computed(() => allPhotos.value.filter(isSlot));
const webSlots = computed(() => slots.value.filter(canLoad));
const webHosts = computed(() => [...new Set(webSlots.value.map(sourceHost).filter(Boolean))]);
const loadingCount = computed(() => slots.value.filter(photo => photo.status === 'loading').length);
const loads = new Map();
/*
  A source that is not loaded yet already has its place in the batch: it counts toward the photo
  limits like a file of no size, so loading it never takes the batch past what the server takes.
*/
const pendingSlotsExcept = key => slots.value.filter(photo => photo.key !== key).map(() => ({ size: 0 }));
const budget = computed(() => [...heldFiles.value, ...pendingSlotsExcept(null)]);
/*
  The photo counts the server takes, over everything the preview holds: a draft's photos and sources
  (a new preview may give a document's sources to a draft that already has photos) and the whole batch
  with the unassigned photos. Nothing over a limit is hidden or dropped: it stays on its draft with the
  refusal, for the user to remove or unassign photos, and Create waits.
*/
const entryLimitError = entry => (entry.photos.length > MAX_PHOTOS_PER_BATCH_ITEM
  ? new AppError('BATCH_PHOTOS_TOO_MANY_FOR_ITEM', { index: position(entry), max: MAX_PHOTOS_PER_BATCH_ITEM }) : null);
const batchCountError = computed(() => (allPhotos.value.length + tray.value.length > MAX_BATCH_PHOTOS
  ? new AppError('BATCH_PHOTOS_TOO_MANY', { max: MAX_BATCH_PHOTOS }) : null));
const overLimit = computed(() => !!batchCountError.value || (entries.value ?? []).some(entryLimitError));
/*
  Decodes and downloads belong to one preview. `generation` changes whenever a preview is shown or
  left and when the dialog closes, which stops the bulk work of the previous one; every decode or
  download has its own `job` on its slot and settles only that slot, while it still waits for it.
*/
let generation = 0;
let jobs = 0;
const summary = computed(() => {
  const count = t('batchItems.count', entries.value.length);
  if (!invalidCount.value) return t('batchItems.summary', { count });
  return t('batchItems.summaryInvalid', { count, invalid: t('batchItems.invalid', invalidCount.value) });
});
const photoSummary = computed(() => t('batchItems.photoCoverage', {
  covered: entries.value.filter(entry => entry.photos.length).length,
  total: entries.value.length,
  photos: t('batchItems.photoCount', allPhotos.value.length)
}));

// A photo leaves the dialog: its preview is released, and the download of a source is cancelled.
function releasePhoto(photo) {
  if (photo.url) URL.revokeObjectURL(photo.url);
  loads.get(photo.key)?.abort();
  loads.delete(photo.key);
}
const releasePhotos = list => list.forEach(entry => entry.photos.forEach(releasePhoto));
/*
  Photos that are not discarded on purpose go back to the tray, where they wait for a decision. A source
  that is no local photo yet cannot wait there; it is still named by the document it came from.
*/
const toTray = list => {
  const photos = list.flatMap(entry => entry.photos);
  photos.filter(isSlot).forEach(releasePhoto);
  tray.value = [...tray.value, ...photos.filter(photo => !isSlot(photo)).map(detachedPhoto)];
};

// A valid draft starts folded so a long batch can be checked quickly; a draft that needs attention starts open.
// Its identity for a later preview is what the document said, taken before any edit in the preview.
const newEntry = draft => {
  const entry = {
    id: nextId++, draft, categoryId: category.value.id, signature: draftSignature(draft), matchKey: draftMatchKey(draft.name),
    photos: [], sourceList: [], dismissed: [], open: false, photoError: ''
  };
  entry.open = hasDraftErrors(reviewItemDraft(draft, fields.value));
  return entry;
};

// Shows a new preview with the reconciled photos of each draft (`plans`, by position of `next`).
function showPreview(next, plans) {
  generation += 1;
  next.forEach((entry, index) => {
    const { photos, sourceList, dismissed, dropped } = plans[index];
    Object.assign(entry, { photos, sourceList, dismissed });
    dropped.forEach(releasePhoto);
  });
  held.value = [];
  pendingPreview.value = null;
  entries.value = next;
  decodeSources();
}

/*
  A new preview keeps the photos of the previous one on its own only where the draft is unambiguously
  the same (batchPhotoAssignments.js). Otherwise it stops and asks: photos of a changed item with a
  unique name move only when the user keeps them, and no photo is discarded without confirmation.
  The image sources of a carried draft are reconciled with its new list (reconcileSources): a loaded
  photo whose source the document no longer lists is `stale` and part of the same question.
*/
/*
  Preparing a preview hashes every Base64 source (withSourceKeys), in bounded pieces with a pause after
  each. Only one preparation runs at a time: Preview is busy until it ends, and a click that arrives
  before the button shows it is ignored. An edit of the JSON or the category and a closed dialog stop it
  before its next piece, so Cancel stays responsive and obsolete work reads nothing more.
*/
let previewRun = 0;
let preparation = false;
const preparing = ref(false);
const yieldToPage = () => new Promise(resolve => setTimeout(resolve));
async function preview() {
  if (preparation) return;
  preparation = true;
  preparing.value = true;
  error.value = '';
  pendingPreview.value = null;
  const run = ++previewRun;
  const obsolete = () => run !== previewRun || unmounted;
  let parsed;
  let sources;
  try {
    parsed = parseItemImportDocumentWithPhotos(source.value, { categoryName: category.value.name, fields: fields.value });
    sources = await withSourceKeys(parsed.photoSources, { pause: yieldToPage, stopped: obsolete });
  } catch (parseError) {
    if (!obsolete()) error.value = translateError(parseError);
    return;
  } finally {
    preparation = false;
    preparing.value = false;
  }
  // An edit of the JSON, a closed dialog, or a shown preview meanwhile makes this one obsolete.
  if (!sources || obsolete() || entries.value) return;
  const next = parsed.drafts.map(newEntry);
  const slotsOf = next.map((_entry, index) => sourceSlots(sources[index], { position: index + 1, nextKey: () => `p${photoKey++}`, demo: __DEMO__ }));
  const { assigned, from, byName, lost } = carryPhotos(held.value, next);
  const plans = next.map((_entry, index) => reconcileSources({ carried: assigned[index], previous: from[index], slots: slotsOf[index] }));
  const kept = byName.map(({ index, entry }) => reconcileSources({ carried: entry.photos, previous: entry, slots: slotsOf[index] }));
  const stale = plans.flatMap(plan => plan.stale);
  const keptStale = kept.flatMap(plan => plan.stale);
  if (lost.length || byName.length || stale.length) pendingPreview.value = { next, plans, byName, kept, lost, stale, keptStale };
  else showPreview(next, plans);
}
/*
  `keep` moves the photos of changed items to the draft with the same name, reconciled with its
  sources. Everything else listed, stale source photos included, is discarded, or with
  `keepUnassigned` moved to the unassigned photos of the tray.
*/
function confirmPreview(keep, keepUnassigned = false) {
  const { next, plans, byName, kept, lost, stale } = pendingPreview.value;
  const rest = [...lost, { photos: stale }];
  byName.forEach(({ index, entry }, at) => {
    if (keep) {
      plans[index] = kept[at];
      rest.push({ photos: kept[at].stale });
    } else rest.push(entry);
  });
  if (keepUnassigned) toTray(rest);
  else releasePhotos(rest);
  showPreview(next, plans);
}
// The decision belongs to the document it was asked about: any change of the JSON or the category withdraws it.
watch([source, categoryId], () => {
  pendingPreview.value = null;
  previewRun += 1;
});
const photoTotal = list => list.reduce((sum, entry) => sum + entry.photos.length, 0);

function insertTemplate() {
  const current = source.value.trim();
  if (current && !confirm(t('batchItems.confirmReplace'))) return;
  source.value = JSON.stringify(itemImportTemplate(category.value, fields.value), null, 2);
  nextTick(() => editor.value?.focus());
}
// The original document stays available, so it can be corrected and previewed again; the drafts and
// their photos are held until that preview decides which of them still match. An uncertain create
// stays uncertain: a new preview does not prove that the earlier batch was not created.
function backToInput() {
  // Running decodes and downloads stop, bulk loading too; their sources wait again for the next preview.
  generation += 1;
  for (const entry of entries.value) {
    entry.photos = entry.photos.map(photo => {
      if (photo.status !== 'loading') return photo;
      releasePhoto(photo);
      return { ...photo, status: 'pending', job: null, error: null };
    });
  }
  held.value = entries.value;
  entries.value = null;
  error.value = '';
  nextTick(() => editor.value?.focus());
}
// Removing a proposed item only changes this draft; nothing has been written yet. Its photos are not
// lost and never go to another draft: they become unassigned photos in the tray.
function removeEntry(entry) {
  toTray([entry]);
  entries.value = entries.value.filter(candidate => candidate !== entry);
}
const position = entry => entries.value.indexOf(entry) + 1;
const setAllOpen = open => entries.value.forEach(entry => { entry.open = open; });

let photoKey = 0;
function addPhotos(entry, files) {
  const list = Array.from(files ?? []);
  if (!list.length) return;
  const refusal = photoAdditionError(list, { current: entry.photos, batch: budget.value, position: position(entry) });
  entry.photoError = refusal ? translateError(refusal) : '';
  if (refusal) return;
  entry.photos = [...entry.photos, ...list.map(newPhoto)];
}
const newPhoto = file => ({ key: `p${photoKey++}`, file, url: URL.createObjectURL(file) });
function onFileInput(entry, event) {
  addPhotos(entry, event.target.files);
  // The same file can be chosen again after it was removed.
  event.target.value = '';
}
function replacePhoto(entry, index, event) {
  const [file] = event.target.files ?? [];
  event.target.value = '';
  if (!file) return;
  const replaced = entry.photos[index];
  const others = [...heldFiles.value.filter(held => held !== replaced.file), ...pendingSlotsExcept(replaced.key)];
  const refusal = photoAdditionError([file], { current: [], batch: others, position: position(entry) });
  entry.photoError = refusal ? translateError(refusal) : '';
  if (refusal) return;
  releasePhoto(replaced);
  // A local file that replaces a source stands for it, so a new preview of the same document does not add the source again.
  entry.photos = entry.photos.map((photo, at) => (at === index ? { ...newPhoto(file), occurrence: replaced.occurrence } : photo));
}
// Focus follows the moved photo, so the arrows can be pressed again from the keyboard.
async function movePhoto(entry, index, target) {
  const list = [...entry.photos];
  const [photo] = list.splice(index, 1);
  list.splice(target, 0, photo);
  entry.photos = list;
  await nextTick();
  const control = document.getElementById(`${photoControlId(entry, photo)}-${target < index ? 'left' : 'right'}`);
  (control && !control.disabled ? control : document.getElementById(`${photoControlId(entry, photo)}-remove`))?.focus();
}
// A source the user removed stays removed in later previews while the document still lists it.
const dismiss = (entry, photo) => {
  if (photo.occurrence) entry.dismissed = [...entry.dismissed, photo.occurrence];
};
function removePhoto(entry, index) {
  releasePhoto(entry.photos[index]);
  dismiss(entry, entry.photos[index]);
  entry.photos = entry.photos.filter((_photo, at) => at !== index);
  entry.photoError = '';
}

/*
  Image sources. A slot is found again by its key whenever a decode or download ends, because by then
  it may have been moved, replaced, or removed, or the preview may have been left or closed: a result
  is kept only for the slot that still waits for that very job (`ownSlot`), and nothing is created
  for any other. Updates replace the photo object, so Vue sees them.
*/
function updateSlot(key, change) {
  const entry = entries.value?.find(candidate => candidate.photos.some(photo => photo.key === key && isSlot(photo)));
  if (!entry) return false;
  entry.photos = entry.photos.map(photo => (photo.key === key ? { ...photo, ...change } : photo));
  return true;
}
const findSlot = key => entries.value?.flatMap(entry => entry.photos).find(photo => photo.key === key && isSlot(photo));
const ownSlot = (key, job) => {
  const slot = findSlot(key);
  return !unmounted && slot?.status === 'loading' && slot.job === job ? slot : null;
};
const startJob = key => {
  jobs += 1;
  updateSlot(key, { status: 'loading', error: null, job: jobs });
  return jobs;
};
const settleSlot = (key, job, change) => ownSlot(key, job) && updateSlot(key, { ...change, job: null });
/*
  A resolved source joins the batch as an ordinary photo, within the same batch limits as a chosen
  file. The held files do not change while the tray compares a selection with them: a result that
  arrives meanwhile waits until the comparison has ended, and is then checked again.
*/
async function resolveSlot(key, job, file) {
  await afterCheck();
  if (!ownSlot(key, job)) return;
  const refusal = batchPhotoLimitError([...heldFiles.value, ...pendingSlotsExcept(key), file]);
  if (refusal) return settleSlot(key, job, { status: 'error', error: refusal });
  const entry = entries.value.find(candidate => candidate.photos.some(photo => photo.key === key));
  entry.photos = entry.photos.map(photo => (photo.key === key ? { key, file, url: URL.createObjectURL(file), occurrence: photo.occurrence } : photo));
}
const sourceError = failure => (failure?.code ? { code: failure.code, params: failure.params ?? {} } : { code: 'BATCH_PHOTO_SOURCE_CONNECTION_FAILED', params: {} });

/*
  Base64 sources are decoded in this browser when the preview opens, one at a time so the page stays
  responsive and at most one bitmap is held. The decoder is shared by the whole page (decoderBusy,
  useDecoder): a decode whose preview was left, or whose dialog was closed, keeps it until that decode
  really ends, and only then may the next one start. After waiting, the slot is chosen again.
*/
async function decodeSources() {
  const run = generation;
  const current = () => run === generation && !unmounted;
  while (current()) {
    await yieldToPage();
    while (decoderBusy()) await decoderBusy();
    const slot = current() ? nextBase64() : null;
    if (!slot) return;
    const job = startJob(slot.key);
    const work = useDecoder(() => decodeSlot(slot, verifyImageInBrowser));
    try {
      await resolveSlot(slot.key, job, await work);
    } catch (failure) {
      settleSlot(slot.key, job, { status: 'error', error: sourceError(failure) });
    }
  }
}
const nextBase64 = () => slots.value.find(photo => photo.source.kind === 'base64' && photo.status === 'pending');

// Downloads one web address through the server's resolver; only ever started by the user.
async function loadSource(key) {
  const slot = findSlot(key);
  if (!slot || !canLoad(slot) || slot.status === 'loading') return;
  const controller = new AbortController();
  loads.set(key, controller);
  const job = startJob(key);
  try {
    const file = await downloadSlot(slot, apiBlob, controller.signal);
    if (!controller.signal.aborted) await resolveSlot(key, job, file);
  } catch (failure) {
    if (!controller.signal.aborted) settleSlot(key, job, { status: 'error', error: sourceError(failure) });
  } finally {
    if (loads.get(key) === controller) loads.delete(key);
  }
}
// Load images: every waiting or failed web address of this preview, two at a time.
async function loadAllSources() {
  const run = generation;
  const queue = webSlots.value.filter(photo => photo.status !== 'loading').map(photo => photo.key);
  const work = async () => {
    for (let key = queue.shift(); key && run === generation && !unmounted; key = queue.shift()) await loadSource(key);
  };
  await Promise.all([work(), work()]);
}
const photoName = photo => photo.file?.name ?? photo.name;
function slotStatus(photo) {
  if (photo.status === 'error') return translateError(photo.error);
  if (photo.status === 'loading') return t(photo.source.kind === 'url' ? 'batchPhotoSources.downloading' : 'batchPhotoSources.decoding');
  return photo.source.kind === 'url' ? t('batchPhotoSources.waiting', { host: sourceHost(photo) }) : t('batchPhotoSources.decoding');
}
// Unassign: the photo leaves the draft for the tray, from where it can go to another draft.
function unassignPhoto(entry, index) {
  dismiss(entry, entry.photos[index]);
  tray.value = [...tray.value, detachedPhoto(entry.photos[index])];
  entry.photos = entry.photos.filter((_photo, at) => at !== index);
  entry.photoError = '';
}

/*
  The tray's operations. Files already held anywhere in the dialog are skipped, not added twice; a
  file with the same name and size is compared by its bytes. Before any byte is read, the selection
  alone must pass the type, per-file size, and batch limits, so reads stay bounded. While the
  comparison runs the batch is locked (`checking`), and a closed dialog stops it and adds nothing.
  The limits are then checked for the files that are really new, so a duplicate near a full batch is
  only skipped.
*/
let unmounted = false;
let checkDone = null;
const afterCheck = async () => {
  while (checkDone) await checkDone;
};
async function addToTray(files) {
  if (locked.value) return;
  trayError.value = '';
  trayNotice.value = '';
  const early = trayAdditionError(files, []);
  if (early) {
    trayError.value = translateError(early);
    return;
  }
  checking.value = true;
  let finish;
  checkDone = new Promise(resolve => { finish = resolve; });
  try {
    const result = await withoutDuplicateFiles(files, heldFiles.value, { stopped: () => unmounted });
    if (!result || unmounted) return;
    const { fresh, duplicates } = result;
    if (duplicates.length) trayNotice.value = t('batchPhotoAssign.duplicatesSkipped', duplicates.length);
    if (!fresh.length) return;
    const refusal = trayAdditionError(fresh, budget.value);
    if (refusal) trayError.value = translateError(refusal);
    else tray.value = [...tray.value, ...fresh.map(newPhoto)];
  } finally {
    checking.value = false;
    checkDone = null;
    finish();
  }
}
const roomFor = entry => entry.photos.length < MAX_PHOTOS_PER_BATCH_ITEM;
// Moves one tray photo to the end of a draft's photos, so a draft that has a cover keeps it.
function assignPhoto({ photo, entry }) {
  trayNotice.value = '';
  if (!roomFor(entry)) {
    trayError.value = translateError(new AppError('BATCH_PHOTOS_TOO_MANY_FOR_ITEM', { index: position(entry), max: MAX_PHOTOS_PER_BATCH_ITEM }));
    return;
  }
  trayError.value = '';
  tray.value = tray.value.filter(candidate => candidate !== photo);
  entry.photos = [...entry.photos, photo];
}
// Applies a reviewed proposal; a pair whose photo or draft is no longer where it was is skipped.
function applyAssignment(pairs) {
  for (const pair of pairs) {
    if (tray.value.includes(pair.photo) && entries.value.includes(pair.entry) && roomFor(pair.entry)) assignPhoto(pair);
  }
}
/*
  Undo of the last applied proposal, given as photo keys and draft ids, so the panel never holds a
  removed photo: the photos still on the draft they were given to return to the front of the tray.
*/
function undoAssignment(pairs) {
  const back = [];
  for (const pair of pairs) {
    const entry = entries.value.find(candidate => candidate.id === pair.entry);
    const photo = entry?.photos.find(candidate => candidate.key === pair.photo);
    if (!photo) continue;
    entry.photos = entry.photos.filter(candidate => candidate !== photo);
    back.push(photo);
  }
  tray.value = [...back, ...tray.value];
}
function removeFromTray(photo) {
  releasePhoto(photo);
  tray.value = tray.value.filter(candidate => candidate !== photo);
}
function discardTray() {
  releasePhotos([{ photos: tray.value }]);
  tray.value = [];
  trayError.value = '';
  trayNotice.value = '';
}
const sortTray = () => { tray.value = [...tray.value].sort(byFileName); };

const hasFiles = event => Array.from(event.dataTransfer?.types ?? []).includes('Files');
function onDragOver(entry, event) {
  if (!hasFiles(event) || locked.value) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  dragTarget.value = entry.id;
}
function onDragLeave(entry, event) {
  if (dragTarget.value === entry.id && !event.currentTarget.contains(event.relatedTarget)) dragTarget.value = null;
}
function onDrop(entry, event) {
  if (!hasFiles(event) || locked.value) return;
  event.preventDefault();
  dragTarget.value = null;
  addPhotos(entry, event.dataTransfer.files);
}
/*
  An image pasted anywhere in a card becomes a photo of that card. A paste that also carries text into
  a text control stays a text paste, so copying from a web page into a field is never taken over.
*/
function onPaste(entry, event) {
  if (locked.value) return;
  const images = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'));
  if (!images.length) return;
  const textControl = event.target.closest?.('textarea, select, [contenteditable="true"], input:not([type="file"]):not([type="checkbox"]):not([type="radio"])');
  if (textControl && Array.from(event.clipboardData.types).includes('text/plain')) return;
  event.preventDefault();
  addPhotos(entry, images);
}

async function create() {
  if (locked.value || tray.value.length || slots.value.length || overLimit.value) return;
  saving.value = true;
  error.value = '';
  try {
    const created = await api('/api/items/batch', batchCreateOptions({
      categoryId: category.value.id,
      document: itemImportDocument(category.value.name, entries.value.map(entry => entry.draft)),
      entries: entries.value
    }));
    emit('created', { items: created, category: category.value });
  } catch (requestError) {
    /*
      Without an answer from the application (no connection, or a proxy's empty error page) the batch
      may have been created, and so may it after an unexpected server failure. The drafts stay, but
      another try waits until the list has been checked, so the same batch is not created twice. An
      application refusal with its own code is definite: nothing was written.
    */
    if (!(requestError instanceof ApiError) || ['REQUEST_FAILED', 'UNEXPECTED_ERROR'].includes(requestError.code)) {
      uncertain.value = true;
      checkedList.value = false;
    } else {
      error.value = requestError.message;
      const index = requestError.code === 'BATCH_ITEM_INVALID' ? requestError.params.index : null;
      if (index && entries.value[index - 1]) entries.value[index - 1].open = true;
    }
  } finally {
    saving.value = false;
  }
}

// Nothing can be closed or discarded while the batch is being created.
function close() {
  if (!saving.value) emit('close');
}

const inputId = (entry, name) => `batch-item-${entry.id}-${name}`;
const photoControlId = (entry, photo) => `batch-item-${entry.id}-${photo.key}`;
const draftTitle = entry => entry.draft.name.trim() || t('batchItems.unnamed');

const onKeydown = event => { if (event.key === 'Escape') close(); };
onMounted(() => {
  document.body.classList.add('modal-open');
  document.addEventListener('keydown', onKeydown);
});
// Cancel discards every local photo: the previews' object URLs are released with the dialog.
onBeforeUnmount(() => {
  unmounted = true;
  generation += 1;
  document.body.classList.remove('modal-open');
  document.removeEventListener('keydown', onKeydown);
  releasePhotos([...(entries.value ?? []), ...held.value, { photos: tray.value }]);
});
</script>

<template>
  <!-- Bootstrap's modal markup driven by Vue state, like the About dialog: no Bootstrap JavaScript. -->
  <div
    class="modal modal-blur d-block"
    role="dialog"
    aria-modal="true"
    aria-labelledby="batch-items-title"
    :aria-busy="saving"
    @click.self="close"
  >
    <div class="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable">
      <div class="modal-content">
        <div class="modal-header">
          <h2
            id="batch-items-title"
            class="modal-title"
          >
            {{ $t('batchItems.title') }}
            <span
              v-if="category"
              class="text-secondary"
            >{{ $t('batchFields.forCategory', { name: category.name }) }}</span>
          </h2>
          <button
            type="button"
            class="btn-close"
            :aria-label="$t('batchItems.close')"
            :disabled="saving"
            @click="close"
          />
        </div>
        <div class="modal-body">
          <div
            v-if="error"
            class="alert alert-danger"
            role="alert"
          >
            {{ error }}
          </div>
          <template v-if="!entries">
            <div
              v-if="pendingPreview"
              class="alert alert-warning"
              role="alert"
            >
              <p v-if="pendingPreview.byName.length">
                {{ $t('batchItems.photosChanged', {
                  photos: $t('batchItems.photoCount', photoTotal(pendingPreview.byName.map(match => match.entry))),
                  items: $t('batchItems.draftCount', pendingPreview.byName.length)
                }) }}
              </p>
              <p v-if="pendingPreview.stale.length || pendingPreview.keptStale.length">
                {{ $t('batchItems.photosStale', { photos: $t('batchItems.photoCount', pendingPreview.stale.length + pendingPreview.keptStale.length) }) }}
              </p>
              <p v-if="pendingPreview.lost.length">
                {{ $t('batchItems.photosUnmatched', {
                  photos: $t('batchItems.photoCount', photoTotal(pendingPreview.lost)),
                  items: $t('batchItems.draftCount', pendingPreview.lost.length)
                }) }}
              </p>
              <div class="btn-list">
                <button
                  v-if="pendingPreview.byName.length"
                  type="button"
                  class="btn btn-primary"
                  @click="confirmPreview(true)"
                >
                  {{ $t('batchItems.keepPhotosByName') }}
                </button>
                <button
                  type="button"
                  class="btn"
                  @click="confirmPreview(false, true)"
                >
                  {{ $t('batchItems.unassignPhotosAndPreview') }}
                </button>
                <button
                  type="button"
                  class="btn btn-warning"
                  @click="confirmPreview(false)"
                >
                  {{ $t('batchItems.discardPhotosAndPreview') }}
                </button>
                <button
                  type="button"
                  class="btn"
                  @click="pendingPreview = null"
                >
                  {{ $t('batchItems.keepEditing') }}
                </button>
              </div>
            </div>
            <div class="mb-3">
              <label
                class="form-label"
                for="batch-items-category"
              >{{ $t('items.fields.category') }}</label>
              <select
                id="batch-items-category"
                v-model="categoryId"
                class="form-select"
              >
                <option
                  value=""
                  disabled
                >
                  {{ $t('common.selectCategory') }}
                </option>
                <option
                  v-for="c in categories"
                  :key="c.id"
                  :value="c.id"
                >
                  {{ c.name }}
                </option>
              </select>
            </div>
            <p class="text-secondary">
              {{ $t('batchItems.intro', { max: MAX_BATCH_ITEMS }) }}
            </p>
            <textarea
              ref="editor"
              v-model="source"
              class="form-control font-monospace"
              rows="14"
              :aria-label="$t('batchItems.json')"
              spellcheck="false"
              :disabled="!category"
            />
            <div class="mt-2">
              <button
                type="button"
                class="btn btn-link link-secondary p-0"
                :disabled="!category"
                @click="insertTemplate"
              >
                {{ $t('common.insertTemplate') }}
              </button>
            </div>
            <InventorySchemaExport />
          </template>
          <template v-else>
            <div
              v-if="uncertain"
              class="alert alert-warning"
              role="alert"
            >
              <h3 class="alert-heading h4">
                {{ $t('batchItems.uncertainTitle') }}
              </h3>
              <p>{{ $t('batchItems.uncertainText') }}</p>
              <p>
                <a
                  :href="itemsListHref"
                  target="_blank"
                  rel="noopener"
                >{{ $t('batchItems.openItemsList') }}</a>
              </p>
              <label class="form-check mb-0">
                <input
                  v-model="checkedList"
                  class="form-check-input"
                  type="checkbox"
                >
                <span class="form-check-label">{{ $t('batchItems.uncertainChecked') }}</span>
              </label>
            </div>
            <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
              <p
                class="mb-0 me-auto"
                aria-live="polite"
              >
                <span :class="invalidCount ? 'text-danger' : 'text-secondary'">{{ summary }}</span>
                <span
                  v-if="entries.length"
                  class="text-secondary"
                >{{ ' ' + photoSummary }}</span>
              </p>
              <div
                v-if="entries.length"
                class="btn-list"
              >
                <button
                  type="button"
                  class="btn btn-sm"
                  :aria-expanded="showAssignment ? 'true' : 'false'"
                  :disabled="locked || tray.length > 0"
                  @click="assignOpen = !assignOpen"
                >
                  <IconPhotoPlus
                    :size="16"
                    class="me-1"
                    aria-hidden="true"
                  />
                  {{ $t('batchPhotoAssign.open') }}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  :disabled="locked"
                  @click="setAllOpen(true)"
                >
                  {{ $t('batchItems.expandAll') }}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  :disabled="locked"
                  @click="setAllOpen(false)"
                >
                  {{ $t('batchItems.collapseAll') }}
                </button>
              </div>
            </div>
            <section
              v-if="webSlots.length"
              class="alert alert-info"
              :aria-label="$t('batchPhotoSources.title')"
            >
              <!-- Tabler's .alert is a flex row: one block child keeps the heading, text, and button stacked. -->
              <div class="app-batch-source-consent">
                <h3 class="alert-heading h4">
                  {{ $t('batchPhotoSources.title') }}
                </h3>
                <p>{{ $t('batchPhotoSources.consent', { images: $t('batchPhotoSources.imageCount', webSlots.length), hosts: webHosts.join(', ') }) }}</p>
                <button
                  type="button"
                  class="btn btn-primary"
                  :disabled="locked || loadingCount > 0"
                  @click="loadAllSources"
                >
                  <span
                    v-if="loadingCount"
                    class="spinner-border spinner-border-sm me-2"
                    aria-hidden="true"
                  />
                  <IconWorldDownload
                    v-else
                    :size="16"
                    class="me-1"
                    aria-hidden="true"
                  />
                  {{ loadingCount ? $t('batchPhotoSources.loadingAll', loadingCount) : $t('batchPhotoSources.loadAll', webSlots.length) }}
                </button>
              </div>
            </section>
            <BatchPhotoAssignment
              v-if="showAssignment"
              :entries="entries"
              :tray="tray"
              :disabled="locked"
              :error="trayError"
              :notice="trayNotice"
              :checking="checking"
              @add="addToTray"
              @assign="assignPhoto"
              @remove="removeFromTray"
              @discard="discardTray"
              @sort="sortTray"
              @apply="applyAssignment"
              @undo="undoAssignment"
              @close="assignOpen = false"
            />
            <section
              v-for="entry in entries"
              :key="entry.id"
              class="card mb-3"
              :class="{ 'border-danger': invalid(entry), 'border-primary app-batch-drop': dragTarget === entry.id }"
              :aria-label="$t('batchItems.proposed', { n: position(entry) })"
              @dragover="onDragOver(entry, $event)"
              @dragleave="onDragLeave(entry, $event)"
              @drop="onDrop(entry, $event)"
              @paste="onPaste(entry, $event)"
            >
              <div class="card-header d-flex flex-wrap align-items-center gap-2">
                <div class="me-auto app-batch-heading">
                  <h3 class="card-title">
                    {{ $t('batchItems.item', { n: position(entry) }) }}
                  </h3>
                  <div class="text-secondary small text-truncate">
                    {{ draftTitle(entry) }} · {{ $t('batchItems.photoCount', entry.photos.length) }}
                  </div>
                </div>
                <span
                  v-if="invalid(entry)"
                  class="badge bg-red-lt"
                >{{ $t('batchItems.needsAttention') }}</span>
                <div class="btn-list flex-nowrap">
                  <button
                    type="button"
                    class="btn btn-sm app-touch-target"
                    :aria-expanded="entry.open ? 'true' : 'false'"
                    :aria-controls="inputId(entry, 'details')"
                    :aria-label="$t('batchItems.detailsOf', { n: position(entry) })"
                    :disabled="locked"
                    @click="entry.open = !entry.open"
                  >
                    <IconChevronDown
                      :size="16"
                      class="me-1 app-batch-chevron"
                      :class="{ 'app-batch-chevron-open': entry.open }"
                      aria-hidden="true"
                    />
                    {{ $t('batchItems.details') }}
                  </button>
                  <button
                    type="button"
                    class="btn btn-outline-danger btn-sm app-touch-target"
                    :aria-label="$t('batchItems.removeOf', { n: position(entry) })"
                    :disabled="locked"
                    @click="removeEntry(entry)"
                  >
                    {{ $t('common.remove') }}
                  </button>
                </div>
              </div>
              <fieldset
                class="card-body"
                :disabled="locked"
              >
                <div
                  class="app-batch-photos"
                  :class="{ 'mb-3': entry.open }"
                  role="group"
                  tabindex="0"
                  :aria-label="$t('batchItems.photosOf', { n: position(entry) })"
                  :aria-describedby="inputId(entry, 'photo-help')"
                >
                  <div class="d-flex flex-wrap align-items-center gap-2">
                    <span class="fw-medium me-2">{{ $t('photos.title') }}</span>
                    <label class="btn btn-sm app-touch-target app-file-button">
                      <IconPhotoPlus
                        :size="16"
                        class="me-1"
                        aria-hidden="true"
                      />
                      {{ $t('batchItems.addPhotos') }}
                      <input
                        class="visually-hidden"
                        type="file"
                        multiple
                        :accept="photoAccept"
                        :aria-label="$t('batchItems.addPhotosOf', { n: position(entry) })"
                        @change="onFileInput(entry, $event)"
                      >
                    </label>
                    <label class="btn btn-sm app-touch-target app-file-button">
                      <IconCamera
                        :size="16"
                        class="me-1"
                        aria-hidden="true"
                      />
                      {{ $t('batchItems.takePhoto') }}
                      <input
                        class="visually-hidden"
                        type="file"
                        :accept="photoAccept"
                        capture="environment"
                        :aria-label="$t('batchItems.takePhotoOf', { n: position(entry) })"
                        @change="onFileInput(entry, $event)"
                      >
                    </label>
                  </div>
                  <p
                    :id="inputId(entry, 'photo-help')"
                    class="form-hint mt-1 mb-0"
                  >
                    {{ $t('batchItems.photoHelp', { max: MAX_PHOTOS_PER_BATCH_ITEM, total: MAX_BATCH_PHOTO_TOTAL_BYTES / 1024 / 1024 }) }}
                  </p>
                  <div
                    v-if="entry.photoError"
                    class="text-danger small mt-1"
                    role="alert"
                  >
                    {{ entry.photoError }}
                  </div>
                  <div
                    v-if="entryLimitError(entry)"
                    class="text-danger small mt-1"
                    role="alert"
                  >
                    {{ translateError(entryLimitError(entry)) }}
                  </div>
                  <ol
                    v-if="entry.photos.length"
                    class="list-unstyled d-flex flex-column gap-2 mt-2 mb-0"
                    :aria-label="$t('batchItems.photosOf', { n: position(entry) })"
                  >
                    <li
                      v-for="(photo, index) in entry.photos"
                      :key="photo.key"
                      class="d-flex flex-wrap align-items-center gap-2"
                    >
                      <!-- A source is never shown from its address: only bytes that are local and checked get a preview. -->
                      <div class="app-photo-tile-frame app-batch-photo-frame">
                        <img
                          v-if="photo.file"
                          :src="photo.url"
                          :alt="photo.file.name"
                        >
                        <span
                          v-else-if="photo.status === 'loading'"
                          class="spinner-border spinner-border-sm text-secondary"
                          aria-hidden="true"
                        />
                        <IconWorld
                          v-else-if="photo.source.kind === 'url'"
                          :size="20"
                          class="text-secondary"
                          aria-hidden="true"
                        />
                        <IconPhoto
                          v-else
                          :size="20"
                          class="text-secondary"
                          aria-hidden="true"
                        />
                      </div>
                      <div class="app-batch-photo-name">
                        <div class="text-truncate small">
                          {{ photoName(photo) }}
                        </div>
                        <div
                          v-if="!photo.file"
                          class="small app-batch-source-status"
                          :class="photo.status === 'error' ? 'text-danger' : 'text-secondary'"
                        >
                          {{ slotStatus(photo) }}
                        </div>
                        <span
                          v-if="index === 0"
                          class="badge bg-yellow text-yellow-fg"
                        >
                          <IconStarFilled
                            :size="12"
                            aria-hidden="true"
                          />
                          {{ $t('photos.cover') }}
                        </span>
                      </div>
                      <div class="d-flex gap-1">
                        <button
                          :id="`${photoControlId(entry, photo)}-left`"
                          type="button"
                          class="btn btn-icon app-photo-tile-action"
                          :disabled="index === 0"
                          :title="$t('photos.moveLeft')"
                          :aria-label="$t('itemForm.movePhotoLeft', { name: photoName(photo) })"
                          @click="movePhoto(entry, index, index - 1)"
                        >
                          <IconChevronLeft
                            :size="18"
                            aria-hidden="true"
                          />
                        </button>
                        <button
                          type="button"
                          class="btn btn-icon app-photo-tile-action"
                          :disabled="index === 0"
                          :title="$t('photos.makeCover')"
                          :aria-label="$t('itemForm.makeCover', { name: photoName(photo) })"
                          @click="movePhoto(entry, index, 0)"
                        >
                          <IconStar
                            :size="18"
                            aria-hidden="true"
                          />
                        </button>
                        <button
                          :id="`${photoControlId(entry, photo)}-right`"
                          type="button"
                          class="btn btn-icon app-photo-tile-action"
                          :disabled="index === entry.photos.length - 1"
                          :title="$t('photos.moveRight')"
                          :aria-label="$t('itemForm.movePhotoRight', { name: photoName(photo) })"
                          @click="movePhoto(entry, index, index + 1)"
                        >
                          <IconChevronRight
                            :size="18"
                            aria-hidden="true"
                          />
                        </button>
                        <button
                          v-if="canLoad(photo)"
                          type="button"
                          class="btn btn-icon app-photo-tile-action"
                          :disabled="photo.status === 'loading'"
                          :title="$t(photo.status === 'error' ? 'batchPhotoSources.retry' : 'batchPhotoSources.load')"
                          :aria-label="$t(photo.status === 'error' ? 'batchPhotoSources.retryNamed' : 'batchPhotoSources.loadNamed', { name: photoName(photo) })"
                          @click="loadSource(photo.key)"
                        >
                          <IconRefresh
                            v-if="photo.status === 'error'"
                            :size="18"
                            aria-hidden="true"
                          />
                          <IconWorldDownload
                            v-else
                            :size="18"
                            aria-hidden="true"
                          />
                        </button>
                        <button
                          v-if="photo.file"
                          type="button"
                          class="btn btn-icon app-photo-tile-action"
                          :title="$t('batchPhotoAssign.unassign')"
                          :aria-label="$t('batchPhotoAssign.unassignNamed', { name: photoName(photo) })"
                          @click="unassignPhoto(entry, index)"
                        >
                          <IconArrowBackUp
                            :size="18"
                            aria-hidden="true"
                          />
                        </button>
                        <label
                          class="btn btn-icon app-photo-tile-action app-file-button"
                          :title="$t('batchItems.replacePhoto')"
                        >
                          <IconReplace
                            :size="18"
                            aria-hidden="true"
                          />
                          <input
                            class="visually-hidden"
                            type="file"
                            :accept="photoAccept"
                            :aria-label="$t('batchItems.replacePhotoNamed', { name: photoName(photo) })"
                            @change="replacePhoto(entry, index, $event)"
                          >
                        </label>
                        <button
                          :id="`${photoControlId(entry, photo)}-remove`"
                          type="button"
                          class="btn btn-icon btn-outline-danger app-photo-tile-action"
                          :title="$t('batchItems.removePhoto')"
                          :aria-label="$t('batchItems.removePhotoNamed', { name: photoName(photo) })"
                          @click="removePhoto(entry, index)"
                        >
                          <IconTrash
                            :size="18"
                            aria-hidden="true"
                          />
                        </button>
                      </div>
                    </li>
                  </ol>
                </div>
                <div
                  v-show="entry.open"
                  :id="inputId(entry, 'details')"
                  class="row g-3"
                >
                  <div class="col-md-6">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'name')"
                    >{{ $t('items.fields.name') }} *</label>
                    <input
                      :id="inputId(entry, 'name')"
                      v-model="entry.draft.name"
                      class="form-control"
                      :class="{ 'is-invalid': review(entry).name }"
                    >
                    <div class="invalid-feedback">
                      {{ translateError(review(entry).name) }}
                    </div>
                  </div>
                  <div class="col-md-6">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'quantity')"
                    >{{ $t('items.fields.quantity') }}</label>
                    <QuantityInput
                      v-model="entry.draft.quantity"
                      :input-id="inputId(entry, 'quantity')"
                      :invalid="Boolean(review(entry).quantity)"
                    />
                    <div
                      v-if="review(entry).quantity"
                      class="invalid-feedback d-block"
                    >
                      {{ translateError(review(entry).quantity) }}
                    </div>
                  </div>
                  <div class="col-md-6">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'condition-grade')"
                    >{{ $t('items.fields.condition') }}</label>
                    <select
                      :id="inputId(entry, 'condition-grade')"
                      v-model="entry.draft.conditionGrade"
                      class="form-select"
                      :class="{ 'is-invalid': review(entry).conditionGrade }"
                    >
                      <option :value="null">
                        {{ $t('condition.notSet') }}
                      </option>
                      <option
                        v-for="grade in CONDITION_GRADES_BEST_FIRST"
                        :key="grade"
                        :value="grade"
                      >
                        {{ $t(`condition.grades.${grade}`) }}
                      </option>
                    </select>
                    <div class="invalid-feedback">
                      {{ translateError(review(entry).conditionGrade) }}
                    </div>
                  </div>
                  <div class="col-md-6">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'condition-notes')"
                    >{{ $t('items.fields.conditionNotes') }}</label>
                    <input
                      :id="inputId(entry, 'condition-notes')"
                      v-model="entry.draft.conditionNotes"
                      class="form-control"
                    >
                  </div>
                  <div class="col-md-6 d-flex align-items-end">
                    <label class="form-check form-switch mb-2">
                      <input
                        :id="inputId(entry, 'new')"
                        v-model="entry.draft.new"
                        class="form-check-input"
                        type="checkbox"
                      >
                      <span class="form-check-label">{{ $t('items.fields.isNew') }}</span>
                    </label>
                  </div>
                  <div class="col-md-6">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'location')"
                    >{{ $t('items.fields.location') }}</label>
                    <LocationAutocomplete
                      v-model="entry.draft.location"
                      :input-id="inputId(entry, 'location')"
                    />
                  </div>
                  <div class="col-md-6">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'location-detail')"
                    >{{ $t('items.fields.locationDetail') }}</label>
                    <input
                      :id="inputId(entry, 'location-detail')"
                      v-model="entry.draft.locationDetail"
                      class="form-control"
                      :class="{ 'is-invalid': review(entry).locationDetail }"
                    >
                    <div class="invalid-feedback">
                      {{ translateError(review(entry).locationDetail) }}
                    </div>
                  </div>
                  <div class="col-md-6">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'transferred-to')"
                    >{{ $t('items.fields.transferredTo') }}</label>
                    <input
                      :id="inputId(entry, 'transferred-to')"
                      v-model="entry.draft.transferredTo"
                      class="form-control"
                      :class="{ 'is-invalid': review(entry).transferredTo }"
                    >
                    <div class="invalid-feedback">
                      {{ translateError(review(entry).transferredTo) }}
                    </div>
                  </div>
                  <div class="col-md-6">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'purchase-date')"
                    >{{ $t('items.fields.purchaseDate') }}</label>
                    <input
                      :id="inputId(entry, 'purchase-date')"
                      v-model="entry.draft.purchaseDate"
                      class="form-control"
                      :class="{ 'is-invalid': review(entry).purchaseDate }"
                      type="date"
                    >
                    <div class="invalid-feedback">
                      {{ translateError(review(entry).purchaseDate) }}
                    </div>
                  </div>
                  <div class="col-md-6">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'serial-number')"
                    >{{ $t('items.fields.serialNumber') }}</label>
                    <input
                      :id="inputId(entry, 'serial-number')"
                      v-model="entry.draft.serialNumber"
                      class="form-control"
                      :class="{ 'is-invalid': review(entry).serialNumber }"
                    >
                    <div class="invalid-feedback">
                      {{ translateError(review(entry).serialNumber) }}
                    </div>
                  </div>
                  <div class="col-md-6">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'source-url')"
                    >{{ $t('items.fields.sourceUrl') }}</label>
                    <input
                      :id="inputId(entry, 'source-url')"
                      v-model="entry.draft.sourceUrl"
                      class="form-control"
                      :class="{ 'is-invalid': review(entry).sourceUrl }"
                      type="url"
                      inputmode="url"
                    >
                    <div class="invalid-feedback">
                      {{ translateError(review(entry).sourceUrl) }}
                    </div>
                  </div>
                  <div class="col-md-6">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'purchase-price')"
                    >{{ $t('items.fields.purchasePrice') }}</label>
                    <div
                      class="input-group"
                      :class="{ 'has-validation': review(entry).purchasePrice }"
                    >
                      <input
                        :id="inputId(entry, 'purchase-price')"
                        v-model="entry.draft.purchasePrice.amount"
                        class="form-control"
                        :class="{ 'is-invalid': review(entry).purchasePrice }"
                        inputmode="decimal"
                        placeholder="0.00"
                      >
                      <select
                        v-model="entry.draft.purchasePrice.currency"
                        class="form-select"
                        :class="{ 'is-invalid': review(entry).purchasePrice }"
                        :aria-label="$t('batchItems.currencyOf', { n: position(entry) })"
                      >
                        <option value="" />
                        <option
                          v-if="entry.draft.purchasePrice.currency && !currencies.includes(entry.draft.purchasePrice.currency)"
                          :value="entry.draft.purchasePrice.currency"
                        >
                          {{ entry.draft.purchasePrice.currency }}
                        </option>
                        <option
                          v-for="currency in currencies"
                          :key="currency"
                          :value="currency"
                        >
                          {{ currency }}
                        </option>
                      </select>
                      <div class="invalid-feedback">
                        {{ translateError(review(entry).purchasePrice) }}
                      </div>
                    </div>
                  </div>
                  <div class="col-12">
                    <label
                      class="form-label"
                      :for="inputId(entry, 'description')"
                    >{{ $t('items.fields.description') }}</label>
                    <textarea
                      :id="inputId(entry, 'description')"
                      v-model="entry.draft.description"
                      class="form-control"
                      rows="2"
                    />
                  </div>
                  <div
                    v-for="field in fields"
                    :key="field.id"
                    class="col-md-6"
                  >
                    <div
                      v-if="field.type === 'color'"
                      :id="inputId(entry, `field-${field.id}-label`)"
                      class="form-label"
                    >
                      {{ field.name }}
                    </div>
                    <label
                      v-else
                      class="form-label"
                      :for="inputId(entry, `field-${field.id}`)"
                    >{{ field.name }}</label>
                    <ColorPicker
                      v-if="field.type === 'color'"
                      v-model="entry.draft.customFields[field.name]"
                      :name="inputId(entry, `field-${field.id}`)"
                      :labelledby="inputId(entry, `field-${field.id}-label`)"
                      :invalid="Boolean(review(entry).customFields?.[field.name])"
                    />
                    <select
                      v-else-if="field.type === 'boolean'"
                      :id="inputId(entry, `field-${field.id}`)"
                      v-model="entry.draft.customFields[field.name]"
                      class="form-select"
                      :class="{ 'is-invalid': review(entry).customFields?.[field.name] }"
                    >
                      <option value="" />
                      <option
                        v-if="!['', '0', '1'].includes(entry.draft.customFields[field.name])"
                        :value="entry.draft.customFields[field.name]"
                      >
                        {{ entry.draft.customFields[field.name] }}
                      </option>
                      <option value="1">
                        {{ $t('common.yes') }}
                      </option>
                      <option value="0">
                        {{ $t('common.no') }}
                      </option>
                    </select>
                    <input
                      v-else
                      :id="inputId(entry, `field-${field.id}`)"
                      v-model="entry.draft.customFields[field.name]"
                      class="form-control"
                      :class="{ 'is-invalid': review(entry).customFields?.[field.name] }"
                      :type="field.type === 'date' ? 'date' : 'text'"
                      :inputmode="field.type === 'number' ? 'decimal' : undefined"
                    >
                    <div
                      class="invalid-feedback"
                      :class="{ 'd-block': field.type === 'color' && review(entry).customFields?.[field.name] }"
                    >
                      {{ translateError(review(entry).customFields?.[field.name]) }}
                    </div>
                  </div>
                </div>
              </fieldset>
            </section>
            <p
              v-if="!entries.length"
              class="text-secondary"
            >
              {{ $t('batchItems.empty') }}
            </p>
          </template>
        </div>
        <div class="modal-footer">
          <button
            type="button"
            class="btn btn-link link-secondary"
            :disabled="saving"
            @click="close"
          >
            {{ $t('common.cancel') }}
          </button>
          <button
            v-if="!entries"
            type="button"
            class="btn btn-primary"
            :disabled="!category || !source.trim() || preparing"
            :aria-busy="preparing ? 'true' : undefined"
            @click="preview"
          >
            <span
              v-if="preparing"
              class="spinner-border spinner-border-sm me-2"
              aria-hidden="true"
            />
            {{ preparing ? $t('batchItems.preparing') : $t('common.preview') }}
          </button>
          <template v-else>
            <button
              type="button"
              class="btn"
              :disabled="locked"
              @click="backToInput"
            >
              {{ $t('common.editJson') }}
            </button>
            <span
              v-if="tray.length || slots.length || overLimit"
              id="batch-items-tray-pending"
              class="text-warning small me-auto"
            >{{ [tray.length ? $t('batchPhotoAssign.resolveBeforeCreate', tray.length) : '', slots.length ? $t('batchPhotoSources.resolveBeforeCreate', slots.length) : '', batchCountError ? translateError(batchCountError) : '', !batchCountError && overLimit ? $t('batchPhotoSources.overItemLimit', { max: MAX_PHOTOS_PER_BATCH_ITEM }) : ''].filter(Boolean).join(' ') }}</span>
            <button
              type="button"
              class="btn btn-primary"
              :disabled="saving || !entries.length || invalidCount > 0 || (uncertain && !checkedList) || tray.length > 0 || slots.length > 0 || checking || overLimit"
              :aria-describedby="tray.length || slots.length || overLimit ? 'batch-items-tray-pending' : undefined"
              @click="create"
            >
              <span
                v-if="saving"
                class="spinner-border spinner-border-sm me-2"
                aria-hidden="true"
              />
              {{ saving ? $t('batchItems.creating') : $t('batchItems.create', entries.length) }}
            </button>
          </template>
        </div>
      </div>
    </div>
  </div>
  <div class="modal-backdrop show" />
</template>
