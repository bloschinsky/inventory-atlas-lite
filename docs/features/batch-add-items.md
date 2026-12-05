# Batch Add Items from JSON

## Summary

Several items of one category can be created in one reviewed batch. The user opens **Batch Add from
JSON** on the Items page, picks the category, pastes or generates an item import document, presses
**Preview**, edits or removes the proposed items, and then commits them with a single atomic request.
Nothing reaches the database before that explicit confirmation, and a failed batch creates no item.

Photos are optional and are added per proposed item in the preview, from this device only: chosen,
taken with the camera, dropped, or pasted, or many at once through **Batch Photo Assignment**,
which assigns them by hand, by their order, or by file name after a review. They travel with the batch in the same atomic request, so
an item and its photos are created together or not at all. The import document itself stays version
1 and never carries photos; the feature downloads no image, accepts no Base64 data, and calls no AI
service.

## Item import format

```json
{
  "version": 1,
  "category": "Computer Equipment",
  "items": [
    {
      "name": "USB hub",
      "new": false,
      "conditionGrade": "good",
      "conditionNotes": "Small scratch on the case",
      "location": "Shelf A",
      "description": "",
      "transferredTo": "",
      "purchaseDate": "2024-05-01",
      "purchasePrice": { "amount": 350.5, "currency": "UAH" },
      "serialNumber": "HB-7",
      "customFields": { "Brand": "D-Link", "Ports": 7, "Released": null, "Working": true }
    }
  ]
}
```

- `version`, `category`, and `items` are required, and no other top-level property is accepted.
- `version` must be `1`.
- `category` must name the category selected in the dialog (compared trimmed and case-insensitively).
  The selected category is authoritative; the document cannot redirect items to another one.
- `items` must contain between 1 and 100 entries.
- An item accepts only `name`, `new`, `conditionGrade`, `conditionNotes`, `location`, `locationDetail`, `description`,
  `transferredTo`, `purchaseDate`, `purchasePrice` (`amount` and `currency` only), `serialNumber`,
  `customFields`, and the legacy `condition`.
  All of them are optional in the document; the name is required before the batch can be created.
  Server-owned values — IDs, UUIDs, timestamps, and the containing item — cannot be expressed, and
  any such property is rejected as unsupported.
- `new` is the item's [New flag](item-new-flag.md). It must be `true` or `false`; any other value,
  including `null`, `"yes"`, or `1`, is refused (`IMPORT_ITEM_BOOLEAN_EXPECTED`) in the preview and
  the API alike. An omitted `new` creates the item with New = No. It is never read from the condition.
  Adding the optional property kept the document at version 1, so earlier documents remain valid.
- `conditionGrade` is the [Condition grade](condition-grading.md): `"excellent"`, `"good"`, `"fair"`,
  `"poor"`, `"broken"`, or `null`/omitted for Not set. Any other text stays in the preview with an
  inline `INVALID_CONDITION_GRADE` error and is refused by the API. `conditionNotes` is free text.
- `condition` is the free-text Condition of documents written before grading existed. It is still
  accepted and read as Condition Notes, never as a grade. A document that sets both `condition` and
  `conditionNotes` on one item is refused (`IMPORT_ITEM_CONDITION_CONFLICT`). The new properties are
  optional additions, so the document stays version 1, following the `new` precedent.
- The text attributes must be strings or `null`. `purchasePrice.amount` may be a number, a string, or
  `null`; `purchasePrice.currency` a string or `null`.
- `customFields` is keyed by the names of the category's current custom fields, matched trimmed and
  case-insensitively. An unknown name is rejected with the list of the category's fields instead of
  creating a field; naming the same field twice is rejected too. Values are text, a number,
  `true`/`false`, or `null`. Fields left out stay empty.

## User-visible behaviour

- **Batch Add from JSON** is the last entry of the Items page **Add item** menu and is disabled until
  a category exists. The dialog's **Category** selector starts at the category the list is filtered
  by, and the dialog title names the selected category.
- **Insert Template** builds a document for the selected category on demand: two blank items with
  every base attribute, the purchase fields (currency `UAH`, like the item form), the serial number,
  and one `customFields` key per current field of the category — `""` for text fields and `null` for
  number, date, boolean, and color fields. A non-empty editor asks for confirmation before it is replaced.
