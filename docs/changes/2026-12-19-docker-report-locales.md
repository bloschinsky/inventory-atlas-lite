# Docker image fix: the interface texts of the report engine (#145)

- **Completed:** 2026-12-19
- **Version:** 0.83.1
- **Branch:** `bugfix/145-docker-report-locales`

## Summary

The release workflow for `v0.83.0` failed in *Publish Docker image* at *Verify startup and
persistent data*. The smoke-test container stopped at startup with `ERR_MODULE_NOT_FOUND` for
`/app/client/src/i18n/locales/en.json`, imported from `server/src/reports/reportMessages.js`.
Nothing was published: the image was built only for the smoke test, and *Create GitHub Release* was
skipped.

The report engine of 0.83.0 (#129) reads its labels from the interface locale files, so the server
now imports `client/src/i18n/locales/{en,uk}.json` and `client/src/i18n/core.js`. The runtime stage of
the `Dockerfile` copies only `dist`, `server`, `shared`, `node_modules`, `package.json`, and
`LICENSES`. Proxmox and manual installations keep the whole source tree, and every test runs from a
checkout, so only the image was affected. This is the same kind of gap as
[the 0.14.1 fix](2026-09-21-fix-docker-shared-module.md).

- **Dockerfile.** The runtime stage also copies `client/src/i18n`: the two locale files and
  `core.js`, which imports nothing. The interface texts stay in one place.
- **Regression test.** `test/scripts.test.js` follows every relative import reachable from
  `server/src/index.js` and checks that each file lies under a path the runtime stage copies. It
  reads those paths from the `Dockerfile`, so a server import that the image would lack now fails
  `npm test` instead of the release.
- **Version.** `v0.83.0` is a tag without a published release. Following "one version, one tag",
  the fix is released as 0.83.1 instead of moving the tag; the 0.83.1 history entry says that the
  0.83.0 report engine arrives with it.

## Verification

- The Docker daemon was unavailable locally. The runtime stage was reproduced instead, from the
  `COPY` lines of its `Dockerfile` (`package.json`, `node_modules`, `dist`, `server`, `shared`,
  `client/src/i18n`, `LICENSES`). Started with `NODE_ENV=production` and `--production`, that layout
  answered `/api/health` with `ok` and version 0.83.1. Without the new `COPY` line, the same layout
  stopped with the `ERR_MODULE_NOT_FOUND` of the failed run.
- The new test fails without the `Dockerfile` change (it lists `client/src/i18n/core.js` and both
  locale files) and passes with it.
- `npm run lint`: clean. `npm run build`: succeeds.
- `npm test`: everything passes except the two guide tests of `test/landing.test.js` that fail on a
  Windows working copy with CRLF line endings (CI checks out LF).
- `npm run test:e2e` was not rerun: nothing that runs in a checkout changed. The release workflow
  runs both end-to-end projects again for the tag.
