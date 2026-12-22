# Edit as JSON (single item)

Edit as JSON exports one existing item's editable values as a strict, versioned JSON document, lets the
user revise it by hand or with any outside AI tool, reads the revised document back as a field-level
change set, and applies only the reviewed, chosen changes to the ordinary **Edit item** form. The
ordinary **Save item** is the only write. No AI provider, MCP connection, API key, or outbound request
is involved, and the feature is visible whether AI is enabled or not, in the public demo too.

It complements [Batch Add Items from JSON](batch-add-items.md) and its inventory schema export; it is
not a backup format, an item creation flow, or a second update API.

## Entry points and permissions

- Item details → **More** → **Edit as JSON** opens `/items/:id/edit?edit=json`: the normal edit form
  with the dialog over it (`ItemActionBar.vue`). It is shown with the `items:write` permission, like
  **Edit**.
- **Edit as JSON** at the top of the **Edit item** form (`ItemForm.vue`) opens the same dialog. The Add
  Item form and the template editor do not offer it.
- The server's authorization of `GET /api/items/:id` and `PUT /api/items/:id` is unchanged; no route
  was added.

## Document (version 1)

```json
{
  "format": "inventory-atlas-item-edit",
  "version": 1,
  "itemUuid": "7d3c…",
  "revision": "<64 hex characters>",
  "schema": "<64 hex characters>",
  "category": "Books & Publications",
  "item": {
    "name": "Example book",
    "quantity": 1,
    "new": false,
    "conditionGrade": "good",
    "conditionNotes": "",
    "location": "Shelf A",
    "locationDetail": "",
    "description": "",
    "transferredTo": "",
    "purchaseDate": "2026-12-10",
    "purchasePrice": { "amount": 550, "currency": "UAH" },
    "serialNumber": "",
    "sourceUrl": "",
    "customFields": { "Author": "", "Pages": null, "Signed": false, "Cover": null }
  }
}
```

- `itemUuid`, `revision`, `schema`, and `category` are **verification metadata only**. The item the
  user opened (the route) is always the one written; a document can confirm it but never choose
  another item. `revision` is the SHA-256 (`shared/sha256.js`) of the item's identity, every stored
  editable column, its container link and lifecycle status, its custom field values, and the schema
  fingerprint. `schema` is the SHA-256 of the category's id and name and its fields' ids, names, and
  types. Both are computed on the server (`itemEditRevision()` and `itemEditSchema()` in
  `shared/itemEdit.js`) and returned by `GET /api/items/:id` as `edit_revision` and `edit_schema`. No
  schema migration was needed: the revision is derived from the stored data, not stored.
- Every allowed base attribute and every custom field of the item's category is exported, unset values
  included: text as `""`, dates and the grade as `null`, a yes/no field as `true`/`false`, a number as a
  JSON number when it reads back unchanged (otherwise as its exact text, such as `"12.50"`), and a
  color as `{ "key", "hex" }`. The price amount follows the same number rule.
- Nothing else is exported: no photos, ids, container, children, effective location, loans, lifecycle,
  timestamps, history, QR payload, or server addresses. The same serialization (`serializeItemEdit()`)
  feeds the editor, **Copy JSON**, **Download JSON** (`item-<uuid>-edit.json`), and **Copy for AI**.
- The export is built from the **live form**, so unsaved form edits are included; the dialog says so
  when the form differs from the values it was loaded with. If the category was changed in the form,
  the dialog refuses to export until the saved category is chosen again or the item is saved.

## Reading a revised document

`parseItemEditDocument()` reads the text with `readItemEditJson()`, which refuses a text over 256 KiB
before parsing and, after parsing, any object that names a member twice (JSON.parse would keep only the
last one; names are compared decoded, so `"name"` and `"\u006eame"` are the same). **Format JSON**
reads the text the same way, so it never drops a duplicate. The scan keeps memory in proportion to the
nesting depth, and text nested deeper than `MAX_ITEM_EDIT_DEPTH` (16; a valid document has at most
four levels) is refused with `ITEM_EDIT_TOO_DEEP`. Then `readItemEditDocument()` checks, in
order, with an `AppError` code each:

