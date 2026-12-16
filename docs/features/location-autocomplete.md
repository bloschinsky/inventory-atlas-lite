# Location autocomplete

## Summary

Every form that edits an item's own **Location** — the shared item form, the item cards of **Batch
Add Items from JSON**, and **Restore to inventory** — suggests the locations already in use in the
connected inventory, so common places such as `Garage` do not have to be retyped. The suggestions
come from Atlas itself, not from the browser's form history, so they look and work the same on
desktop browsers and on iPhone Safari. Location stays free text: a suggestion only fills the field.

## User-visible behaviour

- Focusing **Location** in Add Item, Edit Item, a duplicated or AI-drafted item, a template form
  (Smart URL import fills that same form), a proposed item of Batch Add from JSON, or the **On its
  own, at a location** choice of Restore to inventory shows up to 10 locations in use, most used first and then alphabetically, even while the field is
  empty. Typing narrows them with a case-insensitive prefix match (`gar` → `Garage`), Cyrillic
  included (`гар` → `Гараж`).
- A suggestion is chosen by tap, click, or `ArrowDown`/`ArrowUp` and `Enter`. It sets the whole
  exact value and never submits the form, creates the batch, or restores the item. `Escape` closes
  the list (in a dialog, the first `Escape` closes only the list and the dialog stays open), `Tab` leaves the field, and a tap
  elsewhere closes it, all keeping the typed text. `Enter` without a highlighted suggestion submits
  the form as before.
- Any new location can be typed and saved; it is suggested for the next item.
- Spellings that differ only in case or surrounding spaces are one suggestion, shown in the most
  used spelling. Empty locations are never offered.
- Only locations someone actually sees are offered: the Location of each active item that is not
  stored inside another item. A nested item is displayed at its outermost container's Location, so
  its own saved value is hidden and never suggested, and a container counts once however many items
  it holds. Retired items add nothing.
- On a phone whose keyboard leaves too little room below the field, the list opens above it and
  scrolls within the visible space. Options are at least 44 px tall on touch screens.
- In Batch Add each proposed item has its own combobox, list, and option ids, built from the draft's
  stable id and never from its position, so removing a draft or previewing again never shows a stale
  list or fills another item. A choice only changes that draft: **Edit JSON** still returns to the
  pasted text, and **Create N Items** saves it. In Restore, **Restore to inventory** saves it with the
  ordinary lifecycle change and its history.
- Inside a dialog the list stays within the visible part of the dialog's scrolling body: it opens
  above the field when the body has too little room below it, and it is never taller than the room
  it has. When neither side has room for one whole option, or the field is scrolled out of sight, no
  list is shown (and none is announced) until a scroll or resize makes room; the field keeps working
  as a text field meanwhile.
- If the request fails, Location behaves as a plain text field and saving is unaffected.

The Specific location, the translation button, and the detach/rehome choice that rewrites Location
programmatically are unchanged.

### Audited Location controls (#115)

- With suggestions: `ItemDraftFields.vue` (Add, Edit, Duplicate, AI-drafted, and template forms, and
  Smart URL import, which hands its values back to the item form), `BatchAddItemsDialog.vue`, and
  `RestoreItemDialog.vue`. The public demo serves the same endpoint from its own in-browser
  inventory, so it never suggests another inventory's locations.
- Intentional exceptions: **Bulk Replace Value** keeps its own From/To suggestions over the
  bulk-replace values endpoint with usage counts, which include saved values that are not displayed
  placements; **Move to…** and **Stored inside** choose a container, not a Location; the Items and
  Hierarchy filters, the item details, and the Dashboard only display or filter locations. Specific
  location and Transferred To are outside this feature.

## Implementation overview

- `GET /api/items/location-suggestions?search=&limit=` returns `[{ "value": "Garage", "usage_count": 3 }]`.
  It needs `inventory:read`, like the item reads (Administrator, Viewer, and tokens with that scope);
  see [authentication and access](authentication-and-access.md).
- `ItemRepository.listRootLocations()` reads `TRIM(location)` with a count per exact spelling over
  active items with `parent_item_id IS NULL`, in one parameterless query. `ItemService.locationSuggestions`
  folds the case with `toLocaleLowerCase()` (SQLite's `NOCASE` and `LIKE` fold ASCII only), filters
  by prefix, picks the most used spelling of each group, sorts by usage and then `localeCompare`, and
  caps `limit` at 20 (default 10; anything that is not a number uses the default). The search text
  is only compared in JavaScript, so it never reaches SQL. The query reads one row per distinct
  top-level location, which stays small for a personal inventory.
- `client/src/components/LocationAutocomplete.vue` is the one Location combobox: the shared
  `FieldAutocomplete.vue` bound to the location suggestions endpoint. `ItemDraftFields.vue`
  (`id="item-location"`), `BatchAddItemsDialog.vue` (`batch-item-<entry id>-location`), and
  `RestoreItemDialog.vue` (`restore-location`) use it with their existing `v-model`s and labels.
- `FieldAutocomplete.vue` stops `Escape` from reaching the document while its list is shown, so the
  dialogs' document-level `Escape` handlers close the dialog only on the next press. Its placement
  also keeps the list within every scrolling or clipping ancestor of the field (such as a dialog's
  `.modal-body`) and ignores the page's sticky top bar inside a dialog. Its `max-height` is the real
  room on the chosen side; below `MIN_ROOM` (56 px) on both sides, or with the field outside the
  visible area, `fits` is false and the list is not `shown` (no `aria-expanded`, no arrow-key
  highlight), while the scroll and resize listeners stay on so it returns when room appears. The combobox's
  touch selection, outside-tap closing, keyboard highlight, and viewport-aware placement are
  described in [custom-field autocomplete](custom-field-autocomplete.md); they also apply to
  Transferred To and text custom fields.
- No schema change and no new interface string.

## Verification

- `test/services.test.js` covers case and whitespace grouping, Cyrillic case folding, ordering,
  stale nested values, a container counted once, retired items, a box taken out of its container,
  wildcard and quote characters, and the limit bounds. `test/e2e.test.js` calls the endpoint over
  HTTP.
- `test/e2e/location-autocomplete.spec.js` covers the desktop flow (combobox attributes, suggestions
  on focus, filtering, deduplication, nested and retired items, keyboard and mouse selection without
  a submit, a new value saved and then suggested), a failing endpoint, and, with touch emulation at
  390 px, tap selection, a tap outside, 44 px options, and the list opening above the field in a
  short viewport. For Batch Add it covers unique ids per draft, independent choices by keyboard and
  mouse, a free-text location, Escape that keeps the dialog, Enter that creates nothing, removing a
  draft, Edit JSON and a new preview, and the saved values after Create; for Restore, suggestions,
  the first and second Escape, Enter that does not restore, the saved choice, and a failing endpoint.
  On a phone with a short viewport it checks that the Batch Add list stays inside the dialog body,
  above the last card's field and below the first one's, and tap selection in Restore. With a visible
  body too short for one option around a centred field, no list is shown; after a resize the list
  appears inside the body, hides when the field is scrolled away and returns when it is back, and
  its first option is wholly visible and tappable.

## Notes and limitations

- Matching is prefix-based; there is no fuzzy search, and suggestions cannot be renamed or removed
  other than by editing the items.
- The list is positioned in CSS above or below the field and is not moved out of its container; it
  is sized to the visible part of its clipping ancestors instead.
- Real iPhone Safari was not tested for #115; the phone behaviour is verified with touch emulation.
