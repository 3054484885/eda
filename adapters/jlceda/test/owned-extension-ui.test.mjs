import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {parseExtensionUiArguments, launchOwnedExtensionUi, superviseVisibleUiChild, prepareOwnedUiProfileDesktop} from '../build/owned-extension-ui-launcher.js';
const require = createRequire(import.meta.url);
const {serveOwnedExtensionUi, newUiObservation, UI_CONSENT, runOwnedHostProbe} = require('../build/owned-extension-ui.cjs');
const {PATH_NAMES} = require('../build/owned-host-probe.cjs');
const windows = process.platform === 'win32';
const turn = () => new Promise(resolve => setImmediate(resolve));

function fixture(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-extension-ui-'));
  for (const name of [...PATH_NAMES, 'localAppData']) fs.mkdirSync(path.join(root, name));
  const f = {root, report: newUiObservation(), loaded: false, disposed: 0, created: 0, paths: {}, schemes: [], quits: 0};
  const app = Object.assign(new EventEmitter(), {ready: false, isReady() {return this.ready;},
    setPath: (key, value) => {f.paths[key] = value;}, getPath: key => f.paths[key], setAppLogsPath() {},
    async whenReady() {this.ready = true;}, quit: () => {f.quits++;}, exit: () => {f.quits++;}});
  const ipcMain = new EventEmitter();
  const host = {reused: options.reused ?? false, active: true, isActive() {return this.active;},
    mode: {query: async () => ({mode: options.online ? 'ONLINE' : 'OFFLINE'})},
    dispose: async () => {f.disposed++; if (options.disposeError) throw Error('dispose failure'); host.active = false;},
    startURL: () => options.url ?? 'https://client/editor?cll=warn#', editorWebPreferences: () => ({preload: 'pinned-vendor-preload'}),
    createWindowProfileItem: item => item,
    globalRuntimeProfile: {globalWindowsMap: {}, globalActiveWindowId: null}};
  for (const key of ['APP_BASE_DIR', 'APP_PROJECT_DIR', 'APP_LIB_DIR', 'APP_EXAMPLE_PROJECT_DIR', 'APP_CONFIG', 'APP_WEB_DB', 'APP_LOGS_DIR'])
    host[key] = path.join(root, 'documents', key);
  if (options.escapedHost) host.APP_WEB_DB = 'C:\\outside\\web.db';
  class FakeWindow extends EventEmitter {
    constructor(config) {super(); this.id = 8; this.webContents = Object.assign(new EventEmitter(), {id: 9});
      this.destroyed = false; f.window = this; f.windowOptions = config; f.created++;}
    async loadURL(url) {f.loadedUrl = url; if (options.loadError) throw Error('load failure');
      if (options.loadNever) await new Promise(() => {});}
    isDestroyed() {return this.destroyed;}
    close() {if (!this.destroyed) {this.destroyed = true; this.emit('closed');}}
    destroy() {this.close();}
  }
  const env = {EDA_OWNED_PROBE_MODE: 'extension-ui', EDA_OWNED_UI_CONSENT: UI_CONSENT,
    HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), APPDATA: path.join(root, 'appData'),
    LOCALAPPDATA: path.join(root, 'localAppData'), TEMP: path.join(root, 'temp'), TMP: path.join(root, 'temp'), TMPDIR: path.join(root, 'temp')};
  const input = {root, env, home: env.HOME, temp: env.TEMP, app, ipcMain, BrowserWindow: FakeWindow,
    protocol: {registerSchemesAsPrivileged: entries => {f.schemes = entries;}},
    loadVendor: () => {
      assert.deepEqual(Object.keys(f.paths).sort(), [...PATH_NAMES].sort()); assert.equal(f.schemes.length, 2); f.loaded = true;
      return {initDataDirectory: async () => {
        const directory = path.join(root, 'documents', 'LCEDA-Pro'); fs.mkdirSync(directory);
        const configPath = path.join(directory, 'config.json'), webDbPath = path.join(directory, 'web.db');
        fs.writeFileSync(configPath, JSON.stringify({APP_PROJECT_DIR: [path.join(directory, 'projects')]})); fs.writeFileSync(webDbPath, 'fixture');
        return {directory, configPath, webDbPath};
      }, initApp: async request => {assert.deepEqual(request, {flavor: 'lceda', mode: 'OFFLINE'}); return host;}};
    }, ...(options.loadNever ? {loadTimeoutMs: 15} : {})};
  return Object.assign(f, {input, app, ipcMain, host,
    cleanup: () => {assert.ok(root.startsWith(path.join(os.tmpdir(), 'owned-extension-ui-'))); fs.rmSync(root, {recursive: true, force: true});}});
}

