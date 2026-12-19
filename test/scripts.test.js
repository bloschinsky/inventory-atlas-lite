import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UPDATE_FAILURE_REASONS, UPDATE_STEP_IDS } from '../shared/updateSteps.js';

// The deployment scripts only ever run on Linux, but their validation and code-swap logic is
// plain POSIX shell, so it is exercised here with whatever bash is available (Git Bash on Windows).
const bashAvailable = spawnSync('bash', ['-c', 'exit 0'], { encoding: 'utf8' }).status === 0;
const shellcheckAvailable = bashAvailable
  && spawnSync('bash', ['-c', 'command -v shellcheck'], { encoding: 'utf8' }).status === 0;

const bash = (script, env = {}, cwd = process.cwd()) => spawnSync('bash', ['-c', script], {
  cwd, encoding: 'utf8', env: { ...process.env, ...env }
});
const sourced = script => bash(`set -u; . scripts/lib.sh\n${script}`);
// Values are passed as single-quoted shell literals so hostile samples are never expanded.
const accepts = (validator, value) => sourced(`${validator} '${value}'`).status === 0;

test('shell validators accept valid deployment values', { skip: !bashAvailable }, () => {
  for (const value of ['100', '101', '999999']) assert.ok(accepts('ial_valid_ctid', value), value);
  for (const value of ['1', '3000', '65535']) assert.ok(accepts('ial_valid_port', value), value);
  for (const value of ['vmbr0', 'vmbr1', 'br-lan']) assert.ok(accepts('ial_valid_bridge', value), value);
  for (const value of ['local', 'local-lvm', 'nas_01']) assert.ok(accepts('ial_valid_storage', value), value);
  for (const value of ['dhcp', '192.168.1.50/24', '10.0.0.1/8']) assert.ok(accepts('ial_valid_ipv4_config', value), value);
  for (const value of ['latest', 'v0.5.0', '0.5.0', 'v1.0.0-rc.1']) assert.ok(accepts('ial_valid_version', value), value);
  for (const value of ['main', 'feature/installer']) assert.ok(accepts('ial_valid_branch', value), value);
  for (const value of ['inventory-atlas-lite', 'atlas']) assert.ok(accepts('ial_valid_hostname', value), value);
});

test('shell validators reject unusable or injected values', { skip: !bashAvailable }, () => {
  for (const value of ['99', '0', '', 'abc', '1e5', '10 0', '100; reboot']) {
    assert.ok(!accepts('ial_valid_ctid', value), `CTID ${value}`);
  }
  for (const value of ['0', '65536', '-1', '3000abc', '']) assert.ok(!accepts('ial_valid_port', value), `port ${value}`);
  for (const value of ['', 'vmbr0; rm -rf /', 'vmbr0 vmbr1', '$(id)', '../vmbr0']) {
    assert.ok(!accepts('ial_valid_bridge', value), `bridge ${value}`);
  }
  for (const value of ['', '-local', 'local lvm', 'local;id']) assert.ok(!accepts('ial_valid_storage', value), `storage ${value}`);
  for (const value of ['', 'static', '999.1.1.1/24', '192.168.1.50', '192.168.1.50/33', '192.168.1.50/24;id']) {
    assert.ok(!accepts('ial_valid_ipv4_config', value), `ipv4 ${value}`);
  }
  for (const value of ['', 'main', 'v1.0', 'v1.0.0; id', '../../etc/passwd', 'v1.0.0/../x']) {
    assert.ok(!accepts('ial_valid_version', value), `version ${value}`);
  }
  for (const value of ['', '../main', 'feature/../../x', '-main', 'main;id', 'main branch']) {
    assert.ok(!accepts('ial_valid_branch', value), `branch ${value}`);
  }
  for (const value of ['', 'Atlas_Host', 'host.name', '-atlas']) assert.ok(!accepts('ial_valid_hostname', value), `hostname ${value}`);
  for (const value of ['3', '0', '4096', 'x']) {
    assert.notEqual(sourced(`ial_valid_int '${value}' 4 2048`).status, 0, `disk ${value}`);
  }
});

test('every script documents itself without changing anything', { skip: !bashAvailable }, () => {
  const treeState = () => bash('git status --porcelain --untracked-files=all scripts deploy').stdout;
  const before = treeState();
  for (const script of ['proxmox-install.sh', 'install.sh', 'update.sh']) {
    const help = bash(`bash scripts/${script} --help`);
    assert.equal(help.status, 0, `${script} --help exited ${help.status}`);
    assert.match(help.stdout, /^Usage: /m, `${script} --help printed no usage`);
  }
  assert.equal(treeState(), before, 'running --help changed the working tree');
});

test('scripts refuse to run outside their expected context', { skip: !bashAvailable }, () => {
  // A stub "id" makes the root check pass so the context checks behind it can be reached.
  const asRoot = `stub=$(mktemp -d); printf '#!/bin/sh\\necho 0\\n' >"$stub/id"; chmod +x "$stub/id"; export PATH="$stub:$PATH";`;

  const host = bash(`${asRoot} bash scripts/proxmox-install.sh --yes`);
  assert.notEqual(host.status, 0, 'the host installer ran outside Proxmox VE');
  assert.match(host.stderr, /Proxmox VE host/);

  const orphan = bash(`${asRoot} work=$(mktemp -d); cp scripts/install.sh "$work/"; bash "$work/install.sh"`);
  assert.notEqual(orphan.status, 0, 'the container installer ran without its library');
  assert.match(orphan.stderr, /lib\.sh is missing/);

  const noInstall = bash(`${asRoot} bash scripts/update.sh`, { IAL_LIB: '/nonexistent/lib.sh' });
  assert.notEqual(noInstall.status, 0, 'the updater ran without an installation');
  assert.match(noInstall.stderr, /Is Inventory Atlas Lite installed here/);
});

test('persistent data lives outside the replaceable application directory', { skip: !bashAvailable }, () => {
  const paths = sourced('printf "%s\\n%s\\n%s\\n%s\\n" "$IAL_APP_ROOT" "$IAL_APP_DIR" "$IAL_DATA_DIR" "$IAL_BACKUP_DIR"');
  const [appRoot, appDir, dataDir, backupDir] = paths.stdout.trim().split('\n');
  assert.equal(appDir.startsWith(`${appRoot}/`), true);
  assert.equal(dataDir.startsWith(`${appRoot}/`), false, 'the data directory is inside the replaceable code directory');
  assert.equal(backupDir.startsWith(`${dataDir}/`), true, 'update backups are not kept with the data');
  assert.equal(appDir.startsWith(`${dataDir}/`), false);
});

