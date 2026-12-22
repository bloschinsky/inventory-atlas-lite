# Contextual item view

An existing item opened from the **Items** list is shown in a dialog over that list. Closing it returns
to exactly the same list: search, filters, sort, columns, page, scroll position, and selection.

## Behavior

- **What opens it.** The item name, **View**, **Edit**, and any other item link of the list, in the table
  and on the phone cards. Everything else shows the ordinary standalone page: a typed, bookmarked, or
  shared address, a QR scan, a new tab, a reload, and links from other pages such as the Dashboard or
  Hierarchy. Addresses are the same `/items/:id` and `/items/:id/edit` in both presentations, by number
  or UUID. Add Item, AI Add Item, Duplicate, and Save as template stay ordinary pages.
- **Presentation.** A wide dialog on desktops and a full screen from the `md` breakpoint down. The
  heading (with the breadcrumb) and **Close item** stay in a fixed header, the content scrolls on its
  own, and **Save item** and **Cancel** of the form stay in a fixed footer. The list behind is inert.
- **Moving around.** View → Edit → Save shows the refreshed details in the same dialog; an Edit pressed in
  the list saves to the details too. **Cancel** returns to the details, or to the list when Edit was
  pressed there. Container, contents, and history links open the other item in the same dialog.
- **Closing.** Close, **Escape**, and a press outside the dialog return to the list in one step from
  anywhere. The breadcrumb links are explicit navigation: they open a fresh general or category list.
- **History.** One item is one browser history entry: the form replaces the details and Save or Cancel
  replaces the form. Back therefore leaves an item for the one it was opened from or for the list, also
  from its form, and Forward reopens the item's last view, never a saved form. Related items and the full
  history add entries of their own.
- **Focus.** Closing returns the focus to the link that opened the item, without scrolling. When its row
  is gone, the results of the list take the focus.

## Refreshing the list

A successful change (edit, photo, placement, transfer, retire, restore, delete) reloads the covered list
with its own query after 250 ms, so the writes of one save are one request; closing earlier reloads it at
once, and a change still running then reloads it when it finishes. Deleting an item closes only that item:
if another one was opened before the answer, it stays open. The shown items stay until the answer arrives, so the scroll position is kept. An item that no
longer matches disappears, a page that no longer exists gives way to the last one, and a deleted item
leaves the selection. A failed reload keeps the items and shows the error with **Retry**.

## Unsaved changes

The edit form of an existing item, in the dialog and on its own page, asks before its changes are
discarded by Close, Escape, Cancel, Back, Forward, another page, Sign out, or a reload. Changed are the
values (also those applied from JSON, a URL, or a translation), category, container, placement choice, and
new or reordered photos; a saved photo is deleted at once and is never pending. Restoring a value leaves
nothing to discard. Text or review values changed in **Edit as JSON** and not yet applied count too, by
the rule of that dialog's own Close. While a save or the deletion of a saved photo runs the form cannot
be left. A failed photo save keeps the form open
with its photos, as before, and so do changes made while the save was running. An ended session leads to
sign-in without a question, because nothing could be saved any more.

## Phones

**Save item** and **Cancel** of an existing item stay at the bottom of the screen in both presentations,
above the on-screen keyboard and the safe area, and focused fields scroll clear of them. They submit the
same form as before. An error brings its message into view.

## Implementation

- `client/src/itemOverlay.js` wraps `router.push`: a navigation from the list or the dialog to an item
  marks its history entry with the list session and the position of the list's entry. Sessions live in
  memory and end when the page area leaves the list, so an entry without a live session is standalone in
  a reload, another tab, or after signing in again. Closing uses that position to go back in one step.
- `App.vue` keeps rendering the list's route in the page area and `ItemOverlay.vue` renders the item's
  route with the ordinary `ItemDetails.vue` and `ItemForm.vue`, which teleport their heading and form
  actions into the dialog when `itemOverlayKey` is injected.
- `ItemDialogLayer.vue` wraps the dialogs of both pages. In the contextual view it moves them out of the
  inert dialog, keeps Tab inside, and returns the focus. The dialog sits below the full Item History and
  Settings, and the shell's own dialogs open above all of them. Its scroll lock is a body class of its own.
- `client/src/unsavedChanges.js` is the guard shared with Settings; `client/src/keyboardInset.js` measures
  the keyboard through `visualViewport`.
- No API, database, or route change. The demo behaves the same in its hash addresses; its guided tour
  always opens the standalone pages.

Browser coverage: `test/e2e/item-overlay.spec.js`.
