import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {createHash, randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {parseExtensionUiArguments, launchOwnedExtensionUi, superviseVisibleUiChild, prepareOwnedUiProfileDesktop, validateUiStoppedCensus} from '../build/owned-extension-ui-launcher.js';
const require = createRequire(import.meta.url);
const {serveOwnedExtensionUi, newUiObservation, UI_CONSENT, runOwnedHostProbe, readUiProfileParent, validateUiObservationRoot} = require('../build/owned-extension-ui.cjs');
const {PATH_NAMES, ENGINE_SHA256} = require('../build/owned-host-probe.cjs');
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
    constructor(config) {super(); this.contents = Object.assign(new EventEmitter(), {id: 9});
      Object.defineProperty(this, 'id', {get: () => {if (options.destroyedGetters && this.destroyed) throw Error('Object has been destroyed'); return 8;}});
      Object.defineProperty(this, 'webContents', {get: () => {if (options.destroyedGetters && this.destroyed) throw Error('Object has been destroyed'); return this.contents;}});
      if (options.cleanupError) this.contents.removeListener = () => {throw Error('renderer listener cleanup failure');};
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
        const directory = path.join(root, 'documents', 'LCEDA-Pro'); if (!options.existingData) fs.mkdirSync(directory);
        const configPath = path.join(directory, 'config.json'), webDbPath = path.join(directory, 'database', 'web.db');
        if (!options.existingData) {fs.mkdirSync(path.dirname(webDbPath));fs.writeFileSync(configPath, JSON.stringify({APP_PROJECT_DIR: [path.join(directory, 'projects')]})); fs.writeFileSync(webDbPath, 'fixture');}
        return {directory, configPath, webDbPath};
      }, initApp: async request => {assert.deepEqual(request, {flavor: 'lceda', mode: 'OFFLINE'}); return host;}};
    }, ...(options.loadNever ? {loadTimeoutMs: 15} : {})};
  return Object.assign(f, {input, app, ipcMain, host,
    cleanup: () => {assert.ok(root.startsWith(path.join(os.tmpdir(), 'owned-extension-ui-'))); fs.rmSync(root, {recursive: true, force: true});}});
}

function profileFixture() {
  const f = fixture({existingData:true}), data = path.join(f.root, 'documents', 'LCEDA-Pro');
  const business = {APP_BASE_DIR:data,APP_PROJECT_DIR:path.join(data,'projects'),APP_LIB_DIR:path.join(data,'libraries'),
    APP_EXAMPLE_PROJECT_DIR:path.join(data,'example-projects'),APP_CONFIG:path.join(data,'config.json'),
    APP_WEB_DB:path.join(data,'database','web.db'),APP_LOGS_DIR:path.join(data,'logs')};
  for (const [key, value] of Object.entries(business)) {
    f.host[key]=value;
    fs.mkdirSync(key==='APP_CONFIG'||key==='APP_WEB_DB'?path.dirname(value):value,{recursive:true});
  }
  fs.mkdirSync(path.join(f.root,'home','Desktop'));
  fs.writeFileSync(business.APP_CONFIG,JSON.stringify({APP_PROJECT_DIR:[business.APP_PROJECT_DIR]}));
  fs.writeFileSync(business.APP_WEB_DB,'existing-private-profile-db');
  const paths=Object.fromEntries(PATH_NAMES.map(name=>[name,path.join(f.root,name)]));
  const runtime=f.root+'-runtime', oldModule='a'.repeat(64);
  const launch={pid:12345,root:f.root,runtime,visible_ui_requested:true,
    identities:{engine:ENGINE_SHA256,ui_module:oldModule},path_environment:{...f.input.env}};
  const ready={kind:'owned-extension-ui-observation',state:'ui-awaiting-manual-interaction',pid:12345,
    engineering_verified:false,engine_sha256:ENGINE_SHA256,ui_module_sha256:oldModule,paths,electron_paths:paths,
    data_initialization:{directory:data,configPath:business.APP_CONFIG,webDbPath:business.APP_WEB_DB},mode:{mode:'OFFLINE'},business_paths:business};
  fs.writeFileSync(path.join(f.root,'launch.json'),JSON.stringify(launch));
  fs.writeFileSync(path.join(f.root,'extension-ui-ready.json'),JSON.stringify(ready));
  const observationRoot=path.join(f.root,'ui-reopens',randomUUID());fs.mkdirSync(observationRoot,{recursive:true});
  return Object.assign(f,{runtime,launch,ready,business,observationRoot});
}

