import {pairSpec,type PairMode} from './pair-modes.cjs';
/** Fixed, read-only renderer handshake. Does not expose arbitrary code or design writes. */
import crypto = require('node:crypto');
import fs = require('node:fs');
import path = require('node:path');
import type {Host} from './owned-host-probe.cjs';
import {buildOwnedE5SaveCloseCode, observeE5TabAbsence} from './owned-e5-save-close.cjs';
import {captureNetlistPair,capturePcbPadNets,validatePcbPadNets,type PadScope} from './pcb-pad-nets.cjs';
import {captureScopedPinSelection} from './scoped-pin-selection.cjs';
import {observeOwnedEnetContextSequence, readOwnedPage, type OwnedPageRequest} from './owned-page-read.cjs';
import {verifyScopedMultiunitSample} from './scoped-multiunit-match.cjs';
import {exportOwnedDeviceLibrary, validateLibraryExportRequest, validateLibraryExportResult} from './owned-library-export.cjs';
import {exportOwnedProjectArchive, parseUniqueJson, ScopedEnetParseError, validateProjectExportRequest, validateProjectExportResult} from './owned-project-export.cjs';
import {captureOriginalReadonlyArtifact,validateOriginalReadonlyArtifact,originalReadonlyStages,type OriginalReadonlyRequest,type OriginalReadonlyStage} from './owned-project-export.cjs';

import {assertOwnedProjectImportReady, invokeOwnedProjectImport, type PreparedProjectImport} from './owned-project-import.cjs';

type IpcEvent = {sender: {id: number}; returnValue?: unknown};
type Listener = (event: IpcEvent, value?: unknown) => void;
type Ipc = {on(channel: string, listener: Listener): unknown; removeListener(channel: string, listener: Listener): unknown; listenerCount(channel: string): number};
type Debugger = {attach(version?: string): void; isAttached(): boolean; detach(): void; sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(event: 'message', listener: (event: unknown, method: string, params: any, sessionId?: string) => void): unknown;
  removeListener(event: 'message', listener: (event: unknown, method: string, params: any, sessionId?: string) => void): unknown};
type Contents = {id: number; debugger?: Debugger; executeJavaScript(code: string): Promise<unknown>; getURL(): string; getTitle(): string;
  capturePage(): Promise<{toPNG(): Buffer}>; on(event: string, listener: (...args: any[]) => void): unknown; removeListener?(event: string, listener: (...args: any[]) => void): unknown};
type Window = {id: number; webContents: Contents; loadURL(url: string): Promise<void>; destroy(): void; isDestroyed(): boolean};
type EditorRuntime = {BrowserWindow: new (options: Record<string, unknown>) => Window; ipcMain: Ipc};
type EditorHost = Host & {
  startURL(projectPath?: string): string; editorWebPreferences(): Record<string, unknown>;
  buildProbeExpression(): string; buildRunExpression(input: Record<string, unknown>): string;
  createWindowProfileItem(input: Record<string, unknown>): unknown;
  globalRuntimeProfile: {globalWindowsMap: Record<number, unknown>; globalActiveWindowId: number | null};
};
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Dedicated independent frames: never changes legacy handshake frame budgets. */
export async function invokeOriginalReadonlyArtifact(ipc:Ipc,contents:Pick<Contents,'id'|'executeJavaScript'>,build:(input:Record<string,unknown>)=>string,sessionId:string,
 request:Readonly<OriginalReadonlyRequest>,stage:OriginalReadonlyStage,timeoutMs:number,expectedContext?:unknown){
 if(!originalReadonlyStages(request).includes(stage)||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw Error('Invalid original artifact invocation');
 const limit=(stage==='source'?12:6)*1048576,invocationId=crypto.randomUUID();let timer:ReturnType<typeof setTimeout>|undefined;
 let listener:Listener=()=>{};let finished=false;
 const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{finished=true;reject(Error('Original artifact handshake timed out; no replay'));},timeoutMs);});
 void deadline.catch(()=>{});
 const frame=new Promise<unknown>((resolve,reject)=>{
  listener=(event,raw)=>{
   if(finished||event.sender.id!==contents.id||typeof raw!=='string')return;
   try{if(Buffer.byteLength(raw,'utf8')>limit)throw Error('Original renderer frame too large');const v=parseUniqueJson(raw);
    if(!object(v)||v.sessionId!==sessionId||v.invocationId!==invocationId)return;resolve(v);
   }catch(error){reject(error);}
  };ipc.on('cliResult',listener);
 });void frame.catch(()=>{});
 try{
  const reader=stage==='dependencies'?(await import('./library-observation.js')).readLibraryHost:undefined;
  const resolver=stage==='dependencies'?(await import('./library-namespace-resolution.js')).resolveMissingCanvasLibrary:undefined;
  if(finished)throw Error('Original artifact invocation expired before dispatch; no replay');
  const code='return await ('+captureOriginalReadonlyArtifact.toString()+')(eda,__CLI__.args.request,__CLI__.args.stage,__CLI__.args.expectedContext'+(reader?',('+reader.toString()+')':'')+(resolver?',('+resolver.toString()+')':'')+');';
  const ack=await Promise.race([contents.executeJavaScript(build({code,args:{request,stage,...(expectedContext===undefined?{}:{expectedContext})},sessionId,renderId:contents.id,invocationId,asyncResults:true,maxResultBytes:limit})),deadline,frame.then(()=>new Promise<never>(()=>{}))]);
  if(!object(ack)||ack.ok!==true||ack.accepted!==true||ack.invocationId!==invocationId)throw Error('Original renderer acknowledgement mismatch');
  const v=await Promise.race([frame,deadline]);
  if(!object(v)||!object(v.reply)||v.reply.ok!==true||typeof v.reply.json!=='string'){
   const reply=object(v)&&object(v.reply)?v.reply:{};const detail=typeof reply.message==='string'?reply.message:typeof reply.error==='string'?reply.error:
    object(reply.error)&&typeof reply.error.message==='string'?reply.error.message:typeof reply.code==='string'?reply.code:'renderer returned no error detail';
   throw Error(`Original ${stage} renderer failed: ${detail.slice(0,256)}`);
  }
  const payload=parseUniqueJson(v.reply.json),bytes=validateOriginalReadonlyArtifact(payload,request,stage);
  if(expectedContext!==undefined&&JSON.stringify(payload.before)!==JSON.stringify(expectedContext))throw Error('Original context drift between stages');
  return {payload,bytes,invocation_id:invocationId};
 }finally{finished=true;if(timer!==undefined)clearTimeout(timer);ipc.removeListener('cliResult',listener);}
}

export async function captureOriginalReadonlyStages(root:string,invoke:(stage:OriginalReadonlyStage,expectedContext?:unknown)=>Promise<{payload:any;bytes:Buffer;invocation_id:string}>,request:Readonly<OriginalReadonlyRequest>){
 const artifacts:unknown[]=[];let expected:unknown;
 const journal=path.join(root,'original-source-readonly-artifacts.jsonl');
 for(const stage of originalReadonlyStages(request)){
  const result=await invoke(stage,expected),raw=validateOriginalReadonlyArtifact(result.payload,request,stage);
  if(!raw.equals(result.bytes))throw Error('Original transport bytes mismatch');
  if(expected!==undefined&&JSON.stringify(expected)!==JSON.stringify(result.payload.before))throw Error('Original stage context changed');expected=result.payload.after;
  const name=stage==='source'?'source-page.esch2':stage==='enet'?'source.enet':stage==='epro2'?'project.epro2':'dependencies.json',destination=path.join(root,name);
  fs.writeFileSync(destination,raw,{flag:'wx'});const observed=fs.readFileSync(destination);
  if(!observed.equals(raw))throw Error('Original artifact raw-byte readback mismatch');
  const metadata={stage,path:name,bytes:observed.length,sha256:crypto.createHash('sha256').update(observed).digest('hex'),before:result.payload.before,after:result.payload.after,invocation_id:result.invocation_id};
  fs.appendFileSync(journal,JSON.stringify(metadata)+'\n',{flag:'a'});artifacts.push(metadata);
 }
 return {contract:request.schema_version===2?'original-source-readonly-v2':'original-source-readonly-v1',artifacts};
}

const PIN_STAGE_PREFIX = '[owned-pcb-pin-stage] ';
const PIN_STAGES = ['renderer-start','project-readiness','project-tree-readiness','project-tree-membership','document-open',
  'document-readiness','active-document-identity','active-pcb-identity','pin-selection','final-active-identity','final-project-membership','complete'] as const;

export const READ_ONLY_CODE = 'return {probe:1,sessionId:__CLI__.sessionId,edaType:typeof eda,editorControl:typeof eda.dmt_EditorControl};';

export function sanitizeObservedRequestUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try { const u = new URL(raw); if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.pathname.length > 2048) return null; return u.origin + u.pathname; } catch { return null; }
}

export function isRelevantDiagnosticUrl(url: string | null): boolean {
  if (url === null) return false;
  try { return /^\/api\/(?:categories(?:\/|$)|v5\/(?:devices|components)(?:\/|$))/.test(new URL(url).pathname); } catch { return false; }
}


export async function boundedEditorCall<T>(operation: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) throw new Error('Invalid editor operation budget');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(label + ' timed out; window cleanup required, no retry')), timeoutMs);
    })]);
  } finally {if (timer !== undefined) clearTimeout(timer);}
}

export function validateReadOnlyFrame(value: unknown, sessionId: string, invocationId: string): Record<string, unknown> {
  if (!object(value) || value.sessionId !== sessionId || value.invocationId !== invocationId || !object(value.reply))
    throw new Error('Renderer frame identity mismatch');
  const reply = value.reply;
  if (reply.ok !== true || typeof reply.json !== 'string') throw new Error('Renderer execution failed or result missing');
  const payload: unknown = JSON.parse(reply.json);
  if (!object(payload) || payload.probe !== 1 || payload.sessionId !== sessionId || payload.edaType !== 'object' || payload.editorControl !== 'object')
    throw new Error('Renderer read-only payload mismatch');
  return payload;
}

