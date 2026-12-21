/** Fixed RA6E2 active-page observations. Serialized host code has no access to the filesystem. */
import crypto = require('node:crypto');
import {COLD_RA6E2} from './owned-ra6e2-cold-open.cjs';
import type {observeRa6e2H2Model} from './active-pcb-model-observation.js';
import type {observeActivePcbPads} from './active-pcb-pad-observation.js';

export const activeReadbackSide = ['schematic','pcb'] as const;
export type ActiveReadbackSide = typeof activeReadbackSide[number];
export const activeReadbackLimit = 1024 * 1024;

// This mode measures the public SDK File response without accepting it as A1 evidence.
export const diagnosticEnetMax = 4 * 1024 * 1024;
export const enetFailures = ['api-unavailable','no-result','invalid-size','empty-file','oversize-file',
  'byte-reader-unavailable','invalid-buffer','length-mismatch','host-error','host-timeout'] as const;
export async function diagnoseEnetFile(api: any, side: ActiveReadbackSide, project: string, document: string,
  tab: string, max: number, timeoutMs: number) {
  const timeout = Symbol('timeout');
  const call = async (fn: () => any) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => {
        timer = setTimeout(() => reject(timeout), timeoutMs);
      })]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  };
  let phase = 'export';
  try {
    const endpoint = side === 'schematic' ? api.sch_ManufactureData : api.pcb_ManufactureData;
    if (typeof endpoint?.getNetlistFile !== 'function') return {status:'api-unavailable',phase};
    const file = await call(() => endpoint.getNetlistFile(`m41-${side}`, 'JLCEDA'));
    if (file == null || file === false) return {status:'no-result',phase};
    const size = file.size;
    if (!Number.isSafeInteger(size) || size < 0) return {status:'invalid-size',phase};
    if (size === 0) return {status:'empty-file',phase};
    if (size > max) return {status:'oversize-file',phase};
    phase = 'byte-read';
    if (typeof file.arrayBuffer !== 'function') return {status:'byte-reader-unavailable',phase};
    const buffer = await call(() => file.arrayBuffer());
    if (!(buffer instanceof ArrayBuffer)) return {status:'invalid-buffer',phase};
    if (buffer.byteLength !== size) return {status:'length-mismatch',phase};
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i=0; i<bytes.length; i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
    return {status:'file-read',phase,file:{schema_version:1, kind:'active-enet-file', side,
      project_uuid:project, document_uuid:document, tab_id:tab, byte_length:size, base64:btoa(binary)}};
  } catch (error) {
    return {status:error === timeout ? 'host-timeout' : 'host-error',phase};
  }
}
export async function observeRa6e2ActivePage(api: any, q: {
  project: string; board: string; boardTitle: string; schematic: string; schematicParent: string;
  pcb: string; side: ActiveReadbackSide; enetMax?: number; h2Model?: boolean;
}, pads: typeof observeActivePcbPads, enet: typeof diagnoseEnetFile, h2?: typeof observeRa6e2H2Model, openedTab?: string) {
  const expected = q.side === 'schematic' ? q.schematic : q.pcb;
  const documentType = q.side === 'schematic' ? 1 : 3;
  const check = async (requiredTab?: string) => {
    const p = await api.dmt_Project.getCurrentProjectInfo();
    if (p?.uuid !== q.project || p.itemType !== 'Project' || !Array.isArray(p.data))
      throw Error('Active RA6E2 project identity mismatch');
    const boards = p.data.filter((b: any) => b?.itemType === 'Board');
    const schematicMatches = boards.flatMap((b: any) => Array.isArray(b.schematic?.page) ? b.schematic.page
      .filter((page: any) => page?.uuid === q.schematic).map((page: any) => ({b,page})) : []);
    const pcbMatches = p.data.filter((b: any) => (b?.itemType === 'Board' ? b.pcb : b)?.uuid === q.pcb);
    const sch = schematicMatches[0];
    const board = sch?.b;
    if (schematicMatches.length !== 1 || pcbMatches.length !== 1 || pcbMatches[0] !== board ||
        board.name !== q.boardTitle || board.parentProjectUuid !== q.project ||
        (Object.hasOwn(board, 'uuid') && board.uuid !== q.board) ||
        boards.some((b: any) => b !== board && (b.uuid === q.board || b.name === q.boardTitle || b.schematic?.uuid === q.schematicParent)) ||
        board.schematic?.itemType !== 'Schematic' || board.schematic.uuid !== q.schematicParent ||
        board.schematic.parentProjectUuid !== q.project || board.schematic.parentBoardName !== q.boardTitle ||
        sch.page.itemType !== 'Schematic Page' || sch.page.parentSchematicUuid !== q.schematicParent ||
        board.pcb?.itemType !== 'PCB' || board.pcb.name !== 'PCB2' || board.pcb.parentProjectUuid !== q.project ||
        (Object.hasOwn(board.pcb, 'parentBoardName') && board.pcb.parentBoardName !== q.boardTitle))
      throw Error('Active RA6E2 board membership mismatch');
    if (q.side === 'pcb') {
      const pcb = await api.dmt_Pcb.getCurrentPcbInfo();
      if (pcb?.uuid !== q.pcb || pcb.name !== 'PCB2' || pcb.itemType !== 'PCB' || pcb.parentProjectUuid !== q.project ||
          (Object.hasOwn(pcb, 'parentBoardName') && pcb.parentBoardName !== q.boardTitle))
        throw Error('Active RA6E2 PCB identity mismatch');
    }
    const d = await api.dmt_SelectControl.getCurrentDocumentInfo();
    if (d?.uuid !== expected || d.parentProjectUuid !== q.project || d.documentType !== documentType ||
        typeof d.tabId !== 'string' || !d.tabId.trim() || d.tabId.length > 256 ||
        (requiredTab !== undefined && d.tabId !== requiredTab)) throw Error('Active RA6E2 tab identity mismatch');
    return {project: q.project, uuid: expected, type: documentType, tab: d.tabId as string, board_uuid: q.board,
      board_identity: Object.hasOwn(board,'uuid') ? 'host-board-uuid' : 'manifest-bound-host-board-uuid-unavailable'};
  };
  const before = await check(openedTab);
  let value: unknown, scope: string;
  if (q.enetMax !== undefined) {
    value = await enet(api,q.side,q.project,expected,before.tab,q.enetMax,8000);
    scope = 'active-jlceda-enet-file-diagnostic';
  } else if (q.h2Model) {
    if (q.side !== 'pcb' || !h2) throw Error('H2 model diagnostic requires PCB2');
    value = await h2(api);
    scope = 'pcb-h2-model-observation';
  } else if (q.side === 'schematic') {
    value = await api.sch_Netlist.getNetlist('JLCEDA');
    if (typeof value !== 'string' || !value.trim() || value.length > 350_000) throw Error('Invalid project-level JLCEDA text');
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.keys(parsed).length)
      throw Error('Invalid project-level JLCEDA JSON object');
    scope = 'project-level-jlceda-text';
  } else {
    const result = await pads(api,{project_uuid:q.project,pcb_uuid:q.pcb,designators:['U1','H2']});
    if (result.tab_id !== before.tab) throw Error('RA6E2 PCB pad tab changed');
    value = result;
    scope = 'pcb-u1-h2-pad-observations';
  }
  const after = await check(before.tab);
  if (before.board_identity !== after.board_identity) throw Error('RA6E2 board identity mode changed');
  return {before, after, scope, value};
}