test('UI arguments require an explicit visible action and reject code/module/project/permission inputs', () => {
  const base = ['--runtime-root', 'D:\\runtime', '--run-root', 'D:\\run', '--open-isolated-extension-ui'];
  assert.deepEqual(parseExtensionUiArguments(base), {runtimeRoot: 'D:\\runtime', runRoot: 'D:\\run'});
  assert.deepEqual(parseExtensionUiArguments([...base,'--reopen-stopped-profile']),{runtimeRoot:'D:\\runtime',runRoot:'D:\\run',reopenStoppedProfile:true});
  for (const args of [base.slice(0, -1), [...base, '--code', 'anything'], [...base, '--module', 'D:\\other.cjs'],
    [...base, '--permission', 'true'], [...base, '--project', 'D:\\source.eprj3'], [...base, '--open-isolated-extension-ui']])
    assert.throws(() => parseExtensionUiArguments(args));
});

test('stopped profile parent binds exact old launch/ready/config bytes without inventing previous exit or current module identity', {skip:!windows}, async()=>{
  const f=profileFixture();
  try{
    const parent=await readUiProfileParent(f.root,f.runtime),sha=name=>createHash('sha256').update(fs.readFileSync(path.join(f.root,name))).digest('hex');
    assert.equal(parent.previous_pid,12345);assert.equal(parent.previous_exit,'unknown');assert.equal(parent.previous_ui_module_sha256,'a'.repeat(64));
    assert.equal(parent.launch_sha256,sha('launch.json'));assert.equal(parent.ready_sha256,sha('extension-ui-ready.json'));
    assert.equal(parent.config_sha256,sha('documents/LCEDA-Pro/config.json'));
    assert.equal(fs.existsSync(path.join(f.root,'extension-ui-result.json')),false);
    assert.equal(fs.existsSync(path.join(f.root,'extension-ui-supervisor.json')),false);
    const desktop=prepareOwnedUiProfileDesktop(f.root,f.input.env,true);assert.equal(desktop,path.join(f.root,'home','Desktop'));
  }finally{f.cleanup();}
});

test('profile reuse rejects missing paths, escaped config, wrong old PID/module and duplicate decoded JSON members', {skip:!windows}, async()=>{
  const cases=[f=>fs.rmSync(f.business.APP_WEB_DB),f=>fs.rmdirSync(path.join(f.root,'sessionData')),
    f=>fs.writeFileSync(f.business.APP_CONFIG,JSON.stringify({APP_PROJECT_DIR:['C:\\outside']})),
    f=>fs.writeFileSync(path.join(f.root,'extension-ui-ready.json'),JSON.stringify({...f.ready,pid:12346})),
    f=>fs.writeFileSync(path.join(f.root,'extension-ui-ready.json'),JSON.stringify({...f.ready,ui_module_sha256:'b'.repeat(64)})),
    f=>fs.writeFileSync(path.join(f.root,'launch.json'),JSON.stringify(f.launch).replace('"pid":12345','"pid":12345,"p\\u0069d":12345')),
    f=>fs.writeFileSync(path.join(f.root,'launch.json'),'\ufeff'+JSON.stringify(f.launch))];
  for(const mutate of cases){const f=profileFixture();try{mutate(f);await assert.rejects(readUiProfileParent(f.root,f.runtime));assert.equal(f.loaded,false);}finally{f.cleanup();}}
});

test('profile reuse output must be a canonical new direct UUID child and cannot overwrite an existing observation', {skip:!windows},()=>{
  const f=profileFixture();
  try{
    assert.equal(validateUiObservationRoot(f.root,f.observationRoot),f.observationRoot);
    for(const target of [f.root,path.join(f.root,'home'),path.dirname(f.observationRoot)])assert.throws(()=>validateUiObservationRoot(f.root,target));
    fs.writeFileSync(path.join(f.observationRoot,'extension-ui-ready.json'),'old');
    assert.throws(()=>validateUiObservationRoot(f.root,f.observationRoot),/unexpected|existing/);
  }finally{f.cleanup();}
});

test('any observed prior PID including reuse and malformed/unknown census refuses reopen',()=>{
  assert.deepEqual(validateUiStoppedCensus([]),[]);
  for(const value of [[12345],[999],null,{},[0],['12345'],[false]])assert.throws(()=>validateUiStoppedCensus(value));
});