export type OwnedPinSelectionRequest = {
  board_uuid: string; project_uuid: string;
  cases: {case_id: string; designator: string; pin_number: string}[];
  board_title?: string;
};
const pinText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length >= 1 && v.length <= max && v === v.trim() && !/[\x00-\x1f\x7f]/u.test(v);
export function validateOwnedPinSelectionRequest(v: unknown): OwnedPinSelectionRequest {
  const uuid = (x: unknown): x is string => typeof x === 'string' && /^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/u.test(x);
  if (!object(v) || Object.keys(v).sort().join(',') !== 'board_uuid,cases,project_uuid' ||
      !uuid(v.board_uuid) || !uuid(v.project_uuid) || !Array.isArray(v.cases) || v.cases.length < 1 || v.cases.length > 96)
    throw Error('Invalid owned PCB pin request');
  const ids = new Set<string>();
  const cases = Array.from(v.cases, c => {
    if (!object(c) || Object.keys(c).sort().join(',') !== 'case_id,designator,pin_number' || !pinText(c.case_id,64) ||
        !pinText(c.designator,64) || !pinText(c.pin_number,64) || c.designator.includes('_') || c.pin_number.includes('_') || ids.has(c.case_id))
      throw Error('Invalid or duplicate owned PCB pin case');
    ids.add(c.case_id);
    return {case_id:c.case_id,designator:c.designator,pin_number:c.pin_number};
  });
  return {board_uuid:v.board_uuid,project_uuid:v.project_uuid,cases};
}

