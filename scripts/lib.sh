#!/usr/bin/env bash
# Shared helpers for the Inventory Atlas Lite deployment scripts.
# Sourced by install.sh and update.sh inside the container, and by proxmox-install.sh on the host.

# These constants are read by the scripts that source this file, which shellcheck cannot see.
# shellcheck disable=SC2034
IAL_REPO_OWNER=${IAL_REPO_OWNER:-bloschinsky}
IAL_REPO_NAME=${IAL_REPO_NAME:-inventory-atlas-lite}
IAL_SERVICE=inventory-atlas-lite
IAL_USER=inventory-atlas
IAL_APP_ROOT=/opt/inventory-atlas-lite
IAL_APP_DIR=$IAL_APP_ROOT/app
IAL_DATA_DIR=/var/lib/inventory-atlas-lite
IAL_BACKUP_DIR=$IAL_DATA_DIR/backups
IAL_ENV_FILE=/etc/inventory-atlas-lite.env
IAL_UPDATE_COMMAND=/usr/local/sbin/inventory-atlas-lite-update
# The root-only wrapper of the account command line (first administrator, recovery codes).
IAL_AUTH_COMMAND=/usr/local/sbin/inventory-atlas-auth
# The privileged updater unit and the marker the application creates to ask for it. The application
# runs unprivileged and cannot start a unit; a systemd path unit watches for the marker instead.
IAL_UPDATE_SERVICE=inventory-atlas-lite-update
IAL_STATUS_FILE=$IAL_DATA_DIR/update-status.json
IAL_REQUEST_FILE=$IAL_DATA_DIR/update-requested
IAL_DEPLOYMENT_TYPE=proxmox-lxc
# Pinned Node.js LTS major; the exact patch release inside this line is resolved at install time.
IAL_NODE_MAJOR=22
IAL_KEEP_BACKUPS=5

# pct exec provides PATH=/sbin:/bin:/usr/sbin:/usr/bin, without the /usr/local/bin that Node.js is
# installed into. npm is then unreachable by name, and its "#!/usr/bin/env node" shebang fails too.
case ":$PATH:" in
  *:/usr/local/bin:*) ;;
  *) PATH="/usr/local/bin:$PATH" ;;
esac
export PATH

# Progress goes to stderr because callers capture the stdout of several helpers below.
ial_log() { printf '\033[0;32m==>\033[0m %s\n' "$*" >&2; }
ial_warn() { printf '\033[0;33m[!]\033[0m %s\n' "$*" >&2; }
ial_die() { printf '\033[0;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

ial_require_root() {
  [ "$(id -u)" = "0" ] || ial_die "This script must be run as root."
}

# --- validation -------------------------------------------------------------
# Every value that reaches a Proxmox command, a URL, or a systemd unit passes through here first.

ial_valid_int() { # value min max
  case $1 in ''|*[!0-9]*) return 1 ;; esac
  [ "$1" -ge "$2" ] && [ "$1" -le "$3" ]
}
ial_valid_ctid() { ial_valid_int "$1" 100 999999999; }
ial_valid_port() { ial_valid_int "$1" 1 65535; }
ial_valid_hostname() {
  printf '%s' "$1" | grep -Eq '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
}
ial_valid_bridge() {
  printf '%s' "$1" | grep -Eq '^[a-zA-Z][a-zA-Z0-9_.-]{0,14}$'
}
ial_valid_storage() {
  printf '%s' "$1" | grep -Eq '^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$'
}
ial_valid_ipv4() {
  printf '%s' "$1" | grep -Eq '^((25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])$'
}
# Accepts "dhcp" or a static "address/prefix" such as 192.168.1.50/24.
ial_valid_ipv4_config() {
  [ "$1" = dhcp ] && return 0
  case $1 in */*) ;; *) return 1 ;; esac
  local address=${1%%/*} prefix=${1##*/}
  ial_valid_ipv4 "$address" && ial_valid_int "$prefix" 1 32
}
ial_valid_version() {
  [ "$1" = latest ] && return 0
  printf '%s' "$1" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'
}
ial_valid_branch() {
  case $1 in *..*|-*) return 1 ;; esac
  printf '%s' "$1" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._/-]{0,98}$'
}
ial_check() { # description value validator
  "$3" "$2" || ial_die "Invalid $1: '$2'."
}

