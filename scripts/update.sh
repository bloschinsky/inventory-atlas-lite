#!/usr/bin/env bash
# Updates an existing Inventory Atlas Lite installation without touching its data.
# Installed inside the container as /usr/local/sbin/inventory-atlas-lite-update.
set -Eeuo pipefail

usage() {
  cat <<'TXT'
Usage: inventory-atlas-lite-update [--version TAG|latest] [--branch NAME] [--help]

Updates the application code in /opt/inventory-atlas-lite/app to the requested release.
Defaults to the latest stable tagged release.

It first checks that the disk has room for the build and the backup, and stops
before downloading anything when it does not. Before the swap it stores a
consistent SQLite backup in /var/lib/inventory-atlas-lite/backups, keeping at most
the newest 5. The data directory and
/etc/inventory-atlas-lite.env are never replaced. If the new version fails its
health check, the previous code and that backup are restored and restarted
automatically.

Progress is written to /var/lib/inventory-atlas-lite/update-status.json, which the
About dialog reads while an update started from the application is running.

Environment variables APP_VERSION and APP_BRANCH work like the matching options.
TXT
}

APP_VERSION=${APP_VERSION:-latest}
APP_BRANCH=${APP_BRANCH:-}
while [ $# -gt 0 ]; do
  case $1 in
    --help|-h) usage; exit 0 ;;
    --version) APP_VERSION=${2:-}; shift 2 ;;
    --branch) APP_BRANCH=${2:-}; shift 2 ;;
    *) usage >&2; exit 2 ;;
  esac
done

IAL_LIB=${IAL_LIB:-/opt/inventory-atlas-lite/lib.sh}
if [ -f "$IAL_LIB" ]; then
  # shellcheck source=scripts/lib.sh
  . "$IAL_LIB"
else
  echo "[x] $IAL_LIB is missing. Is Inventory Atlas Lite installed here?" >&2
  exit 1
fi

# An installation updated from a release older than the status file still has that release's
# lib.sh in place until the swap below replaces it.
# Older shellcheck reports these as unreachable (SC2317), newer as never invoked (SC2329).
# shellcheck disable=SC2317,SC2329 # the fallbacks only run with an older lib.sh, which shellcheck cannot see
{
command -v ial_update_status >/dev/null 2>&1 || ial_update_status() { :; }
command -v ial_update_step >/dev/null 2>&1 || ial_update_step() { :; }
command -v ial_check_update_space >/dev/null 2>&1 || ial_check_update_space() { :; }
command -v ial_free_update_space >/dev/null 2>&1 || ial_free_update_space() { :; }
command -v ial_out_of_space >/dev/null 2>&1 || ial_out_of_space() { return 1; }
command -v ial_prune_backups >/dev/null 2>&1 || ial_prune_backups() { :; }
command -v ial_backup_rotation_ok >/dev/null 2>&1 || ial_backup_rotation_ok() { :; }
command -v ial_check_backup_space >/dev/null 2>&1 || ial_check_backup_space() { :; }
command -v ial_service_stopped >/dev/null 2>&1 || ial_service_stopped() { ! systemctl is-active --quiet "$IAL_SERVICE"; }
}

ial_require_root
[ -d "$IAL_APP_DIR" ] || ial_die "No installation found in $IAL_APP_DIR."
[ -f "$IAL_ENV_FILE" ] || ial_die "No environment file found at $IAL_ENV_FILE."

if [ -n "$APP_BRANCH" ]; then
  ial_check "branch" "$APP_BRANCH" ial_valid_branch
  REF_KIND=branch
  REF=$APP_BRANCH
else
  ial_check "version" "$APP_VERSION" ial_valid_version
  REF_KIND=tag
  REF=$APP_VERSION
fi

PORT=$(grep -E '^PORT=' "$IAL_ENV_FILE" | tail -n 1 | cut -d= -f2)
PORT=${PORT:-3000}
ial_check "port in $IAL_ENV_FILE" "$PORT" ial_valid_port
HEALTH_URL="http://127.0.0.1:$PORT/api/health"

IAL_STATUS_STARTED=$(date -u +%Y-%m-%dT%H:%M:%SZ)
IAL_STATUS_FROM=$(ial_app_version "$IAL_APP_DIR")
IAL_STATUS_TO=''
# Set once a final state has been reported, so the exit trap does not overwrite it.
STATUS_REPORTED=0