/** Runs only in the fixed owned renderer; keep dependencies explicit for embedding. */
export async function openAndCaptureOwnedPcbPins(api: any, request: OwnedPinSelectionRequest, capture: typeof captureScopedPinSelection,
  diagnostic?: (stage: string) => void) {
  const mark = (stage: string) => diagnostic?.(stage);
  const assertProject = async () => {
    const project = await api.dmt_Project.getCurrentProjectInfo();
    if (project?.uuid !== request.project_uuid || project.itemType !== 'Project' || !Array.isArray(project.data)) throw Error('PCB pin project identity mismatch');
    const matches = project.data.filter((n: any) => (n?.itemType === 'Board' ? n.pcb : n)?.uuid === request.board_uuid);
    const board = matches[0];
    if (matches.length !== 1 || board?.itemType !== 'Board' || board.name !== request.board_title ||
        board.parentProjectUuid !== request.project_uuid || board.pcb?.itemType !== 'PCB' || board.pcb.parentProjectUuid !== request.project_uuid) {
      const safeText = (value: unknown) => typeof value === 'string' ? value.slice(0, 128) : null;
      const candidates = project.data.slice(0, 8).map((node: any) => ({
        item_type: safeText(node?.itemType), uuid: safeText(node?.uuid), name: safeText(node?.name),
        parent_project_uuid: safeText(node?.parentProjectUuid),
        pcb: node?.pcb && typeof node.pcb === 'object' ? {
          item_type: safeText(node.pcb.itemType), uuid: safeText(node.pcb.uuid),
          parent_project_uuid: safeText(node.pcb.parentProjectUuid),
        } : null,
      }));
      throw Error('PCB pin host board membership mismatch: ' + JSON.stringify({
        expected_board_uuid: request.board_uuid, expected_board_title: request.board_title,
        match_count: matches.length, project_nodes_observed: project.data.length, candidates,
      }));
    }
  };
  mark('project-readiness');
  if (await api.dmt_Project.getReadyState(request.project_uuid) !== 'ready') throw Error('PCB pin project not ready');
  mark('project-tree-readiness');
  if (typeof api.dmt_Project.waitForReady !== 'function') throw Error('PCB pin project-tree readiness API unavailable');
  // Leave time in the renderer handshake for membership, document, and pin reads.
  if (await api.dmt_Project.waitForReady(request.project_uuid, 4000) !== true) throw Error('PCB pin project tree not ready');
  mark('project-tree-membership');
  await assertProject();
  mark('document-open');
  const tab = await api.dmt_EditorControl.openDocument(request.board_uuid);
  if (typeof tab !== 'string' || !tab.trim() || tab.length > 256) throw Error('PCB pin document open failed; not retried');
  let ready = false;
  mark('document-readiness');
  for (let attempt = 0; attempt < 24; attempt++) {
    const state = await api.dmt_EditorControl.getDocumentReadyState(tab);
    if (state === 'ready') {ready = true; break;}
    if (state !== 'notLoaded' && state !== 'loading') throw Error('PCB pin document failed readiness');
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  if (!ready) throw Error('PCB pin document not ready; not retried');
  const assertDocument = async (reportInitialStages = true) => {
    if (reportInitialStages) mark('active-document-identity');
    const info = await api.dmt_SelectControl.getCurrentDocumentInfo();
    if (info?.documentType !== 3 || info.uuid !== request.board_uuid || info.parentProjectUuid !== request.project_uuid || info.tabId !== tab)
      throw Error('Opened PCB pin tab is not active');
    if (reportInitialStages) mark('active-pcb-identity');
    const pcb = await api.dmt_Pcb.getCurrentPcbInfo();
    if (pcb?.uuid !== request.board_uuid || pcb.parentProjectUuid !== request.project_uuid || pcb.itemType !== 'PCB') throw Error('Focused PCB identity mismatch');
  };
  await assertDocument();
  const {board_title: _boardTitle, ...selection} = request;
  // Pin the tab returned by openDocument on every operation-context read as well.
  // A second tab for the same PCB must not become the probe's initial context.
  mark('pin-selection');
  const observed = await capture({pcb_PrimitiveComponent:api.pcb_PrimitiveComponent,pcb_SelectControl:api.pcb_SelectControl,dmt_SelectControl:{
    getCurrentDocumentInfo:async () => {
      const info = await api.dmt_SelectControl.getCurrentDocumentInfo();
      if (info?.tabId !== tab) throw Error('Opened PCB pin tab changed during selection');
      return info;
    },
  }}, selection);
  if (observed.tab_id !== tab) throw Error('PCB pin selection tab differs from opened tab');
  mark('final-active-identity');
  await assertDocument(false);
  mark('final-project-membership');
  await assertProject();
  mark('complete');
  return observed;
}

export function validateOwnedPinSelectionResult(v: unknown, request: OwnedPinSelectionRequest): Record<string, unknown> {
  if (!object(v) || Object.keys(v).sort().join(',') !== 'board_uuid,component_pads,engineering_verified,kind,observations,project_uuid,schema_version,tab_id' ||
      v.schema_version !== 2 || v.kind !== 'scoped-pcb-pin-selection-observation' || v.engineering_verified !== false ||
      v.project_uuid !== request.project_uuid || v.board_uuid !== request.board_uuid || !pinText(v.tab_id,256) ||
      !Array.isArray(v.observations) || v.observations.length !== request.cases.length) throw Error('PCB pin observation identity mismatch');
  const designators = [...new Set(request.cases.map(row => row.designator))];
  if (!Array.isArray(v.component_pads) || v.component_pads.length !== designators.length)
    throw Error('PCB component pad inventory coverage mismatch');
  const ids = new Set<string>();
  let units = 0;
  for (const [i, designator] of designators.entries()) {
    const row: unknown = v.component_pads[i];
    if (!object(row) || Object.keys(row).sort().join(',') !== 'component_primitive_id,designator,pads' || row.designator !== designator ||
        !pinText(row.component_primitive_id,512) || ids.has(row.component_primitive_id) || !Array.isArray(row.pads) ||
        row.pads.length < 1 || row.pads.length > 256) throw Error('PCB component pad inventory row mismatch');
    ids.add(row.component_primitive_id);
    for (const pad of row.pads) {
      if (!object(pad) || Object.keys(pad).sort().join(',') !== 'pad_number,parent_component_primitive_id,primitive_id' ||
          pad.parent_component_primitive_id !== row.component_primitive_id || !pinText(pad.primitive_id,512) || ids.has(pad.primitive_id) ||
          (pad.pad_number !== null && (typeof pad.pad_number !== 'string' || pad.pad_number.length > 128 || /[\x00-\x1f\x7f]/u.test(pad.pad_number))))
        throw Error('PCB pad inventory identity or ownership mismatch');
      ids.add(pad.primitive_id);
    }
    units += JSON.stringify(row).length;
  }
  for (let i=0; i<request.cases.length; i++) {
    const c = request.cases[i]!, row: unknown = v.observations[i];
    if (!object(row) || Object.keys(row).sort().join(',') !== 'case_id,designator,pin_number,selected_primitive_ids,triggered' ||
        row.case_id !== c.case_id || row.designator !== c.designator || row.pin_number !== c.pin_number || typeof row.triggered !== 'boolean' ||
        !Array.isArray(row.selected_primitive_ids) || row.selected_primitive_ids.length > 256 ||
        Array.from(row.selected_primitive_ids).some(id => !pinText(id,512)) || new Set(row.selected_primitive_ids).size !== row.selected_primitive_ids.length)
      throw Error('PCB pin observation case mismatch or invalid selected IDs');
    units += JSON.stringify(row).length;
  }
  if (units > 65536) throw Error('PCB pin and pad observation exceeds aggregate budget');
  return v;
}
export function onOwnedCdpConsoleMarker(debuggerApi: Debugger, observe: (text: string) => void): () => void {
  const listener = (_event: unknown, method: string, params: unknown, session?: string) => {
    if (session || method !== 'Runtime.consoleAPICalled' || !object(params) || params.type !== 'info' ||
        !Array.isArray(params.args) || params.args.length !== 1) return;
    const arg: unknown = params.args[0];
    if (object(arg) && arg.type === 'string' && typeof arg.value === 'string' &&
        (arg.value.startsWith(PIN_STAGE_PREFIX) || arg.value.startsWith(TRANSPORT_CONTROL_PREFIX))) observe(arg.value);
  };
  debuggerApi.on('message', listener);
  return () => {debuggerApi.removeListener('message', listener);};
}

function validateScopeControlPages(page: OwnedPageRequest | undefined, pages: readonly OwnedPageRequest[]): asserts pages is readonly [OwnedPageRequest, OwnedPageRequest] {
  const id = (value: unknown): boolean => typeof value === 'string' && value.length >= 16 && value.length <= 64 && !/[^0-9a-f]/.test(value);
  const [a,b] = Array.isArray(pages) ? pages : [];
  if (!page || !a || !b || pages.length !== 2 || [a,b].some(p => !object(p) ||
      !id(p.project_uuid) || !id(p.page_uuid) || !id(p.board_uuid) || !id(p.schematic_uuid) ||
      !pinText(p.board_title, 512) || Object.hasOwn(p, 'source_identity') || p.project_uuid !== page.project_uuid) ||
      Object.hasOwn(page, 'source_identity') || a.page_uuid === b.page_uuid ||
      (['page_uuid','board_uuid','schematic_uuid','board_title'] as const).some(k => page[k] !== a[k]))
    throw new Error('ENET context sequence requires two distinct pinned pages with the first matching the owned page');
}

function validateScopeControlResult(value: unknown, pages: readonly [OwnedPageRequest, OwnedPageRequest]): Record<string, unknown> {
  const diagnostic = (v: Record<string, unknown>, scope: string) => v.scope === scope && v.design_write === 'not-run' &&
    v.engineering_verified === false && v.enet_page_scope === 'unknown' && v.revision_authority === 'unknown';
  const [a,b] = pages;
  if (!object(value) || !diagnostic(value,'enet-context-sequence-only') || value.schema_version !== 1 ||
      value.project_uuid !== a.project_uuid || value.board_changed !== (a.board_uuid !== b.board_uuid) ||
      !Array.isArray(value.observations) || value.observations.length !== 3)
    throw new Error('ENET context sequence diagnostic envelope invalid');
  for (const [index, expected] of [a,b,a].entries()) {
    const observed: unknown = value.observations[index];
    if (!object(observed) || !diagnostic(observed,'enet-context-control-only') || observed.project_uuid !== expected.project_uuid ||
        observed.board_uuid !== expected.board_uuid || observed.schematic_uuid !== expected.schematic_uuid || observed.page_uuid !== expected.page_uuid ||
        observed.canvas_consistency !== 'settled' || !pinText(observed.tab_id, 512) || !['host-board-uuid','manifest-bound-host-board-uuid-unavailable'].some(k => k === observed.board_identity) ||
        typeof observed.page_component_count !== 'number' || !Number.isSafeInteger(observed.page_component_count) || observed.page_component_count < 0 ||
        typeof observed.raw_enet !== 'string' || observed.raw_enet.length > 350000 || Buffer.byteLength(observed.raw_enet, 'utf8') > 1048576)
      throw new Error(`ENET context observation ${index} has invalid identity or diagnostic metadata`);
    const parsed: unknown = JSON.parse(observed.raw_enet);
    if (!object(parsed) || parsed.projectId !== expected.project_uuid || !object(parsed.components) ||
        observed.enet_component_count !== Object.keys(parsed.components).length)
      throw new Error(`ENET context observation ${index} has a mismatching ENET envelope or count`);
  }
  const [first,middle,last] = value.observations;
  if (first.tab_id === middle.tab_id || middle.tab_id === last.tab_id || first.board_identity !== last.board_identity ||
      value.first_page_exact_enet_repeat !== (first.raw_enet === last.raw_enet) ||
      value.first_page_count_repeat !== (first.page_component_count === last.page_component_count))
    throw new Error('ENET context sequence observations contradict the summary');
  return value;
}
export async function invokeReadOnlyHandshake(
  ipc: Ipc, contents: Pick<Contents, 'id' | 'executeJavaScript'> & Partial<Pick<Contents, 'on' | 'removeListener'>>,
  build: (input: Record<string, unknown>) => string, sessionId: string,
  timeoutMs = 10000,
  page?: OwnedPageRequest,
  libraryRequest?: unknown,
  projectExportRequest?: unknown,
  pinSelection?: OwnedPinSelectionRequest,
  recordPinStage?: (stage: typeof PIN_STAGES[number], channel: "webcontents" | "cdp") => void,
  markerDebugger?: Debugger,
  scopeControlPages?: readonly OwnedPageRequest[],
  e5ContextOnly = false,
  e5Writer?: {projectId: string; pageUuid: string; tabId: string},
  padScope?: PadScope & {pairedPage?:OwnedPageRequest; netlistFile?:boolean; instancePins?:boolean; census?:boolean; bindings?:boolean|'units'; placement?:boolean; ipc?:true},
): Promise<Record<string, unknown>> {
  if(padScope && (page || libraryRequest!==undefined || projectExportRequest!==undefined || pinSelection || scopeControlPages || e5ContextOnly || e5Writer))
    throw Error('PCB pad readback requires a dedicated handshake');
  if(padScope?.ipc && (padScope.pairedPage || padScope.netlistFile || padScope.instancePins || padScope.census || padScope.bindings || padScope.placement))
    throw Error('PCB IPC capture requires its own read-only handshake');
  if (libraryRequest !== undefined && !page) throw Error('Library export requires explicit page');
  if (projectExportRequest !== undefined && !page) throw Error('Project export requires explicit page');
  if (libraryRequest !== undefined && projectExportRequest !== undefined) throw Error('Library and project export are mutually exclusive');
  if (page?.source_identity && (libraryRequest!==undefined||projectExportRequest!==undefined)) throw Error('Scoped multiunit read cannot export');
  if (pinSelection && (page || libraryRequest !== undefined || projectExportRequest !== undefined || !pinText(pinSelection.board_title,512)))
    throw Error('PCB pin selection requires a dedicated handshake and pinned board title');
  if (scopeControlPages !== undefined) {
    if (libraryRequest !== undefined || projectExportRequest !== undefined || pinSelection !== undefined)
      throw new Error('ENET context sequence requires a dedicated read-only handshake');
    validateScopeControlPages(page, scopeControlPages);
  }
  const exportRequest = libraryRequest === undefined ? undefined : validateLibraryExportRequest(libraryRequest, page!);
  const archiveRequest = projectExportRequest === undefined ? undefined : validateProjectExportRequest(projectExportRequest, page!);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > (padScope || scopeControlPages !== undefined || archiveRequest?.captureEnet === true ? 30000 : 10000)) throw new Error('Invalid handshake timeout');
  const frameLimit = padScope?.ipc ? 2 * 1048576 : padScope?.pairedPage ? 5 * 1048576 : padScope ? 1048576 : pinSelection ? 512 * 1024 : exportRequest ? 8 * 1048576 : archiveRequest ? Math.max(1048576, (archiveRequest.maxBytes + (archiveRequest.capturePageSource === true ? 524288 : 0) + (archiveRequest.captureEnet === true ? 1048576 : 0)) * 2) : page?.board_uuid ? 8 * 1048576 : page ? 1048576 : 65536;
  if (e5Writer && (page || libraryRequest || projectExportRequest || pinSelection || scopeControlPages || e5ContextOnly || timeoutMs < 1000))
    throw Error('E5 writer requires a dedicated invocation and sufficient budget');
  const invocationId = crypto.randomUUID();
  let listener: Listener;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectFrame!: (error: Error) => void;
  let acknowledgementValidated = false;
  let matchingFrameReceived = false;
  let stageIndex = 0;
  let stageJournalFailed = false;
  const marker = PIN_STAGE_PREFIX + invocationId + ' ';
  const observeStage = (text: unknown, channel: "webcontents" | "cdp"): void => {
    const stage = PIN_STAGES[stageIndex];
    if (stage === undefined || text !== marker + stage) return;
    stageIndex++;
    try {recordPinStage?.(stage, channel);} catch {stageJournalFailed = true;}
  };
  const stageListener = (event: {message?: string; frame?: {parent?: unknown}}, _level?: unknown, legacyMessage?: unknown): void => {
    if (!event?.frame?.parent) observeStage(event?.message ?? legacyMessage, 'webcontents');
  };
  let stopCdpStages: (() => void) | undefined;
  const canObserveStages = pinSelection !== undefined && typeof contents.on === 'function' && typeof contents.removeListener === 'function';
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const awaiting = acknowledgementValidated ? 'result-frame' : 'acknowledgement';
      reject(Object.assign(new Error(`Renderer handshake timed out awaiting ${awaiting}; not retried`), {
        observation: {kind:'renderer-handshake-timeout', awaiting,
          acknowledgement_validated: acknowledgementValidated, matching_frame_received: matchingFrameReceived,
          ...(pinSelection ? {renderer_stage_observation: {available: canObserveStages || markerDebugger !== undefined,
            last_entered: PIN_STAGES[stageIndex - 1] ?? null, stage_count: stageIndex, journal_failed: stageJournalFailed}} : {})},
      }));
    }, timeoutMs);
  });
  void deadline.catch(() => {});
  const frame = new Promise<unknown>((resolve, reject) => {
    rejectFrame = reject;
    listener = (event, raw) => {
      if (event.sender.id !== contents.id || typeof raw !== 'string') return;
      // Unrelated senders/identities are ignored, never accepted as this invocation.
      let parsed: unknown;
      try {
        if (Buffer.byteLength(raw, 'utf8') > frameLimit) throw new Error('Renderer frame too large');
        parsed = JSON.parse(raw);
      } catch (error) { reject(error); return; }
      if (!object(parsed) || parsed.sessionId !== sessionId || parsed.invocationId !== invocationId) return;
      matchingFrameReceived = true;
      resolve(parsed);
    };
    ipc.on('cliResult', listener);
  });
  // Attach immediately: a frame may fail while the execution acknowledgement is pending.
  void frame.catch(() => {});
  try {
    if (canObserveStages) contents.on!('console-message', stageListener);
    if (pinSelection && markerDebugger) stopCdpStages = onOwnedCdpConsoleMarker(markerDebugger, text => observeStage(text, 'cdp'));
    const ipcCode = padScope?.ipc
      ? 'const ipc=await ('+(require('./scoped-pcb-ipc.cjs') as typeof import('./scoped-pcb-ipc.cjs')).captureScopedPcbIpc.toString()+')(eda,pads);'
      : '';
    const code = pinSelection ? 'const __diag={stage:"renderer-start",last_completed:null};' +
      'const __stages=' + JSON.stringify(PIN_STAGES.slice(1)) + ';' +
      'const __emit=s=>{try{console.info(' + JSON.stringify(marker) + '+s);}catch{}};__emit(__diag.stage);' +
      'const __mark=s=>{if(__stages.indexOf(s)>=0){__diag.last_completed=__diag.stage;__diag.stage=s;__emit(s);}};' +
      'try{const __result=await (' + openAndCaptureOwnedPcbPins.toString() + ')(eda,__CLI__.args,(' + captureScopedPinSelection.toString() + '),__mark);' +
      'return {__ownedPinProbe:1,diagnostics:__diag,result:__result};}' +
      'catch(__error){return {__ownedPinProbe:1,diagnostics:__diag,failed:true};}'
      : scopeControlPages !== undefined ? 'return await (' + observeOwnedEnetContextSequence.toString() + ')(eda,__CLI__.args,(' + readOwnedPage.toString() + '));'
      : exportRequest ? 'const page=await (' + readOwnedPage.toString() + ')(eda,__CLI__.args);' +
      'page.library_export=await (' + exportOwnedDeviceLibrary.toString() + ')(eda,' + JSON.stringify(exportRequest) + ');return page;'
      : archiveRequest ? 'const page=await (' + readOwnedPage.toString() + ')(eda,__CLI__.args,' + JSON.stringify(archiveRequest.archiveOnly === true ? {archiveContextOnly:true, captureEnet:archiveRequest.captureEnet} : {}) + ');' +
      'page.project_export=await (' + exportOwnedProjectArchive.toString() + ')(eda,' + JSON.stringify(archiveRequest) + ',(' + parseUniqueJson.toString() + '),(' + ScopedEnetParseError.toString() + '));return page;'
      : page?.source_identity ? 'return await (' + readOwnedPage.toString() + ')(eda,__CLI__.args,{},(' + verifyScopedMultiunitSample.toString() + '));'
      : page ? 'return await (' + readOwnedPage.toString() + ')(eda,__CLI__.args,' + (e5ContextOnly ? '{archiveContextOnly:true}' : '{}') + ');' : e5Writer
        ? 'const writer=await(async()=>{'+buildOwnedE5SaveCloseCode(e5Writer, timeoutMs-250)+'})();return {...(()=>{'+READ_ONLY_CODE+'})(),writer};'
        : padScope ? 'const pads=await ('+capturePcbPadNets.toString()+')(eda,__CLI__.args,('+validatePcbPadNets.toString()+'));'+
          ipcCode+
          (padScope.pairedPage ? 'const pair=await ('+captureNetlistPair.toString()+')(eda,pads,__CLI__.args.pairedPage,('+readOwnedPage.toString()+'),__CLI__.args.netlistFile,__CLI__.args.instancePins,__CLI__.args.census,__CLI__.args.bindings,__CLI__.args.placement);' : '')+
          'return {...(()=>{'+READ_ONLY_CODE+'})(),pads'+(padScope.ipc?',ipc':padScope.pairedPage?',pair':'')+'};'
        : READ_ONLY_CODE;
    const expression = build({code, args: padScope ?? scopeControlPages ?? pinSelection ?? page ?? {}, sessionId, renderId: contents.id, invocationId, asyncResults: true, maxResultBytes: frameLimit});
    const ack = await Promise.race([
      contents.executeJavaScript(expression),
      deadline,
      frame.then(() => new Promise<never>(() => {})),
    ]);
    if (!object(ack) || ack.ok !== true || ack.accepted !== true || ack.invocationId !== invocationId)
      throw new Error('Renderer acknowledgement mismatch');
    acknowledgementValidated = true;
    const value = await Promise.race([frame, deadline]);
    let payload: Record<string, unknown>;
    let rendererDiagnostics: Record<string, unknown> | undefined;
    if (scopeControlPages !== undefined) {
      try {
        validateScopeControlPages(page, scopeControlPages);
        if (!object(value) || value.sessionId !== sessionId || value.invocationId !== invocationId || !object(value.reply) || value.reply.ok !== true || typeof value.reply.json !== 'string')
          throw new Error('ENET context sequence result frame failed');
        payload = validateScopeControlResult(JSON.parse(value.reply.json), scopeControlPages);
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {observation: {ack, frame: value}});
      }
    } else if (page) {
      try {
      if (!object(value) || value.sessionId !== sessionId || value.invocationId !== invocationId || !object(value.reply) || value.reply.ok !== true || typeof value.reply.json !== 'string')
        throw Object.assign(new Error('Page read result envelope failed'), {observation: {ack, frame: value}});
      const result: unknown = JSON.parse(value.reply.json);
      if (!object(result) || !object(result.project) || result.project.uuid !== page.project_uuid ||
          !object(result.after) || result.after.uuid !== page.page_uuid || result.after.parentProjectUuid !== page.project_uuid ||
          result.board_uuid !== page.board_uuid || result.design_write !== 'not-run' || result.engineering_verified !== false ||
          (archiveRequest?.archiveOnly === true || e5ContextOnly
            ? result.scope !== 'archive-context-only' || result.netlist_scope !== 'not-run' || 'netlist' in result || 'samples' in result
            : result.stability !== 'two-consecutive-samples-equal' || !Array.isArray(result.samples) || result.samples.length !== 2))
        throw new Error('Page read result identity or stability missing');
      if (page.board_uuid !== undefined &&
          ((result.board_identity !== 'host-board-uuid' && result.board_identity !== 'manifest-bound-host-board-uuid-unavailable') ||
          (archiveRequest?.archiveOnly !== true && !e5ContextOnly && (!Array.isArray(result.samples) || result.samples.some(sample => !object(sample) ||
            sample.board_uuid !== page.board_uuid || sample.board_identity !== result.board_identity)))))
        throw new Error('Scoped page board identity evidence missing or inconsistent');
      if (page.source_identity) {
        const {verifyScopedMultiunitHistoricalPageCapture}=await import('./historical-page-capture.js');
        verifyScopedMultiunitHistoricalPageCapture({ack, frame:value,payload:result,scope:'read-only-handshake',design_write:'not-run'},
          {project_uuid:page.project_uuid,page_uuid:page.page_uuid,session_id:sessionId},
          {board_uuid:page.source_identity.board_uuid,board_title:page.board_title!,schematic_uuid:page.source_identity.schematic_uuid},page.source_identity);
      } else if (Object.hasOwn(result,'multiunit') || (Array.isArray(result.samples) && result.samples.some(s=>object(s)&&Object.hasOwn(s,'multiunit'))))
        throw Error('Unexpected scoped multiunit evidence');
      payload = result;
      if (exportRequest) validateLibraryExportResult(result.library_export, exportRequest);
      if (archiveRequest) {
        const exported = result.project_export as any;
        if (object(exported?.file) && exported.file.sha256 === null && typeof exported.file.base64 === 'string')
          exported.file.sha256 = crypto.createHash('sha256').update(Buffer.from(exported.file.base64, 'base64')).digest('hex');
        if (archiveRequest.capturePageSource === true && object(exported?.page_source) && exported.page_source.sha256 === null && typeof exported.page_source.base64 === 'string' && exported.page_source.base64.length <= 699052)
          exported.page_source.sha256 = crypto.createHash('sha256').update(Buffer.from(exported.page_source.base64, 'base64')).digest('hex');
        if (archiveRequest.captureEnet === true && object(exported?.enet) && exported.enet.sha256 === null && typeof exported.enet.base64 === 'string' && exported.enet.base64.length <= 1398104)
          exported.enet.sha256 = crypto.createHash('sha256').update(Buffer.from(exported.enet.base64, 'base64')).digest('hex');
        validateProjectExportResult(exported, archiveRequest);
        if (exported.before.tabId !== (result.after as Record<string, unknown>).tabId)
          throw new Error('Project export tab differs from the observed page');
      }
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {observation: {ack, frame: value}});
      }
    } else if (pinSelection) {
      try {
        if (!object(value) || value.sessionId !== sessionId || value.invocationId !== invocationId || !object(value.reply) || value.reply.ok !== true || typeof value.reply.json !== 'string')
          throw Error('PCB pin result envelope failed');
        const rendererResult: unknown = JSON.parse(value.reply.json);
        const stages: readonly string[] = PIN_STAGES;
        if (!object(rendererResult) || Object.keys(rendererResult).sort().join(',') !== '__ownedPinProbe,diagnostics,failed' &&
            Object.keys(rendererResult).sort().join(',') !== '__ownedPinProbe,diagnostics,result' || rendererResult.__ownedPinProbe !== 1 ||
            !object(rendererResult.diagnostics) || Object.keys(rendererResult.diagnostics).sort().join(',') !== 'last_completed,stage' ||
            !stages.includes(rendererResult.diagnostics.stage as string))
          throw Error('PCB pin renderer diagnostics envelope invalid');
        const stageIndex = stages.indexOf(rendererResult.diagnostics.stage as string);
        const expectedPrevious = stageIndex === 0 ? null : stages[stageIndex - 1];
        if (rendererResult.diagnostics.last_completed !== expectedPrevious)
          throw Error('PCB pin renderer stage sequence invalid');
        rendererDiagnostics = {stage: rendererResult.diagnostics.stage, last_completed: rendererResult.diagnostics.last_completed};
        if (Object.hasOwn(rendererResult, 'failed')) {
          if (Object.keys(rendererResult).sort().join(',') !== '__ownedPinProbe,diagnostics,failed' || rendererResult.failed !== true)
            throw Error('PCB pin renderer failure envelope invalid');
          throw Object.assign(new Error('PCB pin renderer probe failed at ' + String(rendererDiagnostics.stage)), {
            observation: {kind:'pcb-pin-probe-failure', diagnostics: rendererDiagnostics},
          });
        }
        if (Object.keys(rendererResult).sort().join(',') !== '__ownedPinProbe,diagnostics,result' || rendererDiagnostics.stage !== 'complete')
          throw Error('PCB pin renderer success envelope invalid');
        payload = validateOwnedPinSelectionResult(rendererResult.result, pinSelection);
      } catch (error) {
        if (error instanceof Error && (error as any).observation?.kind === 'pcb-pin-probe-failure') {
          const diagnostics = (error as any).observation.diagnostics;
          throw Object.assign(error, {observation: {kind:'pcb-pin-probe-failure', ack, frame:value, diagnostics}});
        }
        throw Object.assign(error instanceof Error ? error : new Error('PCB pin result validation failed'), {
          observation: {kind:'pcb-pin-result-validation-failed', ack, frame:value, diagnostics:rendererDiagnostics},
        });
      }
    } else if (padScope?.ipc || padScope?.bindings || padScope?.census || padScope?.netlistFile || padScope?.instancePins) {
      try {payload=validateReadOnlyFrame(value,sessionId,invocationId);}
      catch(error){
        throw Object.assign(error instanceof Error?error:Error('File comparison failed'),
          {observation:{kind:padScope.ipc?'ipc-frame-failure':padScope.bindings?'bindings-frame-failure':padScope.census?'census-frame-failure':padScope.instancePins?'instance-pins-frame-failure':'netlist-file-frame-failure',ack,frame:value}});
      }
    } else payload = validateReadOnlyFrame(value, sessionId, invocationId);
    if(padScope) validatePcbPadNets(payload.pads,padScope);
    if(padScope?.ipc && (!object(payload.ipc) || Object.hasOwn(payload,'pair')))
      throw Error('PCB IPC frame payload missing or mixed with a netlist pair');
    return {ack, frame: value, payload, scope: e5Writer ? 'e5-writer-invocation' : 'read-only-handshake', design_write: e5Writer ? 'unknown' : 'not-run',
      ...(pinSelection ? {renderer_diagnostics: rendererDiagnostics} : {})};
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    stopCdpStages?.();
    if (canObserveStages) contents.removeListener!('console-message', stageListener);
    ipc.removeListener('cliResult', listener!);
    rejectFrame(new Error('Handshake listener disposed'));
  }
}

