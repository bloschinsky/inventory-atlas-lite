# Location autocomplete in Batch Add and Restore (#115)

- **Completed:** 2026-12-16
- **Version:** 0.78.1
- **Branch:** `bugfix/115-location-autocomplete-consistency`

## Summary

The Location suggestions of #94 were only in the shared item form. The item cards of **Batch Add
Items from JSON** and the **On its own, at a location** choice of **Restore to inventory** used plain
text inputs, so an iPhone Safari user saw no suggestions there.

- `client/src/components/LocationAutocomplete.vue` is a thin wrapper that binds the shared
  `FieldAutocomplete.vue` to `GET /api/items/location-suggestions`. `ItemDraftFields.vue`,
  `BatchAddItemsDialog.vue`, and `RestoreItemDialog.vue` use it with their existing `v-model`s, labels,
  and ids. A batch draft's ids come from its stable entry id (`batch-item-<id>-location`), never from
  its position. No backend, schema, JSON format, or interface string changed.
- `FieldAutocomplete.vue` now stops `Escape` from reaching the document while its list is shown. The
  Batch Add, Restore, and loan dialogs close on a document-level `Escape`, so before this change one
  press closed the dialog and discarded the edits. Now the first press closes only the list. With no
  list shown, `Escape` closes the dialog as before. This also fixes the Recipient field of the loan
  dialog, which already used the component.
- The list's placement now also keeps it within every scrolling or clipping ancestor, such as a
  dialog's `.modal-body`. Inside a dialog it ignores the page's sticky top bar, which lies under the
  dialog. Before, a list low in a scrolling dialog body could extend past its bottom and be cut off.
  After review, the list is never taller than the real room on its side (the former 96 px minimum is
  gone). When neither side has room for one whole option (`MIN_ROOM`, 56 px), or the field is out of
  sight, the list is not shown or announced until a scroll or resize makes room. The arrow keys,
  Enter, and Escape treat it as closed meanwhile.
- Edit JSON keeps its documented behaviour: it returns to the pasted text, and a new preview starts
  again from that document. A Location chosen in the preview is saved only by **Create N Items**.

### Audited Location controls

- With suggestions: the item form (`ItemDraftFields.vue`: Add, Edit, Duplicate, AI-drafted, and
  template forms, plus Smart URL import, which fills the same form), Batch Add, and Restore. The demo
  uses the same route table over its own in-browser inventory.
- Intentional exceptions: Bulk Replace Value keeps its own From/To suggestions with counts. Move to…
  and Stored inside choose a container. The detach/rehome choice of the item form writes Location
  programmatically. Filters, item details, Hierarchy, and the Dashboard only display locations.

## Verification

- `npm run lint`: passed.
- `npm test` on the reviewed head: 496 passed, 1 skipped, 0 failed. Earlier runs made while
  Playwright ran in parallel lost one to three different server-process tests (Color field, batch
  import, Specific location) to the load; all of them passed in the full rerun.
- `npm test` on the first head: 492 of 497 passed in the first run. Two `test/releaseHistory.test.js` failures came
  from bumping the version during the run; that file then passed 4/4. Two `test/landing.test.js`
  guide tests fail on this Windows checkout because of CRLF line endings, as on `master`. With the two
  guides converted to LF, `test/landing.test.js` passed 20/20.
- `npm run build`: passed.
- `test/e2e/location-autocomplete.spec.js`: 10 tests passed, 6 of them new; the sixth, added after
  review, covers a visible body too short for one option, a resize, scrolling the field away and
  back, and a wholly visible, tappable first option, and fails against the first head's component.
  The first five are (Batch Add and Restore on
  the desktop, Restore with a failing endpoint, and Batch Add and Restore on a phone). Against the
  previous `FieldAutocomplete.vue`, the Restore Escape test and the scrolling-body placement test
  fail.
- `APP_VERSION=0.78.1 npm run test:e2e` (with `E2E_API_PORT=3800 E2E_CLOUD_STUB_PORT=3801
  E2E_LANDING_PORT=4200`, because the default ports are reserved on this machine): the first
  full run was stopped at test 277 of 379 because the machine ran low on memory. On the reviewed
  head the two projects ran separately with the same settings: `--project=app` 364 passed and
  `--project=tour` 16 passed, 0 failed.
- Real iPhone Safari was not tested; the phone behaviour is verified with Playwright touch
  emulation only.
