/** Visible M4.1 validation window for a supervisor-owned OpenBattery copy. */
import fs = require('node:fs');
import path = require('node:path');
import os = require('node:os');
import net = require('node:net');
import crypto = require('node:crypto');
import {setTimeout as delay} from 'node:timers/promises';
import * as guard from './owned-host-probe.cjs';
import {assertOwnedM41ImportArchive, getOwnedM41ImportFixture} from './owned-m41-import-fixture.cjs';

import {RA6E2_SECOND_PAIR, assertRa6e2SecondPairSource, assertRa6e2SecondPairActiveTab, assertRa6e2SecondPairEnetResponse,
  getRa6e2SingleControl, assertRa6e2SingleControlSource, assertRa6e2SingleControlActiveTab,
  assertRa6e2SingleControlEnetResponse, assertRa6e2SingleControlSealedFile} from './owned-ra6e2-second-pair.cjs';

const cbb = {
  manifest: 'RA6E2-M41-PCB2-Reuse.eprj3',
  sha256: '5f2d59205d1f87af962ac1653987cd71c6e6d3fbd528b66d00649334f269e8e3',
  schematic: 'e6a2528e624140759706b28dea1a71e6', pcb: 'ea7c232c881335e0',
};
const openbattery_schematic_uuid = 'e187997236cb4f72b65467e1c5f6316f';
const openbattery_pcb_uuid = 'f61d39bb179e4f0994d11938c0c3db5e';
const digest = (v: Buffer|string) => crypto.createHash('sha256').update(v).digest('hex');
const object = (v: any) => v !== null && typeof v === 'object' && !Array.isArray(v);
const editorUrl = (v: string) => { const url = new URL(v); return url.origin === 'https://client' && url.pathname === '/editor'; };

const activeDocumentProbe = 'const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();return {uuid:d?.uuid??null,project:d?.parentProjectUuid??null,type:d?.documentType??null,tab:d?.tabId??null};';

/** Open exactly one document through the host API; pin the returned tab. */
export function buildVisibleDocumentOpenScript(project: string, uuid: string, type: 1 | 3) {
  if (!/^[0-9a-f]{64}$/u.test(project) || !/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/u.test(uuid) || (type !== 1 && type !== 3))
    throw Error('Invalid document open identity');
  return `const {project,uuid,type}=${JSON.stringify({project,uuid,type})};
const pm=eda.dmt_Project, editor=eda.dmt_EditorControl;
let projectReady=false;
for (let i=0; i<28; i++) {
  const info=await pm.getCurrentProjectInfo();
  if (info?.uuid != null && info.uuid !== project) throw Error('Document project is not active');
  if (info?.uuid === project && await pm.getReadyState(project) === 'ready') {projectReady=true;break;}
  await new Promise(resolve => setTimeout(resolve, 150));
}
if (!projectReady) throw Error('Expected project did not become active and ready');
const tab=await editor.openDocument(uuid);
if (typeof tab !== 'string' || !tab.trim() || tab.length > 256) throw Error('Document open returned no usable tab');
for (let i=0; i<24; i++) {
  const state=await editor.getDocumentReadyState(tab);
  if (state === 'ready') {
    const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if (d?.uuid === uuid && d.parentProjectUuid === project && d.documentType === type && d.tabId === tab) {
      if (type === 3) {
        const pcb=await eda.dmt_Pcb.getCurrentPcbInfo();
        if (pcb?.uuid !== uuid || pcb.parentProjectUuid !== project || pcb.itemType !== 'PCB')
          throw Error('Opened PCB identity does not match');
      }
      return {uuid,project,type,tab};
    }
  } else if (state !== 'notLoaded' && state !== 'loading') throw Error('Opened document readiness failed');
  await new Promise(resolve => setTimeout(resolve, 150));
}
throw Error('Opened document is not ready and active on the expected tab');`;
}
const visibleRunId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const liveEventBudget = 300_000;