test('UI arguments require an explicit visible action and reject code/module/project/permission inputs', () => {
  const base = ['--runtime-root', 'D:\\runtime', '--run-root', 'D:\\run', '--open-isolated-extension-ui'];
  assert.deepEqual(parseExtensionUiArguments(base), {runtimeRoot: 'D:\\runtime', runRoot: 'D:\\run'});
  for (const args of [base.slice(0, -1), [...base, '--code', 'anything'], [...base, '--module', 'D:\\other.cjs'],
    [...base, '--permission', 'true'], [...base, '--project', 'D:\\source.eprj3'], [...base, '--open-isolated-extension-ui']])
    assert.throws(() => parseExtensionUiArguments(args));
});

test('isolated native shell profile has a usable Desktop before a child is started without changing caller paths', {skip: !windows}, () => {
  const f = fixture(), callerProfile = process.env.USERPROFILE, callerHome = process.env.HOME;
  try {
    const expected = path.join(f.root, 'home', 'Desktop');
    assert.equal(fs.existsSync(expected), false);
    const desktop = prepareOwnedUiProfileDesktop(f.root, f.input.env);
    // This child is plain Node, not Electron/EDA or a native file dialog.
    const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({cwd:process.cwd(),profile:process.env.USERPROFILE}))'],
      {cwd: desktop, env: {...process.env, ...f.input.env}, encoding: 'utf8', windowsHide: true});
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), {cwd: expected, profile: path.join(f.root, 'home')});
    assert.equal(process.env.USERPROFILE, callerProfile); assert.equal(process.env.HOME, callerHome);
    assert.equal(fs.existsSync(path.join(f.root, 'desktop', 'Desktop')), false);
    assert.throws(() => prepareOwnedUiProfileDesktop(f.root, f.input.env), /EEXIST/);
  } finally {f.cleanup();}
});

test('native shell fallback refuses another profile and existing redirected Desktop without modifying the outside directory', {skip: !windows}, () => {
  const f = fixture(), outside = fixture();
  try {
    assert.throws(() => prepareOwnedUiProfileDesktop(f.root, {...f.input.env, USERPROFILE: outside.input.env.USERPROFILE}), /isolated USERPROFILE/);
    assert.equal(fs.existsSync(path.join(outside.root, 'home', 'Desktop')), false);
    assert.equal(fs.existsSync(path.join(f.root, 'home', 'Desktop')), false);
    const link = path.join(f.root, 'home', 'Desktop');
    fs.symlinkSync(path.join(outside.root, 'home'), link, 'junction');
    assert.throws(() => prepareOwnedUiProfileDesktop(f.root, f.input.env), /EEXIST/);
    assert.deepEqual(fs.readdirSync(path.join(outside.root, 'home')), []);
    fs.unlinkSync(link);
  } finally {f.cleanup(); outside.cleanup();}
});