test('a failed update restores the previous code and keeps the data', { skip: !bashAvailable }, () => {
  // ial_install_code and ial_rollback_code are what the updater uses around its health check.
  const result = sourced(`
    root=$(mktemp -d)
    IAL_APP_ROOT="$root/opt"
    IAL_APP_DIR="$IAL_APP_ROOT/app"
    IAL_DATA_DIR="$root/var"
    mkdir -p "$IAL_APP_DIR" "$IAL_DATA_DIR"
    echo old >"$IAL_APP_DIR/marker"
    echo records >"$IAL_DATA_DIR/inventory.sqlite"
    staging=$(mktemp -d "$IAL_APP_ROOT/.staging.XXXXXX")
    echo new >"$staging/marker"
    ial_install_code "$staging"
    echo "after-update=$(cat "$IAL_APP_DIR/marker")"
    ial_rollback_code || echo "rollback-failed"
    echo "after-rollback=$(cat "$IAL_APP_DIR/marker")"
    echo "data=$(cat "$IAL_DATA_DIR/inventory.sqlite")"
    echo "staging-left=$(ls -1 "$IAL_APP_ROOT" | tr '\\n' ' ')"
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /after-update=new/);
  assert.match(result.stdout, /after-rollback=old/);
  assert.match(result.stdout, /data=records/);
  assert.equal(result.stdout.includes('rollback-failed'), false);
  assert.match(result.stdout, /staging-left=app\s*$/m, 'the swap left directories behind');
});

test('the updater reports progress and rolls the database back with the code', { skip: !bashAvailable }, () => {
  const result = sourced(`
    root=$(mktemp -d)
    IAL_DATA_DIR="$root/var"
    IAL_STATUS_FILE="$IAL_DATA_DIR/update-status.json"
    IAL_ENV_FILE="$root/inventory-atlas-lite.env"
    IAL_USER=$(id -un)
    # Only root can hand the restored database to the service account, so ownership is stubbed here.
    chown() { :; }
    mkdir -p "$IAL_DATA_DIR"
    IAL_STATUS_FROM=0.9.0
    IAL_STATUS_TO=0.10.0
    IAL_STATUS_STARTED=2026-09-19T15:00:00Z
    # Shared build helpers report nothing until the updater itself has reported a state.
    ial_update_step installing_dependencies
    echo "before-state=$(ls "$IAL_DATA_DIR" | grep -c update-status)"
    ial_update_status installing 'Installing "version" 0.10.0'
    echo "status=$(cat "$IAL_STATUS_FILE")"
    ial_update_step swapping_code
    echo "step=$(cat "$IAL_STATUS_FILE")"

    echo migrated >"$IAL_DATA_DIR/inventory.sqlite"
    echo journal >"$IAL_DATA_DIR/inventory.sqlite-wal"
    echo "before update" >"$IAL_DATA_DIR/backup.sqlite"
    ial_restore_database "$IAL_DATA_DIR/backup.sqlite" || echo "restore-failed"
    echo "database=$(cat "$IAL_DATA_DIR/inventory.sqlite")"
    echo "journals=$(ls "$IAL_DATA_DIR" | grep -c sqlite-)"
    ial_restore_database "$IAL_DATA_DIR/missing.sqlite" || echo "missing-backup-refused"
    # A copy that fails half way, as on a full disk, never reaches the live database or its journal.
    echo migrated >"$IAL_DATA_DIR/inventory.sqlite"
    echo journal >"$IAL_DATA_DIR/inventory.sqlite-wal"
    cp() { printf partial >"\${@: -1}"; return 1; }
    ial_restore_database "$IAL_DATA_DIR/backup.sqlite" || echo "failed-copy-refused"
    unset -f cp
    echo "kept=$(cat "$IAL_DATA_DIR/inventory.sqlite") $(cat "$IAL_DATA_DIR/inventory.sqlite-wal") $(ls -A "$IAL_DATA_DIR" | grep -c restore)"
    # A journal that cannot be moved aside, or a verified copy that cannot be renamed into place,
    # leaves the replaced database together with its journal, and nothing reports success.
    for fault in inventory.sqlite-wal .inventory-restore; do
      mv() { case "$2" in *"$fault"*) return 1 ;; esac; command mv "$@"; }
      ial_restore_database "$IAL_DATA_DIR/backup.sqlite" && echo "restored-despite-$fault"
      unset -f mv
      echo "after-$fault=$(cat "$IAL_DATA_DIR/inventory.sqlite") $(cat "$IAL_DATA_DIR/inventory.sqlite-wal") $(ls -A "$IAL_DATA_DIR" | grep -c -e restore -e replaced)"
    done

    echo PORT=3000 >"$IAL_ENV_FILE"
    ial_ensure_env_value DEPLOYMENT_TYPE proxmox-lxc
    ial_ensure_env_value PORT 9999
    echo "env=$(grep -c . "$IAL_ENV_FILE") $(grep '^PORT=' "$IAL_ENV_FILE") $(grep '^DEPLOYMENT_TYPE=' "$IAL_ENV_FILE")"
  `);
  assert.equal(result.status, 0, result.stderr);

  // The About dialog parses this file, so it has to be valid JSON with the documented fields.
  const status = JSON.parse(/status=(.*)/.exec(result.stdout)[1]);
  assert.deepEqual(status, {
    state: 'installing', step: '', reason: '', requiredBytes: null, availableBytes: null, fromVersion: '0.9.0', toVersion: '0.10.0',
    startedAt: '2026-09-19T15:00:00Z', message: 'Installing "version" 0.10.0'
  });
  assert.match(result.stdout, /before-state=0/);
  // A step keeps the state and message it was reported under.
  assert.deepEqual(JSON.parse(/step=(.*)/.exec(result.stdout)[1]), { ...status, step: 'swapping_code' });

  // A release that already migrated the schema is rolled back with its database, not only its code.
  assert.equal(result.stdout.includes('restore-failed'), false);
  assert.match(result.stdout, /database=before update/);
  assert.match(result.stdout, /journals=0/, 'the journal of the failed release survived the rollback');
  assert.match(result.stdout, /missing-backup-refused/);
  assert.match(result.stdout, /failed-copy-refused/);
  assert.match(result.stdout, /kept=migrated journal 0/);
  assert.doesNotMatch(result.stdout, /restored-despite/);
  assert.match(result.stdout, /after-inventory\.sqlite-wal=migrated journal 0/);
  assert.match(result.stdout, /after-\.inventory-restore=migrated journal 0/);

  // The deployment type is added once and an existing setting is never overwritten.
  assert.match(result.stdout, /env=2 PORT=3000 DEPLOYMENT_TYPE=proxmox-lxc/);
});

test('the privileged updater is a unit of its own that the application can only trigger', () => {
  const updater = readFileSync('deploy/inventory-atlas-lite-update.service', 'utf8');
  const watcher = readFileSync('deploy/inventory-atlas-lite-update.path', 'utf8');
  const application = readFileSync('deploy/inventory-atlas-lite.service', 'utf8');

  // A oneshot unit of its own, so it survives stopping and restarting the service it updates.
  assert.match(updater, /^Type=oneshot$/m);
  assert.match(updater, /^ExecStart=\/usr\/local\/sbin\/inventory-atlas-lite-update$/m);
  assert.doesNotMatch(updater, /^(WantedBy|RequiredBy)=/m, 'the updater must only run when it is asked for');

  // The marker the application writes is the only thing that starts it, and it is removed first.
  assert.match(watcher, /^PathExists=\/var\/lib\/inventory-atlas-lite\/update-requested$/m);
  assert.match(watcher, /^Unit=inventory-atlas-lite-update\.service$/m);
  assert.match(updater, /^ExecStartPre=\/bin\/rm -f \/var\/lib\/inventory-atlas-lite\/update-requested$/m);

  // The application keeps running unprivileged, without sudo and without a way to gain privileges.
  assert.match(application, /^User=inventory-atlas$/m);
  assert.match(application, /^NoNewPrivileges=true$/m);
  assert.doesNotMatch(application, /sudo/);
  assert.doesNotMatch(readFileSync('server/src/update/updateTrigger.js', 'utf8'), /child_process|systemctl/);
});

test('dependency installs never download the unused ONNX Runtime GPU providers', () => {
  // onnxruntime-node fetches the CUDA and TensorRT providers on linux/x64 unless it is told not to.
  // They unpack to more than a gigabyte, which the OOM killer stops in a default 1 GiB container.
  assert.match(readFileSync('.npmrc', 'utf8'), /^onnxruntime-node-install=skip$/m);

  // The scripts pass the supported environment variable; .npmrc only covers the case they cannot
  // reach, which is an older installed updater running the install step from its own copy.
  assert.match(readFileSync('scripts/lib.sh', 'utf8'), /ONNXRUNTIME_NODE_INSTALL=skip npm ci/);
  assert.match(readFileSync('Dockerfile', 'utf8'), /ONNXRUNTIME_NODE_INSTALL=skip npm ci/);
  assert.match(readFileSync('Dockerfile', 'utf8'), /^COPY package\.json package-lock\.json \.npmrc \.\/$/m);
  assert.doesNotMatch(readFileSync('server/src/integrations/backgroundRemoval.js', 'utf8'), /cuda|tensorrt/i);
});

/*
  The Docker runtime stage copies only some folders of the build. A server import that resolves
  outside them passes every test run from a checkout and fails only when the release smoke test
  starts the image (0.83.0 imported the client locale files that way). Every relative import
  reachable from the server entry point must lie under a path the runtime stage copies.
*/
test('every module the server imports is copied into the Docker runtime image', () => {
  const dockerfile = readFileSync('Dockerfile', 'utf8').replace(/\r\n/g, '\n');
  const runtime = dockerfile.slice(dockerfile.search(/^FROM .* AS runtime$/m));
  const copied = [...runtime.matchAll(/^COPY (?:--from=build \/app\/)?(\S+) \.\/\S*$/gm)].map(match => path.normalize(match[1]));
  assert.ok(copied.includes(path.normalize('server')), 'the runtime stage no longer copies server/');

  const specifiers = source => [...source.matchAll(/(?:\bfrom|\bimport\s*\(?)\s*['"](\.{1,2}\/[^'"]+)['"]/g)].map(match => match[1]);
  const seen = new Set();
  const pending = [path.normalize('server/src/index.js')];
  while (pending.length) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.js') && !file.endsWith('.mjs')) continue;
    for (const specifier of specifiers(readFileSync(file, 'utf8'))) pending.push(path.normalize(path.join(path.dirname(file), specifier)));
  }
  const outside = [...seen].filter(file => !copied.some(root => file === root || file.startsWith(root + path.sep)));
  assert.deepEqual(outside, [], 'imported by the server but missing from the Docker image');
  assert.ok(seen.has(path.normalize('client/src/i18n/locales/en.json')), 'the walk follows the report engine into the locale files');
});

test('the updater takes its build steps from the release it installs', () => {
  // The updater starts from the installed lib.sh. Re-sourcing the downloaded one is what lets a
  // release fix the install step that installs it, instead of only the update after that.
  const updater = readFileSync('scripts/update.sh', 'utf8');
  const fetched = updater.indexOf('ial_fetch_source "$REF_KIND"');
  const resourced = updater.indexOf('. "$SOURCE/scripts/lib.sh"');
  const build = updater.indexOf('ial_build_app "$SOURCE"');
  assert.ok(fetched > 0 && resourced > 0 && build > 0, 'the updater no longer has the expected steps');
  // A step the download reports in a $( ) subshell would never reach the exit trap.
  assert.doesNotMatch(updater, /\$\(ial_fetch_source/);
  assert.ok(fetched < resourced && resourced < build, 'the release helpers must load before the build');

  // The space check runs before anything is downloaded, and the release is built on the code's own
  // filesystem and moved into place, so no second full copy of it exists.
  assert.ok(updater.indexOf('ial_check_update_space') < fetched);
  assert.match(updater, /^WORK=\$\(mktemp -d "\$IAL_APP_ROOT\/\.update\.XXXXXX"\)$/m);
  assert.match(updater, /^STAGING=\$SOURCE$/m);
  assert.doesNotMatch(updater, /cp -a/);
  // The rotation runs before the backup command, which itself runs last before the swap.
  const backup = updater.slice(updater.indexOf('backup_database() {'));
  assert.ok(backup.indexOf('ial_prune_backups') < backup.indexOf('cli/backup.js'));
});

test('documented raw URLs point at a branch that exists', () => {
  // The default branch here is master, so a copied-in raw URL for "main" silently 404s.
  const sources = ['README.md', 'docs/proxmox.md', 'scripts/proxmox-install.sh'];
  const refs = new Set();
  for (const file of sources) {
    const content = readFileSync(file, 'utf8');
    for (const match of content.matchAll(/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/([A-Za-z0-9._/-]+)\/scripts\//g)) {
      refs.add(match[1]);
    }
  }
  const installer = readFileSync('scripts/proxmox-install.sh', 'utf8');
  const fallback = /INSTALLER_REF:-([A-Za-z0-9._/-]+)/.exec(installer);
  if (fallback) refs.add(fallback[1]);

  assert.ok(refs.size > 0, 'no documented raw URLs were found');
  for (const ref of refs) {
    const local = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`]);
    const remote = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${ref}`]);
    assert.ok(local.status === 0 || remote.status === 0, `no such local or origin branch: ${ref}`);
  }
});

test('progress output never pollutes a captured value', { skip: !bashAvailable }, () => {
  // ial_fetch_source logs while printing the extracted path, and the installer reads that path
  // with $( ), so anything ial_log writes to stdout would end up inside the path.
  const logged = sourced("ial_log 'downloading'; ial_warn 'careful'");
  assert.equal(logged.stdout, '', 'progress output was written to stdout');
  assert.match(logged.stderr, /downloading/);
  assert.match(logged.stderr, /careful/);

  const captured = sourced(`value=$(ial_log 'noise'; printf '%s' '/opt/example'); printf '[%s]' "$value"`);
  assert.equal(captured.stdout, '[/opt/example]');
});

test('every step the updater reports is one the About dialog knows', () => {
  const scripts = ['scripts/lib.sh', 'scripts/update.sh'].map(file => readFileSync(file, 'utf8')).join('\n');
  const reported = [
    ...scripts.matchAll(/ial_update_step ([a-z_]+)$/gm),
    ...scripts.matchAll(/ial_update_status [a-z_]+ "[^"]*" ([a-z_]+)$/gm)
  ].map(match => match[1]);
  assert.ok(reported.length >= UPDATE_STEP_IDS.size, `only ${reported.length} step reports were found`);
  assert.deepEqual(reported.filter(step => !UPDATE_STEP_IDS.has(step)), []);
  assert.deepEqual([...UPDATE_STEP_IDS].filter(step => !reported.includes(step)), [], 'a listed step is never reported');
});

test('a failed update keeps its step and a reason code in the status file', { skip: !bashAvailable }, () => {
  const result = sourced(`
    root=$(mktemp -d)
    IAL_DATA_DIR="$root"
    IAL_STATUS_FILE="$root/update-status.json"
    ial_update_status preparing 'Preparing version 0.10.0'
    ial_update_step installing_dependencies
    # The exit trap reports the failure without naming a step, as an older updater does too.
    ial_update_status failed 'The update did not complete'
    echo "npm=$(cat "$IAL_STATUS_FILE")"
    IAL_STATUS_REASON=''
    ial_update_step checking_space
    IAL_STATUS_REASON=disk_full IAL_STATUS_REQUIRED=2147483648 IAL_STATUS_AVAILABLE=1073741824
    ial_update_status failed 'The update did not complete'
    echo "disk=$(cat "$IAL_STATUS_FILE")"
    IAL_STATUS_REASON=backup_failed
    ial_update_status failed 'The update did not complete' backing_up_database
    echo "backup=$(cat "$IAL_STATUS_FILE")"
  `);
  assert.equal(result.status, 0, result.stderr);
  const read = name => JSON.parse(new RegExp(`${name}=(.*)`).exec(result.stdout)[1]);
  assert.deepEqual(
    { step: read('npm').step, reason: read('npm').reason, requiredBytes: read('npm').requiredBytes },
    { step: 'installing_dependencies', reason: 'npm_ci_failed', requiredBytes: null }
  );
  assert.deepEqual(
    { step: read('disk').step, reason: read('disk').reason, requiredBytes: read('disk').requiredBytes, availableBytes: read('disk').availableBytes },
    { step: 'checking_space', reason: 'disk_full', requiredBytes: 2147483648, availableBytes: 1073741824 }
  );
  // The space is reported only for a full disk.
  assert.deepEqual(
    { step: read('backup').step, reason: read('backup').reason, requiredBytes: read('backup').requiredBytes },
    { step: 'backing_up_database', reason: 'backup_failed', requiredBytes: null }
  );
});

test('every step a failure can happen in has a reason the About dialog explains', { skip: !bashAvailable }, () => {
  const steps = [...UPDATE_STEP_IDS];
  const result = sourced(steps.map(step => `ial_failure_reason ${step}`).join('\n'));
  assert.equal(result.status, 0, result.stderr);
  const reasons = result.stdout.trim().split('\n');
  assert.equal(reasons.length, steps.length);
  assert.deepEqual(reasons.filter(reason => !UPDATE_FAILURE_REASONS.includes(reason) || reason === 'unknown'), []);
  // Reasons set explicitly by the scripts are known too.
  const scripts = ['scripts/lib.sh', 'scripts/update.sh'].map(file => readFileSync(file, 'utf8')).join('\n');
  const explicit = [...scripts.matchAll(/IAL_STATUS_REASON=([a-z_]+)/g)].map(match => match[1]);
  assert.ok(explicit.includes('disk_full') && explicit.includes('health_check_failed') && explicit.includes('rollback_failed'));
  assert.deepEqual(explicit.filter(reason => !UPDATE_FAILURE_REASONS.includes(reason)), []);
  const english = JSON.parse(readFileSync('client/src/i18n/locales/en.json', 'utf8'));
  assert.deepEqual(UPDATE_FAILURE_REASONS.filter(reason => reason !== 'unknown' && !english.update.reasons[reason]), []);
});

test('backup rotation keeps the newest backups and touches only the updater\'s own files', { skip: !bashAvailable }, () => {
  const prune = setup => sourced(`
    IAL_BACKUP_DIR=$(mktemp -d)
    IAL_KEEP_BACKUPS=5
    cd "$IAL_BACKUP_DIR"
    ${setup}
    ial_prune_backups 2>/dev/null; echo "rc=$?"
    ls -1 | tr '\\n' ' '
  `);
  const backups = ['20261201-120000', '20261204-120000', '20261208-120000', '20261210-120000', '20261215-120000', '20261218-131400']
    .map(time => `inventory-${time}.sqlite`);
  const remnants = ['inventory-20261204-130000.sqlite.partial-journal', 'inventory-20261218-131400.sqlite.partial',
    'inventory-20261218-131400.sqlite.partial-wal', 'inventory-20261218-131400.sqlite.partial-shm'];

  // Six backups and the remnants of failed ones: before a new backup, only the newest four remain.
  const files = result => result.stdout.trim().split('\n')[1]?.trim().split(' ') ?? [];
  const rotated = prune(`touch ${[...backups, ...remnants].join(' ')}`);
  assert.equal(rotated.status, 0, rotated.stderr);
  assert.match(rotated.stdout, /^rc=0$/m);
  assert.deepEqual(files(rotated), backups.slice(2));

  // Fewer backups than the limit allows are all kept; an empty or missing directory is fine.
  assert.deepEqual(files(prune(`touch ${backups.slice(0, 3).join(' ')}`)), backups.slice(0, 3));
  assert.deepEqual(files(prune('')), []);

  // A name the updater did not write stops every deletion, remnants included. Below the limit the
  // next backup still fits; at the limit the rotation fails, so the caller refuses the backup.
  const room = prune(`touch ${[...backups.slice(0, 3), 'notes.txt'].join(' ')}`);
  assert.match(room.stdout, /^rc=0$/m);
  assert.equal(files(room).length, 4);
  const foreign = prune(`touch ${[...backups, ...remnants, 'notes.txt'].join(' ')}`);
  assert.match(foreign.stdout, /^rc=1$/m);
  assert.equal(files(foreign).length, backups.length + remnants.length + 1);
  const full = prune(`touch ${[...backups.slice(0, 5), 'notes.txt'].join(' ')}`);
  assert.match(full.stdout, /^rc=1$/m);
  assert.equal(files(full).length, 6);
});

test('the space check counts the build, the backup, and what the update may free', { skip: !bashAvailable }, () => {
  // Real files of whole MiB of random bytes, so their blocks are what du measures even where the
  // filesystem compresses, and a stubbed free space.
  const check = ({ free, app, database, previous = 0, sparsePrevious = 0, backups = [] }) => sourced(`
    root=$(mktemp -d)
    IAL_APP_ROOT="$root/opt"; IAL_APP_DIR="$IAL_APP_ROOT/app"; IAL_DATA_DIR="$root/var"; IAL_BACKUP_DIR="$IAL_DATA_DIR/backups"
    IAL_KEEP_BACKUPS=3
    IAL_SPACE_MARGIN=1048576
    mib() { head -c $(($2 * 1048576)) /dev/urandom >"$1"; }
    mkdir -p "$IAL_APP_DIR" "$IAL_BACKUP_DIR"
    mib "$IAL_APP_DIR/code" ${app}
    mib "$IAL_DATA_DIR/inventory.sqlite" ${database}
    if [ ${previous} -gt 0 ]; then mkdir "$IAL_APP_ROOT/previous"; mib "$IAL_APP_ROOT/previous/code" ${previous}; fi
    if [ ${sparsePrevious} -gt 0 ]; then mkdir "$IAL_APP_ROOT/.update.remnant"; truncate -s ${sparsePrevious}M "$IAL_APP_ROOT/.update.remnant/code"; fi
    for name in ${backups.join(' ')}; do mib "$IAL_BACKUP_DIR/inventory-$name.sqlite" ${database}; done
    ial_free() { echo $((${free} * 1048576)); }
    if ial_check_update_space; then echo fits; else echo refused; fi
    echo "required=$((IAL_STATUS_REQUIRED / 1048576)) available=$((IAL_STATUS_AVAILABLE / 1048576))"
    ls -A "$IAL_APP_ROOT" "$IAL_BACKUP_DIR" | tr '\\n' ' '
    rm -rf "$root"
  `);
  // 8 MiB of code builds into 12 MiB, plus a 6 MiB backup and the 1 MiB margin.
  const tight = check({ free: 18, app: 8, database: 6 });
  assert.equal(tight.status, 0, tight.stderr);
  assert.match(tight.stdout, /^refused$/m);
  assert.match(tight.stdout, /required=19 available=18/);
  assert.match(check({ free: 20, app: 8, database: 6 }).stdout, /^fits$/m);

  // The previous code and the backups rotation will remove count as free, and nothing is deleted.
  const reclaimed = check({ free: 10, app: 8, database: 6, previous: 8, backups: ['20261201-120000', '20261202-120000', '20261203-120000'] });
  assert.match(reclaimed.stdout, /^fits$/m);
  // When everything fits, the numbers are those of the last peak checked: the rollback, 2 x 6 + 1.
  assert.match(reclaimed.stdout, /required=13 available=24/);
  assert.match(reclaimed.stdout, /previous/);
  assert.match(reclaimed.stdout, /inventory-20261201-120000\.sqlite/);

  // The build itself must fit before rotation frees anything.
  const build = check({ free: 10, app: 8, database: 6, backups: ['20261201-120000', '20261202-120000', '20261203-120000'] });
  assert.match(build.stdout, /^refused$/m);
  assert.match(build.stdout, /required=13 available=10/);

  // A rollback writes a copy of the backup next to the database while the backup stays, so a
  // database larger than the build needs room for two copies of it.
  const rollback = check({ free: 48, app: 8, database: 24 });
  assert.match(rollback.stdout, /^refused$/m);
  assert.match(rollback.stdout, /required=49 available=48/);
  assert.match(check({ free: 49, app: 8, database: 24 }).stdout, /^fits$/m);

  // A sparse remnant is long but occupies almost no blocks, so deleting it frees almost nothing.
  // Filesystems without sparse files (NTFS under Git Bash) allocate it in full, so this is skipped there.
  const sparse = sourced('f=$(mktemp); truncate -s 8M "$f"; ial_disk_usage "$f"; rm -f "$f"');
  if (Number(sparse.stdout.trim()) < 1048576) {
    const remnant = check({ free: 12, app: 8, database: 6, sparsePrevious: 8 });
    assert.match(remnant.stdout, /^refused$/m);
    assert.match(remnant.stdout, /required=13 available=12/);
  }
});

test('the backup is only written when a rollback could restore it', { skip: !bashAvailable }, () => {
  // Measured right before the backup: room for it and for the copy a rollback writes, where the
  // built release counts as free because a rollback removes it first.
  const check = free => sourced(`
    root=$(mktemp -d)
    IAL_DATA_DIR="$root/var"; IAL_BACKUP_DIR="$IAL_DATA_DIR/backups"
    IAL_SPACE_MARGIN=1048576
    mkdir -p "$IAL_BACKUP_DIR" "$root/built"
    head -c $((24 * 1048576)) /dev/urandom >"$IAL_DATA_DIR/inventory.sqlite"
    head -c $((8 * 1048576)) /dev/urandom >"$root/built/code"
    ial_free() { echo $((${free} * 1048576)); }
    if ial_check_backup_space "$root/built"; then echo fits; else echo refused; fi
    echo "required=$((IAL_STATUS_REQUIRED / 1048576)) available=$((IAL_STATUS_AVAILABLE / 1048576))"
    rm -rf "$root"
  `);
  const tight = check(40);
  assert.equal(tight.status, 0, tight.stderr);
  assert.match(tight.stdout, /^refused$/m);
  assert.match(tight.stdout, /required=49 available=48/);
  assert.match(check(41).stdout, /^fits$/m);
});

test('an update without the space it needs stops before the download and changes nothing', { skip: !bashAvailable }, () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ial-update-space-')).replace(/\\/g, '/');
  try {
    // A library that points the updater at a scratch installation, with root, the free space, and
    // every network or system command stubbed so that reaching one would show.
    writeFileSync(path.join(root, 'lib.sh'), `
