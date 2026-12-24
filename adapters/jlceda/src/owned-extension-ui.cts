/** Visible, manual extension setup only. Importing this module does not start Electron. */
import fs = require('node:fs');
import path = require('node:path');
import os = require('node:os');
import crypto = require('node:crypto');
import {parseUniqueJson} from './owned-project-export.cjs';
import {assertOwnedRoot, assertContained, configurePaths, configureOfflineSchemes, checkConfigPaths, PATH_NAMES,
  verifyOwnedOsPaths, readElectronPathState, ENGINE_SHA256} from './owned-host-probe.cjs';

export const UI_CONSENT = 'visible-isolated-extension-ui-v1';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 1024);
const hash = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
export interface UiProfileParent {previous_pid: number; launch_sha256: string; ready_sha256: string;
  config_sha256: string; previous_ui_module_sha256: string; previous_exit: 'unknown'}
function existingOwnedPath(root: string, value: unknown, directory: boolean) {
  const target = assertContained(root, value), stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) || !same(fs.realpathSync(target), target))
    throw Error('Existing canonical isolated profile path required');
  return target;
}
export function validateUiObservationRoot(root: string, observationRoot: string): string {
  const target = assertOwnedRoot(observationRoot), parent = path.join(root, 'ui-reopens');
  if (!same(path.dirname(target), parent) || !UUID.test(path.basename(target)) || !same(fs.realpathSync(parent), parent))
    throw Error('Reopen observation must be a direct UUID session under the same profile ui-reopens');
  if (fs.readdirSync(target).some(name => !['launch.json', 'stdout.log', 'stderr.log', 'chromium.log'].includes(name)))
    throw Error('Reopen observation contains unexpected or existing result entries');
  return target;
}
/** Read existing local parent bytes; consistency is not producer authentication or a clean-exit proof. */
export async function readUiProfileParent(root: string, runtime: string): Promise<UiProfileParent> {
  root = assertOwnedRoot(root);
  for (const name of [...PATH_NAMES, 'localAppData']) existingOwnedPath(root, path.join(root, name), true);
  for (const relative of ['documents/LCEDA-Pro/config.json', 'documents/LCEDA-Pro/database/web.db'])
    existingOwnedPath(root, path.join(root, relative), false);
  existingOwnedPath(root, path.join(root, 'home', 'Desktop'), true);
  const read = (name: string) => {
    const target = existingOwnedPath(root, path.join(root, name), false), stat = fs.statSync(target);
    if (stat.size < 2 || stat.size > 131072) throw Error('Profile parent receipt byte budget exceeded');
    const raw = fs.readFileSync(target);
    if (raw.length !== stat.size) throw Error('Profile parent receipt changed while reading');
    const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(raw);
    if (text.charCodeAt(0) === 0xfeff) throw Error('Profile parent BOM is unsupported');
    const value: any = parseUniqueJson(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid profile parent receipt');
    return {raw, value};
  };
  const launch = read('launch.json'), ready = read('extension-ui-ready.json'), l = launch.value, r = ready.value;
  const config = read('documents/LCEDA-Pro/config.json'); checkConfigPaths(root, config.value);
  if (!Number.isSafeInteger(l.pid) || l.pid < 1 || r.pid !== l.pid || !same(l.root ?? '', root) || !same(l.runtime ?? '', runtime) ||
      l.visible_ui_requested !== true || r.kind !== 'owned-extension-ui-observation' || r.state !== 'ui-awaiting-manual-interaction' ||
      r.engineering_verified !== false || r.engine_sha256 !== ENGINE_SHA256 || l.identities?.engine !== ENGINE_SHA256 ||
      !/^[a-f0-9]{64}$/.test(l.identities?.ui_module ?? '') || r.ui_module_sha256 !== l.identities.ui_module)
    throw Error('Previous UI launch/ready identity chain mismatch');
  for (const name of PATH_NAMES) if (!same(r.paths?.[name] ?? '', path.join(root, name)) || !same(r.electron_paths?.[name] ?? '', path.join(root, name)))
    throw Error('Previous UI path readback does not match the existing profile');
  const envPaths = {HOME: 'home', USERPROFILE: 'home', APPDATA: 'appData', LOCALAPPDATA: 'localAppData', TEMP: 'temp', TMP: 'temp', TMPDIR: 'temp'};
  for (const [name, suffix] of Object.entries(envPaths)) if (!same(l.path_environment?.[name] ?? '', path.join(root, suffix)))
    throw Error('Previous UI environment does not match the existing profile');
  const data = path.join(root, 'documents', 'LCEDA-Pro');
  if (!same(r.data_initialization?.directory ?? '', data) || !same(r.data_initialization?.configPath ?? '', path.join(data, 'config.json')) ||
      !same(r.data_initialization?.webDbPath ?? '', path.join(data, 'database', 'web.db')) || r.mode?.mode !== 'OFFLINE')
    throw Error('Previous business data roots or mode mismatch');
  const expectedBusiness = {APP_BASE_DIR: data, APP_PROJECT_DIR: path.join(data, 'projects'), APP_LIB_DIR: path.join(data, 'libraries'),
    APP_EXAMPLE_PROJECT_DIR: path.join(data, 'example-projects'), APP_CONFIG: path.join(data, 'config.json'),
    APP_WEB_DB: path.join(data, 'database', 'web.db'), APP_LOGS_DIR: path.join(data, 'logs')};
  for (const [key, value] of Object.entries(expectedBusiness)) {
    if (!same(r.business_paths?.[key] ?? '', value)) throw Error('Previous business profile metadata mismatch');
    existingOwnedPath(root, value, key !== 'APP_CONFIG' && key !== 'APP_WEB_DB');
  }
  return {previous_pid: l.pid, launch_sha256: hash(launch.raw), ready_sha256: hash(ready.raw), config_sha256: hash(config.raw),
    previous_ui_module_sha256: l.identities.ui_module, previous_exit: 'unknown'};
}
type Listener = (...args: any[]) => void;
type App = {
  isReady(): boolean; setPath(name: string, value: string): void; getPath(name: string): string;
  setAppLogsPath(value: string): void; whenReady(): Promise<void>; quit(): void; exit(code: number): void;
  on(name: string, listener: Listener): unknown; removeListener(name: string, listener: Listener): unknown;
};
type Contents = {id: number; on(name: string, listener: Listener): unknown; removeListener(name: string, listener: Listener): unknown};
type Window = {
  id: number; webContents: Contents; loadURL(url: string): Promise<void>; isDestroyed(): boolean; close(): void; destroy(): void;
  once(name: string, listener: Listener): unknown; removeListener(name: string, listener: Listener): unknown;
};
type Ipc = {listenerCount(name: string): number; on(name: string, listener: Listener): unknown; removeListener(name: string, listener: Listener): unknown};
type Host = {
  reused: boolean; isActive(): boolean; mode: {query(): Promise<unknown>}; dispose(): Promise<void>;
  startURL(): string; editorWebPreferences(): Record<string, unknown>;
  createWindowProfileItem(input: Record<string, unknown>): unknown;
  globalRuntimeProfile: {globalWindowsMap: Record<string, unknown>; globalActiveWindowId: number | null};
  [key: string]: unknown;
};
type Vendor = {initDataDirectory(options: {flavor: 'lceda'}): Promise<Record<string, unknown>>;
  initApp(options: {flavor: 'lceda'; mode: 'OFFLINE'}): Promise<Host>};
export type UiDependencies = {
  root: string; env: NodeJS.ProcessEnv; home: string; temp: string; app: App; ipcMain: Ipc;
  protocol: Parameters<typeof configureOfflineSchemes>[1]; BrowserWindow: new (options: Record<string, unknown>) => Window;
  loadVendor(): Vendor; loadTimeoutMs?: number; observationRoot?: string; profileReuse?: UiProfileParent;
};

export function newUiObservation(): Record<string, unknown> {
  return {schema_version: 1, kind: 'owned-extension-ui-observation', state: 'starting', pid: process.pid,
    engineering_verified: false, evidence_trust: 'local-process-observation-candidate',
    manual_permission: 'unknown', extension_manager: 'unknown', extension_installed: 'unknown',
    automatic_design_operations: 'not-run', full_d_drive_isolation_proven: false,
    process_exit: 'external-observation-required', started_at: new Date().toISOString()};
}

/** Dependency injection exists for offline lifecycle tests, not for accepting executable input. */
export async function serveOwnedExtensionUi(input: UiDependencies, report = newUiObservation()) {
  const {app, ipcMain, protocol} = input;
  const root = assertOwnedRoot(input.root);
  const observationRoot = input.profileReuse ? validateUiObservationRoot(root, input.observationRoot ?? '') : root;
  if (!input.profileReuse && input.observationRoot !== undefined && !same(input.observationRoot, root)) throw Error('Fresh UI cannot redirect observations');
  if (input.env.EDA_OWNED_PROBE_MODE !== 'extension-ui' || input.env.EDA_OWNED_UI_CONSENT !== UI_CONSENT)
    throw Error('Explicit isolated extension UI consent required');
  const loadTimeoutMs = input.loadTimeoutMs ?? 30000;
  if (!Number.isSafeInteger(loadTimeoutMs) || loadTimeoutMs < 1 || loadTimeoutMs > 60000) throw Error('Invalid UI load deadline');
  if ((!input.profileReuse && fs.existsSync(path.join(root, 'documents', 'LCEDA-Pro'))) ||
      ['extension-ui-ready.json', 'extension-ui-result.json'].some(name => fs.existsSync(path.join(observationRoot, name))))
    throw Error('Extension UI requires fresh business data and receipts');
  for (const name of ['getWinId', 'getSessionId']) if (ipcMain.listenerCount(name)) throw Error('UI IPC channel already registered');
  const expected = configurePaths(app, root);
  const osPaths = verifyOwnedOsPaths(root, input.home, input.temp, input.env);
  Object.assign(report, {paths: expected, os_paths: osPaths, observation_root: observationRoot, profile_reused: !!input.profileReuse,
    ...(input.profileReuse ? {parent_observation: input.profileReuse, previous_exit: 'unknown', fresh_process: true, source_fresh_process_verified: false} : {})});
  configureOfflineSchemes(app, protocol);
  let host: Host | undefined, ownedHost = false, win: Window | undefined, primary: unknown;
  let ownedWindowId: number | undefined, ownedContents: Contents | undefined, ownedRendererId: number | undefined;
  let sessionListener: Listener | undefined, windowListener: Listener | undefined, goneListener: Listener | undefined;
  let closedListener: Listener | undefined, beforeQuitListener: Listener | undefined;
  const keepAlive: Listener = () => {};
  app.on('window-all-closed', keepAlive);
  try {
    const vendor = input.loadVendor();
    const data = await vendor.initDataDirectory({flavor: 'lceda'});
    for (const key of ['directory', 'configPath', 'webDbPath']) assertContained(path.join(root, 'documents'), data[key]);
    report.data_initialization = data;
    report.config_paths = checkConfigPaths(root, JSON.parse(fs.readFileSync(data.configPath as string, 'utf8')));
    await app.whenReady();
    report.electron_paths = readElectronPathState(app, root, expected);
    host = await vendor.initApp({flavor: 'lceda', mode: 'OFFLINE'});
    if (host.reused !== false) throw Error('A fresh isolated host is required; reused host is not owned');
    ownedHost = true;
    if (!host.isActive()) throw Error('Isolated host is inactive');
    const mode = await host.mode.query();
    if (!mode || typeof mode !== 'object' || (mode as Record<string, unknown>).mode !== 'OFFLINE') throw Error('OFFLINE mode was not observed');
    report.mode = mode;
    const businessPaths: Record<string, unknown> = {};
    for (const key of ['APP_BASE_DIR', 'APP_PROJECT_DIR', 'APP_LIB_DIR', 'APP_EXAMPLE_PROJECT_DIR', 'APP_CONFIG', 'APP_WEB_DB', 'APP_LOGS_DIR'])
      businessPaths[key] = assertContained(root, host[key]);
    report.business_paths = businessPaths;
    if (!host.globalRuntimeProfile || Object.keys(host.globalRuntimeProfile.globalWindowsMap).length !== 0 ||
        host.globalRuntimeProfile.globalActiveWindowId !== null) throw Error('Expected an empty isolated window registry');
    const url = host.startURL(), parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'client' || parsed.port || parsed.username || parsed.password || parsed.pathname !== '/editor')
      throw Error('Expected fixed offline client editor origin');
    win = new input.BrowserWindow({show: true, width: 1280, height: 850, webPreferences: host.editorWebPreferences()});
    const window = win, observationId = crypto.randomUUID(), wc = window.webContents;
    ownedWindowId = window.id; ownedContents = wc; ownedRendererId = wc.id;
    const profile = host.globalRuntimeProfile;
    report.window_id = ownedWindowId; report.renderer_id = ownedRendererId; report.ui_observation_id = observationId;
    report.session_id = null; report.cli_session_registered = false; report.start_url = url;
    // An embedded UI has no registered official CLI session. A local observation ID must never reach preload's session channel.
    sessionListener = event => {event.returnValue = null;};
    windowListener = event => {event.returnValue = event.sender?.id === ownedRendererId ? ownedWindowId : null;};
    ipcMain.on('getWinId', windowListener); ipcMain.on('getSessionId', sessionListener);
    profile.globalWindowsMap[ownedWindowId] = host.createWindowProfileItem({win: window, initLanguage: 'zh-cn', initURL: url});
    profile.globalActiveWindowId = ownedWindowId;
    let resolveClosed!: () => void, rejectGone!: (error: Error) => void;
    const closed = new Promise<void>(resolve => {resolveClosed = resolve;});
    const gone = new Promise<never>((_, reject) => {rejectGone = reject;});
    void gone.catch(() => {});
    closedListener = () => {report.closed_at = new Date().toISOString(); resolveClosed();};
    goneListener = () => {rejectGone(Error('Isolated UI renderer exited unexpectedly'));};
    window.once('closed', closedListener); wc.on('render-process-gone', goneListener);
    beforeQuitListener = event => {event.preventDefault(); if (!window.isDestroyed()) window.close();};
    app.on('before-quit', beforeQuitListener);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([window.loadURL(url), gone, closed.then(() => {throw Error('UI closed before loading completed');}),
        new Promise<never>((_, reject) => {timer = setTimeout(() => reject(Error('UI load deadline exceeded; no retry')), loadTimeoutMs);})]);
    } finally {if (timer) clearTimeout(timer);}
    report.state = 'ui-awaiting-manual-interaction';
    report.ready_at = new Date().toISOString();
    fs.writeFileSync(path.join(observationRoot, 'extension-ui-ready.json'), JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
    await Promise.race([closed, gone]);
    report.state = 'window-closed';
  } catch (error) {primary = error; report.state = 'failed'; report.error = errorText(error);}
  finally {
    const cleanupErrors: {step: string; error: string}[] = [];
    const cleanup = (step: string, action: () => void) => {
      try {action();} catch (error) {
        cleanupErrors.push({step, error: errorText(error)}); primary ??= error;
        report.error ??= errorText(error); report.state = 'failed';
      }
    };
    if (beforeQuitListener) cleanup('before-quit-listener', () => {app.removeListener('before-quit', beforeQuitListener!);});
    if (windowListener) cleanup('window-ipc-listener', () => {ipcMain.removeListener('getWinId', windowListener!);});
    if (sessionListener) cleanup('session-ipc-listener', () => {ipcMain.removeListener('getSessionId', sessionListener!);});
    if (win) {
      if (goneListener && ownedContents) cleanup('renderer-listener', () => {ownedContents!.removeListener('render-process-gone', goneListener!);});
      if (closedListener) cleanup('closed-listener', () => {win!.removeListener('closed', closedListener!);});
      cleanup('window-destroy', () => {if (!win!.isDestroyed()) win!.destroy();});
      if (host && ownedWindowId !== undefined) {
        cleanup('window-registry', () => {delete host!.globalRuntimeProfile.globalWindowsMap[ownedWindowId!];});
        cleanup('active-window-registry', () => {
          if (host!.globalRuntimeProfile.globalActiveWindowId === ownedWindowId) host!.globalRuntimeProfile.globalActiveWindowId = null;
        });
      }
    }
    if (host && ownedHost) {
      try {await host.dispose(); report.active_after_dispose = host.isActive();
        if (report.active_after_dispose !== false) throw Error('Host remained active after dispose');}
      catch (error) {report.dispose_error = errorText(error); primary ??= error; report.state = 'failed';}
    }
    cleanup('keepalive-listener', () => {app.removeListener('window-all-closed', keepAlive);});
    if (cleanupErrors.length) report.cleanup_errors = cleanupErrors;
  }
  report.finished_at = new Date().toISOString();
  if (primary) throw primary;
  report.state = 'closed-and-disposed';
  return report;
}