test('launch record write failure retains supervision until manual child close', async () => {
  const child = Object.assign(new EventEmitter(), {pid: 1234});
  let settled = false;
  const result = superviseVisibleUiChild(child, () => {
    assert.equal(child.listenerCount('error'), 1); assert.equal(child.listenerCount('close'), 1);
    throw Error('simulated launch write failure');
  }).finally(() => {settled = true;});
  await turn(); assert.equal(settled, false);
  child.emit('close', 0, null);
  assert.deepEqual(await result, {exit: {code: 0, signal: null}, launch_record_error: 'simulated launch write failure'});
  assert.equal(child.listenerCount('error'), 0);
});

test('record write and child errors are both retained without releasing supervision before close', async () => {
  const child = Object.assign(new EventEmitter(), {pid: undefined});
  let settled = false;
  const result = superviseVisibleUiChild(child, () => {throw Error('simulated disk full');}).finally(() => {settled = true;});
  child.emit('error', Error('simulated spawn failure'));
  await turn(); assert.equal(settled, false);
  child.emit('close', -4058, null);
  assert.deepEqual(await result, {exit: {code: -4058, signal: null}, launch_record_error: 'simulated disk full', child_error: 'simulated spawn failure'});
});

test('even a synchronous close during launch recording is observed', async () => {
  const child = Object.assign(new EventEmitter(), {pid: 1234});
  const result = superviseVisibleUiChild(child, () => {child.emit('close', 7, null);});
  assert.deepEqual(await result, {exit: {code: 7, signal: null}});
});

test('visible UI validates every path before vendor load, remains open, binds only owned IPC and disposes on manual close', {skip: !windows}, async () => {
  const f = fixture();
  try {
    let settled = false;
    const serving = serveOwnedExtensionUi(f.input, f.report).finally(() => {settled = true;});
    await turn();
    assert.equal(settled, false); assert.equal(f.loaded, true); assert.equal(f.windowOptions.show, true);
    assert.equal(f.report.state, 'ui-awaiting-manual-interaction'); assert.equal(f.report.manual_permission, 'unknown');
    assert.equal(f.report.extension_manager, 'unknown'); assert.equal(f.report.automatic_design_operations, 'not-run');
    assert.deepEqual(f.report.electron_paths, f.paths);
    const ready = JSON.parse(fs.readFileSync(path.join(f.root, 'extension-ui-ready.json'), 'utf8'));
    assert.equal(ready.engineering_verified, false); assert.equal(ready.full_d_drive_isolation_proven, false);
    for (const [channel, expected] of [['getWinId', 8], ['getSessionId', f.report.session_id]]) {
      const owned = {sender: {id: 9}}, foreign = {sender: {id: 99}};
      f.ipcMain.emit(channel, owned); f.ipcMain.emit(channel, foreign);
      assert.equal(owned.returnValue, expected); assert.equal(foreign.returnValue, null);
    }
    assert.equal(f.ipcMain.listenerCount('cliResult'), 0);
    assert.equal(f.host.globalRuntimeProfile.globalActiveWindowId, 8);
    f.window.close(); await serving;
    assert.equal(f.report.state, 'closed-and-disposed'); assert.equal(f.report.active_after_dispose, false);
    assert.equal(f.disposed, 1); assert.equal(f.quits, 0);
    assert.deepEqual(f.host.globalRuntimeProfile.globalWindowsMap, {});
    assert.equal(f.host.globalRuntimeProfile.globalActiveWindowId, null);
    assert.equal(f.ipcMain.listenerCount('getWinId'), 0); assert.equal(f.ipcMain.listenerCount('getSessionId'), 0);
    assert.equal(f.app.listenerCount('before-quit'), 0); assert.equal(f.app.listenerCount('window-all-closed'), 0);
  } finally {f.cleanup();}
});

