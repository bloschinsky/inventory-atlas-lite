# Playwright browser tests

## Summary

A small Chromium test suite drives the real application through the browser, so the Vue client, the
Vite `/api` proxy, Express, and SQLite are verified together. It complements the API acceptance tests
in `test/e2e.test.js` rather than duplicating their validation detail, and it is part of the
development contract: a user-facing change is not finished until its browser coverage is updated.

## User-visible behaviour

This is a developer-facing capability. Contributors run:

```bash
npx playwright install chromium   # once per environment
npm run test:e2e
```

The suite starts its own API and Vite processes, runs the tests, and stops everything afterwards. A
failing test makes the command exit non-zero.

## Implementation overview

- `playwright.config.js` defines the isolated test ports, the API and Vite processes started for the
  run, and two Chromium projects. `tour` holds `tour.spec.js`, and `app` holds every other spec. The
  guided tour plays at its real pace and takes most of the suite's time. It runs on the in-browser
  demo and never touches the shared database, so its tests may run in parallel. The release workflow
  runs each project as its own job and gives `tour` three workers. `npm run test:e2e` runs both
  projects, one test at a time. `npm run test:e2e -- --project=tour --workers=3` runs only the tour.
  The tests that play every chapter again for Replay, the Ukrainian demo, and the phone run under
  reduced motion. That drops the beats and the typing cadence. The first full play and Auto Play keep
  the animated pace. Retries are disabled locally so unstable tests stay visible.
- `test/e2e/run.js` is the launcher behind `npm run test:e2e`: it allocates the ports, creates the
  temporary data directory, passes the environment to the processes, and cleans up on success and on
  failure. `test/e2e/environment.js` and `test/e2e/helpers.js` hold the shared setup.
- Express runs with `DATA_DIR` pointing at a temporary directory, so the suite never reads or writes
  `data/inventory.sqlite`.
- Every page needs a session, so `test/e2e/globalSetup.js` creates the `e2e-admin` account in that
  directory's `auth.sqlite` and signs in once through the API; the `app` project starts every page with
  that browser state, and `test/e2e/fixtures.js`, whose `test` every app spec imports, gives the
  `request` fixture the same session and its `X-CSRF-Token` header for preparing data. The API server
  runs with a 24-hour `AUTH_REAUTH_WINDOW_MS`, so restore, reset, and account changes need no password
  confirmation mid-suite; `auth.spec.js` ages a session of its own to exercise the confirmation. Specs
  that test signing in use an empty `storageState`. The Vite proxy keeps the browser's `Host` header
  (`changeOrigin: false`), so the API's same-origin check sees the page's own address.
- Specs cover the main workflows: `navigation.spec.js` (reaching every page and the folded desktop
  sidebar expanding on hover and on keyboard focus), `categories.spec.js`, `items.spec.js`
  (create, search, edit, delete, and the Transferred To badge and suggestions), `category-navigation.spec.js`
  (the item breadcrumbs and the category address of the Items list), `item-overlay.spec.js` (an item over
  the Items list, its unsaved changes, and the phone form actions), `photos.spec.js`, `nesting.spec.js`, `suggestions.spec.js`,
  `backup.spec.js`, `ai-add-item.spec.js` (AI-assisted creation, recoverable provider errors, and
  server-only API key storage), `theme.spec.js` (the system colour scheme, an explicit light/dark
  choice, and its persistence), and `responsive.spec.js`, which runs at a `390 x 844` phone viewport
  and covers the offcanvas navigation, the mobile item cards, and the item detail order.
  `fluid-workspace.spec.js` covers the full-width application workspace from phone to `2560px`.
  `print-labels.spec.js` covers item selection and the A4 label print view, including PDF page
  counts from Chromium's print output. `batch-items.spec.js` covers the Batch Add from JSON template,
  preview editing, removal, and batch creation. `add-item-menu.spec.js` covers the Items page Add
  item entry points: the AI Add Item shortcut, the complete menu and its order, Escape, outside
  presses, focus return, disabled Batch Add without categories, and a menu inside the viewport with
  untruncated English and Ukrainian labels from `320px` to `1440px`. `item-actions.spec.js` covers
  the Item details action bar: the desktop buttons and the More menu order, the separated red Delete
  item and its confirmation, routes and dialogs, Escape, keyboard, outside presses and taps, disabled
  AI and URL import, Refresh from Source, lent and retired items, one row of Edit, QR Code, and More
  with Transfer in the menu at `320px` to `390px`, and Ukrainian in dark mode. `landing.spec.js` covers the public landing page,
  which an extra web server builds for production and previews under a Pages-style base path; see
  [Public landing page](landing-page.md). The same server builds the public demo into that site, and
  `demo.spec.js` runs it there without any API server; see [Public demo](public-demo.md).
  `tour.spec.js` runs its guided tour there; see [Guided tour of the public demo](demo-guided-tour.md).
- Tests locate elements by accessible role, label, and visible name, use unique record names, and
  wait for observable UI state instead of fixed sleeps. Generated reports, traces, screenshots, and
  videos are ignored by Git.
- Desktop tests that interact directly with page content first move the synthetic pointer away from
  the folded-hover sidebar when its initial position could otherwise expand the overlay in CI.

## Verification

`npm run test:e2e` runs the suite in Chromium against an isolated application. It is the last step of
the project's standard check sequence:

```bash
npm run lint
npm test
npm run build
npm run test:e2e
```

## Notes and limitations

- Chromium only; there is no cross-browser matrix, no visual regression snapshots, and no CI
  workflow.
- The browser must be installed once with `npx playwright install chromium` before the first run in a
  new environment.
- Detailed API validation and persistence edge cases stay in the `node:test` suite.
