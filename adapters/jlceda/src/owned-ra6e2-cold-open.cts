/** Cold open of the one reviewed RA6E2 native-import copy. Opens tabs only. */
import fs = require('node:fs');
import path = require('node:path');
import os = require('node:os');
import crypto = require('node:crypto');
import {setTimeout as delay} from 'node:timers/promises';
import * as guard from './owned-host-probe.cjs';
import {buildVisibleDocumentOpenScript} from './owned-visible-m41.cjs';

export const COLD_RA6E2 = {
  name: 'RA6E2-UI-Reopen.eprj3',
  manifestSha: 'd3e28d2767293e7309f7768d3ac3e7eaf61640752782f1fb8b6f73d2eee3f39a',
  inventorySha: 'dfbdd2a054876f73c38665b4a334b95dbb23a98572823a18002b268f7f31e97a',
  board: '0d6fdceced7bb345',
  schematic: 'e6a2528e624140759706b28dea1a71e6',
  pcb: 'ea7c232c881335e0',
} as const;
const digest = (value: Buffer|string) => crypto.createHash('sha256').update(value).digest('hex');
const sha = /^[0-9a-f]{64}$/u;
const runPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const editorUrl = (value: string) => {const url=new URL(value); return url.origin==='https://client' && url.pathname==='/editor';};

export function assertColdManifest(identity: {name?: unknown; sha?: unknown}, bytes: Buffer) {
  if (identity.name !== COLD_RA6E2.name || identity.sha !== COLD_RA6E2.manifestSha || digest(bytes) !== COLD_RA6E2.manifestSha)
    throw Error('Cold open requires the fixed native-import manifest');
  const project = JSON.parse(bytes.toString('utf8'));
  const p = project.profile;
  const sheet = p?.sheets?.[COLD_RA6E2.schematic], pcb = p?.pcbs?.[COLD_RA6E2.pcb];
  const sch = p?.schematics?.[sheet?.schematic_uuid];
  if (project.format !== 'folder' || sheet?.uuid !== COLD_RA6E2.schematic || pcb?.uuid !== COLD_RA6E2.pcb ||
      sch?.uuid !== sheet.schematic_uuid || sch.board !== COLD_RA6E2.board || pcb.board !== COLD_RA6E2.board ||
      p?.boards?.[COLD_RA6E2.board]?.uuid !== COLD_RA6E2.board)
    throw Error('Cold-open manifest lacks the first-board schematic and PCB');
}

type Entry = {path: string; bytes: number; sha256: string};
export function assertColdInventory(receipt: unknown): Entry[] {
  const {inventory_receipt_sha256, copy} = (receipt ?? {}) as Record<string,unknown>;
  if (inventory_receipt_sha256 !== COLD_RA6E2.inventorySha || !Array.isArray(copy) || copy.length !== 15)
    throw Error('Cold open requires the fixed 15-file supervisor inventory');
  const found = new Set<string>();
  for (const row of copy) {
    if (!row || typeof row.path !== 'string' || !row.path.split('/').every((item:string) => /^[a-zA-Z0-9_.-]+$/u.test(item) && item!=='.' && item!=='..') ||
        found.has(row.path.toLowerCase()) || !Number.isSafeInteger(row.bytes) || row.bytes < 1 || typeof row.sha256 !== 'string' || !sha.test(row.sha256))
      throw Error('Invalid cold-open inventory entry');
    found.add(row.path.toLowerCase());
  }
  for (const required of [COLD_RA6E2.name,'sch/Schematic1/P1.esch2','pcb/PCB2.epcb2']) {
    if (!copy.some(row=>row.path===required && (required!==COLD_RA6E2.name || row.sha256===COLD_RA6E2.manifestSha)))
      throw Error('Cold-open inventory lacks an expected design file');
  }
  return copy as Entry[];
}

export function assertColdTab(side: 'schematic'|'pcb', project: string, response: unknown, distinctFrom?: string) {
  if (side!=='schematic' && side!=='pcb') throw Error('Unexpected cold-open document side');
  const expected = COLD_RA6E2[side], type = side==='schematic'?1:3;
  const d = (response ?? {}) as Record<string,unknown>;
  if (!sha.test(project) || d.project !== project || d.uuid !== expected || d.type !== type ||
      typeof d.tab !== 'string' || !d.tab.trim() || d.tab.length > 256 || d.tab === distinctFrom)
    throw Error(`Wrong active ${side} identity during RA6E2 cold open`);
  return {project_uuid:project,document_uuid:expected,document_type:type,tab_id:d.tab,board_uuid:COLD_RA6E2.board};
}