test('missing consent, reused data, wrong OS home or occupied IPC never initialize vendor', {skip: !windows}, async () => {
  for (const mutate of [f => {delete f.input.env.EDA_OWNED_UI_CONSENT;},
    f => fs.mkdirSync(path.join(f.root, 'documents', 'LCEDA-Pro')),
    f => {f.input.home = 'C:\\Users\\normal';}, f => f.ipcMain.on('getWinId', () => {})]) {
    const f = fixture();
    try {mutate(f); await assert.rejects(serveOwnedExtensionUi(f.input, f.report)); assert.equal(f.loaded, false); assert.equal(f.created, 0);}
    finally {f.cleanup();}
  }
});

test('online host, escaped business path and non-client origin fail before window creation; reused host is not disposed', {skip: !windows}, async () => {
  for (const options of [{online: true}, {escapedHost: true}, {url: 'https://example.com/editor'}, {reused: true}]) {
    const f = fixture(options);
    try {await assert.rejects(serveOwnedExtensionUi(f.input, f.report)); assert.equal(f.created, 0);
      assert.equal(f.disposed, options.reused ? 0 : 1); assert.equal(f.report.state, 'failed');}
    finally {f.cleanup();}
  }
});

test('load error/deadline clean up owned window and IPC, retaining both load and disposal failures', {skip: !windows}, async () => {
  for (const options of [{loadError: true}, {loadNever: true}, {loadError: true, disposeError: true}]) {
    const f = fixture(options);
    try {await assert.rejects(serveOwnedExtensionUi(f.input, f.report), /load/);
      assert.equal(f.window.isDestroyed(), true); assert.equal(f.disposed, 1);
      assert.equal(f.ipcMain.listenerCount('getWinId'), 0); assert.deepEqual(f.host.globalRuntimeProfile.globalWindowsMap, {});
      assert.equal(fs.existsSync(path.join(f.root, 'extension-ui-ready.json')), false);
      if (options.disposeError) assert.equal(f.report.dispose_error, 'dispose failure');}
    finally {f.cleanup();}
  }
});

test('renderer crash remains failed; normal app quit is deferred until user-window close and disposal', {skip: !windows}, async () => {
  for (const crash of [true, false]) {
    const f = fixture();
    try {const serving = serveOwnedExtensionUi(f.input, f.report); await turn();
      if (crash) {f.window.webContents.emit('render-process-gone'); await assert.rejects(serving, /renderer/); assert.equal(f.report.state, 'failed');}
      else {let prevented = false; f.app.emit('before-quit', {preventDefault() {prevented = true;}}); await serving;
        assert.equal(prevented, true); assert.equal(f.report.state, 'closed-and-disposed');}
      assert.equal(f.disposed, 1); assert.equal(f.window.isDestroyed(), true); assert.equal(f.quits, 0);
    } finally {f.cleanup();}
  }
});

test('bootstrap-compatible UI entry rejects a replaced module path before requiring Electron', {skip: !windows}, async () => {
  const f = fixture(), oldRoot = process.env.EDA_OWNED_PROBE_ROOT, oldModule = process.env.EDA_OWNED_PROBE_MODULE;
  try {process.env.EDA_OWNED_PROBE_ROOT = f.root; process.env.EDA_OWNED_PROBE_MODULE = path.join(f.root, 'untrusted.cjs');
    await assert.rejects(runOwnedHostProbe(), /Fixed UI module identity mismatch/); assert.equal(f.loaded, false);}
  finally {if (oldRoot === undefined) delete process.env.EDA_OWNED_PROBE_ROOT; else process.env.EDA_OWNED_PROBE_ROOT = oldRoot;
    if (oldModule === undefined) delete process.env.EDA_OWNED_PROBE_MODULE; else process.env.EDA_OWNED_PROBE_MODULE = oldModule; f.cleanup();}
});

test('launcher refuses an overlapping output without spawning or creating it', {skip: !windows}, async () => {
  const f = fixture();
  try {const output = path.join(f.root, 'inside-runtime');
    await assert.rejects(launchOwnedExtensionUi({runtimeRoot: f.root, runRoot: output}), /overlap/);
    assert.equal(fs.existsSync(output), false);}
  finally {f.cleanup();}
});
