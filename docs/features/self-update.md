# Self-update from the About dialog

## Summary

The About dialog can ask the backend whether a newer stable release exists on GitHub and, on a
Proxmox/LXC installation, start the existing `inventory-atlas-lite-update` updater from the
interface. The feature is a safe interface to the update infrastructure that already existed: no
update logic was reimplemented in JavaScript, the browser never talks to GitHub, and the web
application still runs unprivileged, without sudo and without any way to gain privileges.

## User-visible behaviour

The update panel sits under the identity block of the About dialog and has one state at a time.

| Situation | What the panel shows |
| --- | --- |
| Default | A **Check for updates** button |
| While checking | *Checking for updates...* |
| Already current | *Inventory Atlas Lite is up to date.* |
| Newer release, self-update supported | *New version available: `<version>`* and an **Update to `<version>`** button |
| Newer release, self-update unsupported | *New version available: `<version>`*, the reason it cannot install it, and a **View release** link to the GitHub release page |
| Check failed | A short readable message and the **Check for updates** button again |

Pressing **Update to `<version>`** does not start anything. It replaces the panel with a
confirmation step showing `current → new`, the note that a database backup will be created
automatically and that the application may be temporarily unavailable, and **Cancel** / **Update**.

After **Update**, the panel shows the five phases of an update - **Download**, **Build**, **Back
up**, **Install**, **Verify** - as a Tabler step indicator with the current phase highlighted. Under
it is one readable line for the step the updater reports (listed in `shared/updateSteps.js`, for
example *Checking the SHA-256 checksum*, *Installing dependencies with npm ci*, *Compiling the Vue
client with Vite*, *Snapshotting the SQLite database*, *Swapping in the new code*, *Waiting for the
health check to report the new version*), an indeterminate progress bar, and the time elapsed since
the update was started. The two long steps, installing dependencies and building the client, rotate
a short hint every four seconds that describes what really happens during them, such as
*Tree-shaking the code nobody imports* or *Politely declining the CUDA and TensorRT binaries*. An
updater that reports only its coarse state, such as the release being replaced during its own
update, is shown with the state's line (*Preparing the update*, *Downloading the new version*, and
so on) under the phase that state belongs to.

The backend is stopped and started again during the update, so failing requests are an expected part
of it: the panel then shows *Waiting for the application to come back* and keeps polling. When the
backend has not answered for three minutes, the panel adds a warning with the silent time and
suggests checking that the container is still running on the Proxmox host. Once the
updater reports success and `/api/health` answers with the installed version, the panel shows
*Update completed successfully.* with the new version and reloads the page.

