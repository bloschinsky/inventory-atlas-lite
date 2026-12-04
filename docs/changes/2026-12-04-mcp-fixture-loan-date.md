# MCP acceptance fixture loan with a fixed start date (#105)

- **Completed:** 2026-12-04
- **Version:** 0.74.7 (unchanged; the unpublished `v0.74.7` tag moves to the merge commit of this fix)
- **Branch:** `bugfix/105-mcp-fixture-loan-date`

## Summary

The release workflow of `v0.74.7` failed in **Validate release → `npm run mcp:test`**: every test of
`mcp/test/acceptance.test.js` failed in its seed hook with `EXPECTED_RETURN_BEFORE_TRANSFER`.
`mcp/test/scenarioFixture.js` lent the "Travel tripod" at the current time with the fixed due date
`2026-12-01`; from 2026-12-02 that due date was before the loan start, and the server correctly
refused it. Nothing was published.

The loan now has a fixed `transferred_at` (`2026-11-20T10:00:00.000Z`) before its due date, like the
returned flash loan of the same fixture, so the fixture no longer depends on the run date. The
acceptance assertion on the open loan (`Synthetic neighbour`, due `2026-12-01`) is unchanged. No
application code changed.

## Verification

- `npm run mcp:test`: 85 passed, 0 failed (20 acceptance tests failed before the fix).
- `npm run lint` passes.
- No browser-visible change, so the Playwright suite was not rerun for this fix; the release
  workflow runs it again for the moved tag.
