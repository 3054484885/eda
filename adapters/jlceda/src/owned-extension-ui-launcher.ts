/** Explicit visible UI supervisor. It accepts no executable/module/code argument. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createOwnedChildEnvironment} from './owned-child-environment.js';
import {ENGINE_SHA256, PATH_NAMES} from './owned-host-probe.cjs';
import {UI_CONSENT} from './owned-extension-ui.cjs';
const hash = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const EXE_SHA256 = '2093e35d77eab5b10e05f507fc5822de8893c30f8457a22c81793afbf068a3e5';
const BOOTSTRAP = "'use strict';\nrequire(process.env.EDA_OWNED_PROBE_MODULE).runOwnedHostProbe().catch(error=>{console.error(error);require('electron').app.exit(96);});\n";
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const within = (root: string, file: string) => {const rel = path.relative(root, file); return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));};
function canonical(value: string) {
  const resolved = path.resolve(value);
  if (!path.isAbsolute(value) || !/^D:\\/i.test(resolved) || !same(fs.realpathSync(resolved), resolved) || fs.lstatSync(resolved).isSymbolicLink())
    throw Error('Canonical existing D: path required');
  return resolved;
}

/** Native shell dialogs can fall back to USERPROFILE/Desktop independently of Electron's desktop path. */
export function prepareOwnedUiProfileDesktop(root: string, env: NodeJS.ProcessEnv): string {
  const ownedRoot = canonical(root), home = canonical(path.join(ownedRoot, 'home'));
  if (!fs.statSync(home).isDirectory() || !env.USERPROFILE || !same(canonical(env.USERPROFILE), home))
    throw Error('UI shell fallback requires the isolated USERPROFILE');
  const desktop = path.join(home, 'Desktop');
  fs.mkdirSync(desktop); // Fresh run only; never follow or reuse a pre-existing path.
  return desktop;
}

export function parseExtensionUiArguments(args: string[]) {
  const options = new Map<string, string>(); let consent = false;
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    if (key === '--open-isolated-extension-ui' && !consent) {consent = true; continue;}
    if (!['--runtime-root', '--run-root'].includes(key) || options.has(key) || !args[i + 1] || args[i + 1]!.startsWith('--'))
      throw Error('Only runtime-root, run-root and explicit isolated UI consent are accepted');
    options.set(key, args[++i]!);
  }
  if (!consent || options.size !== 2) throw Error('Explicit runtime, fresh run root and visible UI consent are required');
  return {runtimeRoot: options.get('--runtime-root')!, runRoot: options.get('--run-root')!};
}

function census(executable: string, temp: string): number[] {
  const system = process.env.SystemRoot;
  if (!system || !path.isAbsolute(system)) throw Error('Windows process census unavailable');
  const result = spawnSync(path.join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    '$ErrorActionPreference="Stop"; $p=@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -ieq $env:EDA_UI_CENSUS_EXE -or ($_.Name -ieq "lceda-pro.exe" -and $_.CommandLine -and $_.CommandLine.IndexOf($env:EDA_UI_CENSUS_RUNTIME,[StringComparison]::OrdinalIgnoreCase) -ge 0) } | ForEach-Object { [int]$_.ProcessId }); [Console]::Write((ConvertTo-Json -InputObject $p -Compress))'],
    {cwd: temp, windowsHide: true, timeout: 15000, maxBuffer: 65536, encoding: 'utf8',
      env: {...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, PSModuleAnalysisCachePath: path.join(temp, 'ps-module-analysis'),
        EDA_UI_CENSUS_EXE: executable, EDA_UI_CENSUS_RUNTIME: path.dirname(executable)}});
  if (result.error || result.status !== 0) throw Error('Could not confirm isolated runtime process census');
  const pids: unknown = JSON.parse(result.stdout);
  if (!Array.isArray(pids) || !pids.every(pid => Number.isSafeInteger(pid) && pid > 0)) throw Error('Malformed isolated runtime process census');
  return pids as number[];
}

