/** Visible, manual extension setup only. Importing this module does not start Electron. */
import fs = require('node:fs');
import path = require('node:path');
import os = require('node:os');
import crypto = require('node:crypto');
import {assertOwnedRoot, assertContained, configurePaths, configureOfflineSchemes, checkConfigPaths,
  verifyOwnedOsPaths, readElectronPathState, ENGINE_SHA256} from './owned-host-probe.cjs';

export const UI_CONSENT = 'visible-isolated-extension-ui-v1';
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 1024);
const hash = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');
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
  loadVendor(): Vendor; loadTimeoutMs?: number;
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
  if (input.env.EDA_OWNED_PROBE_MODE !== 'extension-ui' || input.env.EDA_OWNED_UI_CONSENT !== UI_CONSENT)
    throw Error('Explicit isolated extension UI consent required');
  const loadTimeoutMs = input.loadTimeoutMs ?? 30000;
  if (!Number.isSafeInteger(loadTimeoutMs) || loadTimeoutMs < 1 || loadTimeoutMs > 60000) throw Error('Invalid UI load deadline');
  if (fs.existsSync(path.join(root, 'documents', 'LCEDA-Pro')) ||
      ['extension-ui-ready.json', 'extension-ui-result.json'].some(name => fs.existsSync(path.join(root, name))))
    throw Error('Extension UI requires fresh business data and receipts');
  for (const name of ['getWinId', 'getSessionId']) if (ipcMain.listenerCount(name)) throw Error('UI IPC channel already registered');
  const expected = configurePaths(app, root);
  const osPaths = verifyOwnedOsPaths(root, input.home, input.temp, input.env);
  Object.assign(report, {paths: expected, os_paths: osPaths});
  configureOfflineSchemes(app, protocol);
  let host: Host | undefined, ownedHost = false, win: Window | undefined, primary: unknown;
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
    const window = win, sessionId = crypto.randomUUID(), wc = window.webContents;
    const profile = host.globalRuntimeProfile;
    report.window_id = window.id; report.renderer_id = wc.id; report.session_id = sessionId; report.start_url = url;
    sessionListener = event => {event.returnValue = event.sender?.id === wc.id ? sessionId : null;};
    windowListener = event => {event.returnValue = event.sender?.id === wc.id ? window.id : null;};
    ipcMain.on('getWinId', windowListener); ipcMain.on('getSessionId', sessionListener);
    profile.globalWindowsMap[window.id] = host.createWindowProfileItem({win: window, initLanguage: 'zh-cn', initURL: url});
    profile.globalActiveWindowId = window.id;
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
    fs.writeFileSync(path.join(root, 'extension-ui-ready.json'), JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
    await Promise.race([closed, gone]);
    report.state = 'window-closed';
  } catch (error) {primary = error; report.state = 'failed'; report.error = errorText(error);}
  finally {
    if (beforeQuitListener) app.removeListener('before-quit', beforeQuitListener);
    if (windowListener) ipcMain.removeListener('getWinId', windowListener);
    if (sessionListener) ipcMain.removeListener('getSessionId', sessionListener);
    if (win) {
      if (goneListener) win.webContents.removeListener('render-process-gone', goneListener);
      if (closedListener) win.removeListener('closed', closedListener);
      if (!win.isDestroyed()) win.destroy();
      if (host) {
        delete host.globalRuntimeProfile.globalWindowsMap[win.id];
        if (host.globalRuntimeProfile.globalActiveWindowId === win.id) host.globalRuntimeProfile.globalActiveWindowId = null;
      }
    }
    if (host && ownedHost) {
      try {await host.dispose(); report.active_after_dispose = host.isActive();
        if (report.active_after_dispose !== false) throw Error('Host remained active after dispose');}
      catch (error) {report.dispose_error = errorText(error); primary ??= error; report.state = 'failed';}
    }
    app.removeListener('window-all-closed', keepAlive);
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
  try {await serveOwnedExtensionUi({root, env: process.env, home: os.homedir(), temp: os.tmpdir(),
    app, protocol, ipcMain, BrowserWindow, loadVendor: () => require(engine)}, report);}
  catch (error) {failed = true; report.state = 'failed'; report.error ??= errorText(error);}
  finally {
    fs.writeFileSync(path.join(root, 'extension-ui-result.json'), JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
    if (failed) app.exit(95); else app.quit();
  }
}