# --- release handling -------------------------------------------------------

ial_latest_tag() {
  local body tag
  body=$(curl -fsSL --proto '=https' --tlsv1.2 --retry 3 --max-time 30 \
    "https://api.github.com/repos/$IAL_REPO_OWNER/$IAL_REPO_NAME/releases/latest") \
    || ial_die "Could not query the latest release. Set APP_VERSION to an explicit tag."
  tag=$(printf '%s' "$body" | grep -o '"tag_name"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | sed 's/.*"\([^"]*\)"$/\1/')
  [ -n "$tag" ] || ial_die "No published release found. Set APP_VERSION to an explicit tag."
  printf '%s' "$tag"
}

ial_verify_checksum() { # archive sumsfile
  local actual
  ial_update_step verifying_checksum
  actual=$(sha256sum "$1" | cut -d' ' -f1)
  grep -qi "^$actual " "$2" || ial_die "Checksum verification failed for the downloaded release."
  ial_log "Release checksum verified."
}

ial_download() { # url destination
  curl -fsSL --proto '=https' --tlsv1.2 --retry 3 --max-time 300 -o "$2" "$1"
}

# Downloads, verifies and extracts the source archive. Prints the extracted directory.
# Usage: ial_fetch_source <tag|branch> <ref> <work-dir>
ial_fetch_source() {
  local kind=$1 ref=$2 work=$3 base archive sums asset
  base="https://github.com/$IAL_REPO_OWNER/$IAL_REPO_NAME"
  archive="$work/source.tar.gz"
  sums="$work/SHA256SUMS"
  ial_update_step downloading_archive
  if [ "$kind" = branch ]; then
    ial_warn "Installing development ref '$ref' without checksum verification."
    ial_log "Downloading branch $ref"
    ial_download "$base/archive/refs/heads/$ref.tar.gz" "$archive"       || ial_die "Could not download branch '$ref'."
  else
    asset="$base/releases/download/$ref/$IAL_REPO_NAME-$ref.tar.gz"
    if ial_log "Downloading release $ref" && ial_download "$asset" "$archive"; then
      # A published release always ships its checksums, so verification is mandatory here.
      ial_download "$base/releases/download/$ref/SHA256SUMS" "$sums"         || ial_die "Release $ref publishes an archive but no SHA256SUMS."
      ial_verify_checksum "$archive" "$sums"
    else
      ial_warn "Release $ref has no archive asset; falling back to the GitHub source archive."
      ial_download "$base/archive/refs/tags/$ref.tar.gz" "$archive"         || ial_die "Could not download '$ref'. Check that the release exists and is public."
      if ial_download "$base/releases/download/$ref/SHA256SUMS" "$sums"; then
        ial_verify_checksum "$archive" "$sums"
      else
        ial_warn "Release $ref publishes no SHA256SUMS; the download is protected by HTTPS only."
      fi
    fi
  fi
  [ -s "$archive" ] || ial_die "The downloaded archive is empty."
  ial_update_step unpacking
  mkdir -p "$work/source"
  tar -xzf "$archive" -C "$work/source" --strip-components=1     || ial_die "Could not extract the downloaded archive."
  # Only the extracted tree is built; the archive would just take up space next to it.
  rm -f "$archive" "$sums"
  [ -f "$work/source/package.json" ] || ial_die "The downloaded archive does not look like Inventory Atlas Lite."
  printf '%s' "$work/source"
}

# Picks the newest Debian template for one architecture. The catalogue lists several
# architectures under the same name, and a plain version sort would prefer arm64 over amd64.
ial_resolve_template() { # debian major version, dpkg architecture
  pveam available --section system 2>/dev/null \
    | awk '{ print $2 }' | grep -E "^debian-$1-standard_.*_$2\.tar" | sort -V | tail -n 1
}