/** Existing fixed probe-built.cjs loads this fixed build module; no new bootstrap is written. */
export async function runOwnedHostProbe(): Promise<void> {
  const root = assertOwnedRoot(process.env.EDA_OWNED_PROBE_ROOT ?? '');
  const expectedModule = path.join(__dirname, 'owned-extension-ui.cjs');
  if (process.env.EDA_OWNED_PROBE_MODULE !== expectedModule || fs.realpathSync(expectedModule) !== expectedModule ||
      !/^[a-f0-9]{64}$/.test(process.env.EDA_OWNED_UI_MODULE_SHA256 ?? '') ||
      hash(fs.readFileSync(expectedModule)) !== process.env.EDA_OWNED_UI_MODULE_SHA256) throw Error('Fixed UI module identity mismatch');
  if (process.env.EDA_OWNED_PROBE_MODE !== 'extension-ui' || process.env.EDA_OWNED_UI_CONSENT !== UI_CONSENT)
    throw Error('Explicit isolated extension UI consent required');
  const engine = process.env.EDA_OWNED_ENGINE;
  if (!engine || !/^D:\\/i.test(engine) || fs.realpathSync(engine) !== engine || hash(fs.readFileSync(engine)) !== ENGINE_SHA256)
    throw Error('Fixed UI engine identity mismatch');
  const {app, protocol, ipcMain, BrowserWindow} = require('electron');
  const report = newUiObservation();
  Object.assign(report, {engine_sha256: ENGINE_SHA256, ui_module_sha256: process.env.EDA_OWNED_UI_MODULE_SHA256});
  let failed = false;
  let observationRoot = root;
  try {await serveOwnedExtensionUi({root, env: process.env, home: os.homedir(), temp: os.tmpdir(),
    app, protocol, ipcMain, BrowserWindow, loadVendor: () => require(engine),
    ...await (async () => {
      if (process.env.EDA_OWNED_UI_REOPEN === undefined) {
        if (process.env.EDA_OWNED_UI_OBSERVATION_ROOT !== undefined) throw Error('Reopen observations require explicit profile reuse');
        return {};
      }
      if (process.env.EDA_OWNED_UI_REOPEN !== 'stopped-profile-v1') throw Error('Unsupported profile reuse mode');
      observationRoot = validateUiObservationRoot(root, process.env.EDA_OWNED_UI_OBSERVATION_ROOT ?? '');
      const parent = await readUiProfileParent(root, path.dirname(path.dirname(path.dirname(engine))));
      if (parent.launch_sha256 !== process.env.EDA_OWNED_UI_PARENT_LAUNCH_SHA256 || parent.ready_sha256 !== process.env.EDA_OWNED_UI_PARENT_READY_SHA256 ||
          parent.config_sha256 !== process.env.EDA_OWNED_UI_PARENT_CONFIG_SHA256)
        throw Error('Profile parent bytes changed before UI startup');
      return {observationRoot, profileReuse: parent};
    })()}, report);}
  catch (error) {failed = true; report.state = 'failed'; report.error ??= errorText(error);}
  finally {
    if (process.env.EDA_OWNED_UI_REOPEN !== undefined && same(observationRoot, root)) app.exit(95);
    else fs.writeFileSync(path.join(observationRoot, 'extension-ui-result.json'), JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
    if (failed) app.exit(95); else app.quit();
  }
}
