# Landing page product refresh (#98)

- **Completed:** 2026-12-31
- **Branch:** `feature/98-landing-refresh`
- **Version:** 0.87.0 (unchanged: only the public page, its screenshots, tests, and documentation changed, not the application)

## What changed

- **Seven numbered sections instead of five.** Organize, Describe, Label, Find, and Understand keep their
  anchors (`hierarchy`, `items`, `photos-qr`, `find`, `dashboard`); Track (`track`) and Automate
  (`automate`) are new. The AI copy moved from Understand to Automate, and Understand now covers records
  against physical units, reports, and presets.
- **Access & Integrations** (`access`), a band of three cards before Install: accounts and roles, API
  tokens, and the optional MCP adapter.
- **Guide links** in every section and access card, in the language of the page.
- **Three new screenshots** in both languages: report preview, item history, and the Edit as JSON review.
- **Corrected alt texts** of the phone, hierarchy, item details, search, and Dashboard screenshots, in both
  languages.
- `npm run landing:screenshots -- --only=<names>` captures selected images; captures run in UTC.

See [Public landing page](../features/landing-page.md).

## Decisions

- The hero, release badge, demo button, six facts, installation paths, and final call to action are unchanged.
- The 8 existing screenshot subjects and the 6 social images were kept: the only client change since they
  were captured affects the AI item form, which none of them shows.
- The history screenshot adds a loan, its return, and a condition grade to the seeded move through the demo
  interface. The demo itself starts with the move only.
- AI, sign-in, and tokens are described in text only, because the demo cannot show them truthfully.

## Verification

- `npm run lint`, `npm run build`, `npm run landing:build`, `npm run demo:build`: pass.
- `npm test`: 617 of 619 pass, 1 skipped, 1 failed with `ECONNRESET` in `test/auth.test.js` while the build
  and lint ran beside it. That file passes alone (7 of 7).
- `npm run test:e2e`, run in parts with `APP_VERSION=0.87.0`: 467 of the 468 tests pass. Four of them failed
  first while parts ran side by side (`ai-add-item`, `add-item-menu` in both languages, and one tour test)
  and passed when repeated alone.
- The remaining one, `condition-grading.spec.js:54`, is intermittent: it failed 2 of 6 repeats on this branch
  and also on an unchanged `master` (1 of 7), at the same line. The expanded sidebar covers the button. The
  application and that test are identical on both.
- Layout measured in both languages from 360 to 1920 px: no sideways scrolling.

## Limitations

- At 320 px the page scrolls sideways by 37 px, because the GitHub button in the unchanged navigation does
  not fit. The tested range starts at 360 px.
- No screen reader was used; heading order and accessible names were checked.
- The published Pages site has to be checked after the merge, in both languages.
