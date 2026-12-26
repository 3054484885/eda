/** Explicit browser observations. No persistence, design writes or network dispatch. */
interface Host {
  pcb_PrimitiveComponent?: {get?(id:string): Promise<unknown>};
  pcb_SelectControl?: Host['sch_SelectControl'];
  dmt_Pcb?: {getCurrentPcbInfo?(): Promise<unknown>};
  sch_SelectControl?: {getAllSelectedPrimitives?(): Promise<unknown>};
  sys_Environment?: {isClient?(): unknown};
  dmt_Project?: {getCurrentProjectInfo?(): Promise<unknown>};
  dmt_SelectControl?: {getCurrentDocumentInfo?(): Promise<unknown>};
  sys_FileManager?: {getProjectFile?(fileName?: string, password?: string, fileType?: 'epro'|'epro2'): Promise<unknown>};
  sys_FileSystem?: {saveFile?(fileData: unknown, fileName?: string): Promise<void>};
  sys_Dialog?: {showInformationMessage?(message: string, title: string): void};
}
declare const eda: Host | undefined;
type Reason = 'browser-required' | 'api-unavailable' | 'identity-unavailable' | 'identity-changed' | 'timeout' | 'host-error' | 'busy';
declare const shared: typeof import('../../src/browser-pins.js');
type Mode = 'context'|'digest'|'pins'|'bindings'|'pads';
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const stop = (reason: Reason|'invalid-export'|'invalid-selection'|'selection-changed') =>
  ({...shared.header(), state: 'incomplete' as const, reason, context: null});
const expired = Symbol('deadline');