# Only one update runs at a time: the work directories of interrupted updates are removed below,
# and the status file belongs to the update that is running. A refused second run writes nothing.
if command -v flock >/dev/null 2>&1; then
  exec 9>"$IAL_APP_ROOT/.update-lock"
  flock -n 9 || ial_die "Another update is already running."
fi

CURRENT_VERSION=$IAL_STATUS_FROM
NEW_VERSION=''
BACKUP_PATH=''
# What a failure after the service was stopped has to undo: set once the service is being stopped,
# once the code swap has begun, and once the new release has been started and may have migrated
# the database.
SERVICE_STOPPED=0
SWAP_STARTED=0
NEW_STARTED=0

# Reports a recovery that could not bring the previous version back, with the state the service is
# really in. Old code is never started on a database the new release may have migrated.
rollback_failed() { # message
  local state
  state=$(systemctl show -p ActiveState --value "$IAL_SERVICE" 2>/dev/null) || state=''
  IAL_STATUS_REASON=rollback_failed
  ial_update_status failed "$1 The service is ${state:-in an unknown state}." rolling_back
  STATUS_REPORTED=1
  ial_warn "$1 The service is ${state:-in an unknown state}. The pre-update backup is ${BACKUP_PATH:-missing}."
}

# Puts the previous code back, and the pre-update database too once the new release has run, then
# starts the previous version and checks its health. Reports the outcome itself, and fails unless
# the previous version runs again. The reason of the original failure must already be set.
# Each step checks its own result, because this also runs from the exit trap.
recover() {
  local failed_step=$IAL_STATUS_STEP
  ial_warn "Restoring version $CURRENT_VERSION."
  ial_update_status installing "Restoring version $CURRENT_VERSION" rolling_back
  systemctl stop "$IAL_SERVICE" || true
  # Nothing is touched while a process of the service may still hold the database.
  if ! ial_service_stopped; then
    if [ "$SWAP_STARTED" = 0 ]; then
      # The code was never swapped, so the installation is unchanged; the failure keeps its reason.
      ial_update_status failed "The service could not be stopped; the installation was not changed." "$failed_step"
      STATUS_REPORTED=1
      ial_warn "The service could not be stopped; the installation was not changed."
      return 1
    fi
    rollback_failed "The update failed and the service could not be stopped, so nothing was rolled back."
    return 1
  fi
  if [ "$SWAP_STARTED" = 1 ] && [ -d "$IAL_APP_ROOT/previous" ]; then
    ial_rollback_code || { rollback_failed "The update failed and the previous code could not be put back."; return 1; }
  fi
  if [ ! -f "$IAL_APP_DIR/package.json" ] || [ "$(ial_app_version "$IAL_APP_DIR")" != "$CURRENT_VERSION" ]; then
    rollback_failed "The update failed and no previous version was available."
    return 1
  fi
  if [ "$NEW_STARTED" = 1 ] && ! ial_restore_database "$BACKUP_PATH"; then
    rollback_failed "The update failed and the pre-update database could not be restored, so the previous version was not started."
    return 1
  fi
  if ! install -m 0644 "$IAL_APP_DIR/deploy/$IAL_SERVICE.service" "/etc/systemd/system/$IAL_SERVICE.service" \
    || ! systemctl daemon-reload || ! systemctl start "$IAL_SERVICE"; then
    rollback_failed "The update failed and the previous version could not be started."
    return 1
  fi
  if ! ial_wait_for_health "$HEALTH_URL" 120 "$CURRENT_VERSION"; then
    rollback_failed "The update failed and the restored version is not healthy."
    return 1
  fi
  IAL_STATUS_TO=$CURRENT_VERSION
  ial_update_status rolled_back "Update failed; version $CURRENT_VERSION was restored" "$failed_step"
  STATUS_REPORTED=1
  ial_warn "The update to ${NEW_VERSION:-the new version} failed; $CURRENT_VERSION was restored. Pre-update backup: $BACKUP_PATH"
}