/** A write-only client for the owning supervisor. No result or command is read from the pipe. */
export async function connectVisibleEventStream(runId: string, operation: string) {
  if (process.platform !== 'win32' || !visibleRunId.test(runId) || (!['native-import-save','readback','ra6e2-second-pair-enet','cbb-native-dual-enet'].includes(operation) && !getRa6e2SingleControl(operation)))
    throw Error('Unsupported live visible event stream');
  // The supervisor pipe is input-only: its opposite direction reaches EOF
  // immediately. Keep our write direction open until finish() explicitly ends it.
  const socket = net.createConnection({path:`\\\\.\\pipe\\eda-m41-${runId}`,allowHalfOpen:true});
  let failure: Error | undefined;
  let closing = false;
  const noteFailure = (error: Error) => {failure ??= error;};
  const assertHealthy = () => {if (failure) throw failure;};
  socket.on('error',noteFailure);
  const closed = new Promise<void>(resolve => socket.once('close',() => {
    if (!closing) noteFailure(Error('Live visible event stream closed before completion'));
    resolve();
  }));
  async function bounded<T>(stage: string, work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([work,new Promise<never>((_,reject) => {
        timer=setTimeout(()=>reject(Error(`Live visible event ${stage} timed out`)),10000);
      })]);
    } catch (error) {
      socket.destroy();
      throw error;
    } finally {if (timer) clearTimeout(timer);}
  }
  await bounded('connection',Promise.race([
    new Promise<void>(resolve => socket.once('connect',resolve)),
    closed.then(() => {assertHealthy();throw Error('Live visible event stream is unavailable');}),
  ]));
  assertHealthy();
  return {
    assertHealthy,
    send(line: string) {
      assertHealthy();
      const size=Buffer.byteLength(line,'utf8');
      if (closing || !socket.writable || size>liveEventBudget || socket.writableLength+size>liveEventBudget)
        throw Error('Live visible event stream is not writable within budget');
      socket.write(line,'utf8',error => {if (error) noteFailure(error);});
    },
    async finish() {
      assertHealthy();
      if (closing || !socket.writable) throw Error('Live visible event stream is not writable at finish');
      closing=true;
      await bounded('flush',Promise.race([
        new Promise<void>(resolve => socket.end(resolve)),
        closed.then(() => {throw failure ?? Error('Live visible event stream closed before flush');}),
      ]));
      assertHealthy();
      socket.destroy();
      await bounded('close',closed);
      assertHealthy();
    },
    abort() {socket.destroy();},
  };
}

/** Fixed caller in the owned window; after any timeout the run must stop rather than retry. */
async function invoke(ipc: any, wc: any, host: any, sessionId: string, code: string, maxResultBytes: number, deadlineMs: 10_000 | 18_000 = 10_000, includeReplyDiagnostics = true) {
  if (wc.isDestroyed() || !editorUrl(wc.getURL())) throw Error('Owned editor is not active');
  const invocationId = crypto.randomUUID();
  let listener: ((event:any,raw:unknown)=>void)|undefined;
  let timer: ReturnType<typeof setTimeout>|undefined;
  const deadline = new Promise<never>((_,reject) => {timer = setTimeout(()=>reject(Error('Active document invocation timed out; not retried')),deadlineMs);});
  const frame = new Promise<any>((resolve,reject) => {
    listener = (event,raw) => {
      if (event.sender !== wc || typeof raw !== 'string') return;
      try {
        if (Buffer.byteLength(raw) > maxResultBytes * 2) throw Error('Renderer frame exceeded budget');
        const reply = JSON.parse(raw);
        if (reply?.sessionId !== sessionId || reply.invocationId !== invocationId) return;
        resolve(reply);
      } catch (error) {reject(error);}
    };
    ipc.on('cliResult',listener);
  });
  void frame.catch(()=>{});
  try {
    const ack = await Promise.race([deadline, wc.executeJavaScript(host.buildRunExpression({code,args:{},sessionId,renderId:wc.id,invocationId,asyncResults:true,maxResultBytes}))]);
    if (!object(ack) || ack.ok !== true || ack.accepted !== true || ack.invocationId !== invocationId) throw Error('Active document acknowledgement mismatch');
    const result = await Promise.race([deadline,frame]);
    if (!editorUrl(wc.getURL()) || result.reply?.ok !== true || typeof result.reply.json !== 'string' || Buffer.byteLength(result.reply.json)>maxResultBytes)
      throw Error(includeReplyDiagnostics ? `Active document result unavailable: ${JSON.stringify(result.reply).slice(0,360)}` : 'Active document result unavailable (reply omitted)');
    return {invocation_id: invocationId, response: JSON.parse(result.reply.json) as unknown, response_json: result.reply.json as string};
  } finally {
    if (timer) clearTimeout(timer);
    if (listener) ipc.removeListener('cliResult',listener);
  }
}