test('reopened UI uses original profile paths and new observation only, leaving missing original exits missing', {skip:!windows},async()=>{
  const f=profileFixture();
  try{
    const parent=await readUiProfileParent(f.root,f.runtime),originalLaunch=fs.readFileSync(path.join(f.root,'launch.json')),
      originalReady=fs.readFileSync(path.join(f.root,'extension-ui-ready.json')),originalConfig=fs.readFileSync(f.business.APP_CONFIG);
    const serving=serveOwnedExtensionUi({...f.input,observationRoot:f.observationRoot,profileReuse:parent},f.report);await turn();
    assert.equal(f.windowOptions.show,true);assert.equal(f.report.profile_reused,true);assert.equal(f.report.previous_exit,'unknown');
    assert.equal(f.report.source_fresh_process_verified,false);assert.equal(f.report.paths.home,path.join(f.root,'home'));
    assert.equal(fs.existsSync(path.join(f.observationRoot,'extension-ui-ready.json')),true);
    f.window.close();await serving;
    assert.equal(f.report.active_after_dispose,false);assert.deepEqual(fs.readFileSync(path.join(f.root,'launch.json')),originalLaunch);
    assert.deepEqual(fs.readFileSync(path.join(f.root,'extension-ui-ready.json')),originalReady);assert.deepEqual(fs.readFileSync(f.business.APP_CONFIG),originalConfig);
    assert.equal(fs.existsSync(path.join(f.root,'extension-ui-result.json')),false);assert.equal(fs.existsSync(path.join(f.root,'extension-ui-supervisor.json')),false);
    assert.equal(f.report.engineering_verified,false);
  }finally{f.cleanup();}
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
    assert.equal(ready.session_id,null);assert.equal(ready.cli_session_registered,false);
    assert.match(ready.ui_observation_id,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
    for (const [channel, expected] of [['getWinId', 8], ['getSessionId', null]]) {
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

test('embedded UI observation UUID is never exposed as an official session, including spoofed or missing senders and reused profiles', {skip:!windows},async()=>{
  for(const reused of [false,true]){
    const f=reused?profileFixture():fixture();
    try{
      const originalReady=reused?fs.readFileSync(path.join(f.root,'extension-ui-ready.json')):undefined;
      const options=reused?{...f.input,observationRoot:f.observationRoot,profileReuse:await readUiProfileParent(f.root,f.runtime)}:f.input;
      const serving=serveOwnedExtensionUi(options,f.report);await turn();
      const observed=f.report.ui_observation_id;assert.equal(typeof observed,'string');
      for(const event of [{sender:{id:9}},{sender:{id:99}},{sender:{id:9},sessionId:observed},{}, {sender:{}}]){
        f.ipcMain.emit('getSessionId',event);assert.equal(event.returnValue,null);assert.notEqual(event.returnValue,observed);
      }
      const owned={sender:{id:9}},foreign={sender:{id:99}};f.ipcMain.emit('getWinId',owned);f.ipcMain.emit('getWinId',foreign);
      assert.equal(owned.returnValue,8);assert.equal(foreign.returnValue,null);
      assert.equal(f.report.session_id,null);assert.equal(f.report.cli_session_registered,false);
      f.window.close();await serving;assert.equal(f.disposed,1);assert.equal(f.ipcMain.listenerCount('getSessionId'),0);
      if(reused)assert.deepEqual(fs.readFileSync(path.join(f.root,'extension-ui-ready.json')),originalReady);
    }finally{f.cleanup();}
  }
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

test('normal native close tolerates destroyed Electron property getters by using cached IDs and contents', {skip: !windows}, async () => {
  const f=fixture({destroyedGetters:true});
  try {
    const serving=serveOwnedExtensionUi(f.input,f.report);await turn();f.window.close();
    assert.throws(()=>f.window.id,/Object has been destroyed/);assert.throws(()=>f.window.webContents,/Object has been destroyed/);
    await serving;assert.equal(f.report.state,'closed-and-disposed');assert.equal(f.report.active_after_dispose,false);
    assert.equal(f.disposed,1);assert.deepEqual(f.host.globalRuntimeProfile.globalWindowsMap,{});
    assert.equal(f.host.globalRuntimeProfile.globalActiveWindowId,null);assert.equal(f.report.cleanup_errors,undefined);
  }finally{f.cleanup();}
});

test('cleanup failure cannot skip host disposal or hide the original operation failure', {skip: !windows}, async () => {
  for(const loadError of [false,true]) {
    const f=fixture({destroyedGetters:true,cleanupError:true,loadError});
    try {
      const serving=serveOwnedExtensionUi(f.input,f.report);
      const failed=assert.rejects(serving,loadError?/load failure/:/renderer listener cleanup failure/);
      if(!loadError){await turn();f.window.close();}await failed;
      assert.equal(f.disposed,1);assert.equal(f.report.active_after_dispose,false);assert.equal(f.report.state,'failed');
      assert.equal(f.report.error,loadError?'load failure':'renderer listener cleanup failure');
      assert.deepEqual(f.report.cleanup_errors,[{step:'renderer-listener',error:'renderer listener cleanup failure'}]);
      assert.deepEqual(f.host.globalRuntimeProfile.globalWindowsMap,{});assert.equal(f.host.globalRuntimeProfile.globalActiveWindowId,null);
      assert.equal(f.ipcMain.listenerCount('getWinId'),0);assert.equal(f.ipcMain.listenerCount('getSessionId'),0);
      assert.equal(f.app.listenerCount('window-all-closed'),0);
    }finally{f.cleanup();}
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
