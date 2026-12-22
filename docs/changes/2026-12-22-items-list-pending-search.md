# Items list: cancel the pending search when leaving the page (#156)

- **Completed:** 2026-12-22
- **Version:** 0.84.2
- **Branch:** `bugfix/156-items-list-pending-search`

## Summary

The release workflow for `v0.84.1` stopped at `print-labels.spec.js:47`, so nothing was published: the
label print page had recorded a `GET /api/items` and three thumbnail requests beside its one batch
request.

- **Fix.** The Items list waits 250 ms after typing before it searches, and leaving the page did not
  cancel that wait, so the request was sent from the next page. It is now cancelled when the list is
  unmounted. The defect is older than 0.84.1 (a probe showed it on 0.84.0 too). Since #153 the list
  keeps its category after Back, so the label test finds its item without waiting for the search and
  can leave earlier; that is the likely cause of the failure, which was not reproduced locally.
- **Label print test.** It no longer counts thumbnails of the Items list it leaves, which load on their
  own time. It still requires exactly one batch request and none per item.
- The completion record of #153 said that leaving the page sends no request; it now names this case.
- `v0.84.1` stays as an unpublished tag; its changes arrive with 0.84.2.

## Verification

- `test/e2e/items.spec.js`, *leaving the list cancels the search request that is still waiting*: fails
  without the fix with the late request, passes with it.