export async function buildRa6e2ActiveReadbackScript(project: string, side: ActiveReadbackSide, enetDiagnostic = false, h2Model = false, bindOpenedTab = false) {
  if (!/^[a-f0-9]{64}$/u.test(project) || !activeReadbackSide.includes(side)) throw Error('Invalid RA6E2 active readback request');
  if (h2Model && (side !== 'pcb' || enetDiagnostic)) throw Error('H2 model diagnostic requires PCB2');
  const q = {project, board:COLD_RA6E2.board, boardTitle:'地奇星RA6E2', schematic:COLD_RA6E2.schematic,
    schematicParent:'cb80613e63c347e58ccbc447b4a65b2a', pcb:COLD_RA6E2.pcb, side, ...(enetDiagnostic ? {enetMax:diagnosticEnetMax} : {}), ...(h2Model ? {h2Model:true} : {})};
  const {observeActivePcbPads:readPads} = await import('./active-pcb-pad-observation.js');
  const h2Source = h2Model ? (await import('./active-pcb-model-observation.js')).observeRa6e2H2Model.toString() : 'undefined';
  return `return await (${observeRa6e2ActivePage.toString()})(eda, ${JSON.stringify(q)}, (${readPads.toString()}), (${diagnoseEnetFile.toString()}), (${h2Source})${bindOpenedTab ? ", opened.tab" : ""});`;
}

