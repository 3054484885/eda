/** Keep the reviewed RA6E2 copy open for native project-tree observation. */
import fs = require('node:fs');
import path = require('node:path');
import os = require('node:os');
import crypto = require('node:crypto');
import * as guard from './owned-host-probe.cjs';
import {COLD_RA6E2, assertColdInventory, assertColdManifest, assertColdTab} from './owned-ra6e2-cold-open.cjs';
import {setTimeout as delay} from 'node:timers/promises';
import {enetFailures, activeReadbackSide, buildRa6e2ActiveReadbackScript, buildRa6e2H2OpenReadbackScript, invokeRa6e2ActiveReadback} from './owned-ra6e2-active-readback.cjs';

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
  const enetDiagnostic = env.EDA_VIEW_CAPTURE_ACTIVE === 'enet-file';
  const hostOpensPcb = env.EDA_VIEW_CAPTURE_ACTIVE === 'h2-model-open';
  const h2Model = env.EDA_VIEW_CAPTURE_ACTIVE === 'h2-model' || hostOpensPcb;
  const activeMode = env.EDA_VIEW_CAPTURE_ACTIVE === '1' || enetDiagnostic || h2Model;
  const captureSides = h2Model ? (['pcb'] as const) : activeReadbackSide;
  if (env.EDA_VIEW_CAPTURE_ACTIVE !== undefined && !activeMode) throw Error('Invalid active readback opt-in');
  const outcomes = {schematic:'not-requested',pcb:'not-requested'};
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
        if (activeMode) {
          const markers = Object.fromEntries(captureSides.map(side => [side,
            guard.assertContained(root,path.join(root,`capture-${side}.request`))]));
          for (const marker of Object.values(markers)) {
            try { fs.lstatSync(marker); throw Error('Active readback marker predates arming'); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          }
          record('active-readback-armed', {...context,markers:captureSides.map(side=>`capture-${side}.request`)});
          const deadline = Date.now() + 180_000;
          const capturedTabs: Partial<Record<typeof activeReadbackSide[number],string>> = {};
          while (!win.isDestroyed() && Date.now() < deadline) {
            for (const side of captureSides) {
              if (win.isDestroyed() || outcomes[side] !== 'not-requested') continue;
              const marker = markers[side]!;
              let stat: fs.Stats;
              try { stat = fs.lstatSync(marker); }
              catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
              outcomes[side] = 'not-verified'; // consume one attempt even for a rejected request
              record('active-readback-attempt',{...context,side});
              try {
                if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 0 || !stat.birthtimeMs ||
                    stat.birthtimeMs < deadline - 180_000 - 1000) throw Error('Invalid active readback marker');
                // No arguments come from the marker. It grants one sample of the already active document.
                guard.assertContained(root,marker);
                const capture = await invokeRa6e2ActiveReadback(ipcMain,wc,host,host_session_id,
                  hostOpensPcb ? await buildRa6e2H2OpenReadbackScript(project_uuid) :
                    await buildRa6e2ActiveReadbackScript(project_uuid,side,enetDiagnostic,h2Model),assertVisibleEditorUrl,enetDiagnostic);
                const result = capture.response as Record<string,any>;
                const distinct = capturedTabs[side === 'pcb' ? 'schematic' : 'pcb'];
                const before = assertColdTab(side,project_uuid,result.before,distinct);
                const after = assertColdTab(side,project_uuid,result.after,distinct);
                const board_identity = result.before?.board_identity;
                if (before.tab_id !== after.tab_id || result.before?.board_uuid !== COLD_RA6E2.board ||
                    result.after?.board_uuid !== COLD_RA6E2.board || board_identity !== result.after?.board_identity ||
                    !['host-board-uuid','manifest-bound-host-board-uuid-unavailable'].includes(board_identity))
                  throw Error('Active RA6E2 context receipt inconsistent');
                if (enetDiagnostic) {
                  const value = result.value;
                  if (result.scope !== 'active-jlceda-enet-file-diagnostic' || !value ||
                      !['export','byte-read'].includes(value.phase)) throw Error('Invalid ENET diagnostic');
                  capturedTabs[side] = before.tab_id;
                  const receipt = {...context,...before,side,board_identity,invocation_id:capture.invocation_id,phase:value.phase};
                  if (enetFailures.includes(value.status) && !Object.hasOwn(value,'file')) {
                    outcomes[side] = 'diagnostic-only';
                    record('enet-file-diagnostic',{...receipt,status:value.status});
                    continue;
                  }
                  if (value.status !== 'file-read' || value.phase !== 'byte-read' || value.file?.tab_id !== before.tab_id)
                    throw Error('Invalid ENET File envelope');
                  const {sealActiveEnet} = await import('./seal-active-enet.js');
                  try {
                    const sealed = sealActiveEnet(root,{side,project_uuid,document_uuid:side === 'schematic' ? COLD_RA6E2.schematic : COLD_RA6E2.pcb},
                      {run_id,host_session_id,invocation_id:capture.invocation_id},value.file);
                    outcomes[side] = 'file-sealed';
                    record('enet-file-diagnostic',{...receipt,status:'file-sealed',file:sealed});
                  } catch {
                    outcomes[side] = 'not-sealed';
                    record('enet-file-diagnostic',{...receipt,status:'seal-rejected'});
                  }
                  continue;
                }
                if (h2Model) {
                  const v = result.value;
                  if (result.scope !== 'pcb-h2-model-observation' || v?.schema_version !== 1 ||
                      v.kind !== 'ra6e2-h2-model-observation' || v.designator !== 'H2' ||
                      v.component_primitive_id !== '6e70fceab5db871c' || v.model_bytes !== 'unknown' ||
                      v.source_revision_verified !== false || v.engineering_verified !== false ||
                      v.migration_authorized !== false) throw Error('Invalid H2 model diagnostic');
                } else if (side === 'schematic') {
                  if (result.scope !== 'project-level-jlceda-text' || typeof result.value !== 'string' ||
                      !result.value.trim()) throw Error('Missing project-level JLCEDA text');
                } else if (result.scope !== 'pcb-u1-h2-pad-observations' || result.value?.project_uuid !== project_uuid ||
                    result.value?.pcb_uuid !== COLD_RA6E2.pcb || result.value?.tab_id !== before.tab_id ||
                    result.value?.engineering_verified !== false || !Array.isArray(result.value?.components) ||
                    result.value.components.length !== 2 || result.value.components.some((c:any,i:number) =>
                      c?.designator !== ['U1','H2'][i] || !Array.isArray(c.pads) || !c.pads.length)) {
                  throw Error('Missing U1/H2 raw PCB pad observations');
                }
                const name = h2Model ? 'ra6e2-h2-model-observation.json' : side === 'schematic' ? 'ra6e2-active-schematic-jlceda.json' : 'ra6e2-active-pcb-pads.json';
                const file = guard.assertContained(root,path.join(root,name));
                const bytes = Buffer.from(capture.response_json,'utf8');
                fs.writeFileSync(file,bytes,{flag:'wx'});
                if (!fs.readFileSync(file).equals(bytes)) throw Error('Active RA6E2 capture readback mismatch');
                capturedTabs[side] = before.tab_id;
                record('active-readback-captured',{...context,...before,side,board_identity,scope:result.scope,
                  invocation_id:capture.invocation_id,call_source_sha256:capture.call_source_sha256,capture:{name,byte_length:bytes.length,sha256:digest(bytes)},
                  value_sha256:side === 'schematic' ? digest(result.value) : null});
                outcomes[side] = 'captured';
              } catch (error) {
                record('active-readback-unavailable',{...context,side,message:enetDiagnostic ? 'context-or-transport-unverified' : (error instanceof Error ? error.message : String(error))});
              }
            }
            if (captureSides.every(side=>outcomes[side] !== 'not-requested')) break;
            if (!win.isDestroyed()) await delay(200);
          }
          record('active-readback-disarmed',{...context,outcomes});
        }
        if (hostOpensPcb && !win.isDestroyed()) win.close();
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
      page_confirmation: hostOpensPcb ? (outcomes.pcb === 'captured' ? 'host-open-and-active-tab-readback' : 'not-verified') : 'external-observation-required', design_write: 'not-invoked-by-adapter', enet_export: enetDiagnostic ? 'diagnostic-attempt-mode' : 'not-run',
      ...(activeMode ? {active_readback:outcomes} : {}),
      source_revision_verified: false, engineering_verified: false, migration_authorized: false});
    app.quit();
  } catch (error) {
    try { record('failed', {message: error instanceof Error ? error.message : String(error)}); } catch { /* preserve primary */ }
    throw error;
  }
}
