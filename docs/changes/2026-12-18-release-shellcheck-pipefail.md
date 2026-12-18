# Release check fix: shellcheck codes and grep races under pipefail (#140)

- **Completed:** 2026-12-18
- **Version:** 0.81.2
- **Branch:** `bugfix/140-shellcheck-sc2329`

## Summary

The release workflow for `v0.81.1` failed in *Validate release* on the test
`shell scripts pass shellcheck`, so nothing was published: no GitHub Release, no Docker image, no
Proxmox archive. Locally the test is skipped without shellcheck, and shellcheck 0.9.0 in Docker
reports the fallback stubs in `scripts/update.sh` as SC2317 (unreachable), which the directive
already disabled. The runner's newer shellcheck (0.11.0 reproduces it) reports the same stubs as
SC2329 (never invoked) instead.

- **Fallback stubs.** The directive above the fallback functions for an older `lib.sh` now disables
  both SC2317 and SC2329.
- **`grep -q` under `pipefail`.** shellcheck 0.12.0 also reports SC2337: `grep -q` stops at the
  first match, the writer before it can then die of SIGPIPE, and with `set -o pipefail` the whole
  condition fails although the match was found. The six affected checks now let `grep` read its
  input to the end and discard the output: the Node.js version check in `install.sh`; the
  downloaded-script check, the template choice, and the downloaded-template check in
  `proxmox-install.sh`; and the disk-full detection of a failed backup and the first-administrator
  check in `update.sh`.
- **Version.** `v0.81.1` is a tag without a published release. Following "one version, one tag",
  the fix is released as 0.81.2 instead of moving the tag; the 0.81.2 history entry says that the
  0.81.1 changes arrive with it. `docs/proxmox.md` now names 0.81.2 as the first release with the
  16 GiB default and the space check.

## Verification

- shellcheck in Docker (`koalaman/shellcheck`) on `scripts/*.sh`: 0.9.0, 0.10.0, 0.11.0, and 0.12.0
  (`stable`) all clean. Before the fix, 0.11.0 reported the five SC2329 findings of the failed run.
- `test/scripts.test.js` on Linux (node:24-bookworm in Docker, shellcheck 0.9.0): 28/28 passed.