. "${process.cwd().replace(/\\/g, '/')}/scripts/lib.sh"
IAL_APP_ROOT="${root}/opt"; IAL_APP_DIR="$IAL_APP_ROOT/app"; IAL_DATA_DIR="${root}/var"
IAL_BACKUP_DIR="$IAL_DATA_DIR/backups"; IAL_STATUS_FILE="$IAL_DATA_DIR/update-status.json"; IAL_ENV_FILE="${root}/env"
ial_require_root() { :; }
ial_free() { echo 1048576; }
curl() { echo reached-the-network >&2; return 1; }
systemctl() { echo reached-systemd >&2; return 1; }
`);
    const result = bash(`
      root='${root}'
      mkdir -p "$root/opt/app" "$root/opt/previous" "$root/var/backups"
      printf '{"version": "0.9.0"}' >"$root/opt/app/package.json"
      truncate -s 20M "$root/opt/app/code"
      echo data >"$root/var/inventory.sqlite"
      touch "$root/var/backups/inventory-20261201-120000.sqlite" "$root/var/backups/inventory-20261201-120000.sqlite.partial-wal"
      echo PORT=3000 >"$root/env"
      before=$(cd "$root" && find . | sort | grep -v -e update-status -e update-lock)
      start=$(date +%s)
      IAL_LIB="$root/lib.sh" bash scripts/update.sh --version v0.10.0; echo "exit=$?"
      echo "seconds=$(( $(date +%s) - start ))"
      after=$(cd "$root" && find . | sort | grep -v -e update-status -e update-lock)
      [ "$before" = "$after" ] && echo unchanged
      echo "status=$(cat "$root/var/update-status.json")"
    `);
    assert.match(result.stdout, /exit=1/);
    // The empty previous directory counts with the block it occupies, which rounds up to 2 MiB on Linux.
    assert.match(result.stderr, /Not enough free disk space for the update: \d+ MiB needed, [12] MiB available/);
    assert.doesNotMatch(result.stderr, /reached-/);
    assert.match(result.stdout, /^unchanged$/m, 'the refused update changed the installation');
    assert.ok(Number(/seconds=(\d+)/.exec(result.stdout)[1]) < 10);
    const status = JSON.parse(/status=(.*)/.exec(result.stdout)[1]);
    assert.equal(status.state, 'failed');
    assert.equal(status.step, 'checking_space');
    assert.equal(status.reason, 'disk_full');
    assert.ok(status.availableBytes >= 1048576 && status.availableBytes < 1048576 + 65536, `available ${status.availableBytes}`);
    assert.ok(status.requiredBytes > 30 * 1048576, `required ${status.requiredBytes}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Runs the real update.sh and lib.sh end to end on a scratch installation of 0.9.0, with a release
