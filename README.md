```text
┌──────────────────────────────────────────────────────────────┐
│  ██╗ █████╗                                                  │
│  ██║██╔══██╗   INVENTORY ATLAS LITE                          │
│  ██║███████║   TRACK WHAT YOU OWN. FIND IT FAST.             │
│  ██║██╔══██║                                                 │
│  ██║██║  ██║                                                 │
│  ╚═╝╚═╝  ╚═╝                                                 │
└──────────────────────────────────────────────────────────────┘
```

# Inventory Atlas Lite

A deliberately small, self-hosted inventory app for physical items. It uses Vue 3, Express, and one SQLite database containing all inventory data and photos. Every page and API request needs a signed-in account (Administrator or read-only Viewer) or a scoped API token; keep it on a trusted LAN or VPN/Tailscale network and use HTTPS for access from other devices. Normal use is local; the optional AI features contact the configured AI provider — OpenAI, OpenRouter, a local Ollama or LM Studio server, or another OpenAI-compatible endpoint — only when the user requests a draft.

## Requirements

- Node.js 20.19 or newer
- npm

## Install and develop

```bash
npm install
npm run dev
```

Installation also downloads the pinned 168 MB IS-Net model and verifies its SHA-256. The model is
used only for optional local background removal and requires no network access after installation.

Open `http://localhost:5173`. The development server listens on the local network as well. Set `PORT` to move the API off port `3000`; the development proxy follows it.

