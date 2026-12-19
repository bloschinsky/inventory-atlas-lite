# Flaky end-to-end test of the phone location list (#147)

- **Completed:** 2026-12-19
- **Version:** 0.83.1 (unchanged; only an end-to-end test changed)
- **Branch:** `techdebt/147-flaky-location-list-test`

## Summary

The first `v0.83.1` release run failed in *End-to-end (app)* on one test:
`location-autocomplete.spec.js` › *on a phone › a list with no room in the dialog body waits until
there is room*. The other 386 tests passed. `boundingBox()` of the first suggestion returned `null`,
and the assertion on its `y` threw. That release changed only the Dockerfile and the version. The
same test passed in the 0.83.0 release run and in local runs, and rerunning the failed job published
0.83.1.

The cause is in the test. Its previous step scrolls the dialog body away from the field and back,
then waits only until the listbox is visible. Every scroll and resize places the list again in
`FieldAutocomplete`, which shows it with `v-if` according to the room it has at that moment, so the
list and its options can be replaced or briefly hidden while the scroll settles. The test then read
both boxes once, and `boundingBox()` gives `null` for an element that is detached or hidden.

The test now waits for the first option to be visible. It then polls the two boxes with
`expect.poll` until the first option lies wholly inside the list. The assertion is unchanged; it
only waits for the list to settle instead of reading a single frame.

## Verification

- The test 20 times in a row (`--repeat-each=20`, one worker): 20 passed.
- `test/e2e/location-autocomplete.spec.js` in the `app` project: 10 passed. An earlier run of the file
  had one failure in another test, *Batch Add from JSON suggests locations for each proposed item on
  its own*, which this change does not touch. That run was started right after the 20 repetitions,
  and the failure did not recur: the file passed completely afterwards, and that test passed 10 times
  out of 10 with `--repeat-each=10`. Without a reproduction its cause is not known, so it is left
  unchanged.
- ESLint on the changed file: clean.
