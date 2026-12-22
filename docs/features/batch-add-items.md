# Batch Add Items from JSON

## Summary

Several items of one category can be created in one reviewed batch. The user opens **Batch Add from
JSON** on the Items page, picks the category, pastes or generates an item import document, presses
**Preview**, edits or removes the proposed items, and then commits them with a single atomic request.
Nothing reaches the database before that explicit confirmation, and a failed batch creates no item.

Photos are optional and are added per proposed item in the preview, from this device only: chosen,
taken with the camera, dropped, or pasted, or many at once through **Batch Photo Assignment**,
which assigns them by hand, by their order, or by file name after a review. The document may also
name an item's photos itself, as web image addresses or Base64 data (see
[Image sources in the document](#image-sources-in-the-document)): Base64 is decoded in the browser,
and an address is downloaded through a narrow server resolver only after the user presses **Load
images**. Either way, every photo is a local, checked file before it is sent. They travel with the batch in the same atomic request, so
an item and its photos are created together or not at all. The import document stays version 1, and
the feature calls no AI service.

The editor also offers **Export inventory schema**: one JSON reference of every category, its fields,
its import template, and the import rules, copied or downloaded for use with an AI assistant, which
then writes an ordinary import document per category. It contains no item data.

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
- An item accepts only `name`, `quantity`, `new`, `conditionGrade`, `conditionNotes`, `location`, `locationDetail`, `description`,
  `transferredTo`, `purchaseDate`, `purchasePrice` (`amount` and `currency` only), `serialNumber`,
  `sourceUrl`, `customFields`, `photos` (its [image sources](#image-sources-in-the-document)), and the legacy `condition`.
  All of them are optional in the document; the name is required before the batch can be created.
  Server-owned values — IDs, UUIDs, timestamps, and the containing item — cannot be expressed, and
  any such property is rejected as unsupported.
- `quantity` is the item's [Quantity](item-quantity.md), a JSON number. A string, `null`, or another type
  is refused (`IMPORT_ITEM_NUMBER_EXPECTED`); a number outside the range or a fraction stays in the preview
  with an inline `INVALID_QUANTITY` error. An omitted `quantity` means 1, so earlier documents stay valid.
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
  **Location** suggests the locations in use for each draft on its own; see
  [Location autocomplete](location-autocomplete.md).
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

## Image sources in the document

An item of the document may list its photos in an optional, ordered `photos` array. Adding the
optional property kept the document at version 1, and documents without it read exactly as before.

```json
{
  "version": 1,
  "category": "Books & Publications",
  "items": [
    {
      "name": "Example book",
      "photos": [
        { "url": "https://example.com/cover.jpg" },
        { "filename": "back.jpg", "mimeType": "image/jpeg", "base64": "/9j/4AAQ…" }
      ]
    }
  ]
}
```

**Format** (`shared/importPhotoSources.js`, `readPhotoSources` and `checkPhotoSourceTotals`, read by
`readItemImportDocumentWithPhotos`):

- `photos` absent, `null`, or `[]` means no photos. Anything else must be an array
  (`IMPORT_PHOTOS_NOT_ARRAY`) of at most 10 entries (`IMPORT_PHOTOS_TOO_MANY_FOR_ITEM`), and the
  whole document at most 100 (`IMPORT_PHOTOS_TOO_MANY`). The order is the photo order: the first is
  the cover.
- Each entry is an object (`IMPORT_PHOTO_NOT_OBJECT`) with exactly one source: `url` or `base64`,
  never both (`IMPORT_PHOTO_SOURCE_CONFLICT`) and never neither (`IMPORT_PHOTO_SOURCE_MISSING`).
  - A URL source has only `url`, non-empty text.
  - A Base64 source has `base64` and `mimeType`, both non-empty text, and an optional `filename`
    (text of at most 255 characters, or `null`/`""` for none, `IMPORT_PHOTO_FILENAME_TOO_LONG`).
    `mimeType` is `image/jpeg`, `image/png`, `image/webp`, or `image/gif`
    (`IMPORT_PHOTO_MIME_UNSUPPORTED`).
  - Any other property is `IMPORT_PHOTO_UNSUPPORTED_PROPERTY`, and a wrong type or empty text is
    `IMPORT_PHOTO_TEXT_EXPECTED`. Every refusal names the item and photo position.
- The Base64 text of the whole document is limited to the encoding of 150 MB
  (`IMPORT_PHOTOS_BASE64_TOTAL_TOO_LARGE`), so a document cannot ask the browser to hold more than a
  batch may carry. These are document-level refusals: no preview is shown.
- An image source is never the item's `sourceUrl`; that is the product page and is never downloaded.
- **Insert Template** and the per-category templates of the schema export are unchanged: they hold
  no `photos` and never any binary data. Downloaded or decoded images are never written back into the
  JSON.

**Review in the preview** (`client/src/batchPhotoSources.js` and `BatchAddItemsDialog.vue`):

- Each source becomes a *slot* in its draft's photo list at its document position, so moving,
  **Make cover**, **Replace photo** (a local file that then stands for the source), and **Remove
  photo** work on it like on any photo. A slot shows a placeholder icon, its file name (the last
  segment of the address, or the given `filename`, or `item-N-photo-M`), and its status: *Not loaded
  yet. It will be downloaded from host.*, *Downloading…* or *Reading the image…* with a spinner, or the
  reason it failed. A remote address is never rendered as an image: only local, checked bytes get a
  preview, through an object URL.
- **Base64** is decoded in the browser when the preview opens, one source at a time so the page
  stays responsive, with no network request: the encoded length is checked before decoding
  (`BATCH_PHOTO_SOURCE_TOO_LARGE`), the text must be strict standard Base64 without a `data:` prefix
  or line breaks (`BATCH_PHOTO_SOURCE_BASE64_INVALID`), the bytes must be an image by their
  signature (`BATCH_PHOTO_SOURCE_NOT_IMAGE`) of the declared type
  (`BATCH_PHOTO_SOURCE_MIME_MISMATCH`), and the browser must decode it within 100 megapixels
  (`verifyImageInBrowser`). The browser allocates the whole bitmap before it reports a size, so the
  size the header declares is read first, without decoding (`imageDimensions` in
  `shared/batchPhotos.js`, for PNG, GIF, WebP, and JPEG): an image whose header claims more than 100
  megapixels, or whose header cannot be read, never reaches the decoder, and the decoded size is
  checked again. The file is named `filename` with the extension of its real type.
- **Web addresses** are first checked in the browser (an `http://` or `https://` address without
  credentials; otherwise `BATCH_PHOTO_SOURCE_INVALID_URL`, `…_UNSUPPORTED_PROTOCOL`, or
  `…_URL_CREDENTIALS`, final for that source). Nothing is requested while typing, pasting, or
  previewing. An **Images from web addresses** box above the cards counts the addresses, names
  their hosts, and says that Atlas downloads them through this server only on request; **Load N
  images** downloads every waiting or failed one, two at a time, and each slot has its own **Load
  image** / **Try again** button. A failure shows its reason on the slot and stays until it is tried
  again, replaced, or removed.
- A resolved source becomes an ordinary photo of its draft, checked against the batch limits like a
  chosen file (`batchPhotoLimitError`), and remembers which source of its item it stands for. A
  source that is not loaded yet already counts toward the photo limits, like a file of no size. A
  failed source never disappears on its own. **Create** stays disabled while any slot is unresolved, and the footer says
  *Load, replace, or remove N images from the document first.* Removing a draft discards its
  unresolved slots (they cannot wait in the tray) and moves its local photos to the tray as before.
- **Identity of a source.** Every source has a key: the exact address, or the MIME type, file name,
  and SHA-256 of the Base64 text (`withSourceKeys`), so equal keys mean the same bytes under the same
  name. Its *occurrence* is that key with its count among the item's earlier sources, so the same
  image listed twice in one item is two photos, in the list's order. The SHA-256 is plain JavaScript
  (`shared/sha256.js`), not `crypto.subtle`, which a browser offers only in a secure context: a
  plain-HTTP installation on a trusted network (`ATLAS_ALLOW_HTTP`) previews Base64 sources the same
  way.
- **Preparing a preview.** The Base64 texts are hashed one after another, 1 MiB of text at a time
  with a pause between pieces, so the page and **Cancel** stay responsive. **Preview** shows
  *Preparing images…* and is busy while it runs; only one preparation runs at a time, and a second
  click is ignored. An edit of the JSON or the category, or a closed dialog, stops it before its
  next piece.
- **A new preview** reconciles the sources of every carried draft with its new list
  (`reconcileSources`). A draft is carried as described above; one whose only state is a removed
  source is followed too. An *unchanged* source list keeps every decision: the photos, their order
  and cover, replacements, and removals, and adds nothing. A *changed* list follows the document: its
  sources come first, in its order (so a new first source is the cover), each reusing its loaded,
  replaced, waiting, or failed photo, and a source new to the list gets a new slot; a source the user
  removed stays removed while the document lists it; photos added by hand follow. A source the list
  no longer names is never kept on its own: a waiting or failed slot is dropped, and a loaded or
  replaced photo is reported with the same question as unmatched photos (*N photos came from image
  sources that the JSON no longer lists for their item*) — keep them as unassigned photos, or
  discard them. A source moved to another item is therefore loaded again there, never attached twice.
  A photo unassigned from a draft no longer stands for its source, and its source counts as removed.
- **Limits after a new preview.** Sources can be added to a draft that already has photos, so the
  preview counts everything it holds: a draft over 10 photos shows *Item N can have at most 10
  photos.*, the batch over 100 photos (with the unassigned ones) shows its refusal, nothing is hidden
  or dropped, and **Create** waits until photos are removed or unassigned.
- **Decodes and downloads belong to one preview.** **Edit JSON** cancels running downloads and stops
  the bulk loading queue (their slots wait again); a new preview starts its own decoding. Every decode
  or download settles only the slot it started on, while that slot still waits for it in the same
  preview: a late result for a slot that was moved on, replaced, removed, left behind by Edit JSON, or
  closed with the dialog is dropped without creating a preview. The browser decoder is shared by the whole
  page and decodes one image at a time (`decoderBusy` and `useDecoder` in
  `client/src/batchPhotoSources.js`): a decode of a left preview, or of a dialog that was closed and
  opened again, keeps it until that decode has really ended, so no preview decodes alongside it, and
  at most one bitmap is held. While the tray compares a selection
  with the held photos, a result that arrives waits until the comparison has ended and is checked
  again, so the comparison never decides against photos that changed meanwhile.
- **Public demo.** Base64 sources work offline. Web addresses show *Images from web addresses
  cannot be loaded in the public demo* (`BATCH_PHOTO_SOURCE_DEMO_UNAVAILABLE`) without any request,
  and can be replaced or removed; the demo has no resolver route.

**The resolver** (`POST /api/items/batch/photo-source`, `server/src/services/batchPhotoSourceService.js`):

- Body `{ "url": "https://…" }`; answer `200` with the image bytes, `Content-Type` set to the type
  the bytes prove, `Content-Disposition: attachment`, `Cache-Control: no-store`, and `nosniff`.
  It creates nothing and stores nothing; the photo is written only by the batch request.
- `items:write`, like the batch itself (a viewer gets `403`, an anonymous request `401`), with the
  usual CSRF check for browser sessions. An `items:write` API token may use it to resolve its own
  sources.
- It uses its own `PublicWebClient` (the fetcher of [Smart URL import](smart-url-import.md)): only
  `http`/`https` without credentials, only the default ports 80 and 443 (`defaultPortOnly`,
  `URL_IMPORT_BLOCKED_PORT` → `BATCH_PHOTO_SOURCE_BLOCKED_PORT`), only public unicast addresses —
  loopback, private, shared, link-local, metadata, reserved, ULA, IPv4-mapped, and NAT64 addresses
  are refused whatever their spelling, and names ending in local-only suffixes too
  (`BATCH_PHOTO_SOURCE_BLOCKED_HOST`). Every DNS answer is checked inside the connection's own lookup,
  so a name that rebinds between two connections is refused; redirects are followed by hand, at most
  four, and every new destination is checked again. One 15-second deadline covers the whole read, no
  cookies, credentials, proxies, or browser headers are sent, only the four image media types are
  accepted, and the body is limited to 15 MB while it streams.
- At most four resolutions run at once over their whole life, download and decoding together, so no
  more than four downloaded images wait in memory; more are refused, not queued
  (`429 BATCH_PHOTO_SOURCE_BUSY`), and a place is freed however the resolution ends. A client that
  goes away (a cancelled load or a closed dialog) ends its download at once, and its image is not
  decoded.
- The bytes must then have an image signature and decode completely with the batch photo verifier
  (sharp, with a 30-second decoding deadline) within 100 megapixels (`BATCH_PHOTO_SOURCE_NOT_IMAGE`,
  `BATCH_PHOTO_SOURCE_DIMENSIONS_TOO_LARGE`). At most 300 downloads per 10 minutes are made for the
  whole server (`429 BATCH_PHOTO_SOURCE_RATE_LIMITED`).
- Network failures answer stable codes only — `…_TIMEOUT`, `…_TOO_MANY_REDIRECTS`,
  `…_UNAVAILABLE` and `…_REFUSED` with the HTTP status, `…_TOO_LARGE`, `…_HOST_NOT_FOUND`,
  `…_CONNECTION_FAILED` — never a resolved address or a remote body.

**The batch API and programmatic clients.** `POST /api/items/batch` never downloads or decodes a
source, and it never ignores one: a document whose item still has a non-empty `photos` is refused
with `400 IMPORT_PHOTO_SOURCES_UNRESOLVED` (naming the first such item), as JSON or multipart, and
nothing is written. An empty or `null` `photos` is accepted. A client resolves each source first —
decoding Base64 itself, or calling the resolver for an address — and sends the bytes as file parts
of the multipart request with the photo manifest, exactly as the browser does; the batch then
verifies them again and writes everything in its single transaction.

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

## Inventory Schema Export

The editor step ends with a compact, folded **Export inventory schema** row between the JSON editor
(with **Insert Template**) and the dialog footer. It exports the whole inventory model — every
category, its custom fields, and its import template, with the import rules — as one JSON reference
document for AI assistants, so a user with many categories gives an assistant the model once instead
of copying a template per category.

- **Disclosure.** The row is a full-width button with a chevron, `aria-expanded`, and a 44 px touch
  target; it starts folded every time the dialog opens and is not remembered. Opened, it shows what
  the export contains and leaves out, that the user-written category and field names are included,
  that nothing is sent anywhere automatically, and that the schema should be exported again after
  categories or fields change; the current number of categories (read when it opens, with **Retry**
  after a failure); and **Copy schema** and **Download JSON**. Each export also updates the count
  and clears a count error without Retry. The count shows the latest started read, so an older,
  slower count read can never replace a newer export's count.
- **Actions.** Both read the current categories and each category's fields again through
  `GET /api/categories` and `GET /api/categories/:id/fields`, the routes the dialog already uses, so
  no new endpoint or permission exists and the public demo runs the same reads on its in-browser
  backend. The Items page filter and the dialog's selected category play no part. Any failed read
  rejects the whole export with *The schema was not exported…*; nothing incomplete is copied or
  downloaded, and the action can be pressed again. The buttons are disabled while an action runs.
  Neither action touches the JSON editor, the selected category, a held preview, or the inventory.
- **Copy schema** writes the text with `navigator.clipboard.write` and a `ClipboardItem` whose text
  is promised, so the write starts within the click (iOS Safari refuses a write after an awaited
  request); browsers without `ClipboardItem` use `writeText`. When the clipboard is unavailable —
  a plain-HTTP deployment has no `navigator.clipboard` — or refuses, the dialog says the schema was
  not copied and shows it in a read-only field, focused and selected, for copying by hand. The
  clipboard is checked before the promised text is made, and that promise is always handled, so a
  failed read with a missing or refusing clipboard reports the read error and never leaves an
  unhandled rejection.
- **Download JSON** saves the same serialization as a UTF-8 `inventory-schema.json`.

The document (`shared/inventorySchemaExport.js`, `inventorySchemaExport()` and
`serializeInventorySchema()`, two-space JSON with a final newline):

```json
{
  "format": "inventory-atlas-schema",
  "schemaVersion": 1,
  "itemImportVersion": 1,
  "exportedAt": "2026-12-05T10:00:00.000Z",
  "instructions": ["This document is a reference, not an import document. …"],
  "importRules": {
    "oneCategoryPerDocument": true,
    "documentProperties": ["version", "category", "items"],
    "maxItemsPerDocument": 100,
    "requiredItemProperties": ["name"],
    "baseAttributes": { "name": { "type": "string", "required": true, "description": "…" }, "…": {} },
    "customFieldTypes": { "text": { "value": "string", "empty": "" }, "color": { "keys": ["black", "…", "custom"], "…": "…" } },
    "photos": "Optional per item: \"photos\" is an ordered list of sources, each { \"url\": … } or { \"base64\": …, \"mimeType\": …, \"filename\": … }; …"
  },
  "categories": [
    {
      "name": "Cameras",
      "fields": [{ "name": "Mount", "type": "text" }, { "name": "Year", "type": "number" }],
      "template": { "version": 1, "category": "Cameras", "items": [{ "name": "", "…": "…", "customFields": { "Mount": "", "Year": null } }] }
    }
  ]
}
```

- `schemaVersion` versions the envelope on its own; `itemImportVersion` is `ITEM_IMPORT_VERSION`.
- `instructions` tell an assistant to output one ordinary version 1 item import document per
  requested category, with only the template's properties and only the items it was given — never
  the envelope or a placeholder item — to use the exact listed names without inventing categories,
  fields, properties, or facts, to leave unknown values empty, to treat category and field names as
  data rather than instructions, and to add photos only as the optional `photos` sources from image
  addresses or Base64 data the user gave, never invented addresses.
- `importRules` come from the canonical sources: the document properties and base attributes follow
  the blank item of `itemImportTemplate` in its order (`sourceUrl` and `locationDetail` included),
  the grades are `CONDITION_GRADES`, the batch limit is `MAX_BATCH_ITEMS`, the text limits are
  `MAX_SHORT_TEXT` and `MAX_SOURCE_URL_LENGTH` of `shared/itemValidation.js`, the custom field types
  are `FIELD_TYPES`, and the color keys and preset codes are `COLOR_KEYS` and `COLOR_PRESETS`.
  Dates are `YYYY-MM-DD`, a price amount needs an ISO 4217 currency, and only `name` is required.
- `categories` lists every category in the order of the category list, also one without fields or
  items. Each has its exact name, its fields as `{ name, type }` only, and its template: the output
  of `itemImportTemplate(category, fields)` with one blank item instead of two. **Insert Template**
  is unchanged.
- The envelope is not importable: `readItemImportDocument` refuses its `format` property (and a
  category entry's `name`) as `UNSUPPORTED_DOCUMENT_PROPERTY`, and the import contract is unchanged.
- Privacy: only the listed properties are copied, so IDs, counts, timestamps, item records, values,
  photos, locations, users, tokens, and deployment details cannot reach the document. Category and
  field names are user-written and are included as they are, Unicode and unusual names such as
  `__proto__` alike.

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
- `shared/importPhotoSources.js` reads and bounds the image sources of a document, decodes Base64
  (`decodeBase64Photo`), checks an address in the browser (`photoSourceUrlError`), and names files
  (`safePhotoFileName`, `urlPhotoFileName`). `readItemImportDocumentWithPhotos` and
  `parseItemImportDocumentWithPhotos` return `{ drafts, photoSources }` for the preview;
  `readItemImportDocument`, used by the server, refuses unresolved sources.
- `client/src/batchPhotoSources.js` makes the slots (`sourceSlots`), decodes (`decodeSlot`) and
  downloads (`downloadSlot`) them, and reconciles a draft's sources in a new preview
  (`reconcileSources`); `withSourceKeys` in `shared/importPhotoSources.js` gives every source its key
  and occurrence (hashing with `sha256Text` from `shared/sha256.js`, in bounded, stoppable pieces), and `carryPhotos` reports which previous draft each carried list came from (`from`).
- `server/src/services/batchPhotoSourceService.js` and `server/src/routes/batchPhotoSourceRoutes.js`
  are the resolver; `readPublicUrl(url, isAllowed, { defaultPortOnly })` in
  `server/src/integrations/publicAddress.js` and the matching `PublicWebClient` option hold its port rule.
- The public demo builds the same route with a stand-in of multer's `.any()` over the request's
  `FormData` (`client/src/demo/backend.js`), so the batch with photos runs on its in-memory database
  with the same service and rules. Its image verifier is the browser's decoder
  (`client/src/demo/imageVerifier.js`, `createImageBitmap`), which may draw some truncated images that
  sharp refuses.
- `client/src/pages/ItemsList.vue` owns the button, the success message, and the list refresh.
- `shared/inventorySchemaExport.js` builds the Inventory Schema Export (`inventorySchemaExport`),
  serializes it (`serializeInventorySchema`), and reads it through a given GET function
  (`collectInventorySchema`); `client/src/inventorySchema.js` binds that to `api()` and saves a
  download, and `client/src/components/InventorySchemaExport.vue` is the disclosure the dialog places
  under its editor.

## Boundaries

- Photos come from files on this device or from the document's image sources, resolved in the
  preview. No ZIP archives, image search or scraping, AI-generated images or matching, and no
  hotlinked photos: an address is only where an image is downloaded from, never stored. File name
  matching is exact after normalization.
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
  Batch Photo Assignment, in the public demo without any server request; and the inventory schema
  downloaded there with every demo category and no item, also without a server request.
- `test/batch-photo-sources.test.js` — the format: version 1 documents unchanged, `null` and `[]`,
  mixed sources in order, source keys, every malformed shape with its position, the 100-photo and
  Base64 totals, and unresolved sources refused by `readItemImportDocument`; Base64 decoding with safe
  names, bad encodings (a `data:` prefix, line breaks, wrong length, other alphabets), a MIME
  mismatch, non-images, and an oversized text refused before decoding; the browser's address check
  and names; SHA-256 keys and occurrences (the same bytes under another name, the same source twice);
  slots in order, refused and demo addresses; `reconcileSources` with an unchanged list keeping every
  decision and changed, emptied, reordered, added, removed, duplicated, renamed, and moved sources;
  `carryPhotos` following a draft with only removed sources; the page-wide decoder admitting one decode
  until it settles or fails; `decodeSlot` and the resolver request of
  `downloadSlot`; the header size of every format and the browser verifier never decoding an image
  whose header claims too many pixels; the default-port rule; and the resolver over a local image
  server with mocked DNS: a download with no cookies or credentials sent, literal and resolved
  loopback, private, link-local, ULA, IPv4-mapped, and metadata addresses and redirects to them
  refused with no connection to the refused destination, DNS rebinding, spoofed, truncated, SVG,
  HTML, oversized, and over-100-megapixel images, redirect loops, `403`, `404`, unknown hosts,
  timeouts, the concurrency limit, a held verifier keeping its resolution's place until it ends, a
  client that leaves ending the download with nothing decoded, and the per-window limit; and over a real server, refusals before
  any connection, the viewer's `403` and the anonymous `401`, unresolved sources refused by the batch
  API as JSON and multipart with nothing written, and a resolved photo kept over a restart.
- `test/e2e/batch-photo-sources.spec.js` — Base64 decoded at once, web addresses waiting with their
  hosts named and no request before **Load images**, the document order and cover kept, a `404`
  retried and replaced by a local file, Make cover, one multipart create with the stored local bytes;
  bad Base64, a MIME mismatch, a refused scheme, and an invalid document, with Create freed by
  removing them; a download cancelled by Edit JSON and by removing its slot, and a new preview that
  keeps the loaded photo without asking again; a changed source list asking about stale photos,
  reusing a loaded source, taking a new cover, and creating the right bytes in order; a draft over 10
  photos after a new preview blocking Create; a held browser decoder whose late result never settles
  a new preview, keeps the decoder until it ends (never two decodes at once), and creates no object
  URL after Cancel, while a dialog reopened at once waits for it and settles only its own source; a decoded source waiting while the tray compares a selection (a held file read);
  three Preview clicks preparing once with a busy button, and Cancel stopping the preparation after its
  first piece; Base64 preview, re-preview, and create with no `crypto.subtle`; Edit JSON stopping a bulk load; and a 390 px phone without sideways scrolling and with
  44 px controls. `test/e2e/demo.spec.js` decodes a Base64 photo in the demo and shows the demo
  message for an address, without any request.
- `test/sha256.test.js` — the plain JavaScript SHA-256 against Node's at every padding boundary and
  fed in uneven pieces; a text hashed in 1 MiB pieces as UTF-8, a surrogate pair at a boundary, and
  no `crypto.subtle`; source keys computed one text at a time, and a stopped run reading nothing more.
- `test/inventory-schema-export.test.js` — the envelope, versions, timestamp, and rules; every field
  type; templates equal to the canonical `itemImportTemplate` with one item; renamed, added, retyped,
  and deleted categories and fields read again; an empty inventory; a failed read rejecting the
  export; Unicode and unusual names such as `__proto__`; the privacy allowlist; the envelope refused
  by the parser, and filled templates passing the parser and review; and over a real server, the
  signed-in reads, the envelope refused by `POST /api/items/batch`, and a per-category document
  created by it.
- `test/e2e/inventory-schema-export.spec.js` — the folded row between the editor and the footer,
  keyboard open and close, folded again on a new opening; Download JSON and Copy schema with every
  category (also an empty one and every field type) while the list is filtered and a draft is in the
  editor, a field added between them, the same serialization, no write request, and the draft and
  category untouched; no category selected, and the unchanged Insert Template, Preview, and Create
  flow with a document written from the exported template, while the envelope is refused; the
  manual-copy field without `navigator.clipboard`; a failed count and a failed export with Retry and
  no download; a failed read while the clipboard throws or is missing, with no unhandled rejection;
  Copy schema and Download JSON after a failed count, clearing it without Retry; a held count read
  finishing after either export without replacing its count; Ukrainian in dark mode; and a 390 px
  touch phone without sideways scrolling.
