/** Isolated Electron process for Node/OS/Electron path observation only. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createOwnedChildEnvironment} from './owned-child-environment.js';
import {runOwnedChild} from './owned-child-lifecycle.js';
import {ENGINE_SHA256, PATH_NAMES} from './owned-host-probe.cjs';

const hash = (bytes: Buffer | string) => crypto.createHash('sha256').update(bytes).digest('hex');
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const ownedEnvKeys = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR'] as const;

function canonicalD(value: string): string {
  if (!value || !path.isAbsolute(value)) throw Error('Explicit absolute D: path required');
  const resolved = path.resolve(value);
  if (!/^D:\\/i.test(resolved) || !same(fs.realpathSync(resolved), resolved)) throw Error('Canonical existing D: path required');
  return resolved;
}

function below(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function fingerprintFile(file: string) {
  const canonical = canonicalD(file);
  const stat = fs.statSync(canonical);
  if (!stat.isFile() || stat.size > 512 * 1024 * 1024) throw Error('Expected bounded regular runtime file');
  const bytes = fs.readFileSync(canonical);
  return {path: canonical, bytes: bytes.length, sha256: hash(bytes)};
}

function fingerprintBuild(buildRoot: string) {
  const rows: Array<{path: string; bytes: number; sha256: string}> = [];
  let total = 0;
  const pending = [buildRoot];
  while (pending.length) {
    const directory = pending.pop()!;
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
      const item = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw Error('Build tree contains a symbolic link');
      if (entry.isDirectory()) {pending.push(item);continue;}
      if (!entry.isFile()) throw Error('Build tree contains a non-regular entry');
      const canonical = canonicalD(item), stat = fs.statSync(canonical);
      if (stat.size > 128 * 1024 * 1024 || total + stat.size > 512 * 1024 * 1024 || rows.length >= 4096)
        throw Error('Build identity budget exceeded');
      const bytes = fs.readFileSync(canonical);
      total += bytes.length;
      rows.push({path: path.relative(buildRoot, canonical).split(path.sep).join('/'), bytes: bytes.length, sha256: hash(bytes)});
    }
  }
  return rows.sort((a, b) => a.path.localeCompare(b.path));
}

function describePathState(root: string) {
  return Object.fromEntries(PATH_NAMES.map(name => [name, path.join(root, name)]));
}

/** Validate the receipt before the supervisor accepts the child result. */
export function validatePathsOnlyReceipt(receipt: any, expectedPid: number | undefined, root: string, expectedPaths: Record<string, string>) {
  if (!receipt || receipt.mode !== 'paths-only' || receipt.status !== 'probe-operations-returned' || receipt.path_probe_scope !== 'configured-process-and-electron-paths-only')
    throw Error('Invalid paths-only probe receipt');
  if (receipt.pid !== expectedPid || receipt.vendor_engine_loaded !== false || receipt.data_directory_initialized !== false ||
      receipt.host_started !== false || receipt.project_opened !== false || receipt.daemon_used !== false)
    throw Error('Paths-only probe crossed its allowed initialization boundary');
  const electronPaths = receipt.electron_paths;
  if (!electronPaths || Object.keys(electronPaths).length !== PATH_NAMES.length) throw Error('Incomplete Electron path readback');
  for (const name of PATH_NAMES) {
    if (typeof electronPaths[name] !== 'string' || !same(electronPaths[name], expectedPaths[name]!)) throw Error('Electron path receipt mismatch: ' + name);
    canonicalContained(root, electronPaths[name]);
  }
  const pathEnvironment = receipt.path_environment;
  if (!pathEnvironment || !same(pathEnvironment.HOME, path.join(root, 'home')) || !same(pathEnvironment.USERPROFILE, path.join(root, 'home')) ||
      !same(pathEnvironment.APPDATA, path.join(root, 'appData')) || !same(pathEnvironment.LOCALAPPDATA, path.join(root, 'localAppData')) ||
      !['TEMP', 'TMP', 'TMPDIR'].every(key => same(pathEnvironment[key], path.join(root, 'temp'))))
    throw Error('Paths-only environment receipt mismatch');
  if (!same(receipt.global_home, path.join(root, 'home')) || !same(receipt.os_temp_dir, path.join(root, 'temp')))
    throw Error('Paths-only Node OS path receipt mismatch');
  if (!receipt.versions || typeof receipt.versions.node !== 'string' || typeof receipt.versions.electron !== 'string')
    throw Error('Paths-only runtime versions missing');
  return receipt;
}