type Bounded = (read:()=>Promise<unknown>)=>Promise<unknown>;
function state(item:unknown, name:string) {
  const getter=record(item)?.['getState_'+name];
  if(typeof getter!=='function') throw Error('Missing getter');
  return getter.call(item) as unknown;
}
function sourceRef(part:unknown, key:'Component'|'Symbol'|'Footprint') {
  const value=state(part,key);
  if(value===undefined) return null;
  const ref=record(value);
  if(!ref || ref.name===null) throw Error('Invalid source binding');
  return shared.reference(ref.libraryUuid,ref.uuid,ref.name??null);
}
async function selectedPart(selection:NonNullable<Host['sch_SelectControl']>, bounded:Bounded, mode:Mode, components:Host['pcb_PrimitiveComponent']) {
  const selected=await bounded(()=>selection.getAllSelectedPrimitives!());
  if(!Array.isArray(selected) || selected.length!==1) return null;
  const part=selected[0];
  if(mode==='pads'){
    if(state(part,'PrimitiveType')!=='Component') return null;
    const primitive_id=shared.field(state(part,'PrimitiveId'));
    const full=record(await bounded(()=>components!.get!(primitive_id)));
    if(!full || state(full,'PrimitiveType')!=='Component' || state(full,'PrimitiveId')!==primitive_id) return null;
    const unique_id=state(full,'UniqueId'), designator=state(full,'Designator');
    const bindings={device:sourceRef(full,'Component'),footprint:sourceRef(full,'Footprint')};
    const getPads=full.getAllPins;
    if(typeof getPads!=='function') return null;
    const pads=await bounded(()=>getPads.call(full));
    if(!Array.isArray(pads) || !pads.length || pads.length>shared.maxPins) return null;
    const rows=Array.from(pads,p=>{
      if(state(p,'PrimitiveType')!=='ComponentPad') throw Error('Invalid pad type');
      const net=state(p,'Net');
      if(net===null) throw Error('Invalid net');
      return {primitive_id:state(p,'PrimitiveId'),parent_id:state(p,'ParentComponentPrimitiveId'),
        number:state(p,'PadNumber'),net:net===undefined?null:net};
    });
    return {pcb:true as const,component:shared.pcbComponent({primitive_id,unique_id,designator,pads:rows}),bindings};
  }
  if(state(part,'ComponentType')!=='part' || typeof part.getAllPins!=='function') return null;
  const primitive_id=state(part,'PrimitiveId'), unique_id=state(part,'UniqueId'),
    designator=state(part,'Designator'), subpart=state(part,'SubPartName');
  const bindings=mode==='bindings' ? {device:sourceRef(part,'Component'),symbol:sourceRef(part,'Symbol'),
    footprint:sourceRef(part,'Footprint')} : undefined;
  const pins=await bounded(()=>part.getAllPins());
  if(!Array.isArray(pins) || !pins.length || pins.length>shared.maxPins || subpart===null) return null;
  const rows=Array.from(pins,p=>{
    const nc=state(p,'NoConnected');
    if(nc===null) throw Error('Invalid flag');
    return {primitive_id:state(p,'PrimitiveId'),number:state(p,'PinNumber'),name:state(p,'PinName'),
      no_connected:nc===undefined?null:nc};
  });
  const component=shared.component({primitive_id,unique_id,designator,subpart_name:subpart===undefined?null:subpart,pins:rows});
  return {pcb:false as const,component,bindings};
}
async function observe(host: Host | undefined, timeoutMs: number, mode:Mode) {
  const digest=mode==='digest';
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > (digest?30000:5000)) throw Error('Invalid probe deadline');
  try {
    if (typeof host?.sys_Environment?.isClient !== 'function') return stop('api-unavailable');
    if (host.sys_Environment.isClient() !== false) return stop('browser-required');
    const project = host.dmt_Project, selection = host.dmt_SelectControl;
    if (typeof project?.getCurrentProjectInfo !== 'function' || typeof selection?.getCurrentDocumentInfo !== 'function')
      return stop('api-unavailable');
    const deadline = performance.now() + timeoutMs;
    const bounded = async (read: () => Promise<unknown>) => {
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) throw expired;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const value = await Promise.race([new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(expired), remaining);
        }), Promise.resolve().then(read)]);
        if (performance.now() >= deadline) throw expired;
        return value;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    const pcb=mode==='pads'?host.dmt_Pcb:undefined;
    const components=mode==='pads'?host.pcb_PrimitiveComponent:undefined;
    if(mode==='pads' && (typeof pcb?.getCurrentPcbInfo!=='function' || typeof components?.get!=='function')) return stop('api-unavailable');
    const sample = async () => {
      const projectId = shared.id(record(await bounded(() => project.getCurrentProjectInfo!()))?.uuid);
      if (projectId === null) return null;
      const doc = record(await bounded(() => selection.getCurrentDocumentInfo!()));
      if (doc?.parentProjectUuid !== projectId) return null;
      if(mode==='pads'){
        if(doc.documentType!==3) return null;
        const scope=shared.pcbContext(projectId,doc.uuid,doc.tabId);
        if(!scope) return null;
        const board=record(await bounded(()=>pcb!.getCurrentPcbInfo!()));
        if(board?.itemType!=='PCB' || board.parentProjectUuid!==projectId || board.uuid!==scope.pcb_id) return null;
        return scope;
      }
      if(doc.documentType!==1) return null;
      return shared.context(projectId,doc.uuid,doc.tabId);
    };
    const first = await sample();
    if (!first) return stop('identity-unavailable');
    if(mode==='pins'||mode==='bindings'||mode==='pads'){
      const control=first.document_type===3 ? host.pcb_SelectControl : host.sch_SelectControl;
      if(typeof control?.getAllSelectedPrimitives!=='function') return stop('api-unavailable');
      const stable=async()=>JSON.stringify(await sample())===JSON.stringify(first) && host.sys_Environment!.isClient!()===false;
      if(host.sys_Environment.isClient()!==false) return stop('identity-changed');
      const a=await selectedPart(control,bounded,mode,components);
      if(!a) return stop('invalid-selection');
      if(!await stable()) return stop('identity-changed');
      const b=await selectedPart(control,bounded,mode,components);
      if(!await stable()) return stop('identity-changed');
      if(JSON.stringify(a)!==JSON.stringify(b)) return stop('selection-changed');
      if(performance.now()>=deadline) return stop('timeout');
      if(a.pcb && first.document_type===3) return shared.padsCandidate(first,a.component,a.bindings);
      if(!a.pcb && first.document_type===1) return shared.candidate(first,a.component,a.bindings);
      return stop('identity-changed');
    }
    const manager=host.sys_FileManager;
    const capabilities={read_project:typeof manager?.getProjectFile==='function',
      save_file:typeof host.sys_FileSystem?.saveFile==='function'};
    let artifact=null;
    if(digest){
      if(!capabilities.read_project || typeof Blob==='undefined' || typeof globalThis.crypto?.subtle?.digest!=='function')
        return stop('api-unavailable');
      if(host.sys_Environment.isClient()!==false)return stop('identity-changed');
      const file=await bounded(()=>manager!.getProjectFile!(undefined,undefined,'epro2'));
      if(!(file instanceof Blob) || !Number.isSafeInteger(file.size) || file.size<1 || file.size>16*1024*1024)
        return stop('invalid-export');
      const bytes=await bounded(()=>file.arrayBuffer());
      if(!(bytes instanceof ArrayBuffer)||bytes.byteLength!==file.size)return stop('invalid-export');
      const hash=await bounded(()=>globalThis.crypto.subtle.digest('SHA-256',bytes));
      if(!(hash instanceof ArrayBuffer)||hash.byteLength!==32)return stop('invalid-export');
      artifact={requested_type:'epro2',bytes:bytes.byteLength,sha256:Array.from(new Uint8Array(hash),
        b=>b.toString(16).padStart(2,'0')).join(''),content_validation:'not-run',persisted:false};
    }
    const second = await sample();
    if (!second || first.document_type!==1 || second.document_type!==1 || first.project_id !== second.project_id || first.page_id !== second.page_id ||
        first.tab_id !== second.tab_id || host.sys_Environment.isClient() !== false) return stop('identity-changed');
    return {...shared.header(), state: artifact?'digest-candidate':'context-candidate', reason: null,capabilities,artifact,
      project_export: artifact?'digest-only':capabilities.read_project&&capabilities.save_file?'candidate':'unsupported', context: second};
  } catch (error) {
    return stop(error === expired ? 'timeout' : 'host-error');
  }
}

let active = false;
export const observeBrowserContext=(host:Host|undefined,timeoutMs=5000)=>observe(host,timeoutMs,'context');
export const probeOnlineContext=()=>menu('context');
export const probeOnlineDigest=()=>menu('digest');
export const probeOnlinePads=()=>menu('pads');
export const probeOnlinePins=()=>menu('pins');
export const probeOnlineBindings=()=>menu('bindings');
async function menu(mode:Mode) {
  if (active) return stop('busy');
  active = true;
  try {
    const host = typeof eda === 'undefined' ? undefined : eda;
    const result = await observe(host,mode==='digest'?30000:5000,mode);
    // Local handoff. The receipt never contains raw host objects or exception text.
    const message=JSON.stringify(result, null, 2).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026');
    try { host?.sys_Dialog?.showInformationMessage?.(message, 'AI 在线上下文'); }
    catch { /* The returned receipt remains available if the dialog fails. */ }
    return result;
  } finally { active = false; }
}