# --- update status ----------------------------------------------------------
# The updater is the only writer of the status file; the application only ever reads it, so the
# About dialog can follow an update that outlives the request which started it.

# Kept when the downloaded release's copy of this file is sourced over the installed one mid-update.
IAL_STATUS_FROM=${IAL_STATUS_FROM:-}
IAL_STATUS_TO=${IAL_STATUS_TO:-}
IAL_STATUS_STARTED=${IAL_STATUS_STARTED:-}
IAL_STATUS_STEP=${IAL_STATUS_STEP:-}
# A reason code from UPDATE_FAILURE_REASONS in shared/updateSteps.js, and for disk_full the space
# the update needs and the space it found, in bytes.
IAL_STATUS_REASON=${IAL_STATUS_REASON:-}
IAL_STATUS_REQUIRED=${IAL_STATUS_REQUIRED:-}
IAL_STATUS_AVAILABLE=${IAL_STATUS_AVAILABLE:-}

ial_json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
ial_json_number() { case $1 in ''|*[!0-9]*) printf null ;; *) printf '%s' "$1" ;; esac; }

# The reason a failure in a step stands for when the failure itself names none.
ial_failure_reason() { # step
  case $1 in
    checking_space) echo disk_full ;;
    resolving_release|downloading_archive|unpacking) echo download_failed ;;
    verifying_checksum) echo checksum_failed ;;
    installing_dependencies) echo npm_ci_failed ;;
    building_client|pruning_dependencies) echo build_failed ;;
    staging_code) echo staging_failed ;;
    backing_up_database) echo backup_failed ;;
    stopping_service|swapping_code|reloading_units|starting_service) echo install_failed ;;
    checking_health) echo health_check_failed ;;
    rolling_back) echo rollback_failed ;;
    *) echo unknown ;;
  esac
}

ial_update_status() { # state [message] [step]
  local tmp required='' available=''
  IAL_STATUS_STATE=$1
  IAL_STATUS_MESSAGE=${2:-}
  case $1 in
    failed|rolled_back)
      # A final failure keeps the step it happened in, also when the caller names none, and always
      # carries a reason.
      [ -z "${3:-}" ] || IAL_STATUS_STEP=$3
      [ -n "$IAL_STATUS_REASON" ] || IAL_STATUS_REASON=$(ial_failure_reason "$IAL_STATUS_STEP")
      ;;
    *) IAL_STATUS_STEP=${3:-} ;;
  esac
  if [ "$IAL_STATUS_REASON" = disk_full ]; then
    required=$IAL_STATUS_REQUIRED
    available=$IAL_STATUS_AVAILABLE
  fi
  [ -d "$IAL_DATA_DIR" ] || return 0
  tmp=$(mktemp "$IAL_DATA_DIR/.update-status.XXXXXX") || return 0
  printf '{"state":"%s","step":"%s","reason":"%s","requiredBytes":%s,"availableBytes":%s,"fromVersion":"%s","toVersion":"%s","startedAt":"%s","message":"%s"}\n' \
    "$(ial_json_escape "$1")" "$(ial_json_escape "$IAL_STATUS_STEP")" "$(ial_json_escape "$IAL_STATUS_REASON")" \
    "$(ial_json_number "$required")" "$(ial_json_number "$available")" "$(ial_json_escape "$IAL_STATUS_FROM")" \
    "$(ial_json_escape "$IAL_STATUS_TO")" "$(ial_json_escape "$IAL_STATUS_STARTED")" \
    "$(ial_json_escape "$IAL_STATUS_MESSAGE")" >"$tmp"
  chmod 0644 "$tmp"
  mv -f "$tmp" "$IAL_STATUS_FILE"
}

# Reports a detailed step (listed in shared/updateSteps.js) inside the current state. The helpers
# that call it are shared with install.sh, so it does nothing until the updater has reported a state.
ial_update_step() { # step
  [ -n "${IAL_STATUS_STATE:-}" ] || return 0
  ial_update_status "$IAL_STATUS_STATE" "$IAL_STATUS_MESSAGE" "$1"
}