export async function runOwnedHostProbe() {
  const {app, protocol, BrowserWindow, ipcMain} = require('electron');
  const root = guard.assertOwnedRoot(process.env.EDA_VIEW_ROOT ?? '');
  const engine = fs.realpathSync.native(process.env.EDA_VIEW_ENGINE ?? '');
  if (!/^D:\\/iu.test(engine) || digest(fs.readFileSync(engine)) !== guard.ENGINE_SHA256) throw Error('Unexpected owned engine');
  const run_id = process.env.EDA_VIEW_RUN_ID ?? '';
  if (!visibleRunId.test(run_id)) throw Error('Invalid supervisor run ID');
  const operation = process.env.EDA_VIEW_OPERATION ?? 'readback';
  const nativeCbb = operation === 'cbb-native-dual-enet';
  const secondPair = operation === 'ra6e2-second-pair-enet';
  const singleOperation = operation === 'ra6e2-single-pcb3-enet' || operation === 'ra6e2-single-pcb2-enet' || operation === 'ra6e2-single-schematic1-p1-enet' ? operation : undefined;
  const singleControl = getRa6e2SingleControl(singleOperation);
  const ra6e2 = secondPair || singleControl !== undefined;
  if (!ra6e2 && !nativeCbb && operation !== 'readback' && operation !== 'schematic-save-probe' && operation !== 'native-import-save') throw Error('Unexpected visible operation');
  const host_session_id = crypto.randomUUID();
  const live = process.env.EDA_VIEW_LIVE_EVENTS === '1' ? await connectVisibleEventStream(run_id,operation) : undefined;
  if ((ra6e2 || nativeCbb) && (!live || process.env.EDA_VIEW_DOCUMENT_SOURCE === '1' || process.env.EDA_VIEW_PROJECT_ARCHIVE === '1'))
    throw Error('Fixed native ENET operations require live supervision without optional source observations');
  const record = (step: string, detail: object = {}) => {
    const line=JSON.stringify({step,run_id,host_session_id,...detail})+'\n';
    fs.appendFileSync(path.join(root,'visible-readback.jsonl'),line,'utf8');
    live?.send(line);
  };
  let progressFailure: unknown;
  const assertLiveHealthy = () => {
    if (progressFailure !== undefined) throw progressFailure;
    live?.assertHealthy();
  };
  // The host's synchronous progress callback also runs immediately before its
  // dispose call. Reporting failures must never prevent that cleanup.
  const progress = (step: string) => {
    try {record(step);} catch (error) {progressFailure ??= error;}
  };
  try {
    const expected = guard.configurePaths(app,root);
    guard.verifyOwnedOsPaths(root,os.homedir(),os.tmpdir(),process.env);
    guard.configureOfflineSchemes(app,protocol);
    app.on('window-all-closed',()=>{});
    const vendor = require(engine);
    const init = await vendor.initDataDirectory({flavor:'lceda'});
    for (const key of ['directory','configPath','webDbPath']) guard.assertContained(expected.documents!,init[key]);
    guard.checkConfigPaths(root,JSON.parse(fs.readFileSync(init.configPath,'utf8')));
    await app.whenReady();
    guard.readElectronPathState(app,root,expected);
    const host = await vendor.initApp({flavor:'lceda',mode:'OFFLINE'});
    await guard.inspectHost(root,host,async () => {
      assertLiveHealthy();
      const {buildActiveEnetScript} = await import('./active-enet-export.js');
      const {sealActiveEnet} = await import('./seal-active-enet.js');
      const {createOwnedEnetCaptureReader} = await import('./owned-dual-enet-files.js');
      const {buildActivePcbPadScript} = await import('./active-pcb-pad-observation.js');
      const manifestName = process.env.EDA_VIEW_MANIFEST_NAME ?? 'OpenBattery-M41-A.eprj3';
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]*\.eprj3$/u.test(manifestName)) throw Error('Invalid supervisor manifest name');
      const manifest = guard.assertContained(root,path.join(root,'input','project',manifestName));
      const manifestBytes = fs.readFileSync(manifest);
      const manifest_sha256 = digest(manifestBytes);
      const schematic_document_uuid = nativeCbb ? cbb.schematic : singleControl?.side === 'schematic' ? singleControl.uuid : ra6e2 ? RA6E2_SECOND_PAIR.schematic_document_uuid : openbattery_schematic_uuid;
      const pcb_document_uuid = nativeCbb ? cbb.pcb : singleControl?.side === 'pcb' ? singleControl.uuid : ra6e2 ? RA6E2_SECOND_PAIR.pcb_document_uuid : openbattery_pcb_uuid;
      if (nativeCbb) {
        if (manifestName !== cbb.manifest || manifest_sha256 !== cbb.sha256 ||
            manifest_sha256 !== process.env.EDA_VIEW_MANIFEST_SHA256 ||
            JSON.parse(manifestBytes.toString('utf8'))?.cbb_project !== true) throw Error('Unexpected frozen CBB manifest');
      } else if (ra6e2) {
        if (manifestName !== (singleControl && 'manifest' in singleControl ? singleControl.manifest.path : RA6E2_SECOND_PAIR.manifest.path) || manifest_sha256 !== process.env.EDA_VIEW_MANIFEST_SHA256)
          throw Error('Unexpected fixed RA6E2 manifest');
        const readSource = (relative: string) => fs.readFileSync(guard.assertContained(root,path.join(path.dirname(manifest),relative)));
        if (singleOperation && singleControl) assertRa6e2SingleControlSource(singleOperation,manifestBytes,readSource(singleControl.source.path));
        else assertRa6e2SecondPairSource({manifest:manifestBytes,schematic:readSource(RA6E2_SECOND_PAIR.schematic.path),pcb:readSource(RA6E2_SECOND_PAIR.pcb.path)});
      } else if (manifestName !== 'OpenBattery-M41-A.eprj3' || process.env.EDA_VIEW_MANIFEST_SHA256 !== undefined) {
        if (manifest_sha256 !== process.env.EDA_VIEW_MANIFEST_SHA256) throw Error('Supervisor manifest digest mismatch');
        const project = JSON.parse(manifestBytes.toString('utf8'));
        const {sheets, pcbs, schematics, boards} = project?.profile ?? {};
        const sheet = sheets?.[schematic_document_uuid], pcb = pcbs?.[pcb_document_uuid];
        const schematic = schematics?.[sheet?.schematic_uuid];
        if (project.format !== 'folder' || sheet?.uuid !== schematic_document_uuid || pcb?.uuid !== pcb_document_uuid ||
            schematic?.uuid !== sheet.schematic_uuid || !pcb.board || schematic.board !== pcb.board || boards?.[pcb.board]?.uuid !== pcb.board)
          throw Error('Selected source lacks the expected OpenBattery sheet and PCB on the same board');
      }
      const output = guard.assertContained(root,path.join(root,'downloads'));
      const project_uuid = digest(path.dirname(manifest));
      if (project_uuid !== process.env.EDA_VIEW_PROJECT_UUID) throw Error('Supervisor project UUID mismatch');
      const url = host.startURL(manifest);
      if (!editorUrl(url)) throw Error('Unexpected owned editor URL');
      const win = new BrowserWindow({show:false,width:1350,height:820,webPreferences:host.editorWebPreferences()});
      const wc = win.webContents, window_id = win.id, renderer_id = wc.id;
      const context = {run_id,host_session_id,project_uuid,schematic_document_uuid,pcb_document_uuid,window_id,renderer_id};
      const session = (e:any) => {e.returnValue = e.sender === wc ? host_session_id : null;};
      const window = (e:any) => {e.returnValue = e.sender === wc ? window_id : null;};
      if (ipcMain.listenerCount('getSessionId') || ipcMain.listenerCount('getWinId')) {win.destroy();throw Error('Window identity channel already owned');}
      ipcMain.on('getSessionId',session); ipcMain.on('getWinId',window);
      try {
        host.globalRuntimeProfile.globalWindowsMap[window_id] = host.createWindowProfileItem({win,initLanguage:'zh-cn',initURL:url});
        host.globalRuntimeProfile.globalActiveWindowId = window_id;
        await win.loadURL(url); win.show(); win.focus();
        record('window-visible',{pid:process.pid,manifest_name:manifestName,manifest_sha256,...(singleControl ?
          {run_id,host_session_id,project_uuid,window_id,renderer_id,side:singleControl.side,document_uuid:singleControl.uuid,board_uuid:singleControl.board_uuid} : context)});
        const until = Date.now()+(operation === 'native-import-save' ? 420000 : 180000);
        let ready = false;
        while (!win.isDestroyed() && Date.now()<until) {
          assertLiveHealthy();
          const status=await wc.executeJavaScript(host.buildProbeExpression());
          if (status?.ready === true && status.asyncResults === true) {ready=true;break;}
          await delay(1000);
        }
        if (!ready) throw Error('Owned command context unavailable');
        record('command-context-ready');
        if (operation === 'native-import-save') {
          const fixture = getOwnedM41ImportFixture(process.env.EDA_VIEW_IMPORT_NAME);
          const {name} = fixture;
          const archive = guard.assertContained(root,path.join(root,'input','native-source.epro2'));
          const archiveStat = fs.statSync(archive);
          if (!archiveStat.isFile() || archiveStat.size !== fixture.bytes) throw Error('Unexpected native import archive');
          const archiveBytes = fs.readFileSync(archive);
          const archive_sha256 = assertOwnedM41ImportArchive(fixture,archiveBytes);
          const importedFolder = guard.assertContained(root,path.join(expected.documents!,'LCEDA-Pro','projects',name));
          const importedManifest = guard.assertContained(root,path.join(importedFolder,`${name}.eprj3`));
          const importedProject = digest(importedFolder);
          if (fs.existsSync(importedFolder) || importedProject === project_uuid) throw Error('Native import destination is not fresh');
          record('native-import-intent',{archive_sha256,archive_bytes:archiveBytes.length,imported_project_uuid:importedProject,project_name:name});
          const waitSignal = async (signalName:string) => {
            const signal = path.join(root,signalName);
            while (!win.isDestroyed() && Date.now()<until && !fs.existsSync(signal)) {assertLiveHealthy();await delay(250);}
            assertLiveHealthy();
            if (win.isDestroyed() || Date.now()>=until) throw Error(`Visible UI signal not observed: ${signalName}`);
          };
          await waitSignal('capture-import.ready');
          if (!fs.statSync(importedManifest).isFile()) throw Error('Native import manifest unavailable');
          record('native-import-manifest-observed',{archive_sha256,imported_project_uuid:importedProject,manifest_sha256:digest(fs.readFileSync(importedManifest))});
          const {buildActiveSchematicSaveScript} = await import('./active-schematic-save.js');
          const {buildActivePcbSaveScript} = await import('./active-pcb-save.js');
          const probe = activeDocumentProbe;
          for (const side of ['schematic','pcb'] as const) {
            await waitSignal(`capture-${side}-save.ready`);
            const uuid = side === 'schematic' ? schematic_document_uuid : pcb_document_uuid;
            const selection = live && side === 'pcb' ? buildVisibleDocumentOpenScript(importedProject,uuid,3) : probe;
            // Fresh import can still be loading the PCB. Keep this below the supervisor's 25 s wait.
            const selected = await invoke(ipcMain,wc,host,host_session_id,selection,16384,live && side === 'pcb' ? 18_000 : 10_000);
            record('native-save-selection',{side,project_uuid:importedProject,window_id,renderer_id,...selected});
            const active = selected.response as {uuid?:unknown;project?:unknown;type?:unknown;tab?:unknown} | null;
            if (active?.uuid !== uuid || active.project !== importedProject || active.type !== (side === 'schematic' ? 1 : 3) || typeof active.tab !== 'string' || !active.tab) throw Error(`Imported ${side} tab identity mismatch`);
            const code = side === 'schematic'
              ? buildActiveSchematicSaveScript({project_uuid:importedProject,schematic_uuid:uuid,tab_id:active.tab})
              : buildActivePcbSaveScript({project_uuid:importedProject,pcb_uuid:uuid,tab_id:active.tab});
            const result = await invoke(ipcMain,wc,host,host_session_id,code,16384);
            record('native-save-result',{side,project_uuid:importedProject,window_id,renderer_id,...result});
            const response = result.response as {saved?:unknown;sdk_result?:unknown} | null;
            if (response?.saved !== true || response.sdk_result !== 'true') throw Error(`Imported ${side} explicit save not confirmed`);
          }
          return;
        }
        if (nativeCbb) {
          for (const side of ['schematic','pcb'] as const) {
            const document_uuid = side === 'schematic' ? cbb.schematic : cbb.pcb;
            const type = side === 'schematic' ? 1 : 3;
            const file = path.join(output,`cbb-${side}.enet`);
            const active = async () => {
              const observed = await invoke(ipcMain,wc,host,host_session_id,activeDocumentProbe,16384) as
                {response:{project?:unknown;uuid?:unknown;type?:unknown;tab?:unknown}|null;invocation_id:string};
              const d = observed.response;
              if (d?.project !== project_uuid || d.uuid !== document_uuid || d.type !== type ||
                  typeof d.tab !== 'string' || !d.tab.trim() || d.tab.length > 256) throw Error(`Unexpected CBB active ${side} document`);
              return {project_uuid,document_uuid,document_type:type,tab_id:d.tab,invocation_id:observed.invocation_id};
            };
            const waitMarker = async (phase:string) => {
              const marker=path.join(root,`capture-cbb-${side}-${phase}.ready`);
              const abort=path.join(root,'capture-cbb-abort.ready');
              while (!win.isDestroyed() && Date.now()<until && !fs.existsSync(marker) && !fs.existsSync(abort)) {assertLiveHealthy();await delay(200);}
              if (fs.existsSync(abort)) throw Error('CBB operation stopped by supervisor; no export retry');
              assertLiveHealthy();
              if (win.isDestroyed() || Date.now()>=until) throw Error(`CBB ${side} ${phase} marker missing`);
              const stat=fs.lstatSync(guard.assertContained(root,marker));
              if (stat.isSymbolicLink() || !stat.isFile() || stat.size!==0) throw Error('Invalid CBB marker');
            };
            await waitMarker('selected');
            if (fs.existsSync(file)) throw Error('CBB output already exists before export');
            const before = await active();
            record('cbb-active-before',{side,...before});
            await waitMarker('saved');
            const after = await active();
            if (before.tab_id!==after.tab_id || before.invocation_id===after.invocation_id) throw Error('CBB tab changed during native export');
            const safe = guard.assertContained(output,file);
            const fd = fs.openSync(safe,'r');
            try {
              const stat=fs.fstatSync(fd);
              if (!stat.isFile() || stat.size<1 || stat.size>6*1024*1024) throw Error('Invalid CBB native export size');
              const bytes = fs.readFileSync(fd);
              if (bytes.length!==stat.size || fs.fstatSync(fd).mtimeMs!==stat.mtimeMs) throw Error('CBB native export changed during readback');
              record('cbb-active-after',{side,...after,byte_length:bytes.length,sha256:digest(bytes)});
            } finally {fs.closeSync(fd);}
          }
          record('cbb-native-observations-returned',{source_revision_verified:false,engineering_verified:false,migration_authorized:false});
          return;
        }
        if (operation === 'schematic-save-probe') {
          const {buildActiveSchematicSaveScript} = await import('./active-schematic-save.js');
          const signal = path.join(root, 'capture-save.ready');
          while (!win.isDestroyed() && Date.now()<until && !fs.existsSync(signal)) {assertLiveHealthy();await delay(250);}
          if (win.isDestroyed() || Date.now()>=until) throw Error('No visible schematic selection confirmed before deadline');
          const probe = activeDocumentProbe;
          const open = await invoke(ipcMain,wc,host,host_session_id,probe,16384);
          record('save-probe-schematic-selected',{invocation_id:open.invocation_id,response:open.response,...context});
          const active = open.response as {uuid?:unknown;project?:unknown;type?:unknown;tab?:unknown} | null;
          if (active?.uuid !== schematic_document_uuid || active.project !== project_uuid || active.type !== 1 || typeof active.tab !== 'string' || !active.tab) throw Error('Save probe active schematic identity mismatch');
          const save = await invoke(ipcMain,wc,host,host_session_id,buildActiveSchematicSaveScript({project_uuid,schematic_uuid:schematic_document_uuid,tab_id:active.tab}),16384);
          record('schematic-save-probe-result',{invocation_id:save.invocation_id,response:save.response,...context,manifest_sha256});
          return;
        }
        const sourceProbe = process.env.EDA_VIEW_DOCUMENT_SOURCE === '1'
          ? await import('./active-document-source-observation.js') : undefined;
        const archiveProbe = process.env.EDA_VIEW_PROJECT_ARCHIVE === '1'
          ? await import('./active-project-archive-observation.js') : undefined;
        if ((sourceProbe || archiveProbe) && !live) throw Error('Optional source observations require live supervision');
        const events: Partial<Record<'schematic'|'pcb',ReturnType<typeof sealActiveEnet>>> = {};
        let pads: unknown;
        const captureSides: readonly ('schematic'|'pcb')[] = singleControl ? [singleControl.side] : ['schematic','pcb'];
        for (const side of captureSides) {
          const signal = path.join(root, `capture-${side}.ready`);
          while (!win.isDestroyed() && Date.now()<until && !fs.existsSync(signal)) {assertLiveHealthy();await delay(250);}
          assertLiveHealthy();
          if (win.isDestroyed() || Date.now()>=until) throw Error(`No visible ${side} selection confirmed before deadline`);
          const probe = activeDocumentProbe;
          const selection = ra6e2 ? buildVisibleDocumentOpenScript(project_uuid,side==='pcb'?pcb_document_uuid:schematic_document_uuid,side==='pcb'?3:1) :
            live && side === 'pcb' ? buildVisibleDocumentOpenScript(project_uuid,pcb_document_uuid,3) : probe;
          const {response: active, invocation_id: before_invocation_id} = await invoke(ipcMain,wc,host,host_session_id,selection,16384) as {response:any;invocation_id:string};
          if (singleOperation) assertRa6e2SingleControlActiveTab(singleOperation,project_uuid,active);
          else if (secondPair) assertRa6e2SecondPairActiveTab(side,project_uuid,active);
          record('active-tab',{side,active,invocation_id:before_invocation_id});
          if(active?.project!==project_uuid||active.uuid!==(side==='pcb'?pcb_document_uuid:schematic_document_uuid)||active.type!==(side==='pcb'?3:1)||!active.tab) throw Error(`Active ${side} identity mismatch`);
          const request = {side,project_uuid,document_uuid:side==='pcb'?pcb_document_uuid:schematic_document_uuid} as const;
          // This experiment is scoped to the checked OpenBattery fixture. Compare
          // exact source bytes; a matching page is not a shared revision authority.
          const sourceRelative = side === 'pcb' ? ['pcb','PCB 1.9.3.epcb2'] : ['sch','Schematics 1.9.3','Schematic.esch2'];
          const savedSource = sourceProbe ? fs.readFileSync(guard.assertContained(root,path.join(path.dirname(manifest),...sourceRelative))) : undefined;
          const observeSource = async () => {
            if (!sourceProbe || !savedSource) throw Error('Missing scoped source input');
            const observed = await invoke(ipcMain,wc,host,host_session_id,
              sourceProbe.buildActiveDocumentSourceScript({...request,tab_id:active.tab}),26*1024*1024,18_000,false);
            const info = observed.response as {schema_version?:unknown;kind?:unknown;state?:unknown;source?:unknown;byte_length?:unknown;side?:unknown;project_uuid?:unknown;document_uuid?:unknown;tab_id?:unknown;document_type?:unknown};
            if (info?.schema_version!==1 || info.kind!=='active-document-source' || info.side!==side || info.document_type!==active.type || info.project_uuid!==project_uuid || info.document_uuid!==request.document_uuid || info.tab_id!==active.tab ||
                typeof info.state!=='string' || !['value','unsupported','undefined','empty','error','oversized'].includes(info.state))
              throw Error('Source readback identity or state mismatch');
            if (info.state==='value') {
              if (typeof info.source!=='string' || info.byte_length!==Buffer.byteLength(info.source) || info.byte_length<1 || info.byte_length>4*1024*1024) throw Error('Source readback exceeds byte contract');
              const bytes=Buffer.from(info.source,'utf8');
              return {invocation_id:observed.invocation_id,state:info.state,sha256:digest(bytes),byte_length:bytes.length,exact_saved_bytes:bytes.equals(savedSource)};
            }
            if (info.source!==undefined || info.byte_length!==undefined) throw Error('Unexpected data on unavailable source response');
            return {invocation_id:observed.invocation_id,state:info.state};
          };
          const sourceBefore=sourceProbe ? await observeSource() : undefined;
          const capture = await invoke(ipcMain,wc,host,host_session_id,buildActiveEnetScript(request),6*1024*1024);
          if (singleOperation) assertRa6e2SingleControlEnetResponse(singleOperation,project_uuid,active,capture.response);
          else if (secondPair) assertRa6e2SecondPairEnetResponse(side,project_uuid,active,capture.response);
          events[side] = sealActiveEnet(output,request,{run_id,host_session_id,invocation_id:capture.invocation_id},capture.response);
          const after = await invoke(ipcMain,wc,host,host_session_id,probe,16384) as {response:any;invocation_id:string};
          if (singleOperation) assertRa6e2SingleControlActiveTab(singleOperation,project_uuid,after.response,active.tab);
          else if (secondPair) assertRa6e2SecondPairActiveTab(side,project_uuid,after.response,active.tab);
          if(after.response?.project!==active.project||after.response.uuid!==active.uuid||
             after.response.type!==active.type||after.response.tab!==active.tab) throw Error(`Active ${side} identity changed after sealing`);
          const asDocument = (d:typeof active) => ({project_uuid:d.project,document_uuid:d.uuid,document_type:d.type,tab_id:d.tab});
          let projectArchiveObservation: unknown;
          if (side === 'schematic' && archiveProbe) {
            const expectedArchive = {project_uuid,document_uuid:request.document_uuid,tab_id:active.tab};
            const observed = await invoke(ipcMain,wc,host,host_session_id,
              archiveProbe.buildActiveProjectArchiveScript(expectedArchive),2*1024*1024,18_000,false);
            const decoded = archiveProbe.decodeActiveProjectArchiveResult(observed.response,expectedArchive);
            const artifact = decoded.state === 'value' ? decoded.bytes : undefined;
            let saved: {name:string;byte_length:number;sha256:string} | undefined;
            if (artifact) {
              const name='active-project.epro2';
              const file=guard.assertContained(root,path.join(output,name));
              fs.writeFileSync(file,artifact,{flag:'wx'});
              if (!fs.readFileSync(file).equals(artifact)) throw Error('Project archive capture readback mismatch');
              saved={name,byte_length:artifact.length,sha256:digest(artifact)};
            }
            projectArchiveObservation={schema_version:1,invocation_id:observed.invocation_id,state:decoded.state,
              ...(saved ? {file:saved} : {}),source_revision_verified:false};
          }
          record('export-sealed',{side,event:events[side],active_before:asDocument(active),active_after:asDocument(after.response),
            ...(projectArchiveObservation ? {project_archive_observation:projectArchiveObservation} : {}),
            before_invocation_id,after_invocation_id:after.invocation_id,
            ...(sourceProbe && savedSource && sourceBefore ? {document_source_observation:{
              schema_version:1,saved_file:sourceRelative.join('/'),saved_sha256:digest(savedSource),saved_byte_length:savedSource.length,
              before:sourceBefore,after:await observeSource(),source_revision_verified:false,
            }} : {})});
          if (side === 'pcb' && !ra6e2) {
            const code=buildActivePcbPadScript({project_uuid,pcb_uuid:pcb_document_uuid,designators:['R1','LED1']});
            const first=await invoke(ipcMain,wc,host,host_session_id,code,160000);
            const second=await invoke(ipcMain,wc,host,host_session_id,code,160000);
            const [a,b]=[first.response,second.response] as any[];
            if(a?.project_uuid!==project_uuid||a?.pcb_uuid!==pcb_document_uuid||a?.tab_id!==active.tab||JSON.stringify(a)!==JSON.stringify(b)) throw Error('PCB pad repeat changed');
            const observed=(ref:string,pin:string)=>{
              const matches=a.components.find((part:any)=>part.designator===ref)?.pads.filter((pad:any)=>pad.pad_number===pin);
              if(matches?.length!==1) throw Error(`PCB pad identity missing or ambiguous: ${ref}.${pin}`);
              return {ref,pin,...matches[0]};
            };
            const rows=[observed('R1','1'),observed('R1','2'),observed('LED1','1'),observed('LED1','2')];
            const led=a.components.find((part:any)=>part.designator==='LED1');
            if(!Array.isArray(led?.pads)||led.pads.some((pad:any)=>pad.pad_number===null||pad.pad_number==='999999')) throw Error('LED1 nonexistent pad control inconclusive');
            pads={first_invocation_id:first.invocation_id,second_invocation_id:second.invocation_id,tab_id:a.tab_id,rows,led1_999999:'not-reported-in-inventory'};
            const padAfter=await invoke(ipcMain,wc,host,host_session_id,probe,16384);
            const final=padAfter.response as typeof active;
            if(final?.project!==active.project||final.uuid!==active.uuid||final.type!==active.type||final.tab!==active.tab)
              throw Error('Active PCB identity changed during pad capture');
            // Preserve the exact JSON texts received from the renderer. The envelope
            // is local observation evidence; it does not attest a source revision.
            const name='pcb-pads-observation.json';
            const bytes=Buffer.from(JSON.stringify({schema_version:1,kind:'active-pcb-pad-observation',
              run_id,host_session_id,pcb_enet_export_id:events[side]!.export_id,
              active_before:asDocument(after.response),active_after:asDocument(final),
              before_invocation_id:after.invocation_id,after_invocation_id:padAfter.invocation_id,
              responses:[first,second].map(({invocation_id,response_json})=>({invocation_id,response_json}))})+'\n','utf8');
            const file=guard.assertContained(root,path.join(output,name));
            fs.writeFileSync(file,bytes,{flag:'wx'});
            if(!fs.readFileSync(file).equals(bytes)) throw Error('PCB pad capture readback mismatch');
            record('pads-observed',{pads,capture:{name,byte_length:bytes.length,sha256:digest(bytes)}});
          }
        }
        if (singleOperation && singleControl) {
          const sealed = events[singleControl.side];
          assertRa6e2SingleControlSealedFile(singleOperation,output,{run_id,host_session_id},sealed);
          const otherSide=singleControl.side === 'schematic' ? 'pcb' : 'schematic';
          if(fs.existsSync(path.join(output,`${otherSide}.enet`))) throw Error('Unexpected counterpart ENET in single control run');
          record('single-capture-returned',{side:singleControl.side,document_uuid:singleControl.uuid,
            engineering_verified:false,source_revision_verified:false,migration_authorized:false});
          return;
        }
        if (!events.schematic || !events.pcb || (!secondPair && !pads)) throw Error('Live session lacks both exports and repeated pad readback');
        const reader=createOwnedEnetCaptureReader(output,{schematic:events.schematic,pcb:events.pcb});
        const run={...context,snapshot_id:'not-yet-source-verified'};
        if(!reader.read('schematic',run)||!reader.read('pcb',run)) throw Error('Independent ENET file reads did not match');
        record('same-session-captures-returned',{engineering_verified:false,source_revision_verified:false});
      } finally {
        ipcMain.removeListener('getSessionId',session); ipcMain.removeListener('getWinId',window);
        if(!win.isDestroyed())win.destroy();
        delete host.globalRuntimeProfile.globalWindowsMap[window_id];
      }
    },progress);
    assertLiveHealthy();
    record('host-disposed');
    await live?.finish();
    // Match the owned host probe: let native callbacks drain before normal Electron shutdown.
    await new Promise<void>(resolve => setTimeout(resolve, 1000));
    app.quit();
  } catch (error) {
    try {record('failed',{message:error instanceof Error ? error.message : String(error)});} catch { /* retain the primary failure */ }
    throw error;
  } finally { live?.abort(); }
}
