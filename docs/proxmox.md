# Install Inventory Atlas Lite on Proxmox VE

One command creates a dedicated unprivileged Debian LXC on a Proxmox VE node, installs Inventory
Atlas Lite in it under Node.js, and starts it as a systemd service. There is no Docker layer and no
reverse proxy: Express listens directly on the container's LAN address.

```text
Proxmox VE host
└── unprivileged Debian LXC
    └── Node.js
        └── Inventory Atlas Lite
            └── SQLite database and photos
```

## Install

Open the shell of a Proxmox VE node, log in as `root`, and run:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/bloschinsky/inventory-atlas-lite/master/scripts/proxmox-install.sh)"
```

The script must run on the Proxmox VE host, not inside an existing container. It prints the
configuration and asks for confirmation before creating anything, then reports the URL:

```text
Inventory Atlas Lite is ready:
http://192.168.1.145:3000
```

The application is locked until its first administrator exists. Print a one-time setup code from the
host, open the URL, and enter the code with the administrator's name and password:

```bash
pct exec <CTID> -- /usr/local/sbin/inventory-atlas-auth init
```

Signing in from another computer needs HTTPS. Either put a TLS reverse proxy in front of the container
and add `ATLAS_TRUST_PROXY=<proxy address>` to `/etc/inventory-atlas-lite.env`, or, on a trusted LAN
only, add `ATLAS_ALLOW_HTTP=true` there; then run `systemctl restart inventory-atlas-lite`. See
[Accounts, sign-in, and HTTPS](../README.md#accounts-sign-in-and-https).

Prefer to read the script before running it:

```bash
curl -fsSLo proxmox-install.sh https://raw.githubusercontent.com/bloschinsky/inventory-atlas-lite/master/scripts/proxmox-install.sh
less proxmox-install.sh
bash proxmox-install.sh
```

## Container defaults

| Setting | Default |
| --- | --- |
| OS | Debian 13 (falls back to Debian 12 when no template is available) |
| Container type | Unprivileged LXC, no nesting, starts on boot |
| Hostname | `inventory-atlas-lite` |
| CPU / RAM / Swap | 1 core / 2048 MiB / 512 MiB |
| Root disk | 16 GiB |
| Network | Bridge `vmbr0`, IPv4 via DHCP |
| Port | `3000` |

The container ID defaults to the next free ID on the node. An existing ID is never reused or
overwritten, and a container created by a run that later fails is left in place with its ID reported
so nothing is destroyed automatically.

## Overriding the defaults

Set environment variables in front of the command. `scripts/proxmox-install.sh --help` lists them all.

```bash
CTID=140 CT_HOSTNAME=atlas STORAGE=local-lvm BRIDGE=vmbr1 DISK_GB=16 CORES=2 RAM_MB=2048 \
IPV4=192.168.1.50/24 GATEWAY=192.168.1.1 PORT=3000 \
bash -c "$(curl -fsSL https://raw.githubusercontent.com/bloschinsky/inventory-atlas-lite/master/scripts/proxmox-install.sh)"
```

| Variable | Meaning |
| --- | --- |
| `CTID` | Container ID (default: next free ID) |
| `CT_HOSTNAME` | Container hostname |
| `STORAGE` | Storage for the root disk (default: first active `rootdir` storage) |
| `TEMPLATE_STORAGE` | Storage holding LXC templates (default: `local`, or the first active one) |
| `BRIDGE` | Network bridge |
| `DISK_GB`, `CORES`, `RAM_MB`, `SWAP_MB` | Container resources |
| `IPV4` | `dhcp`, or a static address such as `192.168.1.50/24` |
| `GATEWAY` | Gateway, required with a static address |
| `OS_VERSION` | Debian major version, `13` or `12` |
| `PORT` | Application port |
| `APP_VERSION` | Release tag to install, or `latest` |
| `APP_BRANCH` | Development override, see below |

Passing `-y` skips the confirmation prompt, for example when the installer runs from another script.

## Releases and integrity

By default the installer resolves the latest stable tagged release through the GitHub API.
[GitHub Releases](https://github.com/bloschinsky/inventory-atlas-lite/releases) is the canonical
download page. Every release publishes two Proxmox assets:

| Asset | Contents |
| --- | --- |
| `inventory-atlas-lite-<tag>.tar.gz` | The application source for that tag |
| `SHA256SUMS` | The SHA-256 checksum of that archive |

The installer downloads the archive, downloads `SHA256SUMS`, and refuses to continue when the
checksum does not match or when the archive is present without its checksum file. `node_modules` is
never shipped: dependencies are installed inside the container with `npm ci` from the committed
lockfile, so `better-sqlite3` is always built for the target system.

Pin a specific release with `APP_VERSION=v0.8.0`. Verify an archive by hand with:

```bash
sha256sum --check SHA256SUMS
```

`APP_BRANCH=master` is a documented development override that installs an untagged branch. It skips
checksum verification and prints a warning; do not use it for a production installation.

## Where things live

| Path | Contents |
| --- | --- |
| `/opt/inventory-atlas-lite/app` | Application code, replaced on every update |
| `/opt/inventory-atlas-lite/previous` | The code replaced by the last update, kept for rollback |
| `/var/lib/inventory-atlas-lite` | SQLite database and photos, never replaced |
| `/var/lib/inventory-atlas-lite/backups` | Pre-update database backups (at most the last 5 are kept) |
| `/var/lib/inventory-atlas-lite/pre-restore-backups` | Safety copies written before a restore from **Data / Backup** (the last 10 are kept) |
| `/var/lib/inventory-atlas-lite/pre-reset-backups` | Safety copies written before an inventory reset, never removed automatically |
| `/var/lib/inventory-atlas-lite/cloud-backup-credentials.json` | Dropbox and Google Drive refresh tokens and app credentials for **Settings → Cloud Backup**, readable only by the service user |
| `/var/lib/inventory-atlas-lite/cloud-backup.json` | Cloud backup schedule, retention, and recent results |
| `/var/lib/inventory-atlas-lite/auth.sqlite` | Accounts, password hashes, sessions, API token hashes, and the security audit trail, readable only by the service user and never part of an inventory backup |
| `/var/lib/inventory-atlas-lite/ai-settings.json` | AI provider settings and API key, never part of an inventory backup |
| `/var/lib/inventory-atlas-lite/report-presets.json` | Shared report presets, never part of an inventory backup |
| `/usr/local/sbin/inventory-atlas-auth` | The root-only account command: `init`, `recover <username>`, `users` |
| `/var/lib/inventory-atlas-lite/update-status.json` | Progress of the last update, written by the updater |
| `/var/lib/inventory-atlas-lite/update-requested` | The marker the application creates to ask for an update |
| `/etc/inventory-atlas-lite.env` | `NODE_ENV`, `PORT`, `DATA_DIR`, and `DEPLOYMENT_TYPE` |
| `/etc/systemd/system/inventory-atlas-lite-update.service` | The privileged updater, a oneshot unit of its own |
| `/etc/systemd/system/inventory-atlas-lite-update.path` | The watcher that starts it when the marker appears |

The service runs as the dedicated non-login user `inventory-atlas`, never as root. The code is owned
by root and is only readable by the service user, so the application cannot modify its own code or
the environment file.

The provider app credentials for **Settings → Cloud Backup** are normally entered in Settings. To
manage them as an operator instead, add them to `/etc/inventory-atlas-lite.env` inside the container
and restart the service with `systemctl restart inventory-atlas-lite`; they then take precedence and
are shown read-only in Settings:

```bash
DROPBOX_APP_KEY=...
DROPBOX_APP_SECRET=...
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
# Optional: the schedule time zone and a fixed OAuth callback URL.
TZ=Europe/Kyiv
CLOUD_BACKUP_REDIRECT_URI=https://inventory.example.ts.net/api/cloud-backup/oauth/callback
```

Updates never replace this file. See [`features/cloud-backup.md`](features/cloud-backup.md) for the
provider setup and the redirect URI rules.

To label this installation beside the database name, for example to tell a test container from the
production one, add `ATLAS_INSTANCE_LABEL=TEST` to the same file and restart the service. The label
belongs to the container, not to the database or its backups; see
[`features/active-database-indicator.md`](features/active-database-indicator.md).

## Administration

Open a shell in the container with `pct enter <CTID>` and run:

```bash
systemctl status inventory-atlas-lite
systemctl restart inventory-atlas-lite
journalctl -u inventory-atlas-lite -f
/usr/local/sbin/inventory-atlas-lite-update
/usr/local/sbin/inventory-atlas-auth users              # the accounts and their roles
/usr/local/sbin/inventory-atlas-auth recover <username> # a one-time code that sets a new password (--revoke-tokens: also revoke its API tokens)
```

Give the two installation commands their full path. `pct enter`, like `pct exec`, starts a shell
with `PATH=/sbin:/bin:/usr/sbin:/usr/bin`, which does not include the `/usr/local/sbin` they are
installed into, so the bare names answer "command not found".

`inventory-atlas-auth` runs the application's own command line as `inventory-atlas` with the
installation's `DATA_DIR`, so the security store keeps its owner. It prints one-time codes, never
passwords: the code is entered on the sign-in page (**Use a recovery code**) together with the new
password. A recovery code also enables a disabled account and ends its other sessions.

To run them from the Proxmox host instead, use `pct exec` with the same full paths; a bare name fails
there with "Failed to exec". The same applies to a command passed as an argument to `ssh`, because
that is not a login shell either.

```bash
pct exec <CTID> -- systemctl status inventory-atlas-lite
pct exec <CTID> -- journalctl -u inventory-atlas-lite -n 50
pct exec <CTID> -- /usr/local/sbin/inventory-atlas-lite-update
pct exec <CTID> -- /usr/local/sbin/inventory-atlas-auth recover <username>
```

The updater started from the application runs as its own unit, so its output is inspected there:

```bash
systemctl status inventory-atlas-lite-update
journalctl -u inventory-atlas-lite-update -n 50
```

`GET /api/health` answers `{"status":"ok","database":"ok","version":"0.8.0"}` while the service is
running and SQLite is usable. The installer and updater require both healthy status and the expected
version before reporting success.

## Updating

In a `pct enter` shell (or with `pct exec <CTID> --` in front, from the host):

```bash
/usr/local/sbin/inventory-atlas-lite-update                  # latest stable release
/usr/local/sbin/inventory-atlas-lite-update --version v0.8.0 # a specific release
```

The same update can be started from the application: **About → Check for updates → Update to
`<version>`**. It runs exactly this updater and is described in
[`features/self-update.md`](features/self-update.md). Progress is shown in the dialog and the page
reloads when the new version is healthy.

**Updating to 0.71.0 or later from an earlier release** adds sign-in. The inventory, photos, settings,
and backups are kept, and the application is locked right after the update until an administrator
exists. That first update is still driven by the previous release's updater, which does not install
`inventory-atlas-auth` yet: `/usr/local/sbin/inventory-atlas-auth` answers "Failed to exec" from the
host and "No such file or directory" inside the container. Create the administrator with the copy in
the application directory, then run the updater once more so it installs the command and the update
units described below:

```bash
pct exec <CTID> -- sh /opt/inventory-atlas-lite/app/deploy/inventory-atlas-auth init
pct exec <CTID> -- /usr/local/sbin/inventory-atlas-lite-update
```

The **Setup help** of the **Create the first administrator** page shows the same two commands. If
other devices reach the application over plain HTTP, add `ATLAS_ALLOW_HTTP=true` (trusted LAN only) or an HTTPS reverse proxy
as described under [Install](#install) before you rely on signing in from them. Rolling back to a
release before 0.71.0 removes sign-in again; `auth.sqlite` is left untouched and is used once you
update again.

An installation created before this feature existed registers the updater units during its next
command-line update, but that run is still driven by the previous release's script. Run
`/usr/local/sbin/inventory-atlas-lite-update` once more afterwards, or re-run the installer, so the units are
registered; until then **About** reports that this installation cannot update itself.

The updater first checks that the disk has room for the update (see
[Disk space for updates](#disk-space-for-updates)) and stops within seconds, before downloading
anything and with nothing changed, when it does not. It then resolves and downloads the requested
release, so an unavailable or invalid version fails before the running installation is touched, and
builds it in a work directory next to the code (`/opt/inventory-atlas-lite/.update.*`) with an npm
cache of its own that is removed with it. Right before the code swap it writes a consistent SQLite
backup to `/var/lib/inventory-atlas-lite/backups` with the installed application's local backup
command (`server/src/cli/backup.js`, run as `inventory-atlas`; the HTTP download needs an
administrator session, and the updater holds none). The backup comes last on purpose: it then holds
exactly the data the replaced code leaves behind. The updater stops the service only for the swap,
which moves the built release into place without copying it, and restarts it. If the new version
does not start or does not pass its `/api/health` check within the timeout, or anything else fails
once the service is stopped, the previous code is restored and restarted automatically, together with
the database backup it took before the update, because a failed release may already have migrated the
schema. The recovery touches the code and the database only once systemd reports the service as
stopped. If it fails (the service does not stop, the database cannot be restored, or the previous
version does not start), the updater says so, never starts old code on an unrestored database, names
the state the service is in, and keeps the backup for a manual restore. The data directory and the
environment file are never replaced. Only one update runs at a time.

At most the last 5 pre-update backups are kept, including the new one: right before writing it, the
updater removes the oldest ones beyond 4 and the leftovers of failed backups
(`inventory-*.sqlite.partial*`). It never removes the newest existing backup, and only ever removes
names it writes itself. When `backups/` holds any other file it removes nothing there; if 5 backups
are already present, the update then stops during its first checks, before downloading anything, and
About asks you to move the other files out. Nothing else in the data directory is ever deleted. An
update that fails before the backup step removes no backup; one whose backup fails has already
removed the oldest, so the 4 newest remain.

When an update fails, About names the step that failed and the reason (for example too little disk
space, a failed download, a failed `npm ci` or build, or a failed backup); the full output stays in
`journalctl -u inventory-atlas-lite-update`.

The update installs dependencies and builds the client while the application keeps running, which
needs well over a gigabyte of memory at its peak. Containers created before the default was raised to
2048 MiB should be given the same on the Proxmox host, or the OOM killer can stop the build and the
whole container with it:

```bash
pct set <CTID> -memory 2048
```

An updater killed that way cannot report a final state. About treats its last state as interrupted
once it is older than the updater's one-hour timeout, and a new update can then be started.

### Disk space for updates

Photos are stored in the database, so the database, its update backups, and the space an update
needs all grow with use. At its peak an update needs room for:

- the new release while it is built: about one and a half times the installed
  `/opt/inventory-atlas-lite/app` (on an installation from 0.81 about 700 MB, so about 1 GB);
- the pre-update backup: the size of `inventory.sqlite` plus its `-wal` file;
- 256 MiB to spare.

A rollback needs room for a second copy of the database next to that backup, so with a database
larger than the build, two copies of the database plus the margin are what counts.

The updater measures these before it downloads anything. It counts as free what it removes itself
before it needs the space: the previous release's code (`/opt/inventory-atlas-lite/previous`), work
directories of interrupted updates, and the backups the rotation above removes, each with the disk
blocks deleting it really frees. It measures again after removing them and before writing the backup. When the space is
missing, About shows the space needed and available, and the journal says the same.

Check the free space inside the container:

```bash
df -h / /var/lib/inventory-atlas-lite
du -sh /opt/inventory-atlas-lite/* /var/lib/inventory-atlas-lite/*
```

Grow the container disk on the Proxmox host (the size is added, and the filesystem grows with it):

```bash
pct resize <CTID> rootfs +8G
```

Inside the container, `apt-get clean` and `npm cache clean --force` free the package caches; older
updaters left the npm cache behind, current ones no longer do. Old backups in `backups/`,
`pre-restore-backups/`, and `pre-reset-backups/` can be copied elsewhere and removed by hand.

New containers get a 16 GiB disk by default (8 GiB before 0.81.2). A container keeps the OS (about
1 GB), the code and the previous release's code (about 0.7 GB each), the database, up to 5 update
backups and 10 pre-restore copies of it, and an update needs about 1 GB plus another copy of the
database on top; with a 0.5 GB database, 8 GiB is already used up at an update's peak.

The first update to 0.81.2 still runs the previous release's updater, which has no space check yet,
so make sure the container has the space described above before it.

## Backups

Proxmox backups (`vzdump`) protect the whole container, including the LXC configuration. The
application's **Data / Backup** page downloads a portable SQLite snapshot that can be restored into
another Inventory Atlas Lite installation, which is what you want when moving the inventory
elsewhere. The snapshot holds the inventory only: accounts, API tokens, report presets, and the AI and
cloud backup settings are the other files listed under [Where things live](#where-things-live). The updater stores the same kind of snapshot before every update, and a restore or an
inventory reset from **Data / Backup** writes one to `pre-restore-backups` or `pre-reset-backups`
first. Pre-reset copies are never pruned; delete the ones you no longer need yourself.

## Security

Every page and API request needs a signed-in account or a scoped API token, and only administrators
can change settings, restore, reset, or update. Sign-in has no multi-factor authentication and is
meant for a home network:

- Do not forward a router port to the container.
- Do not put it behind a public reverse proxy.
- Keep it on a trusted LAN, or reach it remotely through a VPN such as WireGuard or Tailscale.

Updating from the application does not change this. The web application keeps running as
`inventory-atlas` with `NoNewPrivileges=true` and is given no sudo rights at all: it can only create
the marker file `/var/lib/inventory-atlas-lite/update-requested` in its own data directory, which a
systemd path unit turns into a start of the one predefined updater unit. No command, version, URL,
repository, or argument can be passed from the browser into that privileged unit, only published
stable releases of the official repository are installed, and their checksums are verified as
before. Only a signed-in administrator who confirmed their password within the last ten minutes can
start an update.

The installer does not change the Proxmox firewall, does not configure DNS, TLS, or a domain, and
grants the container no extra features, device access, nesting, or privileged mode.