const TRANSPORT_CONTROL_PREFIX = '[owned-pcb-transport-control] ';

export async function observeOwnedPcbTransport(
  ipc: Ipc, contents: Contents, build: (input: Record<string, unknown>) => string, sessionId: string,
  deadline: number, record: (step: string, detail: unknown) => void, markerDebugger?: Debugger,
): Promise<void> {
  const tag = TRANSPORT_CONTROL_PREFIX + crypto.randomUUID();
  const ordinary = tag + ' ordinary', command = tag + ' command';
  const emit = (marker: string) => `try{console.info(${JSON.stringify(marker)});}catch{}`;
  let ordinaryObserved = false, commandObserved = false, ordinaryCdp = false, commandCdp = false;
  const listener = (event: {message?: string; frame?: {parent?: unknown}}, _level?: unknown, legacyMessage?: unknown) => {
    if (event?.frame?.parent) return;
    const text = event?.message ?? legacyMessage;
    if (text === ordinary) ordinaryObserved = true;
    if (text === command) commandObserved = true;
  };
  const markerListenerAvailable = typeof contents.removeListener === 'function';
  if (markerListenerAvailable) contents.on('console-message', listener);
  const stopCdp = markerDebugger && onOwnedCdpConsoleMarker(markerDebugger, text => {
    if (text === ordinary) ordinaryCdp = true;
    if (text === command) commandCdp = true;
  });
  try {
    let ordinaryReturned = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const budget = Math.min(1500, deadline - Date.now());
      if (budget > 0) ordinaryReturned = await Promise.race([
        contents.executeJavaScript(`(() => {${emit(ordinary)}return 1;})()`),
        new Promise(resolve => {timer = setTimeout(() => resolve(null), budget);}),
      ]) === 1;
    } catch { /* No successful ordinary result observed. */ }
    finally {if (timer !== undefined) clearTimeout(timer);}
    let commandReturned = false;
    let failure: unknown = ordinaryReturned ? null : {kind:'command-control-not-dispatched'};
    if (ordinaryReturned) try {
      const budget = Math.min(4000, deadline - Date.now());
      if (budget < 1) throw Error('Owned editor budget exhausted before command control');
      await invokeReadOnlyHandshake(ipc, contents,
        input => build({...input, code: emit(command) + READ_ONLY_CODE}), sessionId, budget);
      commandReturned = true;
    } catch (error) {
      failure = object(error) && object(error.observation) ? error.observation :
        {message: error instanceof Error ? error.message : 'Unknown transport control failure'};
    }
    record('pcb-pin-transport-controls', {marker_listener_available:markerListenerAvailable, ordinary_returned:ordinaryReturned, ordinary_marker_observed:ordinaryObserved,
      cdp_listener_available:markerDebugger !== undefined, ordinary_cdp_marker_observed:ordinaryCdp, command_cdp_marker_observed:commandCdp,
      command_result_validated:commandReturned, command_marker_observed:commandObserved, command_failure:failure});
    if (!ordinaryReturned || !commandReturned) throw Error('PCB pin transport controls did not both return; pin probe not dispatched');
  } finally {
    stopCdp?.();
    if (markerListenerAvailable) contents.removeListener!('console-message', listener);
  }
}