If the updater rolls back, the panel shows *Update failed.* and *Inventory Atlas Lite was restored
to version `<version>`. Your database was preserved.* If it fails without a rollback, the panel shows
*Update failed.* and the explanation of the reason the updater reported (see
[Failure reasons](#failure-reasons)), for a full disk also *The update needs `<required>` of free
disk space; `<available>` is available.*, and in both cases *Failed step: `<step>`* and the
command that shows the details, `journalctl -u inventory-atlas-lite-update`. A failure without a
known reason keeps the general *The update did not complete…* text. Raw updater output is never
shown; the details stay in the system journal.

The update state lives outside the dialog component, so closing About and opening it again during an
update shows the same progress, and the polling continues either way.

## Deployment capability

What the panel may offer is decided by one explicitly configured value, never guessed from `/proc`,
cgroups, or the filesystem layout:

```env
DEPLOYMENT_TYPE=proxmox-lxc
```

| `DEPLOYMENT_TYPE` | Check for updates | Self-update | Configured by |
| --- | --- | --- | --- |
| `proxmox-lxc` | Yes | Yes | `scripts/install.sh` writes it into `/etc/inventory-atlas-lite.env` |
| `docker` | Yes | No | `ENV DEPLOYMENT_TYPE=docker` in the `Dockerfile` |
| `manual` | Yes | No | The fallback when `NODE_ENV=production` and nothing is configured |
| `development` | Yes | No | The fallback otherwise |

An unknown value is treated as the fallback and logged. `canSelfUpdate` is additionally false when
the privileged updater unit is not installed on the machine, so a Proxmox installation that predates
this feature reports the truth instead of offering a button that cannot work.

## API

| Endpoint | Behaviour |
| --- | --- |
| `GET /api/update/check` | Returns `currentVersion`, `latestVersion`, `updateAvailable`, `releaseUrl`, `publishedAt`, `deploymentType`, and `canSelfUpdate` |
| `POST /api/update/apply` | `202` with the initial status, `400` when there is nothing newer, `409` when an update is already running, `501` when the deployment cannot self-update, `500` when the updater could not be started, `403` when the request is not same-origin |
| `GET /api/update/status` | Returns `state`, `step`, `reason`, `requiredBytes`, `availableBytes`, `fromVersion`, `toVersion`, `startedAt`, `message`, and `reportedAt` |

The states are `idle`, `preparing`, `downloading`, `backing_up`, `installing`, `restarting`,
`verifying`, `success`, `failed`, and `rolled_back`. `step` is one of the identifiers in
`shared/updateSteps.js`, or `null` when the updater reports none or writes one the server does not
know. `reason` is one of `UPDATE_FAILURE_REASONS` in the same file, or `null`;
`requiredBytes` and `availableBytes` are non-negative integers for `disk_full` and `null`
otherwise. Anything else in the file is reported as `null`.

A running state that the updater has not rewritten for longer than its unit's one-hour
`TimeoutStartSec` is reported as `failed` with the reason `interrupted`, the step it last reported,
and the message *The update was interrupted before it finished.* An update request that no updater
picks up within 90 seconds is reported as `failed` with the reason `not_started`. An updater killed outright - by the OOM killer, or together with its container - never
writes a final state, and without this its last running state would refuse every later update with
`409`.

`GET /api/update/check` reads the releases of the one repository configured in the backend, ignores
drafts, prereleases, and tags that are not comparable versions, and compares the newest remaining
release with the running version using semantic versioning. The answer is cached for ten minutes, so
opening About repeatedly costs one GitHub call. GitHub is called without credentials. The check, the
status, and the update itself need `maintenance:manage` (administrators only; viewers see no update
panel), and starting the update also needs a password confirmed within the last ten minutes (see
[authentication-and-access.md](authentication-and-access.md)).

GitHub being unreachable, rate limiting the check, answering with something unexpected, or
publishing a version that cannot be compared are all reported as short messages with a `502` or
`503`; the technical detail goes to the server log.

## Security model

The privileged part of an update is a dedicated systemd unit, and the application's only influence
over it is the existence of one marker file:

```text
Vue About dialog
  -> POST /api/update/apply            (same-origin only, no body)
  -> Express, running as inventory-atlas
  -> creates /var/lib/inventory-atlas-lite/update-requested
  -> inventory-atlas-lite-update.path  (systemd watcher)
  -> inventory-atlas-lite-update.service (oneshot, root)
  -> /usr/local/sbin/inventory-atlas-lite-update
```

- The application is never root, is never given sudo, and keeps `NoNewPrivileges=true`. A marker
  file in its own data directory is all it can create; it cannot start, stop, or configure a unit.
- The marker carries a timestamp and nothing else. No command, version, URL, repository, branch, or
  shell argument can be passed from the frontend into the privileged side, because nothing from the
  request is read at all.
- The repository the updater installs from is a constant in the backend and in `scripts/lib.sh`.
- The updater service removes the marker before it starts, so the watcher is armed again for the
  next request and a finished update cannot trigger itself a second time.
- The updater runs in its own unit, outside the application's cgroup and process tree, because it
  stops and starts the application service it is updating.
- `POST /api/update/apply` refuses requests whose `Sec-Fetch-Site` is cross-site or whose `Origin`
  is a different host, so no other site can start an update.
- Concurrent updates are refused with `409`, both while this process is waiting for the updater to
  pick the request up and while the status file reports a running update.
- Docker gets no access to `/var/run/docker.sock` and cannot update itself; the panel offers the
  release page instead.

## Updater behaviour and rollback

`scripts/update.sh` is unchanged in what it does - resolve the latest stable release, verify its
checksum, back up SQLite, stop the service, swap the code, reinstall the units, restart, check
`/api/health`, and roll back on failure - and gained two things:

- it writes its progress to `/var/lib/inventory-atlas-lite/update-status.json` (world-readable,
  written atomically), which is how the About dialog follows an update that outlives the request.
  Besides the coarse state it reports a detailed `step` through `ial_update_step`; the download and
  build helpers in `lib.sh` are shared with `install.sh`, so a step is written only once the updater
  has reported a state;
- a rollback now restores the pre-update database as well as the previous code. Restoring only the
  code is not enough once the failed release has migrated the schema, so the backup taken before the
  update is put back, the stale WAL and shared-memory files are removed, and the restored version is
  health-checked before `rolled_back` is reported.

Every failure once the service is being stopped goes through the same recovery (`recover` in
`scripts/update.sh`, also run from the exit trap): a failed stop, swap, unit reload, or start of the
new version, not only a failed health check. It first stops the service and goes on only once
systemd reports it `inactive` or `failed`, so no process can still hold the database; the main flow
checks the same after its own stop, before the swap. A service that does not stop is never worked
around: when the code was not swapped yet, the installation is unchanged and the update reports
`failed` with the original step and reason (`install_failed` for the stop); after the swap it
reports `rollback_failed` and touches neither the code nor the database. Then it puts the previous code back when the swap has begun,
restores the pre-update database once the new version has been started (it may have migrated the
schema even if the start then failed), starts the previous version, and reports `rolled_back` with
the step and reason of the original failure only when that version passes its health check. The
restore writes a copy of the backup next to the database and verifies it with `cmp`, then moves the
replaced database and its `-wal`/`-shm` aside into a directory of their own and renames the copy
into place. Every step is checked on its own; if any fails (the copy, for example on a full disk,
moving a journal aside, or the final rename), whatever was moved aside is put back, so the live
database keeps its own journal and the restored one never meets a stale one. Only after the rename
is the set-aside directory removed. When the code cannot be
put back, the database cannot be restored, or the previous version does not start or stay healthy,
the updater reports `failed` with the step `rolling_back` and the reason `rollback_failed`, keeps
the pre-update backup, and does not start the previous version on a database it could not restore. The status message and
the journal name the state systemd reports for the service, rather than assuming it is stopped.

## Disk space, rotation, and failure reasons

An update that fills the disk fails at its most expensive point, so `scripts/update.sh` measures
before it downloads anything and keeps its own peak low:

1. **Space check** (step `checking_space`). `ial_check_update_space` in `scripts/lib.sh` estimates
   the work copy as one and a half times the disk blocks of the installed `app` directory (measured,
   so it grows with the dependencies: the development dependencies, the npm cache, and the archive
   exist until the build is pruned) and the backup as the logical size of `inventory.sqlite` plus its
   `-wal`, which the backup writes out in full, plus a 256 MiB margin. It counts as free what the
   updater removes itself before it needs the space: the previous release's code, work directories of
   interrupted updates (`.update.*`, and `.staging.*` of older updaters), and the backups the
   rotation removes. Only the disk blocks that deleting them frees count (`du -B1`, without the
   blocks they share through hard links with the code or the database), so a sparse remnant cannot
   make up free space. After removing the previous code and the work directories the updater measures
   again, and after the rotation it checks the real free space for the backup before writing it, so
   storage sharing that `du` cannot see is caught before anything fills the disk. Three peaks are
   checked: the build alone (before the rotation has freed anything), the build plus the backup, and
   a rollback, which writes a copy of the backup next to the database while the backup itself stays
   (two copies of the database; the failed release's code is removed first). When the code and the
   data are on different filesystems, each is checked on its own, and the data filesystem needs room
   for the two copies. The check right before the backup also asks for room for the backup and its
   rollback copy, counting the built release as free when it shares the filesystem. A refusal changes nothing and reports
   `disk_full` with the space needed and available of the peak that does not fit.
2. **One copy of the release.** The release is downloaded, unpacked, and built in
   `/opt/inventory-atlas-lite/.update.*`, on the code's own filesystem; the archive is removed once it
   is unpacked, and `npm ci` uses a cache inside the work directory that is removed right after it.
   The swap renames the built tree into place; nothing is copied.
3. **Backup last, rotation first.** The backup is taken after the build, immediately before the swap,
   so it holds exactly the data the replaced code leaves behind and the rollback restores it.
   Right before it, `ial_prune_backups` removes the remnants of failed backups
   (`inventory-*.sqlite.partial*`) and the oldest backups beyond `IAL_KEEP_BACKUPS - 1`, so at most
   `IAL_KEEP_BACKUPS` exist at any moment and the newest existing one is never removed before the new
   one exists. It removes only names the updater writes (`inventory-YYYYMMDD-HHMMSS.sqlite` and those
   remnants); any other file in `backups/` stops every deletion there. With such a file and already
   `IAL_KEEP_BACKUPS` backups, the limit cannot be kept, so the update refuses during the checks,
   before the download, with the reason `backup_rotation_blocked`; below the limit it goes ahead and
   leaves the file alone. The retention rule is: at most `IAL_KEEP_BACKUPS` backups at any moment; a
   failure before the backup step removes no backup; a failure of the backup itself has already
   rotated, so the newest `IAL_KEEP_BACKUPS - 1` backups remain and the newest one always does. The
   backup command itself removes its `.partial` copy and any SQLite journal beside it when it fails.
4. **One update at a time.** The updater holds `flock` on `/opt/inventory-atlas-lite/.update-lock`;
   a second run exits without writing the status file.

### Failure reasons

Every failure writes `failed` (or `rolled_back`) with the step it happened in and a reason code.
`ial_update_status` keeps the last reported step when the final state names none and derives the
reason from it with `ial_failure_reason`, unless the failure set a more precise one:

| Reason | Reported for |
| --- | --- |
| `disk_full` | The space check; a backup whose output says the disk is full; any failed step while the code or data filesystem has less than 64 MiB free |
| `download_failed` | Resolving the release, downloading, unpacking |
| `checksum_failed` | The SHA-256 verification |
| `npm_ci_failed` | `npm ci` |
| `build_failed` | The client build |
| `staging_failed` | Preparing the built tree for the swap |
| `backup_failed` | The pre-update backup |
| `backup_rotation_blocked` | Files the updater did not write in `backups/`, with already 5 backups there |
| `install_failed` | Stopping the service, the swap, the units, starting the service; normally reported with `rolled_back` |
| `health_check_failed` | A new version that failed its health check; normally reported with `rolled_back` |
| `rollback_failed` | A recovery that could not put the code back, restore the database, or start a healthy previous version |
| `interrupted`, `not_started` | Set by the application, as described under [API](#api) |

The re-sourced `lib.sh` of the release being installed already provides this, so even the first
update to it, run by the previous release's `update.sh`, reports the step and the reason of a
failure after the download; its space check and rotation start with the update after.

## Implementation overview

- `server/src/update/deployment.js` resolves `DEPLOYMENT_TYPE` and the self-update capability.
- `shared/semver.js` parses and compares versions for the updater and the What's New dialog; the project needs no dependency for it.
- `server/src/update/updateStatusStore.js` reads the updater's status file and trusts nothing in it
  that is not a known state.
- `server/src/update/updateTrigger.js` is the whole privilege boundary: it checks that the path unit
  is installed and writes the marker file.
- `server/src/update/updateConfig.js` holds the repository, the cache lifetime, and the file paths.
- `server/src/integrations/githubReleaseClient.js` is the only code that talks to GitHub, with the
  cache and the error mapping.
- `server/src/services/updateService.js` decides what may be offered and what may be started.
- `server/src/routes/updateRoutes.js` is the thin route table with the same-origin guard.
- `shared/updateSteps.js` lists the phases and the detailed steps with their labels and hints; the
  server accepts only these step identifiers and the dialog renders them.
- `client/src/update.js` holds the panel state and the polling that survives the restart.
- `client/src/components/AboutUpdate.vue` renders the panel inside `AboutDialog.vue`.
- `deploy/inventory-atlas-lite-update.service` and `deploy/inventory-atlas-lite-update.path` are the
  privileged unit and its watcher; `scripts/lib.sh` installs and enables them.

## Verification

- `npm run lint`, `npm test`, `npm run build`, and `npm run test:e2e` pass.
- `test/update.test.js` covers version comparison, deployment resolution, the release client's
  caching, draft/prerelease filtering and failure mapping, the status store, the check, the refusal
  on unsupported deployments, the single trigger, concurrent-update prevention, the updater that
  never starts, and every documented HTTP status including the same-origin refusal.
- `test/e2e.test.js` covers the endpoints of a running server on a deployment without a privileged
  updater: the idle status, `501`, the cross-site refusal, and that nothing is written.
- `test/scripts.test.js` covers the status file being valid JSON, the database rollback and its
  journal cleanup, `DEPLOYMENT_TYPE` being added without overwriting existing settings, and the unit
  files being a separate oneshot unit triggered only by the marker.
- `test/e2e/about.spec.js` covers the up-to-date state, the unsupported deployment with its release
  link, the confirmation step and its cancellation, the progress through a restart to the reload,
  the phases with the current step, its hint and the elapsed time, the rollback message, and a
  failure's reason, failed step, journal command, and the space of a full disk in English and
  Ukrainian.
- `test/scripts.test.js` also covers the failed step and reason in the status file, a reason for
  every step, the space check with what the update may free (with real files, and a sparse remnant
  that frees nothing), backup rotation and its refusal of foreign files, a restore whose copy fails
  without touching the live database, an `update.sh` run without space that stops within seconds
  before any download with nothing changed, and the build-in-place and rotation order;
  `test/backup-cli.test.js` the journal left beside a failed copy.
- `test/scripts.test.js` also runs the real `update.sh` and `lib.sh` end to end on a scratch
  installation, with root, systemd, the build, and the network stubbed: a successful update; failed
  downloads, checksums (with an explicit and the latest tag), and unpacking, each with its own step;
  a failed health check and a failed start of the new version, both rolled back with the database; a
  failed database restore and a failed restart of the old version, both `rollback_failed` without
  starting the old version on an unrestored database; and the backup limit with a foreign file.
- `test/update.test.js` also covers the step allowlist of the status store and an interrupted
  updater that stops blocking new updates after the timeout; `test/scripts.test.js` covers the step
  in the status file, that shared helpers write nothing before the updater reports a state, and that
  every step the scripts report is listed in `shared/updateSteps.js` and the other way round.

## Notes and limitations

- An existing Proxmox installation that updates to this release from the command line installs the
  new updater during that run, but the run itself is still driven by the previous release's script,
  which knows nothing about the units. Run `/usr/local/sbin/inventory-atlas-lite-update` once more afterwards, or
  re-run the installer, to register them. The About dialog reports `canSelfUpdate: false` until then.
- Only the stable channel is offered. Prereleases, drafts, downgrades, choosing a release, and
  scheduled or forced background updates are deliberately out of scope.
- Docker, manual, and development installations can check for updates but never self-update. An
  external updater or agent for them is separate work.
- The update page-reload happens once `/api/health` reports the installed version. If it never does,
  the panel says so instead of reloading.
- The progress the panel shows is the updater's own step, not a percentage; the updater reports
  steps, not progress within a step, and the hints of a long step rotate on a timer rather than
  following npm or Vite output.
- The update builds the new release while the running application keeps serving, so the container
  needs memory and disk for both; see [Disk space for updates](../proxmox.md#disk-space-for-updates).
  The installer defaults to 2048 MiB; an older 1024 MiB container can run out of
  memory during the build, which is why an interrupted updater is detected as described above.
- An update interrupted that way is reported as failed only after the updater's one-hour timeout.
