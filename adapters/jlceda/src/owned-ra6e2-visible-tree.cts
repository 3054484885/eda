/** Keep the reviewed RA6E2 copy open for native project-tree observation. */
import fs = require('node:fs');
import path = require('node:path');
import os = require('node:os');
import crypto = require('node:crypto');
import * as guard from './owned-host-probe.cjs';
import {COLD_RA6E2, assertColdInventory, assertColdManifest} from './owned-ra6e2-cold-open.cjs';

const digest = (input: Buffer|string) => crypto.createHash('sha256').update(input).digest('hex');
const runPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export function assertVisibleTreeLaunch(env: NodeJS.ProcessEnv) {
  const run_id = env.EDA_VIEW_RUN_ID ?? '';
  if (!runPattern.test(run_id) || env.EDA_VIEW_OPERATION !== 'readback' ||
      ['EDA_VIEW_LIVE_EVENTS', 'EDA_VIEW_DOCUMENT_SOURCE', 'EDA_VIEW_PROJECT_ARCHIVE', 'EDA_VIEW_IMPORT_NAME']
        .some(key => env[key] !== undefined))
    throw Error('Expected standalone native project-tree observation');
  return run_id;
}

export function assertVisibleEditorUrl(value: string) {
  const url = new URL(value);
  if (url.origin !== 'https://client' || url.pathname !== '/editor' || url.username || url.password)
    throw Error('Unexpected owned editor URL');
}

export async function runOwnedHostProbe() {
  const env = process.env;
  const run_id = assertVisibleTreeLaunch(env);
  const root = guard.assertOwnedRoot(env.EDA_VIEW_ROOT ?? '');
  const {app, protocol, BrowserWindow, ipcMain} = require('electron');
  const host_session_id = crypto.randomUUID();
  const log = guard.assertContained(root, path.join(root, 'ra6e2-visible-tree.jsonl'));
  fs.closeSync(fs.openSync(log, 'wx'));
  const record = (step: string, detail: object = {}) => fs.appendFileSync(log,
    JSON.stringify({step, run_id, host_session_id, pid: process.pid, ...detail}) + '\n', 'utf8');
  let progressFailure: unknown;
  const progress = (step: string) => { try { record(step); } catch (error) { progressFailure ??= error; } };
  try {
    const engine = fs.realpathSync.native(env.EDA_VIEW_ENGINE ?? '');
    if (!/^D:\\/iu.test(engine) || digest(fs.readFileSync(engine)) !== guard.ENGINE_SHA256)
      throw Error('Unexpected owned engine');
    const base = guard.assertContained(root, path.join(root, 'input', 'project'));
    const inventoryPath = guard.assertContained(root, path.join(root, 'preflight-inventory.json'));
    const inventory = assertColdInventory(JSON.parse(fs.readFileSync(inventoryPath, 'utf8')));
    for (const row of inventory) {
      const file = guard.assertContained(base, path.join(base, ...row.path.split('/')));
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size !== row.bytes || digest(fs.readFileSync(file)) !== row.sha256)
        throw Error('Native tree copied file identity mismatch');
    }
    const manifest = guard.assertContained(base, path.join(base, COLD_RA6E2.name));
    assertColdManifest({name: env.EDA_VIEW_MANIFEST_NAME, sha: env.EDA_VIEW_MANIFEST_SHA256}, fs.readFileSync(manifest));
    const project_uuid = digest(base);
    if (project_uuid !== env.EDA_VIEW_PROJECT_UUID) throw Error('Supervisor project UUID mismatch');
    record('input-bound', {project_uuid, manifest_sha256: COLD_RA6E2.manifestSha,
      inventory_receipt_sha256: COLD_RA6E2.inventorySha, file_count: inventory.length});

    const expected = guard.configurePaths(app, root);
    guard.verifyOwnedOsPaths(root, os.homedir(), os.tmpdir(), env);
    guard.configureOfflineSchemes(app, protocol);
    app.on('window-all-closed', () => {});
    const vendor = require(engine);
    const init = await vendor.initDataDirectory({flavor: 'lceda'});
    for (const key of ['directory', 'configPath', 'webDbPath']) guard.assertContained(expected.documents!, init[key]);
    guard.checkConfigPaths(root, JSON.parse(fs.readFileSync(init.configPath, 'utf8')));
    await app.whenReady();
    guard.readElectronPathState(app, root, expected);
    const host = await vendor.initApp({flavor: 'lceda', mode: 'OFFLINE'});
    const observation = await guard.inspectHost(root, host, async () => {
      if (progressFailure !== undefined) throw progressFailure;
      const url = host.startURL(manifest);
      assertVisibleEditorUrl(url);
      const win = new BrowserWindow({show: false, width: 1350, height: 820, webPreferences: host.editorWebPreferences()});
      const wc = win.webContents, window_id = win.id, renderer_id = wc.id;
      const context = {project_uuid, window_id, renderer_id};
      const sessionIdentity = (event: any) => { event.returnValue = event.sender === wc ? host_session_id : null; };
      const windowIdentity = (event: any) => { event.returnValue = event.sender === wc ? window_id : null; };
      const denyDownload = (event: any, _item: unknown, contents: unknown) => { if (contents === wc) event.preventDefault(); };
      const downloadSession = wc.session;
      if (ipcMain.listenerCount('getSessionId') || ipcMain.listenerCount('getWinId')) {
        win.destroy();
        throw Error('Window identity channel already owned');
      }
      ipcMain.on('getSessionId', sessionIdentity);
      ipcMain.on('getWinId', windowIdentity);
      downloadSession.on('will-download', denyDownload);
      const closed = new Promise<void>(resolve => win.once('closed', resolve));
      let rendererExit: string|undefined;
      wc.once('render-process-gone', (_event: unknown, details: {reason: string}) => {
        rendererExit = details.reason;
        if (!win.isDestroyed()) win.destroy();
      });
      try {
        host.globalRuntimeProfile.globalWindowsMap[window_id] = host.createWindowProfileItem({win, initLanguage: 'zh-cn', initURL: url});
        host.globalRuntimeProfile.globalActiveWindowId = window_id;
        await win.loadURL(url);
        assertVisibleEditorUrl(wc.getURL());
        win.show(); win.focus();
        record('window-visible', context);
        await closed;
        if (rendererExit !== undefined) throw Error(`Editor renderer exited before window close: ${rendererExit}`);
        record('window-closed', context);
      } finally {
        downloadSession.removeListener('will-download', denyDownload);
        ipcMain.removeListener('getSessionId', sessionIdentity);
        ipcMain.removeListener('getWinId', windowIdentity);
        if (!win.isDestroyed()) win.destroy();
        delete host.globalRuntimeProfile.globalWindowsMap[window_id];
      }
    }, progress);
    if (progressFailure !== undefined) throw progressFailure;
    record('host-disposed', {active_after_dispose: observation.active_after_dispose});
    record('visible-tree-session-completed', {project_uuid, board_uuid: COLD_RA6E2.board,
      page_confirmation: 'external-observation-required', design_write: 'not-invoked-by-adapter', enet_export: 'not-run',
      source_revision_verified: false, engineering_verified: false, migration_authorized: false});
    app.quit();
  } catch (error) {
    try { record('failed', {message: error instanceof Error ? error.message : String(error)}); } catch { /* preserve primary */ }
    throw error;
  }
}