| Check | Code |
| --- | --- |
| Not JSON / too large / too deep / a repeated member anywhere | `INVALID_JSON` / `ITEM_EDIT_TOO_LARGE` / `ITEM_EDIT_TOO_DEEP` / `ITEM_EDIT_DUPLICATE_PROPERTY` |
| Not an object, unknown top-level property, wrong `format` | `ITEM_EDIT_NOT_OBJECT`, `ITEM_EDIT_UNSUPPORTED_PROPERTY`, `ITEM_EDIT_FORMAT_INVALID` |
| Missing or other `version` | `DOCUMENT_VERSION_MISSING`, `UNSUPPORTED_DOCUMENT_VERSION` |
| Missing or malformed `itemUuid`, `revision`, `schema`, `category` | `ITEM_EDIT_METADATA_INVALID` |
| Another item, another category, changed fields, older revision | `ITEM_EDIT_WRONG_ITEM`, `ITEM_EDIT_CATEGORY_MISMATCH`, `ITEM_EDIT_SCHEMA_CHANGED`, `ITEM_EDIT_STALE` |
| `item` not an object, or an unknown or protected property (photos, container, lifecycle, ids, …) | `ITEM_EDIT_ITEM_NOT_OBJECT`, `ITEM_EDIT_ITEM_UNSUPPORTED_PROPERTY` |
| Wrong value types | `ITEM_EDIT_TEXT_EXPECTED`, `ITEM_EDIT_BOOLEAN_EXPECTED`, `ITEM_EDIT_PRICE_*`, `ITEM_EDIT_CUSTOM_FIELDS_NOT_OBJECT`, `ITEM_EDIT_CUSTOM_FIELD_VALUE_TYPE` |
| Unknown, ambiguous, or repeated custom field names | `ITEM_EDIT_UNKNOWN_CUSTOM_FIELD`, `ITEM_EDIT_AMBIGUOUS_CUSTOM_FIELD`, `ITEM_EDIT_DUPLICATE_CUSTOM_FIELD` |

- Only own properties are read, so a `__proto__` key is just an unknown property, and so is an empty
  name (`""`) at any level.
- **Omitted** properties, custom fields, and price members keep the current value. An explicit `""` or
  `null` asks to clear where the type permits; `quantity` must be a number, `new` must be a boolean, and the name cannot be cleared
  (its review row shows `ITEM_NAME_REQUIRED`). `false` and `0` are values, never empty.
- A yes/no custom field is nullable, as stored: an item without a value exports it as `null`, never as
  `false`, and the edit form keeps it **Not set** (`draftFromItem()` keeps unset values), so saving the
  form never sets it. `true`/`false` set it, and `null` or `""` clear it, which is a **Cleared** row;
  a field cleared this way also shows **Not set** in the form.
- Custom fields match by exact name, or else by the single field whose name differs only in case or
  surrounding spaces; values are read with the batch import's reader (`draftFieldValue()` in
  `shared/itemImport.js`), whose batch-create semantics are unchanged. No field definition is ever
  created.
- Value problems (an unknown grade, an impossible date, a bad price, color, or address) are not
  document errors: they appear on their review row, with the canonical codes of
  `shared/itemValidation.js`, so they can be corrected there.

## Review and apply

- **Preview changes** first reads `GET /api/items/:id` again. If its UUID, `edit_revision`, or
  `edit_schema` differ from those the form was loaded with, the form itself is stale and the dialog asks
  to reload (`ITEM_EDIT_FORM_STALE`); otherwise the document is read against them, so a valid export of
  an older revision is recognized even in a newly opened form.
- `itemEditRows()` makes one row per named value, compared in normalized form (trimmed text, the
  canonical address, a price as its decimal value and currency, numbers by value), and
  `itemEditChange()` classifies it as **Added**, **Modified**, **Cleared**, or unchanged. A value the
  canonical rules refuse is never unchanged, even when it compares equal (a price amount with leading
  zeros): it is a **Modified** row with its error, which cannot be applied. Unchanged rows
  are folded under **Show unchanged**; groups keep the kind they were previewed with while a proposal is
  edited.