/** Open the fixed PCB2 through the host and bind the diagnostic to its returned tab. */
export async function buildRa6e2H2OpenReadbackScript(project: string) {
  const {buildVisibleDocumentOpenScript} = await import('./owned-visible-m41.cjs');
  const open = buildVisibleDocumentOpenScript(project,COLD_RA6E2.pcb,3);
  const read = await buildRa6e2ActiveReadbackScript(project,'pcb',false,true,true);
  return `const opened=await (async()=>{${open}})();
const result=await (async()=>{${read}})();
if (opened.tab!==result.before.tab || opened.tab!==result.after.tab) throw Error('H2 diagnostic active tab differs from opened PCB2');
return result;`;
}
export async function invokeRa6e2ActiveReadback(ipc: any, wc: any, host: any, sessionId: string, code: string, assertVisibleEditorUrl: (url:string)=>void, enetDiagnostic = false) {
  if (wc.isDestroyed()) throw Error('Owned editor is no longer available');
  assertVisibleEditorUrl(wc.getURL());
  const invocation_id = crypto.randomUUID();
  const budget = enetDiagnostic ? 4 * Math.ceil(diagnosticEnetMax / 3) + 4096 : activeReadbackLimit;
  let listener: ((e: any, raw: unknown) => void)|undefined;
  let timer: ReturnType<typeof setTimeout>|undefined;
  let onDestroyed: (() => void)|undefined;
  const frame = new Promise<any>((resolve,reject) => {
    listener = (e,raw) => {
      if (e.sender !== wc || typeof raw !== 'string') return;
      try {
        if (Buffer.byteLength(raw) > budget * 2 + 4096) throw Error('Active RA6E2 renderer frame exceeded budget');
        const result = JSON.parse(raw);
        if (result?.sessionId === sessionId && result.invocationId === invocation_id) resolve(result.reply);
      } catch (error) { reject(error); }
    };
    ipc.on('cliResult',listener);
  });
  void frame.catch(() => {});
  const deadline = new Promise<never>((_,reject) => {
    timer = setTimeout(() => reject(Error('Active RA6E2 readback timed out; not retried')),20_000);
    onDestroyed = () => reject(Error('Owned editor closed during RA6E2 readback'));
    wc.once('destroyed',onDestroyed);
  });
  try {
    const ack = await Promise.race([deadline,wc.executeJavaScript(host.buildRunExpression({code,args:{},
      sessionId,renderId:wc.id,invocationId:invocation_id,asyncResults:true,maxResultBytes:budget}))]);
    if (ack?.ok !== true || ack.accepted !== true || ack.invocationId !== invocation_id)
      throw Error('Active RA6E2 readback acknowledgement mismatch');
    const reply = await Promise.race([deadline,frame]);
    if (wc.isDestroyed()) throw Error('Owned editor closed during RA6E2 readback');
    assertVisibleEditorUrl(wc.getURL());
    if (reply?.ok !== true || typeof reply.json !== 'string' || Buffer.byteLength(reply.json) > budget) {
      // Do not emit raw reply: even error-shaped renderer data can contain design material.
      throw Error('Active RA6E2 readback result unavailable');
    }
    return {invocation_id,call_source_sha256:crypto.createHash('sha256').update(code,'utf8').digest('hex'),response:JSON.parse(reply.json) as unknown,response_json:reply.json as string};
  } finally {
    if (timer) clearTimeout(timer);
    if (listener) ipc.removeListener('cliResult',listener);
    if (onDestroyed) wc.removeListener('destroyed',onDestroyed);
  }
}