function canonicalContained(root: string, candidate: string) {
  const resolved = path.resolve(candidate), relative = path.relative(root, resolved);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('Electron path escapes owned root');
  return resolved;
}

export async function launchOwnedElectronPaths(options: {runtimeRoot: string; outputRoot: string; timeoutMs?: number}) {
  if (process.platform !== 'win32') throw Error('Electron path observation requires the Windows runtime');
  const runtimeRoot = canonicalD(options.runtimeRoot);
  const buildRoot = canonicalD(path.dirname(fileURLToPath(import.meta.url)));
  const root = path.resolve(options.outputRoot), parent = canonicalD(path.dirname(root));
  if (!/^D:\\/i.test(root) || parent === root || fs.existsSync(root) || [runtimeRoot, buildRoot].some(value => below(value, root)))
    throw Error('Fresh D: output must be outside runtime and build directories');
  if (![process.env.TEMP, process.env.TMP, process.env.npm_config_cache].every(value => value && /^D:\\/i.test(value)))
    throw Error('Load scripts/project-env.ps1 before launcher');
  const timeoutMs = options.timeoutMs ?? 60000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 90000) throw Error('Invalid path-probe deadline');

  const exe = canonicalD(path.join(runtimeRoot, 'lceda-pro.exe'));
  const engine = canonicalD(path.join(runtimeRoot, 'resources/jlceda-host-engine/app.js'));
  const bootstrap = canonicalD(path.join(runtimeRoot, 'resources/app/probe-built.cjs'));
  const packageFile = canonicalD(path.join(runtimeRoot, 'resources/app/package.json'));
  const probeModule = canonicalD(path.join(buildRoot, 'owned-host-probe.cjs'));
  const expectedBootstrap = "'use strict';\nrequire(process.env.EDA_OWNED_PROBE_MODULE).runOwnedHostProbe().catch(error=>{console.error(error);require('electron').app.exit(96);});\n";
  if (fs.readFileSync(bootstrap, 'utf8').replaceAll('\r\n', '\n') !== expectedBootstrap ||
      JSON.parse(fs.readFileSync(packageFile, 'utf8')).main !== 'probe-built.cjs')
    throw Error('Fixed isolated runtime bootstrap mismatch');
  const exeIdentity = fingerprintFile(exe), engineIdentity = fingerprintFile(engine), bootstrapIdentity = fingerprintFile(bootstrap), packageIdentity = fingerprintFile(packageFile);
  if (engineIdentity.sha256 !== ENGINE_SHA256) throw Error('Engine identity mismatch');
  const buildIdentity = fingerprintBuild(buildRoot);
  const rootIsOutside = [runtimeRoot, buildRoot].every(value => !below(value, root));
  if (!rootIsOutside) throw Error('Fresh output overlaps runtime or build tree');

  fs.mkdirSync(root); // exclusive fresh-run reservation
  const expectedPaths = describePathState(root);
  const report: Record<string, any> = {
    schema_version: 1, kind: 'owned-electron-path-probe', status: 'incomplete', engineering_verified: false,
    started_at: new Date().toISOString(), runtime_root: runtimeRoot, output_root: root,
    runtime_identity: {executable: exeIdentity, engine: engineIdentity, bootstrap: bootstrapIdentity, package: packageIdentity, probe_module: probeModule},
    build_files_before: buildIdentity, path_scope: 'configured-process-and-electron-paths-only',
    full_d_drive_isolation_proven: false, process_started: false, mutation_state: 'not-started', descendant_processes: {status: 'not-enumerated'},
  };
  const write = (name: string, value: unknown) => fs.writeFileSync(path.join(root, name), JSON.stringify(value, null, 2) + '\n', {flag: 'wx'});
  let child: ReturnType<typeof spawn> | undefined;
  const descriptors: number[] = [];
  try {
    for (const name of PATH_NAMES) fs.mkdirSync(path.join(root, name));
    fs.mkdirSync(path.join(root, 'localAppData'));
    for (const name of ['home', 'appData', 'localAppData', 'temp', 'userData', 'sessionData', 'crashDumps', 'logs']) {
      if (!fs.statSync(path.join(root, name)).isDirectory() || !same(fs.realpathSync(path.join(root, name)), path.join(root, name)))
        throw Error('Non-canonical owned runtime directory: ' + name);
    }
    const env = createOwnedChildEnvironment(root, process.env, {
      EDA_OWNED_PROBE_ROOT: root, EDA_OWNED_PROBE_MODE: 'paths-only', EDA_OWNED_ENGINE: engine,
      EDA_OWNED_PROBE_MODULE: probeModule,
    });
    report.path_environment = Object.fromEntries(ownedEnvKeys.map(key => [key, env[key]]));
    report.expected_electron_paths = expectedPaths;
    const stdout = fs.openSync(path.join(root, 'stdout.log'), 'wx'); descriptors.push(stdout);
    const stderr = fs.openSync(path.join(root, 'stderr.log'), 'wx'); descriptors.push(stderr);
    const args = ['--user-data-dir=' + path.join(root, 'userData'), '--crash-dumps-dir=' + path.join(root, 'crashDumps'),
      '--log-file=' + path.join(root, 'logs/chromium.log'), '--no-first-run', '--disable-breakpad', '--disable-default-apps',
      '--disable-background-networking', '--disable-component-update', '--disable-sync'];
    const exit = await runOwnedChild(() => {
      child = spawn(exe, args, {cwd: runtimeRoot, env, windowsHide: true, stdio: ['ignore', stdout, stderr]});
      return child;
    }, owned => {
      while (descriptors.length) fs.closeSync(descriptors.pop()!);
      write('launch.json', {pid: owned.pid, exe, args, started_at: new Date().toISOString(), timeout_ms: timeoutMs,
        path_environment: Object.fromEntries(ownedEnvKeys.map(key => [key, env[key]]))});
    }, owned => {
      if (!owned.pid) return {status: 'no-pid'};
      const result = spawnSync('taskkill.exe', ['/PID', String(owned.pid), '/T', '/F'], {windowsHide: true, encoding: 'utf8', timeout: 10000});
      return {status: result.status, error: result.error?.message};
    }, report, timeoutMs);
    report.process_exit = exit;
    if (exit.code !== 0 || report.process_exit_confirmed !== true || !child?.pid) throw Error('Paths-only Electron child did not exit cleanly');
    const receiptPath = canonicalD(path.join(root, 'probe-result.json'));
    const stat = fs.lstatSync(receiptPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024 || !same(fs.realpathSync(receiptPath), receiptPath))
      throw Error('Invalid paths-only receipt file');
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    validatePathsOnlyReceipt(receipt, child.pid, root, expectedPaths);
    const buildAfter = fingerprintBuild(buildRoot);
    if (JSON.stringify(buildAfter) !== JSON.stringify(buildIdentity)) throw Error('Build files changed during paths-only observation');
    for (const [label, file] of [['executable', exe], ['engine', engine], ['bootstrap', bootstrap], ['package', packageFile]] as const) {
      const before = report.runtime_identity[label];
      if (fingerprintFile(file).sha256 !== before.sha256) throw Error('Runtime file changed during paths-only observation: ' + label);
    }
    report.build_files_after = buildAfter;
    report.probe_receipt = receipt;
    report.status = 'paths-observed-not-isolation-proven';
  } catch (error) {
    report.status = 'failed';
    report.error = error instanceof Error ? {name: error.name, message: error.message, stack: error.stack?.slice(0, 8192)} : {message: String(error)};
  } finally {
    while (descriptors.length) {try {fs.closeSync(descriptors.pop()!);} catch { /* preserve primary result */ }}
    try {write('supervisor-result.json', report);} catch (error) {report.result_write_error = error instanceof Error ? error.message : String(error);}
  }
  return report;
}