export async function observeOwnedPcbProjectApis(
  ipc: Ipc, contents: Pick<Contents, 'id' | 'executeJavaScript'>, build: (input: Record<string, unknown>) => string,
  sessionId: string, request: Omit<OwnedPinSelectionRequest,'cases'>, deadline: number,
  record: (step: string, detail: unknown) => void,
): Promise<void> {
  const project = JSON.stringify(request.project_uuid), pcb = JSON.stringify(request.board_uuid), title = JSON.stringify(request.board_title);
  const snapshot = `const p=await eda.dmt_Project.getCurrentProjectInfo();const a=Array.isArray(p?.data)?p.data:null;` +
    `const matches=a?.filter(n=>(n?.itemType==='Board'?n.pcb:n)?.uuid===${pcb});const b=matches?.[0];` +
    `return {identity:p?.uuid===${project}&&p?.itemType==='Project',nodes:a?.length??null,pcb_matches:matches?.length??null,` +
    `member:matches?.length===1&&b.itemType==='Board'&&b.name===${title}&&b.parentProjectUuid===${project}&&` +
    `b.pcb?.itemType==='PCB'&&b.pcb.parentProjectUuid===${project}};`;
  const probes = [
    ['project-ready-state', 2500, `const s=await eda.dmt_Project.getReadyState(${project});return {ready:s==='ready'};`],
    ['project-tree-snapshot', 2500, snapshot],
    ['project-tree-wait', 5000, `if(typeof eda.dmt_Project.waitForReady!=='function')return {state:'unavailable'};` +
      `const r=await eda.dmt_Project.waitForReady(${project},4000);return {state:r===true?'ready':r===false?'false':'unexpected'};`],
    ['project-tree-after-wait', 2500, snapshot],
  ] as const;
  let ready = false, identity = false, wait = false, member = false;
  for (const [stage, limit, body] of probes) {
    const budget = Math.min(limit, deadline - Date.now());
    if (budget < 1) throw Error('Owned editor budget exhausted before PCB project control');
    record('pcb-project-api-dispatching', {stage, budget});
    try {
      const handshake = await invokeReadOnlyHandshake(ipc, contents, input => build({...input,
        code: `const project_probe=await(async()=>{${body}})();return {...(()=>{${READ_ONLY_CODE}})(),project_probe};`,
      }), sessionId, budget);
      const payload = object(handshake.payload) ? handshake.payload.project_probe : null;
      if (!object(payload)) throw Error('PCB project API control payload missing');
      const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
      if (stage === 'project-ready-state' && Object.keys(payload).join(',') === 'ready' && typeof payload.ready === 'boolean') ready = payload.ready;
      else if ((stage === 'project-tree-snapshot' || stage === 'project-tree-after-wait') &&
          Object.keys(payload).sort().join(',') === 'identity,member,nodes,pcb_matches' &&
          typeof payload.identity === 'boolean' && typeof payload.member === 'boolean' &&
          ((payload.nodes === null && payload.pcb_matches === null) ||
          (count(payload.nodes) && count(payload.pcb_matches) && payload.pcb_matches <= payload.nodes)) &&
          (!payload.member || payload.pcb_matches === 1)) {
        identity = payload.identity && payload.nodes !== null;
        member = payload.member;
      }
      else if (stage === 'project-tree-wait' && Object.keys(payload).join(',') === 'state' &&
          ['ready','false','unavailable','unexpected'].some(state => state === payload.state)) wait = payload.state === 'ready';
      else throw Error('PCB project API control payload invalid');
      record('pcb-project-api-returned', {stage, payload});
    } catch (error) {
      record('pcb-project-api-failed', {stage, observation: object(error) && object(error.observation) ? error.observation : null});
      throw error;
    }
    if ((stage === 'project-tree-snapshot' || stage === 'project-tree-after-wait') && !identity)
      throw Error('PCB project control identity did not match; pin probe not dispatched');
    if (stage === 'project-tree-wait' && (!ready || !wait))
      throw Error('PCB project controls returned without readiness; pin probe not dispatched');
    if (stage === 'project-tree-after-wait' && !member)
      throw Error('PCB project control membership not established after readiness; pin probe not dispatched');
  }
}

type ProjectTreeControl = 'same-board' | 'paired';