ial_app_version() { # source directory
  grep -o '"version"[[:space:]]*:[[:space:]]*"[^"]*"' "$1/package.json" | head -n 1 | sed 's/.*"\([^"]*\)"$/\1/'
}

# --- disk space of an update -------------------------------------------------
# An update builds the new release in a work directory next to the code (IAL_APP_ROOT/.update.*),
# which then becomes the new code, and backs the database up last. Its peak is the work copy plus
# that backup, so both are estimated before anything is downloaded.

# What stays free on top of the estimate, for the service's own writes during the update.
IAL_SPACE_MARGIN=$((256 * 1024 * 1024))
# Below this much free space, a failed step is reported as disk_full.
IAL_SPACE_LOW=$((64 * 1024 * 1024))
# The only names the updater ever writes to IAL_BACKUP_DIR: a backup, and the remnants of a failed one.
IAL_BACKUP_NAME='inventory-[0-9]{8}-[0-9]{6}\.sqlite'

# The logical size of what is copied, such as the database a backup writes out in full.
ial_size() { # paths; bytes in total, missing paths count as zero
  [ $# -gt 0 ] || { echo 0; return; }
  du -sb "$@" 2>/dev/null | awk '{ total += $1 } END { print total + 0 }'
}
# The disk blocks the paths occupy together, each shared block counted once. A sparse file counts
# with the blocks it has, not with its length, because only those are freed when it is deleted.
ial_disk_usage() { # paths
  [ $# -gt 0 ] || { echo 0; return; }
  du -s -c -B1 "$@" 2>/dev/null | tail -n 1 | awk '{ print $1 + 0 }'
}
# What removing the paths frees: their blocks without those they share with the kept path, such as
# hard links into the installed code.
ial_disk_freed() { # kept-path paths...
  local kept=$1
  shift
  [ $# -gt 0 ] || { echo 0; return; }
  echo $(( $(ial_disk_usage "$kept" "$@") - $(ial_disk_usage "$kept") ))
}
ial_free() { # path; bytes available to root on its filesystem
  df -B1 --output=avail "$1" 2>/dev/null | tail -n 1 | tr -d ' '
}
ial_mib() { echo "$(( ($1 + 1048575) / 1048576 )) MiB"; }

# Prints what the next backup may remove: the remnants of failed backups, and the oldest backups
# beyond IAL_KEEP_BACKUPS - 1, so that the new one never brings the count above the limit and the
# newest existing one always stays. Fails without printing anything when the directory holds a
# name the updater did not write, because then nothing in it may be deleted.
ial_backups_to_prune() {
  local names
  [ -d "$IAL_BACKUP_DIR" ] || return 0
  names=$(ls -A "$IAL_BACKUP_DIR")
  [ -n "$names" ] || return 0
  if printf '%s\n' "$names" | grep -Evq "^$IAL_BACKUP_NAME(\.partial(-journal|-wal|-shm)?)?$"; then
    return 1
  fi
  {
    printf '%s\n' "$names" | grep -E "^$IAL_BACKUP_NAME\.partial" || true
    # The names carry their creation time, so the reverse name order is newest first.
    printf '%s\n' "$names" | grep -E "^$IAL_BACKUP_NAME$" | sort -r | tail -n +"$IAL_KEEP_BACKUPS" || true
  } | sed "s|^|$IAL_BACKUP_DIR/|"
}

# True when the next backup stays within IAL_KEEP_BACKUPS: there is no file the updater did not
# write, so the rotation can run, or there are still fewer backups than the limit without it.
ial_backup_rotation_ok() {
  local count=0 path
  ial_backups_to_prune >/dev/null && return 0
  for path in "$IAL_BACKUP_DIR"/inventory-*.sqlite; do
    basename "$path" | grep -Eq "^$IAL_BACKUP_NAME$" && count=$((count + 1))
  done
  [ "$count" -lt "$IAL_KEEP_BACKUPS" ]
}

# Fails, removing nothing, when files the updater did not write block a rotation the next backup
# needs to stay within the limit.
ial_prune_backups() {
  local old
  if ! old=$(ial_backups_to_prune); then
    ial_backup_rotation_ok || return 1
    ial_warn "$IAL_BACKUP_DIR holds files the updater did not create, so no old backup was removed."
    return 0
  fi
  for old in $old; do
    ial_log "Removing $(basename "$old") from $IAL_BACKUP_DIR"
    rm -f "$old"
  done
}

# The previous code and the work directories of interrupted updates are removed before the build,
# so the estimate counts them as free.
ial_reclaimable_code() {
  local path
  for path in "$IAL_APP_ROOT/previous" "$IAL_APP_ROOT"/.update.* "$IAL_APP_ROOT"/.staging.*; do
    [ -e "$path" ] && printf '%s\n' "$path"
  done
  return 0
}

ial_space_fits() { # required-bytes available-bytes
  IAL_STATUS_REQUIRED=$(( $1 + IAL_SPACE_MARGIN ))
  IAL_STATUS_AVAILABLE=$2
  [ "$IAL_STATUS_AVAILABLE" -ge "$IAL_STATUS_REQUIRED" ]
}

# Succeeds when the update has room at all of its peaks: the build, the backup next to the built
# release, and a rollback, which writes a copy of that backup next to the database while the backup
# itself stays (the failed release's code is removed first). On failure IAL_STATUS_REQUIRED and IAL_STATUS_AVAILABLE describe the peak that
# does not fit. Nothing is changed either way.
ial_check_update_space() {
  local build backup code_free data_free reclaim_code reclaim_backups prune
  # The installed code is measured on disk, so the estimate grows with the dependencies and their
  # many small files. The work copy holds the development dependencies, the npm cache, and the
  # archive on top of it until the build is pruned: about half as much again.
  build=$(( $(ial_disk_usage "$IAL_APP_DIR") * 3 / 2 ))
  # The backup writes the database out in full, whatever blocks it occupies now.
  backup=$(ial_size "$IAL_DATA_DIR/inventory.sqlite" "$IAL_DATA_DIR/inventory.sqlite-wal")
  # Only blocks that deleting really frees count: a sparse remnant or a hard link frees little.
  # The updater measures again after removing them, which also covers storage sharing it cannot see.
  # shellcheck disable=SC2046 # the paths are generated names without spaces
  reclaim_code=$(ial_disk_freed "$IAL_APP_DIR" $(ial_reclaimable_code))
  prune=$(ial_backups_to_prune) || prune=''
  # shellcheck disable=SC2086
  reclaim_backups=$(ial_disk_freed "$IAL_DATA_DIR/inventory.sqlite" $prune)
  code_free=$(( $(ial_free "$IAL_APP_ROOT") + reclaim_code ))
  data_free=$(( $(ial_free "$IAL_DATA_DIR") + reclaim_backups ))
  if [ "$(stat -c %d "$IAL_APP_ROOT")" = "$(stat -c %d "$IAL_DATA_DIR")" ]; then
    ial_space_fits "$build" "$code_free" \
      && ial_space_fits $((build + backup)) $((code_free + reclaim_backups)) \
      && ial_space_fits $((backup * 2)) $((code_free + reclaim_backups))
  else
    ial_space_fits "$build" "$code_free" && ial_space_fits $((backup * 2)) "$data_free"
  fi
}

# Succeeds when the disk, as it is now, has room for the backup and for the copy of it a rollback
# writes, plus the margin. The built release, given as the argument, counts as free when it is on
# the same filesystem, because a rollback removes it before it restores the database.
ial_check_backup_space() { # built-release-directory
  local backup freed=0
  backup=$(ial_size "$IAL_DATA_DIR/inventory.sqlite" "$IAL_DATA_DIR/inventory.sqlite-wal")
  if [ -n "${1:-}" ] && [ "$(stat -c %d "$1")" = "$(stat -c %d "$IAL_BACKUP_DIR")" ]; then
    freed=$(ial_disk_usage "$1")
  fi
  ial_space_fits "$backup" "$(ial_free "$IAL_BACKUP_DIR")" \
    && ial_space_fits $((backup * 2)) $(( $(ial_free "$IAL_BACKUP_DIR") + freed ))
}

ial_free_update_space() {
  local path
  for path in $(ial_reclaimable_code); do
    ial_log "Removing $path"
    rm -rf "$path"
  done
}

# True when the code or the data filesystem is (nearly) full, which is what a failed step most
# likely ran into. Measured before the failed work copy is removed and frees the space again.
ial_out_of_space() {
  local path free
  for path in "$IAL_APP_ROOT" "$IAL_DATA_DIR"; do
    free=$(ial_free "$path")
    case $free in ''|*[!0-9]*) continue ;; esac
    [ "$free" -lt "$IAL_SPACE_LOW" ] && return 0
  done
  return 1
}

# --- build and code placement ----------------------------------------------

ial_build_app() { # source directory
  local cache
  # A cache of its own next to the source, removed with it, so a build never leaves the downloaded
  # packages behind in root's npm cache.
  cache="$(dirname "$1")/npm-cache"
  ial_log "Installing dependencies from the committed lockfile"
  ial_update_step installing_dependencies
  # onnxruntime-node downloads the CUDA and TensorRT execution providers on linux/x64 unless it is
  # told not to, and unpacking them is what the OOM killer stops in a default 1 GiB container. The
  # application only ever creates CPU sessions. The release also carries .npmrc for the same reason,
  # because an older installed updater runs this step from its own copy of this file.
  ( cd "$1" && npm_config_cache="$cache" ONNXRUNTIME_NODE_INSTALL=skip npm ci --no-audit --no-fund ) \
    || ial_die "npm ci failed."
  rm -rf "$cache"
  ial_log "Building the production client"
  ial_update_step building_client
  ( cd "$1" && npm run build ) || ial_die "The production build failed."
  ial_log "Removing development-only dependencies"
  ial_update_step pruning_dependencies
  ( cd "$1" && npm_config_cache="$cache" npm prune --omit=dev --no-audit --no-fund ) \
    || ial_warn "Could not prune development dependencies."
  rm -rf "$cache" "$1/.git" "$1/test" "$1/test-results"
}

# Moves the staged code into place, keeping the replaced code for rollback.
# The staging directory must live on the same filesystem, so both are under $IAL_APP_ROOT.
ial_install_code() { # staging directory
  rm -rf "$IAL_APP_ROOT/previous"
  mkdir -p "$IAL_APP_ROOT"
  if [ -d "$IAL_APP_DIR" ]; then
    mv "$IAL_APP_DIR" "$IAL_APP_ROOT/previous"
  fi
  mv "$1" "$IAL_APP_DIR"
}

ial_rollback_code() {
  [ -d "$IAL_APP_ROOT/previous" ] || return 1
  rm -rf "$IAL_APP_DIR"
  mv "$IAL_APP_ROOT/previous" "$IAL_APP_DIR"
}

# True only when systemd reports the service as fully stopped, so no process holds the database.
ial_service_stopped() {
  case $(systemctl show -p ActiveState --value "$IAL_SERVICE" 2>/dev/null) in
    inactive|failed) return 0 ;;
  esac
  return 1
}

IAL_DATABASE_FILES='inventory.sqlite inventory.sqlite-wal inventory.sqlite-shm'

# Moves the database files set aside by ial_restore_database back into place.
ial_put_back_database() { # aside-directory
  local name kept=0
  for name in $IAL_DATABASE_FILES; do
    [ -e "$1/$name" ] || continue
    if ! mv -f "$1/$name" "$IAL_DATA_DIR/$name"; then
      kept=1
      ial_warn "The replaced $name could not be put back and stays in $1."
    fi
  done
  [ "$kept" = 1 ] || rmdir "$1" 2>/dev/null || true
}

# Restoring the code is not enough when the failed release already migrated the schema, so a
# rollback puts the pre-update database back as well. The service must be stopped when this runs.
# The copy is written next to the database and verified first. The replaced database and its
# journal are then moved aside, not deleted, until the copy is in place, so a failure at any point
# leaves them as they were, and the restored database never meets the old journal. Every step is
# checked on its own, because callers run this as a condition, where errexit does not apply.
ial_restore_database() { # backup file
  local tmp aside name
  [ -s "$1" ] || return 1
  tmp=$(mktemp "$IAL_DATA_DIR/.inventory-restore.XXXXXX") || return 1
  if ! cp -f "$1" "$tmp" || ! cmp -s "$1" "$tmp" \
    || ! chown "$IAL_USER":"$IAL_USER" "$tmp" || ! chmod 0640 "$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  if ! aside=$(mktemp -d "$IAL_DATA_DIR/.inventory-replaced.XXXXXX"); then
    rm -f "$tmp"
    return 1
  fi
  for name in $IAL_DATABASE_FILES; do
    if [ -e "$IAL_DATA_DIR/$name" ] && ! mv -f "$IAL_DATA_DIR/$name" "$aside/$name"; then
      rm -f "$tmp"
      ial_put_back_database "$aside"
      return 1
    fi
  done
  if ! mv -f "$tmp" "$IAL_DATA_DIR/inventory.sqlite"; then
    rm -f "$tmp"
    ial_put_back_database "$aside"
    return 1
  fi
  # The restored database is in place; the failed release's files are only taking up space now.
  rm -rf "$aside" || ial_warn "Could not remove $aside, which holds the replaced database."
}

# --- privileged update trigger ---------------------------------------------

# Adds a key to the environment file when it is not configured there yet. Existing values are kept,
# so an installation that was configured by hand is never overwritten.
ial_ensure_env_value() { # key value
  grep -Eq "^$1=" "$IAL_ENV_FILE" && return 0
  printf '%s=%s\n' "$1" "$2" >>"$IAL_ENV_FILE"
  ial_log "Added $1=$2 to $IAL_ENV_FILE"
}

# Installs the dedicated updater unit and the path unit that starts it. The application is given no
# sudo and no general privileges: creating one marker file in its own data directory is all it can
# do, and this watcher turns that into exactly one predefined privileged action.
ial_install_update_units() {
  install -m 0644 "$IAL_APP_DIR/deploy/$IAL_UPDATE_SERVICE.service" "/etc/systemd/system/$IAL_UPDATE_SERVICE.service"
  install -m 0644 "$IAL_APP_DIR/deploy/$IAL_UPDATE_SERVICE.path" "/etc/systemd/system/$IAL_UPDATE_SERVICE.path"
  rm -f "$IAL_REQUEST_FILE"
  systemctl daemon-reload
  systemctl enable "$IAL_UPDATE_SERVICE.path" >/dev/null
  systemctl is-active --quiet "$IAL_UPDATE_SERVICE.path" || systemctl start "$IAL_UPDATE_SERVICE.path"
}

# Installs the account command line wrapper: root runs it, and it runs the application's own
# command as the service account, so the security store in DATA_DIR keeps its owner.
ial_install_auth_command() {
  install -m 0750 "$IAL_APP_DIR/deploy/inventory-atlas-auth" "$IAL_AUTH_COMMAND"
}

ial_wait_for_health() { # url [timeout-seconds] [expected-version]
  local deadline now response expected_version
  expected_version=${3:-}
  now=$(date +%s)
  deadline=$(( now + ${2:-120} ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if response=$(curl -fsS --max-time 5 "$1" 2>/dev/null) \
      && printf '%s' "$response" | grep -Fq '"status":"ok"'; then
      if [ -z "$expected_version" ] \
        || printf '%s' "$response" | grep -Fq "\"version\":\"$expected_version\""; then
        return 0
      fi
    fi
    sleep 2
  done
  return 1
}
