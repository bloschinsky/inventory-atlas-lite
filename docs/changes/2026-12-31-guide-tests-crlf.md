# Guide tests that pass in a Windows checkout (#162)

- **Completed:** 2026-12-31
- **Version:** 0.87.0 (unchanged; only a unit test file changed)
- **Branch:** `techdebt/162-guide-tests-crlf`

## Summary

Two tests in `test/landing.test.js` edit the text of the user guides with patterns that contain `\n`. Git
on Windows checks the Markdown out with CRLF (`core.autocrlf=true`), so the patterns never matched and
both tests failed there, although they passed in CI on Linux.

The tests now read the guides through `editableGuide()`, which turns CRLF into LF before they edit the
text. What they check is the same, and the guide build, which accepts both line endings, is unchanged.

## Verification

- `test/landing.test.js` and `test/docs.test.js`: all 26 tests pass with both guides in CRLF and with both
  in LF.
- `npm test` on Windows: 616 of 617 pass, 1 is skipped, none fail. `npm run lint` passes.
- Playwright was not run: nothing that a browser loads changed.