// 0.10.0 served by a stubbed download. Root, systemd, the service account, the build and the network
// are stubbed, and FAIL picks the fault to inject. The stub library is also the release's
// scripts/lib.sh, so it stays in force after the updater loads the downloaded helpers.
const runUpdater = (fail, { version = 'v0.10.0', setup = '' } = {}) => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'ial-update-run-'));
  // A POSIX path: under Git Bash, tar would read the drive colon of C:/... as a remote host.
  const root = bash('pwd', {}, temp).stdout.trim();
  try {
    const stub = String.raw`
. "@REPO@/scripts/lib.sh"
IAL_APP_ROOT="@ROOT@/opt"; IAL_APP_DIR="$IAL_APP_ROOT/app"; IAL_DATA_DIR="@ROOT@/var"
IAL_BACKUP_DIR="$IAL_DATA_DIR/backups"; IAL_STATUS_FILE="$IAL_DATA_DIR/update-status.json"
IAL_ENV_FILE="@ROOT@/env"; IAL_UPDATE_COMMAND="@ROOT@/update"; IAL_USER=$(id -un)
ial_require_root() { :; }
ial_free() { echo 68719476736; }
chown() { :; }
install() { if [ "$1" = -d ]; then mkdir -p "@{@: -1}"; fi; }
runuser() { cp "$IAL_DATA_DIR/inventory.sqlite" "@{@: -1}"; }
curl() { return 1; }
ial_latest_tag() { echo resolved >>"@ROOT@/calls"; printf v0.10.0; }
ial_download() {
  case @{FAIL:-none}:$1 in
    download:*|*:*/archive/refs/*) return 1 ;;
    unpack:*.tar.gz) echo not-an-archive >"$2" ;;
    *:*.tar.gz) cp "@ROOT@/release.tar.gz" "$2" ;;
    checksum:*SHA256SUMS) echo "0000000000000000  source.tar.gz" >"$2" ;;
    *:*SHA256SUMS) (cd "$(dirname "$2")" && sha256sum source.tar.gz) >"$2" ;;
  esac
}
ial_build_app() { ial_update_step installing_dependencies; ial_update_step pruning_dependencies; }
ial_install_update_units() { :; }
ial_install_auth_command() { :; }
systemctl() {
  local stops
  echo "systemctl $*" >>"@ROOT@/calls"
  case $1 in
    show) cat "@ROOT@/state" ;;
    stop)
      # A stop that fails leaves the service running.
      stops=$(grep -c 'systemctl stop' "@ROOT@/calls")
      case @{FAIL:-none}:$stops in stop-first:1|stop-first:2|stop-recovery:2) return 1 ;; esac
      echo inactive >"@ROOT@/state" ;;
    start)
      if [ "$(ial_app_version "$IAL_APP_DIR")" = 0.10.0 ]; then
        # The new release migrates the schema as soon as it runs.
        echo migrated >"$IAL_DATA_DIR/inventory.sqlite"
        [ "@{FAIL:-none}" != start-new ] || { echo failed >"@ROOT@/state"; return 1; }
      else
        [ "@{FAIL:-none}" != start-old ] || { echo failed >"@ROOT@/state"; return 1; }
      fi
      echo active >"@ROOT@/state" ;;
  esac
}
ial_wait_for_health() { [ "$3" = 0.9.0 ] || [ "@{FAIL:-none}" = none ]; }
if [ "@{FAIL:-none}" = restore ]; then ial_restore_database() { return 1; }; fi
`.replaceAll('@{', '${').replaceAll('@REPO@', bash('pwd').stdout.trim()).replaceAll('@ROOT@', root);
    writeFileSync(path.join(temp, 'lib.sh'), stub);
    const result = bash(`
      root='${root}'
      mkdir -p "$root/opt/app" "$root/var/backups" "$root/release/inventory-atlas-lite-0.10.0/scripts"
      printf '{"version": "0.9.0"}' >"$root/opt/app/package.json"
      printf '{"version": "0.10.0"}' >"$root/release/inventory-atlas-lite-0.10.0/package.json"
      cp "$root/lib.sh" "$root/release/inventory-atlas-lite-0.10.0/scripts/lib.sh"
      tar -czf "$root/release.tar.gz" -C "$root/release" inventory-atlas-lite-0.10.0
      echo before >"$root/var/inventory.sqlite"
      echo PORT=3000 >"$root/env"
      touch "$root/calls"
      echo active >"$root/state"
      ${setup}
      FAIL=${fail} IAL_LIB="$root/lib.sh" bash scripts/update.sh --version ${version}; echo "exit=$?"
      echo "status=$(cat "$root/var/update-status.json")"
      echo "code=$(grep -o '"version": "[^"]*"' "$root/opt/app/package.json")"
      echo "database=$(cat "$root/var/inventory.sqlite")"
      echo "backups=$(ls -A "$root/var/backups" | tr '\\n' ' ')"
      echo "starts=$(grep -c 'systemctl start' "$root/calls")"
      echo "resolved=$(grep -c resolved "$root/calls")"
      echo "left=$(ls -A "$root/opt" | tr '\\n' ' ')"
    `);
    const value = name => new RegExp(`^${name}=(.*)$`, 'm').exec(result.stdout)?.[1]?.trim();
    const status = JSON.parse(value('status') || 'null');
    return {
      result,
      exit: value('exit'),
      state: status && { state: status.state, step: status.step, reason: status.reason },
      code: value('code'),
      database: value('database'),
      backups: value('backups').split(' ').filter(Boolean),
      starts: Number(value('starts')),
      resolved: Number(value('resolved')),
      left: value('left').split(' ').filter(name => name && name !== '.update-lock').sort().join(' ')
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
};

test('the updater installs a release and keeps one backup of it', { skip: !bashAvailable }, () => {
  const run = runUpdater('none');
  assert.equal(run.exit, '0', run.result.stderr);
  assert.deepEqual(run.state, { state: 'success', step: '', reason: '' });
  assert.equal(run.code, '"version": "0.10.0"');
  assert.equal(run.backups.length, 1);
  // Only the new code and the replaced one for a later rollback remain: no work directory.
  assert.equal(run.left, 'app previous');
});

test('a failed download, checksum or unpack reports the step it failed in', { skip: !bashAvailable }, () => {
  const cases = [
    ['download', 'v0.10.0', { state: 'failed', step: 'downloading_archive', reason: 'download_failed' }],
    ['checksum', 'v0.10.0', { state: 'failed', step: 'verifying_checksum', reason: 'checksum_failed' }],
    ['checksum', 'latest', { state: 'failed', step: 'verifying_checksum', reason: 'checksum_failed' }],
    ['unpack', 'v0.10.0', { state: 'failed', step: 'unpacking', reason: 'download_failed' }]
  ];
  for (const [fail, version, expected] of cases) {
    const run = runUpdater(fail, { version });
    assert.equal(run.exit, '1', `${fail} ${version}: ${run.result.stderr}`);
    assert.deepEqual(run.state, expected, `${fail} ${version}`);
    assert.equal(run.resolved, version === 'latest' ? 1 : 0);
    assert.equal(run.code, '"version": "0.9.0"');
    assert.equal(run.starts, 0);
    assert.deepEqual(run.backups, []);
    assert.equal(run.left, 'app', `${fail} left its work directory behind`);
  }
});

test('a release that fails after the service stopped is rolled back with its database', { skip: !bashAvailable }, () => {
  // An unhealthy release: the code and the pre-update database come back, and the old version runs.
  const health = runUpdater('health');
  assert.equal(health.exit, '1', health.result.stderr);
  assert.deepEqual(health.state, { state: 'rolled_back', step: 'checking_health', reason: 'health_check_failed' });
  assert.equal(health.code, '"version": "0.9.0"');
  assert.equal(health.database, 'before');
  assert.equal(health.starts, 2);

  // A release that does not even start goes through the same recovery instead of staying swapped in.
  const start = runUpdater('start-new');
  assert.equal(start.exit, '1', start.result.stderr);
  assert.deepEqual(start.state, { state: 'rolled_back', step: 'starting_service', reason: 'install_failed' });
  assert.equal(start.code, '"version": "0.9.0"');
  assert.equal(start.database, 'before');
  assert.equal(start.starts, 2);
});

test('a rollback that cannot restore the database or start the old version says so', { skip: !bashAvailable }, () => {
  // The old code never starts on a database the new release may have migrated, and nothing claims
  // that the database was restored.
  const restore = runUpdater('restore');
  assert.equal(restore.exit, '1', restore.result.stderr);
  assert.deepEqual(restore.state, { state: 'failed', step: 'rolling_back', reason: 'rollback_failed' });
  assert.equal(restore.database, 'migrated');
  assert.equal(restore.starts, 1, 'the previous version was started on an unrestored database');
  assert.equal(restore.backups.length, 1, 'the pre-update backup is gone');

  const restart = runUpdater('start-old');
  assert.equal(restart.exit, '1', restart.result.stderr);
  assert.deepEqual(restart.state, { state: 'failed', step: 'rolling_back', reason: 'rollback_failed' });
  assert.equal(restart.database, 'before');
  assert.equal(restart.backups.length, 1);
});

test('recovery touches nothing while the service may still hold the database', { skip: !bashAvailable }, () => {
  // The service does not stop for the recovery after a failed health check: no code rollback, no
  // restore, no start of the old version, and no claim of a rollback.
  const stuck = runUpdater('stop-recovery');
  assert.equal(stuck.exit, '1', stuck.result.stderr);
  assert.deepEqual(stuck.state, { state: 'failed', step: 'rolling_back', reason: 'rollback_failed' });
  assert.equal(stuck.code, '"version": "0.10.0"');
  assert.equal(stuck.database, 'migrated');
  assert.equal(stuck.starts, 1);
  assert.equal(stuck.backups.length, 1);

  // The service never stops for the swap: the installation is unchanged and says why.
  const first = runUpdater('stop-first');
  assert.equal(first.exit, '1', first.result.stderr);
  assert.deepEqual(first.state, { state: 'failed', step: 'stopping_service', reason: 'install_failed' });
  assert.equal(first.code, '"version": "0.9.0"');
  assert.equal(first.database, 'before');
  assert.equal(first.starts, 0);
});

test('an update never brings the backups above the limit when foreign files block the rotation', { skip: !bashAvailable }, () => {
  const backups = ['20261201-120000', '20261204-120000', '20261208-120000', '20261210-120000', '20261215-120000']
    .map(time => `inventory-${time}.sqlite`);
  const touch = names => `(cd "$root/var/backups" && touch ${names.join(' ')})`;

  // Five backups and a file the updater did not write: refused before the download, nothing removed.
  const blocked = runUpdater('none', { setup: touch([...backups, 'notes.txt']) });
  assert.equal(blocked.exit, '1', blocked.result.stderr);
  assert.deepEqual(blocked.state, { state: 'failed', step: 'checking_space', reason: 'backup_rotation_blocked' });
  assert.deepEqual(blocked.backups, [...backups, 'notes.txt']);
  assert.equal(blocked.code, '"version": "0.9.0"');
  assert.equal(blocked.starts, 0);

  // Below the limit the foreign file is left alone and the update goes ahead.
  const room = runUpdater('none', { setup: touch([...backups.slice(0, 3), 'notes.txt']) });
  assert.equal(room.exit, '0', room.result.stderr);
  assert.equal(room.backups.length, 5);
  assert.ok(room.backups.includes('notes.txt'));

  // Without a foreign file the oldest backup makes room, and the newest existing one stays.
  const rotated = runUpdater('none', { setup: touch(backups) });
  assert.equal(rotated.exit, '0', rotated.result.stderr);
  assert.equal(rotated.backups.length, 5);
  assert.ok(!rotated.backups.includes(backups[0]));
  assert.ok(rotated.backups.includes(backups[4]));
});

test('the Node.js install location is always on PATH', { skip: !bashAvailable }, () => {
  // pct exec hands the container scripts a PATH without /usr/local/bin, where Node.js lives.
  const minimal = bash('PATH=/sbin:/bin:/usr/sbin:/usr/bin; . scripts/lib.sh; printf "%s" "$PATH"');
  assert.match(minimal.stdout, /(^|:)\/usr\/local\/bin(:|$)/, '/usr/local/bin was not added to PATH');

  // An existing entry must not be duplicated.
  const already = bash('PATH=/usr/local/bin:/usr/bin; . scripts/lib.sh; printf "%s" "$PATH"');
  assert.equal(already.stdout, '/usr/local/bin:/usr/bin');
});

test('template selection respects the host architecture', { skip: !bashAvailable }, () => {
  // The real catalogue lists amd64 and arm64 under the same name, and arm64 sorts last.
  const withStub = body => sourced(`
stub=$(mktemp -d)
cat >"$stub/pveam" <<'STUB'
#!/bin/sh
cat <<'CATALOGUE'
system          debian-12-standard_12.12-1_amd64.tar.zst
system          debian-13-standard_13.1-2_amd64.tar.zst
system          debian-13-standard_13.6-1_amd64.tar.zst
system          debian-13-standard_13.6-1_arm64.tar.zst
CATALOGUE
STUB
chmod +x "$stub/pveam"
PATH="$stub:$PATH"
${body}
`);

  assert.equal(withStub('ial_resolve_template 13 amd64').stdout.trim(), 'debian-13-standard_13.6-1_amd64.tar.zst');
  assert.equal(withStub('ial_resolve_template 13 arm64').stdout.trim(), 'debian-13-standard_13.6-1_arm64.tar.zst');
  assert.equal(withStub('ial_resolve_template 12 amd64').stdout.trim(), 'debian-12-standard_12.12-1_amd64.tar.zst');
  assert.equal(withStub('ial_resolve_template 12 arm64').stdout.trim(), '', 'an unavailable architecture must resolve to nothing');
});

test('shell scripts pass shellcheck', { skip: !shellcheckAvailable }, () => {
  const result = bash('shellcheck --shell=bash --external-sources scripts/*.sh');
  assert.equal(result.status, 0, result.stdout || result.stderr);
});