/** Internal lifecycle seam for offline failure tests; never exposed through CLI input.
 * A failed launch-record write must not release a still-running visible child. */
export async function superviseVisibleUiChild(child: Pick<ChildProcess, 'pid' | 'once' | 'removeListener'>, recordLaunch: () => void) {
  let childError: string | undefined;
  const onError = (error: Error) => {childError = error.message;};
  const exited = new Promise<{code: number | null; signal: NodeJS.Signals | null}>(resolve => {
    child.once('error', onError);
    child.once('close', (code, signal) => resolve({code, signal}));
  });
  // Install rejection handling immediately, before any filesystem callback.
  void exited.catch(() => {});
  let launchRecordError: string | undefined;
  try {recordLaunch();}
  catch (error) {launchRecordError = error instanceof Error ? error.message : String(error);}
  // No timeout, retry, second spawn or kill: the user still owns the visible window.
  const exit = await exited;
  child.removeListener('error', onError);
  return {exit, ...(launchRecordError === undefined ? {} : {launch_record_error: launchRecordError}),
    ...(childError === undefined ? {} : {child_error: childError})};
}

export async function launchOwnedExtensionUi(options: {runtimeRoot: string; runRoot: string}) {
  if (process.platform !== 'win32') throw Error('Visible isolated UI requires Windows');
  for (const key of ['TEMP', 'TMP', 'npm_config_cache']) if (!process.env[key] || !/^D:\\/i.test(process.env[key]!)) throw Error('Load project-env.ps1 before UI launcher');
  const runtime = canonical(options.runtimeRoot), build = canonical(path.dirname(fileURLToPath(import.meta.url)));
  const root = path.resolve(options.runRoot); canonical(path.dirname(root));
  if (!path.isAbsolute(options.runRoot) || !/^D:\\/i.test(root) || fs.existsSync(root) ||
      [runtime, build].some(item => within(item, root) || within(root, item))) throw Error('Fresh D: UI root must not overlap runtime or build');
  const executable = canonical(path.join(runtime, 'lceda-pro.exe'));
  const engine = canonical(path.join(runtime, 'resources/jlceda-host-engine/app.js'));
  const bootstrap = canonical(path.join(runtime, 'resources/app/probe-built.cjs'));
  const packageFile = canonical(path.join(runtime, 'resources/app/package.json'));
  const module = canonical(path.join(build, 'owned-extension-ui.cjs'));
  if (hash(executable) !== EXE_SHA256 || hash(engine) !== ENGINE_SHA256 || fs.existsSync(path.join(runtime, 'resources/app.asar')) ||
      fs.readFileSync(bootstrap, 'utf8').replaceAll('\r\n', '\n') !== BOOTSTRAP || JSON.parse(fs.readFileSync(packageFile, 'utf8')).main !== 'probe-built.cjs')
    throw Error('Fixed UI runtime identity mismatch');
  const identities = {executable: hash(executable), engine: hash(engine), bootstrap: hash(bootstrap), ui_module: hash(module)};
  const before = census(executable, process.env.TEMP!);
  if (before.length) throw Error('Isolated runtime is already in use; do not attach or terminate it');
  fs.mkdirSync(root);
  const write = (name: string, value: unknown) => fs.writeFileSync(path.join(root, name), JSON.stringify(value, null, 2) + '\n', {flag: 'wx'});
  const report: Record<string, unknown> = {schema_version: 1, kind: 'owned-extension-ui-supervisor', state: 'reserved',
    engineering_verified: false, root, runtime, identities, preexisting_pids: before,
    concurrency_scope: 'best-effort-process-census-not-an-os-lock', started_at: new Date().toISOString()};
  let stdout: number | undefined, stderr: number | undefined, launchFd: number | undefined;
  try {
    for (const name of [...PATH_NAMES, 'localAppData']) fs.mkdirSync(path.join(root, name));
    const env = createOwnedChildEnvironment(root, process.env, {EDA_OWNED_PROBE_ROOT: root,
      EDA_OWNED_PROBE_MODE: 'extension-ui', EDA_OWNED_UI_CONSENT: UI_CONSENT, EDA_OWNED_ENGINE: engine,
      EDA_OWNED_PROBE_MODULE: module, EDA_OWNED_UI_MODULE_SHA256: identities.ui_module});
    report.native_shell_fallback_desktop = prepareOwnedUiProfileDesktop(root, env);
    if (census(executable, env.TEMP!).length || hash(module) !== identities.ui_module || hash(engine) !== identities.engine ||
        hash(executable) !== identities.executable || hash(bootstrap) !== identities.bootstrap) throw Error('UI launch identity/concurrency changed before spawn');
    // Reserve every evidence path before spawning. Partial/empty launch bytes are never a success receipt.
    launchFd = fs.openSync(path.join(root, 'launch.json'), 'wx');
    stdout = fs.openSync(path.join(root, 'stdout.log'), 'wx'); stderr = fs.openSync(path.join(root, 'stderr.log'), 'wx');
    const args = ['--user-data-dir=' + path.join(root, 'userData'), '--crash-dumps-dir=' + path.join(root, 'crashDumps'),
      '--log-file=' + path.join(root, 'logs/chromium.log'), '--no-first-run', '--disable-breakpad'];
    const child = spawn(executable, args, {cwd: runtime, env, windowsHide: false, stdio: ['ignore', stdout, stderr]});
    report.state = 'awaiting-user-window-close'; report.pid = child.pid ?? null;
    const supervised = await superviseVisibleUiChild(child, () => {
      fs.writeFileSync(launchFd!, JSON.stringify({pid: child.pid ?? null, args, root, runtime, identities, visible_ui_requested: true,
        path_environment: Object.fromEntries(['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR'].map(key => [key, env[key]]))}, null, 2) + '\n');
      fs.fsyncSync(launchFd!);
    });
    const {exit} = supervised;
    if (supervised.launch_record_error !== undefined) report.launch_record_error = supervised.launch_record_error;
    if (supervised.child_error !== undefined) report.child_error = supervised.child_error;
    report.process_exit = exit;
    report.process_exit_confirmed = true;
    const remaining = census(executable, env.TEMP!); report.remaining_pids = remaining;
    if (supervised.launch_record_error !== undefined || supervised.child_error !== undefined)
      throw Error('UI launch record or child failed; process was observed until close; no retry');
    if (exit.code !== 0 || exit.signal !== null || remaining.length) throw Error('UI process exit or residual process state requires review; no retry');
    const receipt = JSON.parse(fs.readFileSync(canonical(path.join(root, 'extension-ui-result.json')), 'utf8'));
    if (receipt.kind !== 'owned-extension-ui-observation' || receipt.pid !== child.pid || receipt.state !== 'closed-and-disposed' ||
        receipt.active_after_dispose !== false || receipt.ui_module_sha256 !== identities.ui_module || receipt.engine_sha256 !== identities.engine ||
        receipt.engineering_verified !== false) throw Error('UI lifecycle receipt mismatch');
    report.observation = receipt; report.state = 'closed-with-local-lifecycle-observation';
  } catch (error) {report.state = 'failed'; report.error = error instanceof Error ? error.message : String(error);}
  finally {
    if (launchFd !== undefined) fs.closeSync(launchFd);
    if (stdout !== undefined) fs.closeSync(stdout); if (stderr !== undefined) fs.closeSync(stderr);
    report.finished_at = new Date().toISOString(); write('extension-ui-supervisor.json', report);
  }
  return report;
}

if (process.argv[1] && same(process.argv[1], fileURLToPath(import.meta.url))) {
  launchOwnedExtensionUi(parseExtensionUiArguments(process.argv.slice(2))).then(report => {
    console.log(JSON.stringify(report)); if (report.state === 'failed') process.exitCode = 1;
  }).catch(error => {console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1;});
}