const resultBudget=16_384;
async function invokeOpen(ipc: any, wc: any, host: any, sessionId: string, code: string) {
  if (wc.isDestroyed() || !editorUrl(wc.getURL())) throw Error('Owned editor is not active');
  const invocationId = crypto.randomUUID();
  let timer: ReturnType<typeof setTimeout>|undefined;
  let listener: ((event:any,raw:unknown)=>void)|undefined;
  const deadline = new Promise<never>((_,reject) => {timer=setTimeout(()=>reject(Error('Cold-open document call timed out; not retried')),50_000);});
  const frame = new Promise<any>((resolve,reject) => {
    listener=(event,raw)=>{
      if (event.sender!==wc || typeof raw!=='string') return;
      try {
        if (Buffer.byteLength(raw)>resultBudget*2) throw Error('Cold-open renderer frame exceeded budget');
        const reply=JSON.parse(raw);
        if(reply?.sessionId===sessionId && reply.invocationId===invocationId) resolve(reply);
      } catch (error) {reject(error);}
    };
    ipc.on('cliResult',listener);
  });
  void frame.catch(()=>{});
  try {
    const ack=await Promise.race([deadline,wc.executeJavaScript(host.buildRunExpression({code,args:{},sessionId,renderId:wc.id,invocationId,asyncResults:true,maxResultBytes:resultBudget}))]);
    if(ack?.ok!==true || ack.accepted!==true || ack.invocationId!==invocationId) throw Error('Cold-open command acknowledgement mismatch');
    const result=await Promise.race([deadline,frame]);
    if(wc.isDestroyed() || !editorUrl(wc.getURL()) || result.reply?.ok!==true || typeof result.reply.json!=='string' || Buffer.byteLength(result.reply.json)>resultBudget)
      throw Error('Cold-open document result unavailable');
    return {invocation_id:invocationId,response:JSON.parse(result.reply.json) as unknown};
  } finally {
    if(timer) clearTimeout(timer);
    if(listener) ipc.removeListener('cliResult',listener);
  }
}