WORK=''
cleanup() {
  local code=$?
  if [ "$code" != 0 ] && [ "$STATUS_REPORTED" = 0 ] && [ -z "$IAL_STATUS_REASON" ] && ial_out_of_space; then
    # Whatever the failed step was, it ran out of space. The pre-flight numbers do not describe that.
    IAL_STATUS_REASON=disk_full
    IAL_STATUS_REQUIRED=''
    IAL_STATUS_AVAILABLE=''
  fi
  if [ "$code" != 0 ] && [ "$STATUS_REPORTED" = 0 ] && [ "$SERVICE_STOPPED" = 1 ]; then
    # Anything that fails once the service is stopped leaves no running application behind, so it
    # always goes through the recovery, which reports its own outcome.
    [ -n "$IAL_STATUS_REASON" ] || IAL_STATUS_REASON=$(ial_failure_reason "$IAL_STATUS_STEP")
    recover || true
  fi
  # The work directory holds the new code until the swap moves it into place.
  if [ -n "$WORK" ] && [ -d "$WORK" ]; then rm -rf "$WORK"; fi
  if [ "$code" != 0 ] && [ "$STATUS_REPORTED" = 0 ]; then
    # The status keeps the step that failed, with the reason it stands for unless one was set.
    ial_update_status failed "The update did not complete"
  fi
  exit "$code"
}
trap cleanup EXIT
trap 'ial_warn "Update failed at line $LINENO."' ERR

# The checks come before the download, so a disk that is too small costs seconds, not a build.
ial_update_status preparing "Preparing the update" checking_space
if ! ial_backup_rotation_ok; then
  IAL_STATUS_REASON=backup_rotation_blocked
  ial_die "$IAL_BACKUP_DIR holds files the updater did not create and already $IAL_KEEP_BACKUPS backups, so a new backup would exceed the limit and no old one may be removed. Move the other files out of it. Nothing was changed."
fi
if ! ial_check_update_space; then
  IAL_STATUS_REASON=disk_full
  ial_die "Not enough free disk space for the update: $(ial_mib "$IAL_STATUS_REQUIRED") needed, $(ial_mib "$IAL_STATUS_AVAILABLE") available. Nothing was changed. Free up space or grow the container disk."
fi

# The application's local backup command uses SQLite's online backup API, so the copy stays
# consistent while the service keeps writing in WAL mode. It runs as the service account on the
# installed code: the HTTP download needs an administrator's session, and the updater holds none.
# The backup is taken last, right before the swap, so it holds exactly the data the replaced code
# leaves behind. Old backups are pruned first, so at most IAL_KEEP_BACKUPS exist at any moment.
backup_database() {
  local target output
  target="$IAL_BACKUP_DIR/inventory-$(date +%Y%m%d-%H%M%S).sqlite"
  ial_update_step backing_up_database
  install -d -o "$IAL_USER" -g "$IAL_USER" -m 0750 "$IAL_BACKUP_DIR"
  ial_prune_backups || {
    IAL_STATUS_REASON=backup_rotation_blocked
    ial_die "$IAL_BACKUP_DIR holds files the updater did not create, so no old backup may be removed for the new one. The installation was not changed."
  }
  # Measured after the rotation, on the disk as it really is, before the backup can fill it.
  if ! ial_check_backup_space "$STAGING"; then
    IAL_STATUS_REASON=disk_full
    ial_die "Not enough free disk space for the pre-update backup and a rollback: $(ial_mib "$IAL_STATUS_REQUIRED") needed, $(ial_mib "$IAL_STATUS_AVAILABLE") available. The installation was not changed."
  fi
  if ! output=$(cd "$IAL_APP_DIR" && runuser -u "$IAL_USER" -- env DATA_DIR="$IAL_DATA_DIR" \
    timeout 300 /usr/local/bin/node server/src/cli/backup.js "$target" 2>&1); then
    printf '%s\n' "$output" >&2
    rm -f "$target" "$target".partial*
    if printf '%s' "$output" | grep -Ei 'disk is full|no space left' >/dev/null; then
      IAL_STATUS_REASON=disk_full
      IAL_STATUS_REQUIRED=''
      IAL_STATUS_AVAILABLE=''
    fi
    ial_die "Could not create a pre-update backup. The installation was not changed."
  fi
  chown "$IAL_USER":"$IAL_USER" "$target"
  chmod 0640 "$target"
  BACKUP_PATH=$target
  ial_log "Pre-update backup written to $BACKUP_PATH"
}