The first start shows **Create the first administrator**. In another terminal, run
`npm run auth -- init`, then enter the printed setup code with a name and password of your choice.
See [Accounts, sign-in, and HTTPS](#accounts-sign-in-and-https).

## Checks

```bash
npm run lint
npm test
npm run build
npm run test:e2e
npm run mcp:test   # the optional MCP adapter, after npm run mcp:install
```

`npm run test:e2e` runs the Playwright browser tests. Install the configured browser once before the first run:

```bash
npx playwright install chromium
```

The browser tests start their own API and Vite processes on separate ports and use a temporary SQLite database that is deleted afterwards. They never read or write `data/inventory.sqlite`.

## Project documentation

- [`docs/HOW-TO.md`](docs/HOW-TO.md) — quick how-to: first setup and the common inventory workflows,
  also published with screenshots as the [User Guide](https://bloschinsky.github.io/inventory-atlas-lite/guide/)
  in English and Ukrainian ([`docs/HOW-TO.uk.md`](docs/HOW-TO.uk.md)).
- [`docs/features/README.md`](docs/features/README.md) — what the application currently does, one document per implemented feature.
- [`docs/README.md`](docs/README.md) — documentation layout, active tasks, and records of completed changes.

## Public landing page

<https://bloschinsky.github.io/inventory-atlas-lite/> is the public product page. It is built from
`landing/` with `npm run landing:build` and deployed to GitHub Pages by
`.github/workflows/pages.yml`; `npm run landing:dev` serves it locally. The page is in English and
Ukrainian — <https://bloschinsky.github.io/inventory-atlas-lite/uk/>, `uk/guide/`, and `uk/demo/` are
the Ukrainian addresses, each with its own sharing preview — with a screenshot set per language that `npm run landing:screenshots` captures from the
public demo, and `npm run landing:social` renders the localized social preview images of the landing,
the guide, and the demo from them. See [`docs/features/landing-page.md`](docs/features/landing-page.md)
for the deployment, the languages, the screenshot capture, the social images, and the release
information it shows.

## Public demo

<https://bloschinsky.github.io/inventory-atlas-lite/demo/> is a public demo of the real interface on an
invented inventory, in English or Ukrainian (<https://bloschinsky.github.io/inventory-atlas-lite/uk/demo/>) with the sample data in the same language. It runs entirely in the browser — the inventory route tables and services over an
in-memory SQLite database — so it needs no server, and every change disappears on reload or with
**Reset demo**. An optional **Guided tour** presents the product in eight chapters on the real pages,
one scene action at a time or with optional Auto Play ([`docs/features/demo-guided-tour.md`](docs/features/demo-guided-tour.md)). Backups, restore, reset,
cloud backup, updates, and AI are not part of it.
`npm run demo:dev` runs it locally, and `npm run demo:build` builds it into `dist-landing/demo/`,
which the Pages workflow publishes with the landing page. See
[`docs/features/public-demo.md`](docs/features/public-demo.md) for the fixture, the demo photos, and
how the static build differs from a self-hosted installation.

## Roadmap

[`docs/ROADMAP.md`](docs/ROADMAP.md) lists the active planned features and their implementation order.

## Official releases

[GitHub Releases](https://github.com/bloschinsky/inventory-atlas-lite/releases) is the canonical
download page. Each stable `vMAJOR.MINOR.PATCH` release provides two server installation paths from
the same commit:

- `ghcr.io/bloschinsky/inventory-atlas-lite:<version>` for Docker hosts (`linux/amd64`);
- a checksummed source archive for the existing Proxmox VE installer, which builds and runs the
  application directly under Node.js and systemd in an unprivileged LXC.

### Docker

The image runs as a non-root user and stores its SQLite database under `/data`. Keep that directory
on a named volume so replacing the container or upgrading the image does not replace the inventory:

```bash
docker volume create inventory-atlas-data
docker run -d --name inventory-atlas-lite \
  --restart unless-stopped \
  -p 3000:3000 \
  -v inventory-atlas-data:/data \
  -e DATA_DIR=/data \
  -e ATLAS_INSTANCE_LABEL=PROD \
  ghcr.io/bloschinsky/inventory-atlas-lite:0.8.0
```

Create the first administrator from the host, then open the address and enter the printed code:

```bash
docker exec inventory-atlas-lite node server/src/cli/auth.js init
```

Signing in from another computer needs HTTPS: put a TLS reverse proxy in front of the container and
pass `-e ATLAS_TRUST_PROXY=<proxy address>`, or, on a trusted LAN only, `-e ATLAS_ALLOW_HTTP=true`.

Open `http://SERVER_IP:3000`. Set both `-p HOST_PORT:CONTAINER_PORT` and `-e PORT=CONTAINER_PORT`
when changing the container port. Use an explicit version for repeatable deployments; `latest`
tracks the newest stable release. Upgrade by pulling the new tag and recreating the container with
the same volume. The container reports itself as `DEPLOYMENT_TYPE=docker`, so **About**
checks for newer releases but never updates the container itself; it is not given access to the
Docker socket. See [`docs/features/self-update.md`](docs/features/self-update.md).

`ATLAS_INSTANCE_LABEL` is optional: it shows a short label such as `TEST` or `PROD` beside the
database name at the top of every page, so two containers with the same interface are easy to tell
apart. Leave it out for no label. It belongs to the container, not to the database, so backups do not
carry it and a restored database shows the label of the instance it was restored into. It is cut to
24 characters and changes nothing else. See
[`docs/features/active-database-indicator.md`](docs/features/active-database-indicator.md).

## Manual production run

```bash
npm run build
npm start
```

Open `http://SERVER_IP:3000`. Set `PORT` to change the port. Set `DATA_DIR` to place persistent data in another directory. Set `ATLAS_INSTANCE_LABEL` (for example `TEST`) to label this instance beside the database name. These environment variables work on Linux/macOS and in PowerShell (`$env:PORT=3001`).

`DEPLOYMENT_TYPE` tells the application how it was deployed: `proxmox-lxc`, `docker`, `manual`, or
`development`. It decides whether **About** may offer to install an update, and only the Proxmox/LXC
installation, which ships the privileged updater, may. It defaults to `manual` in production and to
`development` otherwise, so a manual installation checks for updates but never updates itself.

## Install on Proxmox VE

Run this in the shell of a Proxmox VE node as `root` to create a dedicated unprivileged Debian LXC
with Inventory Atlas Lite in it:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/bloschinsky/inventory-atlas-lite/master/scripts/proxmox-install.sh)"
```

The script prints the configuration for confirmation, installs the latest stable release after
verifying its `SHA256SUMS`, and reports the URL of the running application. Defaults are 1 core,
2048 MiB RAM, a 16 GiB disk, DHCP on `vmbr0`, and port `3000`.

Then create the first administrator inside the container (`pct exec <CTID> -- /usr/local/sbin/inventory-atlas-auth init`)
and enter the printed code in the browser.

See [`docs/proxmox.md`](docs/proxmox.md) for the container settings you can override, the release and
checksum details, where the code and the database are stored, and how to update, inspect, and back up
the installation.

## Creating an official release

Set the same stable version in `package.json` and `package-lock.json` and add its entry to
`shared/release-history.json`. Once that commit is on `master` (for a pull request, its merge commit),
tag it and push the tag:

```bash
git checkout master
git pull
git tag v0.8.0
git push origin v0.8.0
```

The tag-only GitHub Actions workflow refuses a tag whose commit is not on `master`, then validates the
version and full test suite before it publishes the Docker image, source archive, `SHA256SUMS`, and
GitHub Release. A normal branch push, or a tag on a feature branch, cannot create an official release. See
[`docs/features/github-release-pipeline.md`](docs/features/github-release-pipeline.md) for the
artifact contract and release checks.

## Accounts, sign-in, and HTTPS

Inventory Atlas Lite has two roles: **Administrator** (everything) and **Viewer / Read-only**
(browsing and searching the inventory, nothing else). The server checks every `/api` request against
one authorization table; anything not explicitly public needs a session or an API token. The complete
route matrix, the threat model, and the design decisions are in
[`docs/features/authentication-and-access.md`](docs/features/authentication-and-access.md).

**First administrator.** A fresh installation, and an existing one after updating to 0.71.0, is
locked: only the health probe and the sign-in page answer. Nobody can claim it over the network. On the
machine itself, run the setup command as the user that owns `DATA_DIR`; it prints a one-time code
valid for 30 minutes, which you enter on the **Create the first administrator** page together with a
name and a password (at least 12 characters):

| Installation | Command |
| --- | --- |
| Working copy or manual run | `npm run auth -- init` (with the same `DATA_DIR` as the server) |
| Docker | `docker exec <container> node server/src/cli/auth.js init` |
| Proxmox LXC | `pct exec <CTID> -- /usr/local/sbin/inventory-atlas-auth init` (or `/usr/local/sbin/inventory-atlas-auth init` in a `pct enter` shell, whose `PATH` lacks `/usr/local/sbin`) |

**Upgrading an existing installation.** Your inventory, photos, settings, and backups are kept.
Right after the update, run the setup command above and create the administrator; until then the
interface shows only the setup page. On Proxmox LXC, the first update to 0.71.0 or later does not
install `inventory-atlas-auth` yet: run
`pct exec <CTID> -- sh /opt/inventory-atlas-lite/app/deploy/inventory-atlas-auth init` instead, then
`pct exec <CTID> -- /usr/local/sbin/inventory-atlas-lite-update` once to install it (see
[`docs/proxmox.md`](docs/proxmox.md#updating)). If other devices open the address over plain HTTP, set up HTTPS
or `ATLAS_ALLOW_HTTP=true` first (below).

**Lost password or disabled account.** `npm run auth -- recover <username>` (add `--revoke-tokens`
when the account may be compromised, to revoke its API tokens as well) (Docker:
`docker exec <container> node server/src/cli/auth.js recover <username>`; Proxmox:
`/usr/local/sbin/inventory-atlas-auth recover <username>`) prints a one-time recovery code. On the sign-in page choose
**Use a recovery code** and set a new password; the account is enabled again and its other sessions
end. `… users` lists the accounts. These commands only work on the machine: they read the security
store directly and have no HTTP endpoint.

**HTTPS and reverse proxies.** Session cookies are `HttpOnly` and `SameSite=Lax`, and `Secure`
with the `__Host-` prefix over HTTPS. Credentials sent over plain HTTP are refused unless they come
from the same machine (`localhost`, used by development) or `ATLAS_ALLOW_HTTP=true` is set — an
explicit choice for a trusted LAN or VPN where passwords then travel unencrypted. Behind a TLS reverse
proxy, set `ATLAS_TRUST_PROXY` to the proxy's address (`loopback` for a proxy on the same host, or IP
addresses and CIDR ranges separated by commas); only then are its `X-Forwarded-Proto`,
`X-Forwarded-For`, and `X-Forwarded-Host` headers believed. The proxy must pass the original `Host`
header (or `X-Forwarded-Host`). `true` and hop counts are refused, so a client can never claim HTTPS
or another address by sending those headers itself. The proxy must also accept request bodies of up to 152 MB, the largest
Batch Add from JSON with photos (for example `client_max_body_size 160m;` in nginx).

**API tokens.** **Settings → Security & Access → API Access** creates named tokens for scripts:
`inventory:read` (the default) or `items:write` (item changes as well), with an optional expiry. Send
one as `Authorization: Bearer ial_…` over HTTPS. A token is shown once, stored only as a hash, can be
revoked at once, and never reaches settings, backups, restore, reset, updates, accounts, or tokens.

**The security store.** Accounts, password hashes (Argon2id), sessions, API token hashes, one-time
codes, and a bounded security audit trail are kept in `auth.sqlite` under `DATA_DIR`, created with
owner-only permissions. It is separate from `inventory.sqlite` on purpose: an inventory backup never
contains it, and restoring or resetting the inventory never changes an account, a session, or a token.
Each instance (`DATA_DIR`) has its own store, so a TEST and a PROD instance never share accounts.

**Security store recovery.** To move an installation, stop the server and copy `auth.sqlite` (and any
`auth.sqlite-wal`) together with the rest of `DATA_DIR`, keeping it readable by the service user only.
If the store is damaged, the server refuses to start instead of starting without accounts: stop it,
move `auth.sqlite*` aside, start it again, and run the setup command to create a new administrator
(all old sessions and tokens are gone). Downgrading to a release before 0.71.0 ignores `auth.sqlite`
and has no sign-in at all, so only do it on a network you trust.

Optional timings: `AUTH_SESSION_IDLE_MS` (default three days without a request),
`AUTH_SESSION_ABSOLUTE_MS` (default 30 days), and `AUTH_REAUTH_WINDOW_MS` (default ten minutes:
restore, reset, updates, and account or token changes ask for the password again after that).

## Optional read-only MCP adapter

`mcp/` is a separate, optional service that lets a local Model Context Protocol client read the
inventory through seven read-only tools (search items, item details, categories and fields, item
history, related items, the Dashboard summary, and an item's current location). It speaks MCP over Streamable HTTP
and reaches Atlas only through the REST API with a dedicated **Read-only** API token; it never opens
the SQLite files, and Atlas runs exactly as before without it.

```bash
npm run mcp:install
ATLAS_BASE_URL=http://127.0.0.1:3000 ATLAS_API_TOKEN=ial_… npm run mcp:start
# atlas-mcp listening on http://127.0.0.1:3100/mcp
```

By default it listens on loopback only and has no client authentication, so keep it on the same
machine or a private Docker network. `mcp/compose.yaml` is a disposable test stack that starts its own
empty Atlas; for an Atlas you already run use `mcp/deploy/compose.private.yaml`. A rejected token, or
one that can do more than read, stops it at startup. Run its tests with `npm run mcp:test`.
Configuration, the tools, Docker, threat boundaries, and limitations:
[`docs/features/mcp-read-only-adapter.md`](docs/features/mcp-read-only-adapter.md).

For remote clients such as a Claude connector, `MCP_PUBLIC_URL=https://mcp.example.com` turns on
OAuth 2.1 (PKCE, client registration, owner consent with a one-time code from
`node src/cli.js enroll`, refresh token rotation, revocation) behind a TLS reverse proxy that
publishes only the MCP paths; Atlas stays private. `mcp/deploy/` has the Compose stack with Caddy, the
Caddyfile, and a systemd unit for a Proxmox LXC; setup, threat model, and incident response:
[`docs/features/mcp-remote-oauth.md`](docs/features/mcp-remote-oauth.md).

## Data and backups

The database is created automatically at `data/inventory.sqlite`. It contains items, categories, fields, values, and original photo bytes. The **Data / Backup** page downloads a consistent SQLite snapshot using SQLite's backup API. Back up that downloaded file regularly.

The same page restores such a snapshot: the upload is validated on the server, the current database
is copied to `pre-restore-backups/` under `DATA_DIR` first, and the active file is then replaced
atomically. A failure during replacement rolls that safety copy back automatically. The ten most
recent safety copies are kept; older ones are removed after a successful restore. Restoring replaces
the whole inventory, so only administrators can do it, after confirming their password. Restoring
never changes accounts, sessions, or API tokens, which live in the separate `auth.sqlite`. Set
`RESTORE_MAX_UPLOAD_MB` to change the maximum size of an uploaded backup; the default is `512`.
See [`docs/features/database-backup-and-restore.md`](docs/features/database-backup-and-restore.md).

The **Danger Zone** at the bottom of the same page resets the inventory to a fresh, empty database.
It requires a checkbox and the typed phrase `RESET INVENTORY`, writes a verified safety copy to
`pre-reset-backups/` under `DATA_DIR` before anything changes, swaps in a new database created with
the current schema, and rolls the safety copy back automatically if the replacement fails. Settings
such as `ai-settings.json` and all earlier backups are kept, and pre-reset copies are never removed
automatically. See [`docs/features/inventory-database-reset.md`](docs/features/inventory-database-reset.md).

AI configuration is managed in **Settings**: choose OpenAI, OpenRouter, Ollama, LM Studio, or a
custom OpenAI-compatible endpoint and its base URL. The base URL is reached from the server, so
`localhost` means the machine or container running Inventory Atlas; for Ollama or LM Studio on
another computer use its LAN address, such as `http://192.168.1.50:11434/v1`. See
[`docs/features/ai-providers.md`](docs/features/ai-providers.md). The API key is stored separately as
`ai-settings.json` under `DATA_DIR`, is not returned to the browser after saving, and is not included
in SQLite backups. Back up or reconfigure this secret separately when moving an installation.

Saved report presets (**Settings → Report Presets**) are shared by the whole installation and stored as
`report-presets.json` under `DATA_DIR`, outside SQLite backups; a restore or reset keeps them. Copy the
file with the rest of `DATA_DIR` when moving an installation. See
[`docs/features/item-reports.md`](docs/features/item-reports.md#saved-presets).

**Settings → Cloud Backup** uploads the same snapshot to Dropbox (App folder access) or Google Drive
(`drive.file` scope) on demand or on a daily or weekly schedule run by the server. Enable a provider by
entering its app key and secret (or client ID and secret) in Settings — the secret is never returned
to the browser — or by setting `DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET`, or `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET`, which then take precedence. Register the redirect URI shown in Settings
(`<address you open>/api/cloud-backup/oauth/callback`); `CLOUD_BACKUP_REDIRECT_URI` fixes it behind a
reverse proxy and `TZ` sets the schedule time zone. App credentials and refresh tokens are stored in
`cloud-backup-credentials.json` under `DATA_DIR` with owner-only permissions and are never included in
SQLite backups. See [`docs/features/cloud-backup.md`](docs/features/cloud-backup.md).

Do not expose this application directly to the public Internet. Sign-in protects every request, but the
application is built for a home network or VPN: it has no multi-factor authentication, no single sign-on,
and its login throttling is kept in memory.
