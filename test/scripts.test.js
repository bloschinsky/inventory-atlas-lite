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

const bash = (script, env = {}) => spawnSync('bash', ['-c', script], {
  cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, ...env }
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

test('the updater takes its build steps from the release it installs', () => {
  // The updater starts from the installed lib.sh. Re-sourcing the downloaded one is what lets a
  // release fix the install step that installs it, instead of only the update after that.
  const updater = readFileSync('scripts/update.sh', 'utf8');
  const fetched = updater.indexOf('SOURCE=$(ial_fetch_source');
  const resourced = updater.indexOf('. "$SOURCE/scripts/lib.sh"');
  const build = updater.indexOf('ial_build_app "$SOURCE"');
  assert.ok(fetched > 0 && resourced > 0 && build > 0, 'the updater no longer has the expected steps');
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
    ial_prune_backups 2>/dev/null
    ls -1 | tr '\\n' ' '
  `);
  const backups = ['20261201-120000', '20261204-120000', '20261208-120000', '20261210-120000', '20261215-120000', '20261218-131400']
    .map(time => `inventory-${time}.sqlite`);
  const remnants = ['inventory-20261204-130000.sqlite.partial-journal', 'inventory-20261218-131400.sqlite.partial',
    'inventory-20261218-131400.sqlite.partial-wal', 'inventory-20261218-131400.sqlite.partial-shm'];

  // Six backups and the remnants of failed ones: before a new backup, only the newest four remain.
  const rotated = prune(`touch ${[...backups, ...remnants].join(' ')}`);
  assert.equal(rotated.status, 0, rotated.stderr);
  assert.deepEqual(rotated.stdout.trim().split(' '), backups.slice(2));

  // Fewer backups than the limit allows are all kept; an empty or missing directory is fine.
  assert.deepEqual(prune(`touch ${backups.slice(0, 3).join(' ')}`).stdout.trim().split(' '), backups.slice(0, 3));
  assert.equal(prune('').stdout.trim(), '');

  // A name the updater did not write stops every deletion, remnants included.
  const foreign = prune(`touch ${[...backups, ...remnants, 'notes.txt'].join(' ')}`);
  assert.equal(foreign.status, 0, foreign.stderr);
  assert.equal(foreign.stdout.trim().split(' ').length, backups.length + remnants.length + 1);
});

test('the space check counts the build, the backup, and what the update may free', { skip: !bashAvailable }, () => {
  // Sizes are apparent sizes of sparse files, and the free space is stubbed: MiB values keep it readable.
  const check = ({ free, app, database, previous = 0, backups = [] }) => sourced(`
    root=$(mktemp -d)
    IAL_APP_ROOT="$root/opt"; IAL_APP_DIR="$IAL_APP_ROOT/app"; IAL_DATA_DIR="$root/var"; IAL_BACKUP_DIR="$IAL_DATA_DIR/backups"
    IAL_KEEP_BACKUPS=3
    IAL_SPACE_MARGIN=$((100 * 1048576))
    mkdir -p "$IAL_APP_DIR" "$IAL_BACKUP_DIR"
    truncate -s ${app}M "$IAL_APP_DIR/code"
    truncate -s ${database}M "$IAL_DATA_DIR/inventory.sqlite"
    if [ ${previous} -gt 0 ]; then mkdir "$IAL_APP_ROOT/previous"; truncate -s ${previous}M "$IAL_APP_ROOT/previous/code"; fi
    for name in ${backups.join(' ')}; do truncate -s ${database}M "$IAL_BACKUP_DIR/inventory-$name.sqlite"; done
    ial_free() { echo $((${free} * 1048576)); }
    if ial_check_update_space; then echo fits; else echo refused; fi
    echo "required=$((IAL_STATUS_REQUIRED / 1048576)) available=$((IAL_STATUS_AVAILABLE / 1048576))"
    ls -A "$IAL_APP_ROOT" "$IAL_BACKUP_DIR" | tr '\\n' ' '
  `);
  // 700 MiB of code builds into 1050 MiB, plus a 600 MiB backup and the 100 MiB margin.
  const tight = check({ free: 1700, app: 700, database: 600 });
  assert.equal(tight.status, 0, tight.stderr);
  assert.match(tight.stdout, /^refused$/m);
  assert.match(tight.stdout, /required=1750 available=1700/);
  assert.match(check({ free: 1750, app: 700, database: 600 }).stdout, /^fits$/m);

  // The previous code and the backups rotation will remove count as free, and nothing is deleted.
  const reclaimed = check({ free: 1000, app: 700, database: 600, previous: 700, backups: ['20261201-120000', '20261202-120000', '20261203-120000'] });
  assert.match(reclaimed.stdout, /^fits$/m);
  assert.match(reclaimed.stdout, /required=1750 available=2300/);
  assert.match(reclaimed.stdout, /previous/);
  assert.match(reclaimed.stdout, /inventory-20261201-120000\.sqlite/);

  // The build itself must fit before rotation frees anything.
  const build = check({ free: 1000, app: 700, database: 600, backups: ['20261201-120000', '20261202-120000', '20261203-120000'] });
  assert.match(build.stdout, /^refused$/m);
  assert.match(build.stdout, /required=1150 available=1000/);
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
    assert.match(result.stderr, /Not enough free disk space for the update: \d+ MiB needed, 1 MiB available/);
    assert.doesNotMatch(result.stderr, /reached-/);
    assert.match(result.stdout, /^unchanged$/m, 'the refused update changed the installation');
    assert.ok(Number(/seconds=(\d+)/.exec(result.stdout)[1]) < 10);
    const status = JSON.parse(/status=(.*)/.exec(result.stdout)[1]);
    assert.equal(status.state, 'failed');
    assert.equal(status.step, 'checking_space');
    assert.equal(status.reason, 'disk_full');
    assert.equal(status.availableBytes, 1048576);
    assert.ok(status.requiredBytes > 30 * 1048576, `required ${status.requiredBytes}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