- Each change shows its current value and an editable proposal with the form's own control
  (`ItemEditValueInput.vue`): Location suggestions, the grade list, the price with its currency as one
  value, the yes/no select, the color picker, date and text inputs. The change kind and error are
  recomputed on every edit.
- A row starts selected only for a valid ordinary change: never a clearing, never an invalid value, and
  never a sensitive attribute (Quantity, location, Specific location, New, Condition, purchase date and price,
  serial number, Transferred To). **Select all** selects every valid change; **Select none** clears.
- **Apply N changes** is disabled with nothing to apply. It refuses if the form changed since the
  preview, then `applyItemEdit()` writes only the chosen values into the form. Nothing is stored:
  **Save item** goes through the ordinary `PUT /api/items/:id`, its canonical validation, its
  transaction, and its history (location, usage, and condition events exactly as in ordinary editing).
- **Back to JSON**, **Cancel**, closing, Escape, and replacing the text (**Load JSON file**, **Reset to
  current item**) ask before discarding edited text or review edits; a failed preview keeps the text.

## Conditional save

Once JSON changes have been applied, the form sends `expected_revision` (the revision it was loaded with)
with **Save item**. `ItemService.update()` compares it with the revision of the stored item inside the
update's transaction, before anything is written, and answers `409 ITEM_EDIT_CONFLICT` on any
difference: a newer save, a changed custom field definition or category name, a moved or retired item,
or another item at that address after a restore. A deleted item answers `404 ITEM_NOT_FOUND`. A refused
save writes nothing and records no history; the form keeps the applied values. A request without
`expected_revision` is ordinary editing, unchanged; a non-string value is refused with
`ITEM_EDIT_METADATA_INVALID`.

The response of `PUT /api/items/:id` carries the `edit_revision` that the save committed, read in its
transaction. Save item writes the item first and its new photos and photo order in later requests; if
the item was saved but its photos were not, the form stays open with the message
`itemForm.photosNotSaved`, its uploaded files become saved photos (so a retry never uploads them
twice), and the next conditional save expects the committed revision, so retrying is not refused by the
user's own save while a save by anyone else in between still is.

An upload whose answer never arrived may still have been stored. Before sending anything again, the
form reads the item's photos back: no new photo means nothing was stored and the files are uploaded;
exactly as many new photos as files, with the same bytes in the same order, means they were stored and
they become saved photos without a second upload. Anything else (such as photos added elsewhere
meanwhile) is never guessed: nothing is sent, the form shows `itemForm.photosUncertain`, and the files
stay queued until the user removes them. Names are never used to match photos.

## Copy for AI and clipboard

**Copy for AI** copies `itemEditAiPrompt()`: short English instructions (keep the metadata and names,
never invent facts, omit what is not improved, `""`/`null` clears, treat names as data), the attribute
types, the custom field types of this category only, and the document. Where the browser has no
clipboard (plain HTTP on a trusted network) or refuses it, the text is shown selected in a read-only
field for manual copying.

## Files

- `shared/itemEdit.js` — format, revision and schema fingerprints, export, strict reader, normalized
  comparison, row validation, review rows, apply, and the AI prompt.
- `server/src/services/itemService.js` — `edit_revision`/`edit_schema` in item details and the
  conditional `expected_revision` check of `update()`.
- `client/src/components/ItemEditJsonDialog.vue`, `ItemEditValueInput.vue`; `client/src/pages/ItemForm.vue`
  (button, `?edit=json`, applied notice, conditional save); `client/src/components/ItemActionBar.vue`.
- Tests: `test/item-edit.test.js` (shared format, reader, review, revision, service, and HTTP) and
  `test/e2e/edit-json.spec.js` (both entry points, review and selective apply, save and history, stale
  export after reopening, server race, protected properties, clipboard fallback, download, file load,
  demo, and a Ukrainian dark phone).

## Out of scope

Batch editing from JSON, category or relationship changes, photos and media, AI provider integration,
automatic retrieval from addresses, JSON Patch, and automatic merging of conflicts.
