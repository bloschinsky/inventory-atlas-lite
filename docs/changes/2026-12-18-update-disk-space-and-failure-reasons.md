# Update disk space check, lower peak, backup rotation, and failure reasons (#140)

- **Completed:** 2026-12-18
- **Version:** 0.81.1
- **Branch:** `bugfix/140-update-disk-space`

## Summary

On a Proxmox container with the default 8 GiB disk, updates from About failed at the pre-update
backup with *database or disk is full*, after minutes of downloading and building, and About only
said that the update did not complete. The updater now measures first, needs less space, keeps its
backups within the limit, and reports why it failed. See
[Self-update](../features/self-update.md#disk-space-rotation-and-failure-reasons) and
[Disk space for updates](../proxmox.md#disk-space-for-updates).

- **Space check.** `scripts/update.sh` starts with the new step `checking_space`:
  `ial_check_update_space` in `scripts/lib.sh` estimates the work copy as 1.5 × the measured installed
  `app` directory and the backup as `inventory.sqlite` plus its `-wal`, with a 256 MiB margin, counts
  as free the previous code, interrupted work directories, and the backups the rotation will remove,
  and checks both peaks (the build alone, then the build plus the backup; separately per filesystem
  when code and data are on different ones). What deleting frees is counted in disk blocks, without
  blocks shared through hard links, so a sparse remnant cannot make up free space; the code is
  measured in disk blocks too, the database by its logical size. The updater measures again after
  removing the previous code, and checks the real free space before writing the backup. Both checks
  also reserve the rollback's peak: a copy of the backup next to the database while the backup stays. A refusal
  happens before the download, changes nothing, and reports `disk_full` with `requiredBytes` and
  `availableBytes`.
- **One copy of the release.** The release is built in `/opt/inventory-atlas-lite/.update.*` on the
  code's filesystem and renamed into place by the swap; the `cp -a` into a second staging copy is
  gone. The archive is removed after unpacking, and `npm ci` and `npm prune` use a cache inside the
  work directory that is removed right after them, so no npm cache is left behind. The previous
  release's code and work directories of interrupted updates are removed before the build. A `flock`
  keeps a second updater from running at the same time.
- **Ordering.** The backup stays last, immediately before the swap, so it holds exactly the data the
  replaced code leaves behind and the rollback restores it.
- **Rotation.** Right before the backup, `ial_prune_backups` removes the remnants of failed backups
  (`inventory-*.sqlite.partial*`) and the oldest backups beyond `IAL_KEEP_BACKUPS - 1`, by the
  timestamp in their names, so at most 5 exist at any time and the newest one is never removed
  before the new one exists. Any file in `backups/` with another name stops every deletion there;
  with 5 backups already present, the update then refuses during its first checks, before the
  download, with the new reason `backup_rotation_blocked`, instead of writing a sixth. A failure
  before the backup step removes no backup; a failed backup has already rotated, so the 4 newest
  remain. `server/src/cli/backup.js` also removes the
  SQLite `-journal`, `-wal`, and `-shm` files beside its `.partial` copy when it fails.
- **Recovery.** Every failure once the service is being stopped (stop, swap, units, start of the new
  version, health check) goes through one recovery, also from the exit trap: the previous code comes
  back, the pre-update database too once the new version has been started, and `rolled_back` is
  reported, with the original step and reason, only when the previous version is healthy again. It
  touches code and database only once systemd reports the service `inactive` or `failed`. The
  restore writes and verifies a copy beside the database, moves the replaced database and its journal
  aside, and renames the copy into place, putting everything back if any step fails. A service that
  does not stop, a failed restore, or a failed restart or health check of the previous version reports
  `rollback_failed` at `rolling_back` (or, before the swap, the original failure with the
  installation unchanged), names the service's real state, and never starts old code on an
  unrestored database.
  The download runs in the updater's own shell instead of `$( )`, so a failed download, checksum, or
  unpack reports its own step.
- **Failure status.** The status file carries `reason`, `requiredBytes`, and `availableBytes`. A final
  failure keeps the step it happened in (the exit trap no longer writes a null step) and a reason code
  from `UPDATE_FAILURE_REASONS` in `shared/updateSteps.js`: derived from the step by
  `ial_failure_reason`, or set explicitly for a full disk (the space check, a backup whose output says
  the disk is full, or any failed step with less than 64 MiB left), blocked backup rotation, a failed
  health check, and a failed rollback. The server accepts only known reasons and non-negative integer sizes; an interrupted
  updater keeps its last step with the reason `interrupted`, and an updater that never starts reports
  `not_started`.
- **About.** A failed update shows a localized (EN/UK) explanation of its reason, the space needed and
  available for a full disk, *Failed step: …*, and the command
  `journalctl -u inventory-atlas-lite-update`.
- **Default disk.** `proxmox-install.sh` now creates a 16 GiB disk (`DISK_GB`, was 8). A container
  keeps the OS (~1 GB), the code and the previous code (~0.7 GB each), the database, up to 5 update
  backups and 10 pre-restore copies, and an update adds ~1 GB plus another copy of the database. With
  photos in the database, a 0.5 GB database already fills 8 GiB at an update's peak. Existing
  containers keep their size; the guide shows how to check and grow it.
- **Documentation.** `docs/proxmox.md` (update flow, backup retention, the new *Disk space for
  updates* section with `df -h`, `pct resize`, and the cache cleanup), `docs/features/self-update.md`,
  `docs/features/proxmox-one-line-installer.md`, `README.md`, and both user guides.

### Peak disk usage

The numbers are those reported in the issue for 0.81.0 (installed code ~692 MB, work copy ~800 MB
after `npm ci`, npm cache ~175 MB, database plus WAL ~600 MB); they were not measured again on a
container for this change.

| | Before | After |
| --- | --- | --- |
| Release copies during the update | work copy in `/tmp` (~800 MB) + staging copy (~700 MB) | one work copy (~800 MB, plus its own npm cache of ~175 MB only during `npm ci`) |
| Backup at the peak | +600 MB, with 6 backups present | +600 MB, after pruning to 4, so 5 present |
| Removed before the build | nothing | previous code (~692 MB) |
| Added at the peak | ~2.1 GB | ~1.4 GB, ~0.7 GB net of the removed previous code |
| Left behind | npm cache entries, `.partial*` remnants | nothing |

### Limits

- The first update to 0.81.1 runs the installed 0.81.0 `update.sh`, which has no space check and
  copies the release once more; the re-sourced 0.81.1 `lib.sh` already gives it the private npm
  cache and the failed step and reason of a failure after the download. Everything else applies
  from the update after.
- The `disk_full` detection of a failed step other than the space check and the backup is a
  threshold on the free space when the failure is handled.

## Verification

- `npm run lint` — passed.
- `npm test` — 544 tests: 543 passed, 1 skipped (`shell scripts pass shellcheck`; shellcheck is not
  installed here). `test/scripts.test.js` gained the failed step and reason in the status file, a
  reason for every step, the space check with reclaimable space, the rotation and its refusal of
  foreign files, and a real `update.sh` run without space that stops within seconds, before any
  network or systemd call, with the installation unchanged. `test/update.test.js` covers the new
  status fields and the `interrupted`/`not_started` reasons, `test/backup-cli.test.js` the journal
  remnants, and `test/e2e.test.js` the new idle status shape. With the user guides checked out as LF,
  `test/landing.test.js` passes 20/20 (its two guide tests fail on a CRLF checkout only).
- `npm run build` — passed.
- `npm run test:e2e` (with `APP_VERSION=0.81.1` and the local port overrides) — 403 passed, including
  `test/e2e/about.spec.js` (11 tests, 2 new: a failure's reason, step, journal command, and the space
  of a full disk in English, and the same in Ukrainian).
- Review follow-up: `test/scripts.test.js` runs the real `update.sh` and `lib.sh` end to end on a
  scratch installation with root, systemd, the build, and the network stubbed (success; download,
  checksum with an explicit and the latest tag, and unpack failures with their own step; a failed
  health check and a failed start rolled back with the database; a failed restore and a failed
  restart of the old version as `rollback_failed` without starting it; the backup limit with a
  foreign file), plus the space check with real files and a sparse remnant (on filesystems with
  sparse files) and a restore whose copy fails. Second review round: a service that does not stop
  (for the swap, and for the recovery), a journal that cannot be moved aside and a final rename that
  fails, and the rollback's space peak with a database larger than the code. `test/scripts.test.js`
  also ran on Linux (node:24-bookworm in Docker) with shellcheck 0.9.0: 28/28 passed. After the second
  round: `npm run lint` passed, `npm test` passed apart from three unrelated Windows flakes that pass
  on rerun (auth, cloud backup, color field), `npm run build` passed, and `npm run test:e2e` 403 passed. After these fixes: `npm run lint` passed, `npm test` 549 tests (548
  passed, 1 skipped: shellcheck), `npm run build` passed, and `test/e2e/about.spec.js` 11 passed.
- Not done here: a real update on a Proxmox container (or disposable LXC) with a nearly full disk,
  refused cleanly and successful with just enough space, and a measured peak. That needs a Linux
  host with LXC and is left for the release check.