# The release is built where it will run: on the filesystem of the code, so the swap only renames it
# and no second copy of it ever exists.
ial_free_update_space
# The pre-flight credited what was just removed with an estimate, so the space is measured again.
if ! ial_check_update_space; then
  IAL_STATUS_REASON=disk_full
  ial_die "Not enough free disk space for the update: $(ial_mib "$IAL_STATUS_REQUIRED") needed, $(ial_mib "$IAL_STATUS_AVAILABLE") available after removing the previous code. Free up space or grow the container disk."
fi
WORK=$(mktemp -d "$IAL_APP_ROOT/.update.XXXXXX")
ial_update_status downloading "Downloading the new version"
if [ "$REF_KIND" = tag ] && [ "$REF" = latest ]; then
  ial_update_step resolving_release
  REF=$(ial_latest_tag)
  ial_log "Latest release resolved to $REF"
fi

# Everything below the swap happens in staging first, so a bad release never reaches the live code.
# The download runs in this shell, not in $( ), so the step it fails in reaches the status file.
ial_fetch_source "$REF_KIND" "$REF" "$WORK" >/dev/null
SOURCE=$WORK/source
# This updater runs from the installed lib.sh, so until now a release could not fix the update
# steps that install it. The downloaded release provides them from here on.
# shellcheck source=scripts/lib.sh
. "$SOURCE/scripts/lib.sh"
CURRENT_VERSION=$(ial_app_version "$IAL_APP_DIR")
NEW_VERSION=$(ial_app_version "$SOURCE")
IAL_STATUS_FROM=$CURRENT_VERSION
IAL_STATUS_TO=$NEW_VERSION
ial_log "Updating Inventory Atlas Lite $CURRENT_VERSION to $NEW_VERSION ($REF)"
ial_update_status preparing "Preparing version $NEW_VERSION"
ial_build_app "$SOURCE"

ial_update_step staging_code
STAGING=$SOURCE
chown -R root:root "$STAGING"
chmod -R u=rwX,go=rX "$STAGING"

ial_update_status backing_up "Creating a database backup"
backup_database

ial_update_status installing "Installing version $NEW_VERSION"
ial_log "Stopping $IAL_SERVICE for the code swap"
ial_update_step stopping_service
# From here on any failure goes through recover() in the exit trap.
SERVICE_STOPPED=1
systemctl stop "$IAL_SERVICE"
ial_service_stopped || ial_die "$IAL_SERVICE did not stop."
ial_update_step swapping_code
SWAP_STARTED=1
ial_install_code "$STAGING"
install -m 0644 "$IAL_APP_DIR/deploy/$IAL_SERVICE.service" "/etc/systemd/system/$IAL_SERVICE.service"
install -m 0755 "$IAL_APP_DIR/scripts/lib.sh" "$IAL_APP_ROOT/lib.sh"
install -m 0750 "$IAL_APP_DIR/scripts/update.sh" "$IAL_UPDATE_COMMAND"
ial_update_step reloading_units
ial_ensure_env_value DEPLOYMENT_TYPE "$IAL_DEPLOYMENT_TYPE"
ial_install_update_units
ial_install_auth_command
systemctl daemon-reload
ial_update_status restarting "Restarting the application" starting_service
# The new release may migrate the schema as soon as it starts, even when the start then fails.
NEW_STARTED=1
systemctl start "$IAL_SERVICE"

ial_update_status verifying "Verifying version $NEW_VERSION" checking_health
if ! ial_wait_for_health "$HEALTH_URL" 120 "$NEW_VERSION"; then
  ial_warn "Version $NEW_VERSION failed its health check."
  IAL_STATUS_REASON=health_check_failed
  # The failed release may already have migrated the schema, so the database goes back to the
  # pre-update backup together with the code it belongs to.
  recover || true
  exit 1
fi

ial_update_status success "Update completed"
STATUS_REPORTED=1
ial_log "Inventory Atlas Lite $(ial_app_version "$IAL_APP_DIR") is running and healthy."
ial_log "Pre-update backup: $BACKUP_PATH"
# An installation updated from a release without accounts stays locked until its first administrator exists.
if curl -fsS --max-time 10 "${HEALTH_URL%/health}/auth/session" 2>/dev/null | grep '"setupRequired":true' >/dev/null; then
  ial_warn "No administrator exists yet. Run '$IAL_AUTH_COMMAND init' and enter the printed code in the browser."
fi