export async function runOwnedHostProbe() {
  const {app,protocol,BrowserWindow,ipcMain}=require('electron');
  const env=process.env, root=guard.assertOwnedRoot(env.EDA_VIEW_ROOT??'');
  const run_id=env.EDA_VIEW_RUN_ID??'', host_session_id=crypto.randomUUID();
  if (!runPattern.test(run_id) || env.EDA_VIEW_OPERATION!=='readback' || env.EDA_VIEW_LIVE_EVENTS==='1' ||
      env.EDA_VIEW_DOCUMENT_SOURCE==='1' || env.EDA_VIEW_PROJECT_ARCHIVE==='1' || env.EDA_VIEW_IMPORT_NAME)
    throw Error('Expected standalone, read-only RA6E2 cold-open launch');
  const log=guard.assertContained(root,path.join(root,'ra6e2-cold-open.jsonl'));
  fs.closeSync(fs.openSync(log,'wx'));
  const record=(step:string, detail:object={})=>fs.appendFileSync(log,JSON.stringify({step,run_id,host_session_id,pid:process.pid,...detail})+'\n','utf8');
  let progressFailure: unknown;
  const progress=(step:string)=>{try{record(step);}catch(error){progressFailure??=error;}};
  try {
    const engine=fs.realpathSync.native(env.EDA_VIEW_ENGINE??'');
    if (!/^D:\\/iu.test(engine) || digest(fs.readFileSync(engine))!==guard.ENGINE_SHA256) throw Error('Unexpected owned engine');
    const base=guard.assertContained(root,path.join(root,'input','project'));
    const manifest=guard.assertContained(root,path.join(base,COLD_RA6E2.name));
    const inventoryPath=guard.assertContained(root,path.join(root,'preflight-inventory.json'));
    const inventory=assertColdInventory(JSON.parse(fs.readFileSync(inventoryPath,'utf8')));
    for(const row of inventory){
      const file=guard.assertContained(base,path.join(base,...row.path.split('/')));
      const stat=fs.lstatSync(file);
      if(!stat.isFile() || stat.size!==row.bytes || digest(fs.readFileSync(file))!==row.sha256) throw Error('Cold-open copied file identity mismatch');
    }
    assertColdManifest({name:env.EDA_VIEW_MANIFEST_NAME,sha:env.EDA_VIEW_MANIFEST_SHA256},fs.readFileSync(manifest));
    const project_uuid=digest(base);
    if (project_uuid!==env.EDA_VIEW_PROJECT_UUID) throw Error('Supervisor project UUID mismatch');
    record('input-bound',{project_uuid,manifest_sha256:COLD_RA6E2.manifestSha,inventory_receipt_sha256:COLD_RA6E2.inventorySha,file_count:inventory.length});
    const expected=guard.configurePaths(app,root);
    guard.verifyOwnedOsPaths(root,os.homedir(),os.tmpdir(),env);
    guard.configureOfflineSchemes(app,protocol);
    app.on('window-all-closed',()=>{});
    const vendor=require(engine);
    const init=await vendor.initDataDirectory({flavor:'lceda'});
    for(const key of ['directory','configPath','webDbPath']) guard.assertContained(expected.documents!,init[key]);
    guard.checkConfigPaths(root,JSON.parse(fs.readFileSync(init.configPath,'utf8')));
    await app.whenReady();
    guard.readElectronPathState(app,root,expected);
    const host=await vendor.initApp({flavor:'lceda',mode:'OFFLINE'});
    const observation=await guard.inspectHost(root,host,async()=>{
      if(progressFailure!==undefined) throw progressFailure;
      const url=host.startURL(manifest);
      if(!editorUrl(url)) throw Error('Unexpected owned editor URL');
      const win=new BrowserWindow({show:false,width:1350,height:820,webPreferences:host.editorWebPreferences()});
      const wc=win.webContents, window_id=win.id, renderer_id=wc.id;
      const context={project_uuid,window_id,renderer_id};
      const session=(e:any)=>{e.returnValue=e.sender===wc?host_session_id:null;};
      const window=(e:any)=>{e.returnValue=e.sender===wc?window_id:null;};
      if(ipcMain.listenerCount('getSessionId') || ipcMain.listenerCount('getWinId')){win.destroy();throw Error('Window identity channel already owned');}
      ipcMain.on('getSessionId',session);ipcMain.on('getWinId',window);
      try {
        host.globalRuntimeProfile.globalWindowsMap[window_id]=host.createWindowProfileItem({win,initLanguage:'zh-cn',initURL:url});
        host.globalRuntimeProfile.globalActiveWindowId=window_id;
        await win.loadURL(url); win.show();win.focus();
        record('window-visible',context);
        let ready=false;
        const deadline=Date.now()+60_000;
        while(!win.isDestroyed() && Date.now()<deadline){
          if(!editorUrl(wc.getURL())) throw Error('Owned editor left the expected origin');
          const status=await wc.executeJavaScript(host.buildProbeExpression());
          if(status?.ready===true && status.asyncResults===true){ready=true;break;}
          await delay(500);
        }
        if(!ready) throw Error('Cold-open command context unavailable');
        record('command-context-ready',context);
        let schematicTab: string|undefined;
        for(const side of ['schematic','pcb'] as const){
          const opened=await invokeOpen(ipcMain,wc,host,host_session_id,buildVisibleDocumentOpenScript(project_uuid,COLD_RA6E2[side],side==='schematic'?1:3));
          const tab=assertColdTab(side,project_uuid,opened.response,schematicTab);
          if(side==='schematic') schematicTab=tab.tab_id;
          record('active-tab',{...context,...tab,side,invocation_id:opened.invocation_id});
        }
      } finally {
        ipcMain.removeListener('getSessionId',session);ipcMain.removeListener('getWinId',window);
        if(!win.isDestroyed()) win.destroy();
        delete host.globalRuntimeProfile.globalWindowsMap[window_id];
      }
    },progress);
    if(progressFailure!==undefined) throw progressFailure;
    record('host-disposed',{active_after_dispose:observation.active_after_dispose});
    record('cold-open-completed',{project_uuid,board_uuid:COLD_RA6E2.board,design_write:'not-run',enet_export:'not-run',source_revision_verified:false,engineering_verified:false,migration_authorized:false});
    await delay(1000);
    app.quit();
  } catch(error){
    try{record('failed',{message:error instanceof Error?error.message:String(error)});}catch{/* preserve primary failure */}
    throw error;
  }
}