- **Preview** parses the document. Document-level problems — invalid JSON, a missing or unsupported
  version, a category mismatch, a missing or empty `items` array, more than 100 items, an unsupported
  property, a wrongly typed attribute, or an unknown custom field — are shown as one actionable
  message, and no preview is produced.
- A parsed document becomes one card per proposed item. Every base attribute, the purchase date,
  the purchase price amount and currency, the serial number, and every custom field are editable:
  booleans are a Yes/No list, colors use the color picker, dates use the date control, numbers and text are text inputs.
  A color may be written as its `{ "key", "hex" }` object or that object as a JSON string; see
  [Color custom field](color-custom-field.md).
- Value problems are shown inline on the affected control and the card is outlined, for example
  `Field "Ports" must be a number.` or `Item name is required.` A summary above the cards counts the
  items and how many need attention. The review is recalculated after every edit or removal.
- A draft without errors starts folded to its header (number, name, photo count) and its Photos
  section; **Details** (`aria-expanded`) opens its fields, and **Expand all** / **Collapse all** act on
  every card. A draft with errors starts open and is marked **Needs attention**; a refusal of the
  server for one item opens that item. Folded fields stay in the page (`v-show`), so edits and errors
  are never lost by folding.
- The summary adds the photo coverage, for example `3 items in this batch. 2 of 3 with photos, 4 photos.`
- **Remove** drops that item from the draft only; its photos become unassigned photos of the
  [tray](#batch-photo-assignment) and never go to another item on their own. **Edit JSON** returns
  to the pasted text.
- **Create N Items** counts the remaining drafts. It stays disabled while any draft is invalid or no
  draft is left. Items without photos are valid.
- After a successful create the dialog closes, the Items list switches to the batch's category, and a
  dismissible message reports how many items were created. A server-side refusal keeps the dialog,
  its drafts, and their photos open and shows the reason.
- `Escape`, **Cancel**, the close button, and a click on the backdrop discard the whole draft and
  release every photo preview (object URL).

## Photos in the preview

- Every card has a compact, optional **Photos** section above its fields: **Add photos** (a file
  input with `multiple`, which on phones also offers the photo library), **Take photo** (`capture="environment"`,
  the camera where the browser offers it), and one row per photo with a 4 rem thumbnail, its file
  name, the **Cover** badge on the first photo, and 44 px controls: move left, **Make cover**, move
  right, **Replace photo**, and **Remove photo**. The first photo is the cover, exactly as in
  [Item photo order](item-photo-order.md); there is no cover flag.
- Image files dragged from the desktop are added to the card they are dropped on; the card is
  outlined while a file is dragged over it. A `paste` event inside a card adds its images to that
  card. When the paste target is a text control and the clipboard also carries text, the paste stays
  a text paste and no photo is added. The Photos area is focusable, so an image can be pasted with
  the keyboard without focusing a field.
- The browser checks each addition with the server's limits (`photoAdditionError`): JPEG, PNG, WebP,
  or GIF only, 15 MB per file, 10 photos per item, 100 photos and 150 MB per batch. A refused file
  shows its reason on that card and changes nothing.
- **Identity.** Every draft is an entry with a client id that never changes; Vue keys, control ids,
  and photos follow it, and the item's position is computed only when the request is sent. Removing
  or reordering a draft can therefore never attach its files to another item. Photos survive field
  edits, folding, and failed submissions.
- **Edit JSON and a new preview.** The entries of the last preview, photos included, are held while
  the JSON is edited. Each entry remembers its category and what the document said about it when it
  was parsed: its whole entry (`draftSignature`, edits in the preview do not change it) and its name
  (trimmed, case-insensitive). A name is not an identity — two items can share one, and another
  document can reuse the same names — so the next preview (`carryPhotos`) treats a draft in three ways:
  - **Moved on its own:** the same category, and an entry that is unchanged and unique in both
    documents. Reordering items keeps their photos with them, also when two items share a name but
    differ in another value such as the serial number.
  - **Confirmed by the user:** the same category and a name that is unique in both documents, but
    the entry changed. The dialog asks; **Keep photos with the same-name items and preview** moves
    them, and the user decides that it is the same physical item.
  - **Discarded or kept unassigned on confirmation:** a renamed, removed, or unnamed item, a name
    that is not unique (identical duplicates included), or another category. **Discard these photos
    and preview** discards them, and **Keep them as unassigned photos and preview** moves them to the
    tray of Batch Photo Assignment; they never go to another draft on their own.

  The question offers **Keep editing** too. It belongs to the JSON and category it was asked about:
  any change of the editor or the category withdraws it, and the next **Preview** asks again for the
  current document.
- **While creating**, every control of the cards, Remove, Edit JSON, Cancel, the close button,
  `Escape`, and the backdrop are disabled, and **Create** shows *Creating…*, so the batch cannot be
  sent twice or discarded halfway.
- **An uncertain outcome.** A success, or a refusal with its own code, is definite: the batch is
  all-or-nothing. When no answer arrives (a network error, or a proxy's error page without the
  application's `{ error }` body, `REQUEST_FAILED`), or the server reports an unexpected failure
  (`UNEXPECTED_ERROR`, 500), the batch is treated as possibly created. The server builds its answer
  inside the transaction, so such a failure does roll back; the client still does not rely on it. The dialog
  then keeps the drafts and photos, says *The batch may have been created*, links to the Items list
  in a new tab, and keeps **Create** disabled until *I checked the Items list: this batch was not
  created* is ticked. **Edit JSON** and a new preview keep this state until the dialog is closed. Recovery is to look for the batch's items in that list: because the batch is
  atomic, either all of them exist (close the dialog) or none does (tick the box and create again).

## Batch Photo Assignment

For large batches, photos can be chosen many at once and assigned without opening each card.
**Assign photos** in the bar above the cards opens the **Batch photo assignment** panel
(`client/src/components/BatchPhotoAssignment.vue`) between that bar and the cards. Everything happens
in the browser; nothing is sent or written until **Create**, through the same request as above.

- **Unassigned photos (the tray).** **Select photos** is a file input with `multiple` (the native
  picker, or the photo library on a phone), and image files dropped on the tray on a desktop join it
  too. Each photo is a row with its position, a 4 rem thumbnail, its file name, an item selector
  (*Item 3: Lamp (1 photo)*), **Assign**, and **Remove photo**. A photo is assigned by choosing the
  item and pressing **Assign**, so mouse, keyboard, and touch work alike and nothing needs dragging;
  it is added after the item's photos, so an existing cover stays. **Sort by file name** puts the
  tray in natural order (`IMG_2` before `IMG_10`); otherwise it keeps the order the files were
  chosen in. **Discard N unassigned photos** releases every tray photo.
- **Moving and unassigning.** Every photo row on a card has **Move to unassigned photos** (44 px,
  like its other controls), which returns it to the end of the tray; from there it can be assigned to
  another item. Reordering and Make cover stay on the card, with the first-photo rule. Removing a
  draft moves its photos to the tray as well, and **Keep them as unassigned photos and preview** does
  the same for the photos a new preview cannot match.
- **Limits and resources.** Tray photos count toward the batch limits (100 photos and 150 MB), so
  everything held in memory stays bounded; type and size are checked when a file is added
  (`trayAdditionError`), and the 10-photo limit of an item when a photo is assigned to it. A file
  already held anywhere in the dialog, or repeated within one selection, is skipped with a notice
  instead of being added twice (`withoutDuplicateFiles`). The name and the size only make a file a
  suspect, since two different images from different folders or devices can share both; a suspect
  is skipped only when its bytes equal the other file's (`sameFileBytes`). Before any byte is read, the
  selection alone must pass the type, the 15 MB per file, and the batch limits, so an oversized or
  unsupported file is refused unread; then bytes are read only for suspects, one pair at a time, and
  a file that cannot be read is kept. The limits are checked once more for the files that are really
  new, so a duplicate near a full batch is only skipped. Two different images with the same name
  both stay in the tray, where file name matching leaves them ambiguous for a manual choice. One
  selection is checked at a time: while it is, the panel says *Checking the chosen photos*, and every
  control that changes the batch — the cards, their photos, Remove, Edit JSON, the panel, and Create —
  is locked as during a create, so the comparison never decides against a photo that changed
  meanwhile. Cancel stays available; closing the dialog stops the comparison before its next read
  and adds nothing. The files of drafts held while the JSON is edited count as held too. Removing or discarding a photo, and closing the dialog, revoke its
  object URL.
- **Automatic assignment.** Two explicit modes build a proposal from the current tray and drafts;
  nothing moves until it is applied.
  - **By photo order** (`proposeByOrder`) gives the tray photos, in their shown order, one each to the
    drafts that have no photo, in preview order. Drafts that already have photos are skipped, so no
    cover or attachment is replaced. Extra photos stay in the tray; drafts left over stay without a photo.
  - **By file name** (`proposeByName`) compares the file name without its extension and the draft's
    current name, both Unicode-normalized (NFKC), case-insensitive, and with every run of spaces,
    underscores, hyphens, and dots read as one space: `Zenit_ET.jpg` matches *Zenit ET*. A photo is
    proposed only for exactly one draft, and only when no other tray photo has the same normalized
    name. A shared file name (*several photos have this file name*), a name shared by several drafts
    (*several items have this name*), no equal name (*no item has this name*), and a draft that
    already has 10 photos stay in the tray with their reason. There is no fuzzy or AI matching. A
    match may go to a draft that already has photos; it is added after them.

  The proposal lists every pair (*IMG_3.jpg → Item 3: Lamp (0 photos)*) and every photo that stays
  with its reason, and counts what will be assigned, what stays, and how many items will have no
  photo. **Assign N photos** applies it and **Cancel** drops it. The proposal is recalculated whenever
  the tray or the drafts change, so it never applies a stale mapping. After it is applied, **Undo**
  returns the photos it assigned, as long as they are still on those drafts, to the front of the tray.
  The panel keeps the applied proposal only as photo keys and draft ids, never the photos
  themselves, so a photo removed, replaced, or discarded afterwards is released and cannot be held
  outside the batch limits. Undo offers only the pairs that still hold (*Assigned 2 photos. 1 of
  them can still be undone.*) and disappears when none do.
- **Overview.** The panel counts the unassigned photos and the items with and without photos, and
  lists every draft compactly: its cover thumbnail (or a placeholder), *Item N: name (n photos)*, and
  a *No photo* badge, so the covers of a long batch can be checked without opening cards.
- **Nothing is dropped silently.** Unassigned photos are never sent. While the tray holds a photo the
  panel stays open (its **Hide** button and **Assign photos** are unavailable), **Create** is disabled,
  and the footer says *Assign or discard N unassigned photos first.* The tray survives folding, field
  edits, Edit JSON and a new preview, and a failed or uncertain create; Cancel releases it with the
  rest of the dialog. Photos stay optional: a batch with an empty tray and no photos is created as before.
- **Phones.** The panel is one column: tray rows wrap so the selector and its buttons take their own
  line, every control is a 44 px touch target, and the modal body never scrolls sideways.
- **Public demo.** The panel is part of the same dialog and works offline in the demo.

## Request contract

- `POST /api/items/batch` with `Content-Type: application/json` takes `{ "categoryId": 3, "document": { … } }`
  exactly as before. The client still sends this form when no draft has a photo. A JSON request
  carries no files, so a `photos` manifest that lists any is refused (`BATCH_PHOTO_MISSING`) and a
  malformed one is `BATCH_PHOTOS_MANIFEST_INVALID`, rather than creating the items without them; an
  absent or empty manifest is the plain batch.
- With photos it is `multipart/form-data`: one text field `request` holding the JSON of
  `{ "categoryId", "document", "photos" }`, and one file part per photo, whose field name is that
  photo's opaque key. `photos` is the manifest:

  ```json
  [{ "item": 1, "files": ["p3", "p0"] }, { "item": 4, "files": ["p7"] }]
  ```

  `item` is the 1-based position of the item in `document.items`, and `files` the keys of its photos
  in their order; the first is the cover. Keys match `[A-Za-z0-9_-]{1,64}`. Positions and keys are
  transport-only and never stored. Items without photos are left out.
- `readBatchPhotos` (`shared/batchPhotos.js`) refuses the whole request, before anything is written,
  when the manifest is malformed (`BATCH_PHOTOS_MANIFEST_INVALID`), names an item outside the document
  (`BATCH_PHOTOS_ITEM_INVALID`) or one item twice (`BATCH_PHOTOS_ITEM_DUPLICATE`), uses one key twice
  or receives two parts with one key (`BATCH_PHOTO_KEY_DUPLICATE`), lists a key without a file
  (`BATCH_PHOTO_MISSING`), receives a file no item lists (`BATCH_PHOTO_UNREFERENCED`), gives one item
  more than 10 photos (`BATCH_PHOTOS_TOO_MANY_FOR_ITEM`), or carries more than 100 photos
  (`BATCH_PHOTOS_TOO_MANY`) or 150 MB (`BATCH_PHOTOS_TOO_LARGE`). A `request` field that is missing or
  not JSON is `BATCH_REQUEST_INVALID`.
- **Real images.** A signature only identifies the claimed format: the first bytes must be those of
  a JPEG, PNG, GIF, or WebP (`BATCH_PHOTO_NOT_IMAGE`), and the stored MIME type is the detected one,
  not the declared one. `verifyBatchPhotos` then decodes every photo, four at a time, with the
  injected verifier, `server/src/integrations/imageVerifier.js` (sharp). It reads the header first:
  the format must be the detected one, and an image over 100 megapixels is refused before any pixel
  is decoded (`BATCH_PHOTO_DIMENSIONS_TOO_LARGE`). It then decodes the whole image into a 64 px
  thumbnail with `failOn: 'truncated'` (JPEG shrinks while it is read), so truncated, corrupt, or
  spoofed data is refused (`BATCH_PHOTO_NOT_IMAGE`) without holding the full bitmap. Every refusal
  names the item and the file, and it comes before the transaction starts.
- **Decoding never crosses a database change.** The maintenance guard only sees the request arrive,
  and decoding awaits. `createBatchWithPhotos` therefore takes a write ticket from
  `DatabaseMaintenance` (the connection generation, which `server/src/db.js` advances whenever it
  opens a new connection) before decoding. After decoding, with nothing awaited until the transaction
  ends, it checks the ticket: a restore or reset that is running — and may already have taken its
  safety backup — is `503 DATABASE_MAINTENANCE`, and one that replaced the database meanwhile is
  `503 DATABASE_REPLACED`. It then reads the document again against the category and fields as
  they are now, so a category or custom field renamed, deleted, or retyped during decoding refuses
  the batch. These answers are definite: nothing was written.
- **Resource bounds.** `createBatchItemUpload` (`server/src/http/uploads.js`) refuses a multipart
  request without a `Content-Length` (`411`) or one longer than 150 MB plus 2 MB for the document
  (`413 BATCH_PHOTOS_TOO_LARGE`) before reading its body. Multer then keeps the files in memory with
  a 15 MB file limit, at most 100 files, one text field of at most 1 MB (the JSON body limit), and
  only the four image types (`UNSUPPORTED_IMAGE_TYPE`, `UPLOAD_FILE_TOO_LARGE`,
  `UPLOAD_TOO_MANY_FILES`). A reverse proxy in front of Atlas must accept request bodies of that size
  (for example `client_max_body_size 160m;` in nginx); Caddy and Traefik have no default limit.
- The answer is `201` with the created items in document order, as before; each item now also carries
  `photos` (`id`, `filename`, `mime_type`, `sort_order`, `created_at`), empty for an item without
  photos, so the caller has the cover without another request. The answer is read inside the batch
  transaction, so nothing can fail after the commit. Existing clients that ignore the new
  property are unaffected.
- The route keeps its `items:write` permission in the authorization matrix; a viewer is refused with
  `403` before the body is read.

## Implementation overview

- `shared/itemValidation.js` holds the canonical item rules — required name, purchase date, purchase
  price and ISO 4217 currency, 255-character serial number and Transferred To, and custom-field values
  by type (`validateFieldValue`). The server applies them to every create and update, and the batch
  preview runs the same functions in the browser, so its inline errors are the API's errors. Custom
  field messages name the field, and date custom fields must be valid `YYYY-MM-DD` dates.
- `shared/itemImport.js` defines the format:
  - `itemImportTemplate(category, fields)` builds the template from the current fields.
  - `readItemImportDocument(document, { categoryName, fields })` performs the structural checks and
    returns editable string drafts; `parseItemImportDocument(text, context)` adds `JSON.parse`.
  - `reviewItemDraft(draft, fields)` returns the inline errors of one draft.
  - `itemImportDocument(categoryName, drafts)` rebuilds the document sent to the API, and
    `itemImportRequestBody(draft, categoryId, fields)` maps a draft to the regular item create body,
    resolving custom field names to their IDs.
- `POST /api/items/batch` takes `{ "categoryId": 3, "document": { … } }` and answers `201` with the
  created items in document order. `ItemService.createBatch` (JSON) and `createBatchWithPhotos`
  (multipart, which first maps and decodes the photos, then checks its write ticket and reads the
  document again) share `readBatch` and `writeBatch`.
  `readBatch` resolves the category, re-reads the
  document against the category's current fields rather than trusting the client, and `writeBatch`
  creates every item through the same `insertItem` path as `POST /api/items` — `readAttributes`, UUID
  generation in `ItemRepository.insert`, and the field-value writes — inside one
  `ItemRepository.transaction`. The photos of each item are stored right after it, in the same
  transaction, through `ItemPhotoRepository.insertMany`, the same path as a regular upload, which
  writes `sort_order` `0..n-1` in the submitted order. Any refusal or failure — of an item or of a
  photo insert, or of reading the answer — rolls back the whole batch, photos and metadata included.
  Refusals are
  `400` with the item position prepended, for example `Item 2: Field "Ports" must be a number.`
- `client/src/components/BatchAddItemsDialog.vue` is the editor and preview; the drafts are reactive
  entries with a stable client id, their photos, and their folded state, and the review is a
  computed value. It uses the same Vue-driven Bootstrap modal markup as the other dialogs, without
  Bootstrap JavaScript. `client/src/batchPhotoAssignments.js` holds its DOM-free photo rules: the
  match key and signature of a draft, `carryPhotos` for a new preview, `photoAdditionError`, and
  `batchCreateOptions`, which builds the JSON or multipart request; and for Batch Photo Assignment
  `trayAdditionError`, `withoutDuplicateFiles` with `sameFileBytes`, `byFileName`, `photoNameKey`/`itemNameKey`,
  `proposeByOrder`, and `proposeByName`. `client/src/components/BatchPhotoAssignment.vue` is the
  panel; the dialog owns the tray and every photo, and the panel only asks it to add, assign,
  remove, discard, sort, apply, or undo.
- `shared/batchPhotos.js` holds the photo and pixel limits, the signature check, `readBatchPhotos`,
  and `verifyBatchPhotos`.
- The public demo builds the same route with a stand-in of multer's `.any()` over the request's
  `FormData` (`client/src/demo/backend.js`), so the batch with photos runs on its in-memory database
  with the same service and rules. Its image verifier is the browser's decoder
  (`client/src/demo/imageVerifier.js`, `createImageBitmap`), which may draw some truncated images that
  sharp refuses.
- `client/src/pages/ItemsList.vue` owns the button, the success message, and the list refresh.

## Boundaries

- Photos come only from files on this device. No image URLs, Base64 data, remote fetches, ZIP
  archives, or AI image matching; file name matching is exact after normalization.
- Items are always created top-level; the containing item is set afterwards in the item form.
- The document cannot create categories or custom fields, and it cannot update existing items.
- There is no item export and no CSV import.

## Verification

- `test/services.test.js` — `batch item import creates every item through the regular item rules`:
  a multi-item import with every base attribute, the purchase fields, the serial number, all four
  custom field types, distinct generated UUIDs, and each refusal (category mismatch, version,
  unknown property, missing or empty items, the 100-item limit, server-owned UUID, unknown custom
  field, malformed number/date/boolean, price amount and currency, serial number length, missing
  name) leaving the item count unchanged. `a batch import that fails while writing rolls back every
  item` makes the third insert fail and checks that no item remains.
- `test/e2e.test.js` — `batch item import creates the whole batch atomically and keeps it over a
  restart`: the HTTP contract, refusals that write nothing, invalid JSON, and persistence after a
  server restart.
- `test/e2e/batch-items.spec.js` — the browser flow: filter by category, open the dialog, insert the
  template and check its category fields, preview a three-item document, see and fix an inline error,
  open a folded draft, edit a value, remove one item, create the batch, and check the created items.
- `test/batch-photos.test.js` — the shared manifest rules (mapping in order, every missing, extra,
  duplicate, and conflicting mapping, item, file, and batch limits, signatures and the detected type);
  the sharp verifier on complete JPEG, PNG, GIF, and WebP images and on truncated, junk-filled,
  bare-signature, mistyped, and 108-megapixel ones; `verifyBatchPhotos`; `carryPhotos` (two items of
  one name swapped, reordering, identical duplicates, another category, a changed item with a unique
  name, renamed, unnamed, and duplicated names); `photoAdditionError`; the JSON and multipart request
  of `batchCreateOptions`; a service batch with ordered photos and covers; truncated, spoofed, and
  oversized images and invalid items that write nothing; a photo insert, and reading the answer,
  that fail after every write and leave no item, photo, or field value; and the HTTP contract over a
  real server: refusals (a truncated JPEG included), a mixed batch, the stored bytes and type, the
  viewer's `403`, the unchanged JSON request and the refused JSON request with a manifest, the photo
  order in a downloaded backup, and the covers after a restart. A verifier that waits for the test to
  release it makes a restore still running, a reset that finished, and a category rename, field
  rename, and field type change happen exactly during decoding; each refuses and writes nothing,
  and the unchanged batch is then created.
- `test/e2e/batch-item-photos.spec.js` — chosen, dropped, and pasted photos reaching only their own
  card, a text paste left alone, Make cover, Replace, removing the middle draft, Edit JSON with the
  same and with a renamed item (warning, Keep editing), a single create request and the created
  covers and order; a refused batch and an interrupted one that keep drafts and photos, the
  confirmation before another try, and the disabled controls during the request; two items of one
  name swapped in the JSON, a changed item kept by name only after confirmation, the question
  withdrawn by an edit of the JSON or the category, and another category's same names discarded; an
  unexpected 500 handled as uncertain, also after Edit JSON; refused files and
  the per-item limit; and a 390 px phone without sideways scrolling and with 44 px photo controls.
  Batch Photo Assignment: a removed draft's photo waiting in the tray, kept over a new preview, and
  blocking Create until it is discarded; ten photos chosen at once, sorted by name, a duplicate
  selection skipped, the order proposal reviewed, cancelled, applied, undone, and applied again,
  the covers in the item list, folding, field edits, and hiding the panel, and ten created items each
  with its own cover; file name matching with an existing cover kept, duplicate files, duplicate
  items, and unmatched files left unassigned, manual assignment by keyboard, moving a photo through
  the tray, removing one, unmatched photos kept as unassigned on a new preview and assigned again;
  different images with the same name and size kept and an identical one skipped, Undo offering only
  the photos still assigned after a removed photo and a removed draft; two oversized same-named files
  refused without a single read, the batch locked while a held comparison runs, and Cancel stopping
  it (reads are held and counted in the page, with no timing); and the tray by touch on a 390 px phone.
- `test/batch-photos.test.js` also covers the assignment rules: the order proposal for ten drafts,
  drafts with photos skipped, more and fewer photos than drafts; file name normalization and exact,
  duplicate-file, duplicate-item, unmatched, full-item, and unnamed cases; and the tray limits,
  duplicate files decided by bytes (read only for a name and size collision, kept when unreadable,
  stopped on close), and the natural sort.
- `test/e2e/demo.spec.js` — the batch with a photo, and a second one assigned by file name through
  Batch Photo Assignment, in the public demo without any server request.
