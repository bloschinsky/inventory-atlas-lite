# Proxmox setup help commands that work as printed (#100)

- **Completed:** 2026-12-04
- **Version:** 0.74.7
- **Branch:** `bugfix/100-setup-help-proxmox-commands`

## Summary

On a Proxmox LXC installation updated from a release before 0.71.0, none of the commands in
**Setup help → Proxmox LXC** could create the first administrator. Two causes are fixed:

1. The first update to 0.71.0 or later runs the previous release's `update.sh`, which does not install
   `/usr/local/sbin/inventory-atlas-auth`. The fallback was documented only in `docs/proxmox.md`.
2. `pct enter`, like `pct exec`, starts a shell with `PATH=/sbin:/bin:/usr/sbin:/usr/bin`, without
   `/usr/local/sbin`, so the bare `inventory-atlas-auth` and `inventory-atlas-lite-update` are not
   found there even on a correct installation.

Changes:

- **`client/src/components/SignInHelp.vue`**: for `init` and `recover <username>`, the in-container
  line is now `/usr/local/sbin/inventory-atlas-auth <action>`, and two new labelled lines cover the
  pre-0.71.0 case: `pct exec <CTID> -- sh /opt/inventory-atlas-lite/app/deploy/inventory-atlas-auth
  <action>`, then `pct exec <CTID> -- /usr/local/sbin/inventory-atlas-lite-update` once, whose new
  `update.sh` installs the wrapper and the self-update units (re-running the same version is allowed).
  The new lines use the existing Copy buttons and copy fallback.
- **Localization:** `auth.commandHelp.proxmoxInside` reworded and `proxmoxLegacy` /
  `proxmoxLegacyUpdate` added in `en.json` and `uk.json`.
- **Docs:** `docs/proxmox.md` (**Administration**, **Updating**, the 0.71.0 upgrade section),
  `README.md`, `docs/HOW-TO.md`, `docs/HOW-TO.uk.md`, `docs/features/authentication-and-access.md`,
  `docs/features/proxmox-one-line-installer.md`, and `docs/features/self-update.md` now give both
  commands with their full paths in the container shell and describe the pre-0.71.0 fallback.

The optional symlinks in `/usr/sbin` were not added: the full-path commands work on every
installation, and placing files in a distribution-owned directory is not needed for that. No server
or schema changes.

## Verification

- `test/e2e/auth.spec.js` asserts the full-path in-container command, the absence of the bare one,
  and the pre-0.71.0 fallback and updater lines for both Setup help and Recovery help.
- `npm run lint` and `npm run build` pass.
- `npm test`: 442 passed, 1 skipped. On this Windows clone the two known CRLF-dependent guide tests of
  `test/landing.test.js` failed and pass 20/20 with the guides in LF (as in CI), and one random
  "bad port" start in `test/reset.test.js` passed 5/5 on rerun.
- `APP_VERSION=0.74.7 npm run test:e2e`: 335 passed, 1 failed. The failure was a timing flake in
  `item-history.spec.js` (Condition & Usage grouping), unrelated to this change; that spec and
  `auth.spec.js` then passed 20/20.
- Not verified on a real Proxmox container updated from a pre-0.71.0 release (no Proxmox host in this
  environment); the commands follow `scripts/update.sh`, `scripts/lib.sh`, and
  `deploy/inventory-atlas-auth`.