/** Read the project APIs in separate correlated frames before opening either page. */
export async function observeOwnedEnetProjectApis(
  ipc: Ipc, contents: Pick<Contents, 'id' | 'executeJavaScript'>, build: (input: Record<string, unknown>) => string,
  sessionId: string, pages: readonly OwnedPageRequest[], deadline: number,
  record: (step: string, detail: unknown) => void, mode: ProjectTreeControl = 'same-board',
): Promise<void> {
  validateScopeControlPages(pages[0], pages);
  const [a,b] = pages;
  if (mode !== 'paired' && (mode !== 'same-board' || a.board_uuid !== b.board_uuid || a.board_title !== b.board_title))
    throw Error('ENET project control requires two pages on one pinned board');
  const project = JSON.stringify(a.project_uuid);
  const snapshot = `const p=await eda.dmt_Project.getCurrentProjectInfo();` +
    `const identity=p?.uuid===${project}&&p?.itemType==='Project';` +
    `if(!identity||!Array.isArray(p.data))return {identity,nodes:null,a_matches:null,b_matches:null,a_member:false,b_member:false};` +
    `const entries=p.data;const boards=entries.filter(n=>n?.itemType==='Board');` +
    `const inspect=r=>{const matches=[];for(const board of boards){const s=board.schematic;if(Array.isArray(s?.page))` +
    `for(const page of s.page)if(page?.itemType==='Schematic Page'&&page.uuid===r.page_uuid)matches.push({board,s,page});}` +
    `if(matches.length!==1)return [matches.length,false];const {board,s,page}=matches[0];` +
    `const parents=boards.filter(b=>b.schematic?.uuid===r.schematic_uuid);const boardIds=boards.filter(b=>b.uuid===r.board_uuid);` +
    `const boardMatches=Object.hasOwn(board,'uuid')?boardIds.length===1&&boardIds[0]===board:boardIds.length===0;` +
    `return [1,boardMatches&&parents.length===1&&parents[0]===board&&s.itemType==='Schematic'&&` +
    `page.parentSchematicUuid===r.schematic_uuid&&s.parentBoardName===r.board_title&&board.name===r.board_title&&` +
    `s.parentProjectUuid===${project}&&board.parentProjectUuid===${project}];};` +
    `const [a_matches,a_member]=inspect(${JSON.stringify(a)}),[b_matches,b_member]=inspect(${JSON.stringify(b)});` +
    `return {identity,nodes:entries.length,a_matches,b_matches,a_member,b_member};`;
  const probes = [
    ['project-tree-before', 2500, snapshot],
    ['project-ready-state', 2500, `if(typeof eda.dmt_Project.getReadyState!=='function')return {state:'unavailable'};` +
      `const value=await eda.dmt_Project.getReadyState(${project});return {state:value==='ready'?'ready':'other'};`],
    ['project-tree-wait', 5500, `if(typeof eda.dmt_Project.waitForReady!=='function')return {state:'unavailable'};` +
      `const value=await eda.dmt_Project.waitForReady(${project},4000);return {state:value===true?'true':value===false?'false':'other'};`],
    ['project-tree-after', 2500, snapshot],
  ] as const;
  const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
  let waited = false;
  for (const [stage, limit, body] of probes) {
    const budget = Math.min(limit, deadline - Date.now());
    if (budget < 1) throw Error('Owned editor budget exhausted before ENET project control');
    record('enet-project-api-dispatching', {stage, budget});
    let payload: Record<string, unknown>;
    try {
      const handshake = await invokeReadOnlyHandshake(ipc, contents, input => build({...input,
        code: `const project_probe=await(async()=>{${body}})();return {...(()=>{${READ_ONLY_CODE}})(),project_probe};`,
      }), sessionId, budget);
      const value = object(handshake.payload) ? handshake.payload.project_probe : null;
      if (!object(value)) throw Error('ENET project API control payload missing');
      if (stage === 'project-tree-before' || stage === 'project-tree-after') {
        if (Object.keys(value).sort().join(',') !== 'a_matches,a_member,b_matches,b_member,identity,nodes' ||
            typeof value.identity !== 'boolean' || typeof value.a_member !== 'boolean' || typeof value.b_member !== 'boolean' ||
            !(value.nodes === null && value.a_matches === null && value.b_matches === null && !value.a_member && !value.b_member ||
              value.identity && count(value.nodes) && count(value.a_matches) && count(value.b_matches)) ||
            (value.a_member && value.a_matches !== 1) || (value.b_member && value.b_matches !== 1))
          throw Error('ENET project tree control payload invalid');
      } else {
        const states = stage === 'project-tree-wait' ? ['unavailable','true','false','other'] : ['unavailable','ready','other'];
        if (Object.keys(value).join(',') !== 'state' || typeof value.state !== 'string' || !states.includes(value.state))
          throw Error('ENET project state control payload invalid');
      }
      payload = value;
    } catch (error) {
      const observation = object(error) && object(error.observation) ? error.observation : null;
      const kind = observation?.kind === 'renderer-handshake-timeout' ? 'frame-timeout' : 'failed';
      record('enet-project-api-failed', {stage, kind});
      throw Error(`ENET project API ${stage} ${kind}; no further command dispatched`);
    }
    record('enet-project-api-returned', {stage, payload});
    if ((stage === 'project-tree-before' || stage === 'project-tree-after') && (!payload.identity || payload.nodes === null))
      throw Error('ENET project control identity did not match; sequence not dispatched');
    if (stage === 'project-tree-wait') waited = payload.state === 'true';
    if (stage === 'project-tree-after' && (!waited || !payload.a_member || !payload.b_member))
      throw Error('ENET project control readiness or membership not established after wait; sequence not dispatched');
  }
}

/** Independent observations only; none of these results stand in for the five-case readback. */
export async function observeOwnedPcbDocumentApis(
  ipc: Ipc, contents: Pick<Contents, 'id' | 'executeJavaScript'>, build: (input: Record<string, unknown>) => string,
  sessionId: string, request: OwnedPinSelectionRequest, deadline: number,
  record: (step: string, detail: unknown) => void,
): Promise<void> {
  const observe = async (stage: string, limit: number, body: string, accept: (value: unknown) => boolean) => {
    const budget = Math.min(limit, deadline - Date.now());
    if (budget < 1) throw Error('Owned editor budget exhausted before PCB document control');
    record('pcb-document-api-dispatching', {stage,budget});
    try {
      const result = await invokeReadOnlyHandshake(ipc, contents, input => build({...input,
        code: `const document_probe=await(async()=>{${body}})();return {...(()=>{${READ_ONLY_CODE}})(),document_probe};`,
      }), sessionId, budget);
      const payload = object(result.payload) ? result.payload.document_probe : null;
      if (!accept(payload)) throw Error(`PCB document control rejected: ${stage}`);
      record('pcb-document-api-returned', {stage,payload:stage === 'document-open' || stage === 'first-pin-component' ? {identity_returned:true} : payload});
      return payload;
    } catch (error) {
      record('pcb-document-api-failed', {stage,observation:object(error) && object(error.observation) ? error.observation : null});
      throw error;
    }
  };
  const project = JSON.stringify(request.project_uuid), pcb = JSON.stringify(request.board_uuid);
  // A cold PCB open can still be loading component data after 3.5 seconds.
  // Allow one bounded open; the overall editor deadline still applies.
  const tab = JSON.stringify(await observe('document-open', 10000,
    `const t=await eda.dmt_EditorControl.openDocument(${pcb});return typeof t==='string'&&t.length<=256?t:null;`,
    value => pinText(value,256)));
  const trueResult = (value: unknown) => value === true;
  await observe('document-ready',6000,
    `for(let i=0;i<24;i++){const s=await eda.dmt_EditorControl.getDocumentReadyState(${tab});` +
    `if(s==='ready')return true;if(s!=='loading'&&s!=='notLoaded')return false;await new Promise(r=>setTimeout(r,200));}return false;`, trueResult);
  const context = `const context=async()=>{const i=await eda.dmt_SelectControl.getCurrentDocumentInfo();` +
    `return i?.documentType===3&&i.uuid===${pcb}&&i.parentProjectUuid===${project}&&i.tabId===${tab};};`;
  await observe('active-document',2500,`${context}return await context();`,trueResult);
  await observe('active-pcb',2500,`const b=await eda.dmt_Pcb.getCurrentPcbInfo();` +
    `return b?.uuid===${pcb}&&b.parentProjectUuid===${project}&&b.itemType==='PCB';`,trueResult);
  const first = request.cases[0];
  if (!first) throw Error('PCB document control has no pin case');
  const componentId = JSON.stringify(await observe('first-pin-component',3000, `${context}if(!await context())return null;` +
    `const a=await eda.pcb_PrimitiveComponent.getAll();if(!Array.isArray(a)||a.length<1||a.length>4096)return null;` +
    `const m=a.filter(c=>c.getState_Designator()===${JSON.stringify(first.designator)});` +
    `const id=m.length===1?m[0].getState_PrimitiveId():null;return await context()&&typeof id==='string'&&id.length<=512?id:null;`,
    value => pinText(value,512)));
  await observe('first-pin-pads',3500,`${context}if(!await context())return null;` +
    `const a=await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(${componentId});if(!Array.isArray(a)||a.length<1||a.length>256)return null;` +
    `const ids=new Set();let matches=0;for(const p of a){const id=p.getState_PrimitiveId();` +
    `if(typeof id!=='string'||!id.trim()||id.length>512||ids.has(id)||id===${componentId}||p.getState_ParentComponentPrimitiveId()!==${componentId})return null;` +
    `ids.add(id);if(p.getState_PadNumber()===${JSON.stringify(first.pin_number)})matches++;}` +
    `return await context()?{pads:a.length,matching_number:matches}:null;`,
    value => object(value) && Object.keys(value).sort().join(',') === 'matching_number,pads' &&
      Number.isInteger(value.pads) && Number(value.pads) >= 1 && Number(value.pads) <= 256 &&
      Number.isInteger(value.matching_number) && Number(value.matching_number) >= 0 && Number(value.matching_number) <= Number(value.pads));
}

