# MCP OAuth burst test waits for every request (#110)

- **Completed:** 2026-12-05
- **Version:** 0.76.0 (unchanged; test-only fix)
- **Branch:** `bugfix/110-mcp-consent-burst-race`

## Summary

The release workflow of `v0.76.0` failed in **Validate release → `npm run mcp:test`**. The test
`simultaneous authorization requests stay within the pending capacity, share one Atlas read, and
recover` in `mcp/test/oauth.test.js` failed with `the capacity refused some ({"200":120})`.

The test released the held Atlas read as soon as the pending places were full (`MAX_PENDING`, 50).
Requests still on their way then arrived after the first pages were kept. By then a client's newest
request replaced its oldest, so at most 36 pages remained (12 clients × `MAX_PENDING_PER_CLIENT`),
and nothing was refused. On a slow runner this happened at random.

The test now holds Atlas until every request has reached the server: each one either holds a place or
has already been refused, since no page can be served while Atlas is held. It asserts that this point
was reached before releasing Atlas. All earlier assertions are unchanged: the capacity, the 503
refusals, the per-client limit, one Atlas read, and the recovery. No application code changed.

## Verification

- `npm run mcp:test`: 85 passed, 0 failed, in six consecutive local runs. In one other run, three
  tests of `mcp/test/httpServer.test.js` (untouched) failed once and did not fail again.
- `npm run lint` passes.
- No browser-visible change, so the Playwright suite was not rerun.