export async function probeOwnedEditor(root: string, genericHost: Host, runtime?: EditorRuntime,
  page?: OwnedPageRequest & {manifest:string}, assemblyRequest?: unknown, libraryRequest?: unknown, projectExportRequest?: unknown, projectImport?: {request: PreparedProjectImport; onResult: (invocation: Awaited<ReturnType<typeof invokeOwnedProjectImport>>) => void}, pinSelection?: OwnedPinSelectionRequest & {manifest:string},
  scopeControlPages?: readonly OwnedPageRequest[], projectTreeControl?: ProjectTreeControl, e5TabReadOnly = false, e5SaveClose = false, originalRequest?:Readonly<OriginalReadonlyRequest>, padPcbUuid?:string, paired:PairMode=false): Promise<Record<string, unknown>> {
  if(paired && (!padPcbUuid || !page || (paired!=='ipc' && !page.schematic_uuid)))
    throw Error('Dedicated paired read requires PCB and schematic');
  if(padPcbUuid!==undefined && (!/^[a-f0-9]{16,64}$/u.test(padPcbUuid) || !page?.board_uuid || !pinText(page.board_title,512) ||
      originalRequest || assemblyRequest!==undefined || libraryRequest!==undefined || projectExportRequest!==undefined || projectImport ||
      pinSelection || scopeControlPages || projectTreeControl || e5TabReadOnly || e5SaveClose || page.source_identity))
    throw Error('PCB pad readback requires a dedicated scoped session');
  if(originalRequest&&(!page||assemblyRequest||libraryRequest||projectExportRequest||projectImport||pinSelection||scopeControlPages||projectTreeControl||e5TabReadOnly||e5SaveClose))throw Error('Original source requires a dedicated read-only route');
  if (e5TabReadOnly && (!page || assemblyRequest !== undefined || libraryRequest !== undefined || projectExportRequest !== undefined || projectImport || pinSelection || scopeControlPages || projectTreeControl))
    throw Error('E5 tab census requires a dedicated owned schematic page');
  if (projectTreeControl !== undefined && (scopeControlPages === undefined ||
      (projectTreeControl !== 'paired' && (projectTreeControl !== 'same-board' ||
        scopeControlPages[0]?.board_uuid !== scopeControlPages[1]?.board_uuid ||
        scopeControlPages[0]?.board_title !== scopeControlPages[1]?.board_title))))
    throw new Error('ENET project tree control requires an explicit pinned page pair');
  if (scopeControlPages !== undefined) {
    if (assemblyRequest !== undefined || libraryRequest !== undefined || projectExportRequest !== undefined || projectImport !== undefined || pinSelection !== undefined)
      throw new Error('ENET context sequence requires its own fresh read-only session');
    validateScopeControlPages(page, scopeControlPages);
  }
  if (pinSelection && (page || assemblyRequest !== undefined || libraryRequest !== undefined || projectExportRequest !== undefined || projectImport))
    throw Error('PCB pin selection requires its own fresh session');
  if (e5SaveClose && !e5TabReadOnly) throw Error('E5 save-close requires a scoped tab baseline');
  const ownedProject = page ?? pinSelection;
  if (page?.source_identity && (assemblyRequest!==undefined||libraryRequest!==undefined||projectExportRequest!==undefined||projectImport!==undefined))
    throw Error('Scoped multiunit read must run alone');
  if (projectImport && (page || assemblyRequest !== undefined || libraryRequest !== undefined || projectExportRequest !== undefined))
    throw Error('Offline import requires its own fresh start-page session');
  if (assemblyRequest !== undefined && !page) throw Error('Assembly requires explicit owned project page');
  if (libraryRequest !== undefined && (!page || assemblyRequest !== undefined)) throw Error('Library export requires read-only owned project page');
  if (projectExportRequest !== undefined && (!page || assemblyRequest !== undefined || libraryRequest !== undefined)) throw Error('Project export requires read-only owned project page');
  const captureEnet = projectExportRequest !== undefined && validateProjectExportRequest(projectExportRequest, page!).captureEnet === true;
  for (const name of ['startURL', 'editorWebPreferences', 'buildProbeExpression', 'buildRunExpression', 'createWindowProfileItem'])
    if (typeof genericHost[name] !== 'function') throw new Error('Missing owned editor helper: ' + name);
  const host = genericHost as EditorHost;
  if (!host.globalRuntimeProfile || !object(host.globalRuntimeProfile.globalWindowsMap)) throw new Error('Missing owned window registry');
  const {BrowserWindow, ipcMain} = runtime ?? require('electron') as EditorRuntime;
  if (ipcMain.listenerCount('getSessionId') || ipcMain.listenerCount('getWinId')) throw new Error('Owned IPC channel already has an owner');
  const url = host.startURL(ownedProject?.manifest);
  const parsed = new URL(url);
  if (parsed.origin !== 'https://client' || parsed.pathname !== '/editor') throw new Error('Expected offline editor origin and path');
  // Reserve evidence before allocating a window: a journal failure must not leak it.
  const journal = path.join(root, 'editor-progress.jsonl');
  fs.writeFileSync(journal, '', {flag: 'wx'});
  const win = new BrowserWindow({show: false, width: 1280, height: 800, webPreferences: host.editorWebPreferences()});
  const wc = win.webContents, sessionId = crypto.randomUUID();
  const observedRequests: Record<string, unknown>[] = [];
  const debuggerApi = wc.debugger;
  const requestMetadata = new Map<string, {url: string | null; method?: string | undefined; resourceType?: string | undefined}>();
  const recordRequest = (entry: Record<string, unknown>): void => { if (observedRequests.length < 200) observedRequests.push({at: new Date().toISOString(), ...entry}); };
  const onDebuggerMessage = (_event: unknown, method: string, params: any): void => {
    if (!object(params) || typeof params.requestId !== 'string') return;
    const previous = requestMetadata.get(params.requestId);
    if (method === 'Network.requestWillBeSent') {
      if (params.type !== 'XHR' && params.type !== 'Fetch') return;
      const request = object(params.request) ? params.request : {};
      const safeUrl = sanitizeObservedRequestUrl(request.url);
      if (!isRelevantDiagnosticUrl(safeUrl)) return;
      const current = {url: safeUrl, method: typeof request.method === 'string' ? request.method : undefined, resourceType: params.type};
      if (requestMetadata.has(params.requestId) || requestMetadata.size < 200) requestMetadata.set(params.requestId, current);
      recordRequest({event: 'before', ...current});
    } else if (method === 'Network.responseReceived') {
      if (!previous || (params.type !== 'XHR' && params.type !== 'Fetch')) return;
      const response = object(params.response) ? params.response : {};
      const responseUrl = sanitizeObservedRequestUrl(response.url);
      recordRequest({event: 'response', url: isRelevantDiagnosticUrl(responseUrl) ? responseUrl : previous.url,
        method: previous.method, resourceType: params.type,
        statusCode: typeof response.status === 'number' ? response.status : undefined});
    } else if (method === 'Network.loadingFailed') {
      if (!previous) return;
      recordRequest({event: 'error', url: previous.url, method: previous.method, resourceType: previous.resourceType,
        error: typeof params.errorText === 'string' && /^net::ERR_[A-Z0-9_]+$/.test(params.errorText) ? params.errorText : 'unclassified'});
      requestMetadata.delete(params.requestId);
    } else if (method === 'Network.loadingFinished' && previous) requestMetadata.delete(params.requestId);
  };
  let debuggerListenerRegistered = false;
  const sessionListener: Listener = event => {event.returnValue = event.sender.id === wc.id ? sessionId : null;};
  const windowListener: Listener = event => {event.returnValue = event.sender.id === wc.id ? win.id : null;};
  const report: Record<string, unknown> = {window_id: win.id, renderer_id: wc.id, session_id: sessionId,
    start_url: url, design_write: 'not-run', probes: [], console: []};
  const record = (step: string, detail?: unknown): void => {
    fs.appendFileSync(journal, JSON.stringify({at: new Date().toISOString(), step, detail}) + '\n');
  };
    const deadline = Date.now() + (originalRequest ? 120000 : projectImport || assemblyRequest !== undefined ? 80000 : scopeControlPages !== undefined || captureEnet ? 50000 : 35000);
  const bounded = <T,>(operation: Promise<T>, label: string): Promise<T> => {
    const remaining = deadline - Date.now();
    if (remaining < 1) throw new Error('Owned editor total budget exhausted; no retry');
    return boundedEditorCall(operation, Math.min(10000, remaining), label);
  };
  try {
    ipcMain.on('getSessionId', sessionListener); ipcMain.on('getWinId', windowListener);
    let enableNetwork: Promise<unknown> = Promise.resolve();
    if (debuggerApi) {
      debuggerApi.on('message', onDebuggerMessage); debuggerListenerRegistered = true;
      debuggerApi.attach('1.3');
      if (!debuggerApi.isAttached()) throw new Error('Owned renderer CDP debugger did not attach');
      enableNetwork = debuggerApi.sendCommand('Network.enable');
      report.network_observation = 'owned-renderer-cdp-metadata';
    } else report.network_observation = 'unavailable';
    report.network = observedRequests;
    host.globalRuntimeProfile.globalWindowsMap[win.id] = host.createWindowProfileItem({win, initLanguage: 'zh-cn', initURL: url});
    host.globalRuntimeProfile.globalActiveWindowId = win.id;
    wc.on('console-message', (event: {message?: string; level?: string}) => {
      const entries = report.console as unknown[];
      if (event.message?.startsWith(PIN_STAGE_PREFIX) || event.message?.startsWith(TRANSPORT_CONTROL_PREFIX)) return;
      if (entries.length < 100) entries.push({message: event.message, level: event.level});
    });
    record('load-started', {url, window: win.id, renderer: wc.id});
    await Promise.all([bounded(win.loadURL(url), 'Editor page load'), bounded(enableNetwork, 'Network domain enable')]);
    record('load-returned');
    let ready = false;
    for (let n = 0; n < 25; n++) {
      const result = await bounded(wc.executeJavaScript(host.buildProbeExpression()), 'Command space probe');
      record('command-probe', result);
      (report.probes as unknown[]).push(result);
      if (object(result) && result.ready === true && result.asyncResults === true) {ready = true; break;}
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    if (!ready) throw new Error('Owned renderer command space is not ready');
    if (ownedProject) {
      // Command space can precede initial project loading. Poll reads only, never re-open.
      let projectReady = false;
      for (let n = 0; n < (originalRequest ? 80 : 20); n++) {
        const result = await bounded(wc.executeJavaScript('document.title'), 'Project identity observation');
        record('project-identity', result);
        if (typeof result === 'string' && result.includes(path.basename(ownedProject.manifest, '.eprj3'))) {projectReady = true; break;}
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      if (!projectReady) throw new Error('Requested project identity not observed');
    }
    if(originalRequest){
      const budget=()=>{const left=Math.min(30000,deadline-Date.now());if(left<1)throw Error('Original editor deadline exhausted; no replay');return left;};
      const pinned={...originalRequest,schematic_uuid:page!.schematic_uuid!,board_title:page!.board_title!};
      report.original_source=await captureOriginalReadonlyStages(root,(stage,expected)=>invokeOriginalReadonlyArtifact(ipcMain,wc,input=>host.buildRunExpression(input),sessionId,pinned,stage,budget(),expected),originalRequest);
      report.ui_scope='original-source-readonly';return report;
    }
    if (projectImport) {
      const handshakeBudget = Math.min(10000, deadline - Date.now());
      if (handshakeBudget < 1) throw Error('Owned editor budget exhausted before offline import handshake');
      report.handshake = await invokeReadOnlyHandshake(ipcMain, wc, input => host.buildRunExpression(input), sessionId, handshakeBudget);
      let startPageReady = false;
      for (let n = 0; n < 10; n++) {
        const ui = await bounded(wc.executeJavaScript('({title:document.title,home:document.body?.innerText?.includes("新建工程"),session:window.__EDA_SESSION_ID__})'), 'Offline import start page');
        if (object(ui) && ui.session === sessionId && typeof ui.title === 'string' && ui.title.includes('4.1.128') && ui.home === true) {
          startPageReady = true; break;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      const origin = new URL(wc.getURL());
      if (!startPageReady || origin.origin !== parsed.origin || origin.pathname !== '/editor') throw Error('Expected offline start page before import');
      const budget = Math.min(35000, deadline - Date.now());
      if (budget < 1) throw Error('Owned editor budget exhausted before offline import');
      const invocation = await invokeOwnedProjectImport(ipcMain, wc, input => host.buildRunExpression(input), sessionId, projectImport.request,
        detail => {
          assertOwnedProjectImportReady(projectImport.request);
          fs.appendFileSync(journal, JSON.stringify({at: new Date().toISOString(), step: 'offline-project-import-dispatching-no-replay', detail}) + '\n', {flush: true});
          report.design_write = 'unknown';
        }, budget);
      report.project_import = invocation;
      projectImport.onResult(invocation);
      record('offline-project-import-invocation-returned', {status: invocation.status, mutation_state: invocation.mutation_state});
      // Import may change the active view; the post-disposal disk observation is separate.
      if (invocation.status !== 'api-returned') throw Error('Offline project import incomplete; see invocation and disk observations');
      return report;
    }
    let markerDebugger: Debugger | undefined;
    if (pinSelection) {
      if (debuggerApi) try {
        await bounded(debuggerApi.sendCommand('Runtime.enable'), 'Runtime marker enable');
        markerDebugger = debuggerApi;
      } catch { /* Diagnostic transport unavailable; keep original result gates. */ }
      await observeOwnedPcbTransport(ipcMain, wc, input => host.buildRunExpression(input), sessionId, deadline, record, markerDebugger);
      await observeOwnedPcbProjectApis(ipcMain, wc, input => host.buildRunExpression(input), sessionId, pinSelection, deadline, record);
      await observeOwnedPcbDocumentApis(ipcMain, wc, input => host.buildRunExpression(input), sessionId, pinSelection, deadline, record);
    }
    if (projectTreeControl !== undefined)
      await observeOwnedEnetProjectApis(ipcMain, wc, input => host.buildRunExpression(input), sessionId, scopeControlPages!, deadline, record, projectTreeControl);
    if (padPcbUuid!==undefined) {
      const scope={project_uuid:page!.project_uuid,board_uuid:padPcbUuid,board_title:page!.board_title!,
        ...(paired==='file'?{netlistFile:true}:{}),
        ...(paired==='census'?{census:true}:{}),
        ...(paired==='units'?{bindings:'units' as const}:paired==='bindings'||paired==='placement'?{bindings:true}:{}),
        ...(paired==='placement'?{placement:true}:{}),
        ...(paired==='pins'?{instancePins:true}:{}),
        ...(paired==='ipc'?{ipc:true as const}:{}),
        ...(paired&&paired!=='ipc'?{pairedPage:{project_uuid:page!.project_uuid,board_uuid:page!.board_uuid!,board_title:page!.board_title!,
          schematic_uuid:page!.schematic_uuid!,page_uuid:page!.page_uuid}}:{})};
      await observeOwnedPcbProjectApis(ipcMain,wc,input=>host.buildRunExpression(input),sessionId,scope,deadline,record);
      record('pcb-pad-nets-dispatching');
      report.handshake=await invokeReadOnlyHandshake(ipcMain,wc,input=>host.buildRunExpression(input),sessionId,
        Math.min(30000,deadline-Date.now()),undefined,undefined,undefined,undefined,undefined,undefined,undefined,false,undefined,scope);
    } else if (assemblyRequest === undefined) {
      const handshakeBudget = Math.min(scopeControlPages !== undefined || captureEnet ? 30000 : 10000, deadline - Date.now());
      if (handshakeBudget < 1) throw new Error('Owned editor total budget exhausted before handshake');
      report.handshake = await invokeReadOnlyHandshake(ipcMain, wc, input => host.buildRunExpression(input), sessionId, handshakeBudget, page, libraryRequest, projectExportRequest, pinSelection ? {board_uuid:pinSelection.board_uuid,project_uuid:pinSelection.project_uuid,cases:pinSelection.cases,board_title:pinSelection.board_title!} : undefined,
        (stage, channel) => record('pcb-pin-renderer-stage-entered', {stage, channel}), markerDebugger, scopeControlPages, e5TabReadOnly);
    } else {
      const {invokeOwnedAssembly} = require('./owned-assembly-invoke.cjs') as typeof import('./owned-assembly-invoke.cjs');
      const budget = Math.min(45000, deadline - Date.now());
      if (budget < 1) throw Error('Owned editor total budget exhausted before assembly');
      report.design_write = 'unknown';
      const invocation = await invokeOwnedAssembly(ipcMain, wc, input => host.buildRunExpression(input), sessionId, assemblyRequest, page!, budget);
      report.assembly = invocation;
      report.design_write = invocation.mutation_state;
      if (invocation.status === 'incomplete') throw Error('Assembly invocation incomplete; see preserved observation');
    }
    if (e5TabReadOnly) {
      const prior = (report.handshake as {payload?: {after?: {tabId?: unknown}}}).payload?.after;
      if (typeof prior?.tabId !== 'string' || !prior.tabId) throw Error('E5 page tab identity missing');
      const expected = JSON.stringify({tabId: prior.tabId, uuid: page!.page_uuid, parentProjectUuid: page!.project_uuid});
      const code = 'const expected='+expected+';const matches=i=>i?.documentType===1&&i.tabId===expected.tabId&&i.uuid===expected.uuid&&i.parentProjectUuid===expected.parentProjectUuid;' +
        'if(!matches(await eda.dmt_SelectControl.getCurrentDocumentInfo()))throw Error("E5 tab identity changed");' +
        'const tree=await eda.dmt_EditorControl.getSplitScreenTree();' +
        'if(!matches(await eda.dmt_SelectControl.getCurrentDocumentInfo()))throw Error("E5 tab identity changed");' +
        'return {...(()=>{'+READ_ONLY_CODE+'})(),e5_tab_tree:tree};';
      const budget = Math.min(10000, deadline - Date.now());
      if (budget < 1) throw Error('Owned editor total budget exhausted before E5 census');
      const invocation = await invokeReadOnlyHandshake(ipcMain, wc, input => host.buildRunExpression({...input, code}), sessionId, budget);
      const tree = (invocation.payload as Record<string, unknown>).e5_tab_tree;
      const census = observeE5TabAbsence(tree, prior.tabId);
      if (census.state !== 'present') throw Error('E5 tab absent from read-only baseline');
      report.e5_tab_baseline = {invocation, census, renderer_id: wc.id, window_id: win.id};
      if (e5SaveClose) {
        report.design_write = 'unknown';
        const writerBudget = Math.min(10000, deadline - Date.now());
        const writer = await invokeReadOnlyHandshake(ipcMain, wc, input => host.buildRunExpression(input), sessionId, writerBudget,
          undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
          {projectId: page!.project_uuid, pageUuid: page!.page_uuid, tabId: prior.tabId});
        report.e5_writer = writer;
        const result = (writer.payload as Record<string, unknown>).writer;
        if (!object(result) || result.save !== true || result.close !== true || !object(result.tab_before_close) || result.tab_before_close.tab_id !== prior.tabId || result.tab_before_close.state !== 'present' || !object(result.persist) || result.persist.ok !== true)
          throw Error('E5 save-close did not finish: '+(object(result) ? String(result.error).slice(0, 512) : 'invalid result'));
        const postCode = 'const tree=await eda.dmt_EditorControl.getSplitScreenTree();return {...(()=>{'+READ_ONLY_CODE+'})(),e5_tab_tree:tree};';
        const postDeadline = Math.min(deadline, Date.now() + 2500);
        const observations: unknown[] = [];
        report.e5_tab_after_close_samples = observations;
        for (;;) {
          const budget = postDeadline - Date.now();
          if (budget < 1) throw Error('E5 separate query still lists the target tab');
          const after = await invokeReadOnlyHandshake(ipcMain, wc, input => host.buildRunExpression({...input, code:postCode}), sessionId, budget);
          const afterCensus = observeE5TabAbsence((after.payload as Record<string, unknown>).e5_tab_tree, prior.tabId);
          const sample = {invocation:after,census:afterCensus,renderer_id:wc.id,window_id:win.id};
          observations.push(sample);
          if (afterCensus.state === 'absent') {
            report.e5_tab_after_close = sample;
            break;
          }
          await new Promise(resolve => setTimeout(resolve, 150));
        }
        report.design_write = 'save-close-host-candidate';
        return report;
      }
    }
    record('async-handshake-returned');
    // UI readiness is observed separately from the earlier command-space probe.
    let ui: unknown;
    for (let n = 0; n < 20; n++) {
      ui = await bounded(wc.executeJavaScript('({title:document.title,text:document.body?.innerText?.slice(0,1600),session:window.__EDA_SESSION_ID__})'), 'Editor UI observation');
      record('ui-observed', {attempt: n, title: object(ui) ? ui.title : null});
      if (object(ui) && typeof ui.title === 'string' && ui.title.includes('4.1.128') && typeof ui.text === 'string' && (ownedProject || ui.text.includes('新建工程'))) break;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    report.ui = ui;
    if (!object(ui) || ui.session !== sessionId || typeof ui.title !== 'string' || !ui.title.includes('4.1.128') || typeof ui.text !== 'string' || (!ownedProject && !ui.text.includes('新建工程')))
      throw new Error('Owned editor start page not observed');
    report.final_url = wc.getURL();
    if (new URL(wc.getURL()).origin !== parsed.origin) throw new Error('Editor navigated outside owned origin');
    fs.writeFileSync(path.join(root, 'editor.png'), (await bounded(wc.capturePage(), 'Editor screenshot')).toPNG(), {flag: 'wx'});
    record('start-page-observed');
    report.ui_scope = pairSpec(paired)?.mode??(padPcbUuid ? 'pcb-pad-nets-readonly' : page ? 'existing-schematic-page' : 'start-page-only');
    return report;
  } catch (error) {
    report.error = error instanceof Error ? {name: error.name, message: error.message} : {message: String(error)};
    if (object(error) && object(error.observation)) report.failed_invocation = error.observation;
    throw error;
  } finally {
    if (debuggerApi) {
      try {
        if (debuggerListenerRegistered) debuggerApi.removeListener('message', onDebuggerMessage);
        if (debuggerApi.isAttached()) debuggerApi.detach();
      } catch (error) { report.network_cleanup_error = error instanceof Error ? error.message.slice(0, 256) : 'unknown cleanup error'; }
    }
    report.network = observedRequests;
    ipcMain.removeListener('getSessionId', sessionListener); ipcMain.removeListener('getWinId', windowListener);
    delete host.globalRuntimeProfile.globalWindowsMap[win.id];
    if (host.globalRuntimeProfile.globalActiveWindowId === win.id) host.globalRuntimeProfile.globalActiveWindowId = null;
    if (!win.isDestroyed()) win.destroy();
    report.window_destroyed = win.isDestroyed();
    fs.writeFileSync(path.join(root, 'editor-observation.json'), JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
    record('window-cleanup-returned');
  }
}
