/** Explicit browser observations. No persistence, design writes or network dispatch. */
interface Host {
  sch_Netlist?: Host['pcb_Net'];
  sch_ManufactureData?: {getNetlistFile?(fileName:undefined,format:'JLCEDA'):Promise<unknown>};
  sch_PrimitiveComponent?: {getAll?(type:'part',allPages:false):Promise<unknown>};
  sch_PrimitiveAttribute?: {getAll?():Promise<unknown>};
  pcb_Net?: {getNetlist?(format:'JLCEDA'):Promise<unknown>};
  pcb_ManufactureData?: {getIpcD356AFile?():Promise<unknown>};
  pcb_PrimitiveComponent?: {get?(id:string): Promise<unknown>;getAll?():Promise<unknown>};
  pcb_SelectControl?: Host['sch_SelectControl'];
  dmt_Pcb?: {getCurrentPcbInfo?(): Promise<unknown>};
  dmt_EditorControl?: {openDocument?(uuid:string):Promise<unknown>;
    activateDocument?(tabId:string):Promise<unknown>;waitForDocumentReady?(tabId:string,timeoutMs:number):Promise<unknown>};
  sch_SelectControl?: {getAllSelectedPrimitives?(): Promise<unknown>};
  sys_Environment?: {isClient?(): unknown};
  dmt_Project?: {getCurrentProjectInfo?(): Promise<unknown>};
  dmt_SelectControl?: {getCurrentDocumentInfo?(): Promise<unknown>};
  sys_FileManager?: {getDocumentSource?():Promise<unknown>;
    getProjectFile?(fileName?: string, password?: string, fileType?: 'epro'|'epro2'): Promise<unknown>};
  sys_FileSystem?: {saveFile?(fileData: unknown, fileName?: string): Promise<void>};
  sys_Dialog?: {showInformationMessage?(message: string, title: string): void};
}
declare const eda: Host | undefined;
type Reason = 'browser-required' | 'api-unavailable' | 'identity-unavailable' | 'identity-changed' | 'timeout' | 'host-error' | 'busy';
declare const shared: typeof import('../../src/browser-pins.js');
declare const checks: typeof import('../../src/browser-compare.js');
declare const sources: typeof import('../../src/browser-source.js');
type Mode = 'context'|'digest'|'pins'|'bindings'|'pads'|'model-pads'|'board'|'paired'|'page'|'archive-netlist'|'ipc-pads';
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const stop = (reason: Reason|'invalid-export'|'invalid-selection'|'selection-changed'|'page-unavailable'|'identity-conflict'|'focus-not-restored') =>
  ({...shared.header(), state: 'incomplete' as const, reason, context: null});
const expired = Symbol('deadline');
const identityChanged = Symbol('identity changed');
const modelApiUnavailable = Symbol('3D model getter unavailable');

type Bounded = (read:()=>Promise<unknown>)=>Promise<unknown>;
function state(item:unknown, name:string) {
  const getter=record(item)?.['getState_'+name];
  if(typeof getter!=='function') throw Error('Missing getter');
  return getter.call(item) as unknown;
}
function sourceRef(part:unknown, key:'Component'|'Symbol'|'Footprint', pcbDevice=false) {
  const value=state(part,key);
  if(value===undefined) return null;
  const ref=record(value);
  if(!ref || ref.name===null) throw Error('Invalid source binding');
  const uuid=ref.uuid, descriptor=pcbDevice && key==='Component' && record(uuid);
  if(descriptor && Object.hasOwn(descriptor,'uuid'))
    return shared.reference(ref.libraryUuid,descriptor.uuid,ref.name??null,true);
  return shared.reference(ref.libraryUuid,uuid,ref.name??null);
}
type PositionedPad={component_id:string;primitive_id:string;designator:string;number:string;net:string|null;x:number;y:number};
async function readPcbItem(full:Record<string,unknown>|undefined,expected:unknown,bounded:Bounded,positioned?:PositionedPad[]) {
  if(!full || state(full,'PrimitiveType')!=='Component' || state(full,'PrimitiveId')!==expected) return null;
  const primitive_id=shared.field(expected);
  const unique_id=state(full,'UniqueId'), designator=state(full,'Designator');
  const bindings={device:sourceRef(full,'Component',true),footprint:sourceRef(full,'Footprint')};
  const getPads=full.getAllPins;
  if(typeof getPads!=='function') return null;
  const pads=await bounded(()=>getPads.call(full));
  if(!Array.isArray(pads) || !pads.length || pads.length>shared.maxPins) return null;
  const positions=positioned?new Map<unknown,{x:number;y:number}>():undefined;
  const rows=Array.from(pads,p=>{
    if(state(p,'PrimitiveType')!=='ComponentPad') throw Error('Invalid pad type');
    const net=state(p,'Net');
    if(net===null&&!positions) throw Error('Invalid net');
    const id=state(p,'PrimitiveId');
    if(positions){
      const x=state(p,'X'),y=state(p,'Y');
      if(typeof x!=='number'||typeof y!=='number'||!Number.isFinite(x)||!Number.isFinite(y)) throw Error('Invalid pad position');
      positions.set(id,{x,y});
    }
    return {primitive_id:id,parent_id:state(p,'ParentComponentPrimitiveId'),
      number:state(p,'PadNumber'),net:net===undefined?null:net};
  });
  const component=shared.pcbComponent({primitive_id,unique_id,designator,pads:rows});
  if(positioned&&positions){
    for(const pad of component.pads){
      const position=positions.get(pad.primitive_id);
      if(!position)throw Error('Missing pad position');
      positioned.push({component_id:component.primitive_id,primitive_id:pad.primitive_id,designator:component.designator,
        number:pad.number,net:pad.net,x:position.x,y:position.y});
    }
  }
  return {component,bindings};
}
async function readBoard(components:NonNullable<Host['pcb_PrimitiveComponent']>,bounded:Bounded,
  scope:NonNullable<ReturnType<typeof shared.pcbContext>>,modified:string|null,positioned?:PositionedPad[]) {
  const parts=await bounded(()=>components.getAll!());
  if(!Array.isArray(parts)||!parts.length||parts.length>shared.maxComponents) return null;
  const items=[];
  let count=0;
  for(const part of Array.from(parts)){
    const item=await readPcbItem(record(part),state(part,'PrimitiveId'),bounded,positioned);
    if(!item || (count+=item.component.pads.length)>shared.maxBoardPads) return null;
    items.push(item);
  }
  return shared.boardCandidate(scope,modified,items);
}
async function selectedPart(selection:NonNullable<Host['sch_SelectControl']>, bounded:Bounded, mode:Mode, components:Host['pcb_PrimitiveComponent']) {
  const selected=await bounded(()=>selection.getAllSelectedPrimitives!());
  if(!Array.isArray(selected) || selected.length!==1) return null;
  const part=selected[0];
  if(mode==='pads'||mode==='model-pads'){
    if(state(part,'PrimitiveType')!=='Component') return null;
    const primitive_id=shared.field(state(part,'PrimitiveId'));
    const full=record(await bounded(()=>components!.get!(primitive_id)));
    const item=await readPcbItem(full,primitive_id,bounded);
    if(!item)return null;
    if(mode==='pads')return {pcb:true as const,...item};
    const getter=full?.getState_Model3D;
    if(typeof getter!=='function')throw modelApiUnavailable;
    const value:unknown=getter.call(full);
    if(value===undefined)return {pcb:true as const,...item,model_3d:null};
    const ref=record(value);
    if(!ref||ref.name===null)throw Error('Invalid 3D model binding');
    const model_3d=shared.modelReference(ref.libraryUuid,ref.uuid,ref.name??null);
    return {pcb:true as const,...item,model_3d};
  }
  return readSchematicItem(part,bounded,mode==='bindings');
}
async function readSchematicItem(part:unknown,bounded:Bounded,withBindings:boolean){
  const getPins=record(part)?.getAllPins;
  if(state(part,'ComponentType')!=='part' || typeof getPins!=='function') return null;
  const primitive_id=state(part,'PrimitiveId'), unique_id=state(part,'UniqueId'),
    designator=state(part,'Designator'), subpart=state(part,'SubPartName');
  const bindings=withBindings ? {device:sourceRef(part,'Component'),symbol:sourceRef(part,'Symbol'),
    footprint:sourceRef(part,'Footprint')} : undefined;
  const pins=await bounded(()=>getPins.call(part));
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
async function readPage(components:NonNullable<Host['sch_PrimitiveComponent']>,bounded:Bounded){
  const parts=await bounded(()=>components.getAll!('part',false));
  if(!Array.isArray(parts)||!parts.length||parts.length>shared.maxComponents) return null;
  const items=[];
  let count=0;
  for(const part of Array.from(parts)){
    const item=await readSchematicItem(part,bounded,true);
    if(!item?.bindings || (count+=item.component.pins.length)>shared.maxPagePins) return null;
    items.push({component:item.component,bindings:item.bindings});
  }
  return {state:'page' as const,items:shared.pageItems(items)};
}
const batch=(mode:Mode)=>mode==='board'||mode==='paired'||mode==='page'||mode==='archive-netlist'||mode==='ipc-pads';
const timeoutFor=(mode:Mode)=>mode==='digest'||batch(mode)?30000:5000;
const maxArchiveBytes=16*1024*1024, maxPrivateArchiveBytes=768*1024, maxIpcBytes=512*1024;
async function digestHex(bytes:ArrayBuffer,bounded:Bounded){
  const hash=await bounded(()=>globalThis.crypto.subtle.digest('SHA-256',bytes));
  if(!(hash instanceof ArrayBuffer)||hash.byteLength!==32)return null;
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
async function blobBytes(value:unknown,maximum:number,bounded:Bounded){
  if(!(value instanceof Blob))return null;
  const size=value.size;
  if(!Number.isSafeInteger(size)||size<1||size>maximum)return null;
  const bytes=await bounded(()=>value.arrayBuffer());
  return bytes instanceof ArrayBuffer&&bytes.byteLength===size?bytes:null;
}
async function readStampedBlob(read:()=>Promise<unknown>,maximum:number,bounded:Bounded){
  const raw=await blobBytes(await bounded(read),maximum,bounded);
  if(!raw)return null;
  const sha256=await digestHex(raw,bounded);
  return sha256?{raw,stamp:{bytes:raw.byteLength,sha256}}:null;
}
function schematicNetlistReader(host:Host,bounded:Bounded){
  const net=host.sch_Netlist, legacy=net?.getNetlist;
  function fileReader(){
    const manufacture=host.sch_ManufactureData, file=manufacture?.getNetlistFile;
    if(typeof file!=='function')return null;
    return {api:'sch_ManufactureData.getNetlistFile' as const,read:async()=>{
      const bytes=await blobBytes(await bounded(()=>file.call(manufacture,undefined,'JLCEDA')),shared.maxNetlistBytes,bounded);
      if(!bytes)return null;
      try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{return null;}
    }};
  }
  const first=typeof legacy==='function'
    ? {api:'sch_Netlist.getNetlist' as const,read:()=>bounded(()=>legacy.call(net,'JLCEDA'))}
    : fileReader();
  if(!first)return null;
  let selected=first;
  return {
    get api(){return selected.api;},
    read:()=>selected.read(),
    async readFirst(stable:()=>Promise<boolean>){
      const value=await selected.read();
      if(value!==''||selected.api!=='sch_Netlist.getNetlist')return value;
      const fallback=fileReader();
      if(!fallback)return value;
      if(!await stable())throw identityChanged;
      selected=fallback;
      return selected.read();
    },
  };
}
function netlistInput(text:unknown){
  if(typeof text!=='string'||text.length>shared.maxNetlistBytes||!text.trim()||/\p{Cs}/u.test(text))return null;
  const blob=new Blob([text]);
  return blob.size<=shared.maxNetlistBytes?{text,blob}:null;
}
function equalBytes(before:ArrayBuffer,after:ArrayBuffer,deadline:number){
  if(before.byteLength!==after.byteLength)return false;
  const a=new Uint8Array(before), b=new Uint8Array(after);
  for(let i=0;i<a.length;i++){
    if((i&0xffff)===0&&performance.now()>=deadline)throw expired;
    if(a[i]!==b[i])return false;
  }
  return true;
}
// Snapshot only tree identities before the next await. Host objects may be reused in place.
function snapshotLinks(info:Record<string,unknown>,project:string) {
  const data=info.data, links=new Map<string,NonNullable<ReturnType<typeof shared.boardLink>>>();
  if(data===undefined) return links;
  if(info.itemType!=='Project'||!Array.isArray(data)||data.length>shared.maxTreeEntries) throw Error('Invalid project');
  const names=new Set<string>(), ids=new Set([project]);
  function unique(value:unknown){
    const key=shared.treeId(value);
    if(ids.has(key)||ids.size>shared.maxTreeEntries) throw Error('Ambiguous tree');
    ids.add(key);
    return key;
  }
  function readSchematic(sch:Record<string,unknown>|undefined){
    if(sch?.itemType!=='Schematic'||sch.parentProjectUuid!==project||
       !Array.isArray(sch.page)||!sch.page.length||sch.page.length>shared.maxTreeEntries) throw Error('Invalid schematic');
    const schematic_id=unique(sch.uuid);
    const page_ids=Array.from(sch.page,raw=>{
      const page=record(raw);
      if(page?.itemType!=='Schematic Page'||page.parentSchematicUuid!==schematic_id) throw Error('Invalid page');
      return unique(page.uuid);
    });
    return {schematic_id,page_ids};
  }
  for(const row of data){
    const b=record(row);
    if(!b||b.parentProjectUuid!==project) throw Error('Invalid project parent');
    const boardless=b.parentBoardName===undefined||b.parentBoardName==='';
    if(b.itemType==='Panel'||(b.itemType==='PCB'&&boardless)){
      unique(b.uuid);
      continue;
    }
    if(b.itemType==='Schematic'&&boardless){
      readSchematic(b);
      continue;
    }
    const board_name=shared.field(b.name);
    if(b.itemType!=='Board'||names.has(board_name)) throw Error('Invalid board');
    names.add(board_name);
    const board_id=b.uuid===undefined?null:unique(b.uuid);
    const sch=record(b.schematic),pcb=record(b.pcb);
    if(sch?.parentBoardName!==board_name) throw Error('Invalid schematic');
    const {schematic_id,page_ids}=readSchematic(sch);
    if(b.pcb==null) continue;
    if(pcb?.itemType!=='PCB'||pcb.parentProjectUuid!==project||pcb.parentBoardName!==board_name) throw Error('Invalid PCB');
    const pcb_id=unique(pcb.uuid);
    const link={board_name,board_id,schematic_id,pcb_id,page_ids};
    for(const key of page_ids) links.set(key,link);
    links.set(pcb_id,link);
  }
  return links;
}
function until(deadline:number):Bounded {
  return async read=> {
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
}
type AttributeSample=ReturnType<typeof sources.attributeSample>;
type SourceReadback=import('../../src/browser-source.js').SourceReadback;
type PageSourceCapture={text:string;hash:string;attributes?:AttributeSample;binding?:string;readback?:SourceReadback};
type PairedOriginals={text:string;before:ArrayBuffer;after:ArrayBuffer};
type PairedReadOptions={deadline:number;capture?:((value:PairedOriginals)=>void)|undefined;targetTab?:string};
async function readAttributes(api:NonNullable<Host['sch_PrimitiveAttribute']>,bounded:Bounded,deadline:number) {
  const items=await bounded(()=>api.getAll!());
  if(!Array.isArray(items))throw Error('Invalid attribute batch');
  const count=items.length;
  if(!Number.isSafeInteger(count)||count<1||count>32768)throw Error('Invalid attribute count');
  // Copy getter values now, before a second host read can mutate the same objects.
  const rows=[];
  for(let i=0;i<count;i++){
    if(i%128===0&&performance.now()>=deadline)throw expired;
    const item=items[i];
    rows.push({id:state(item,'PrimitiveId'),parentId:state(item,'ParentPrimitiveId'),
      key:state(item,'Key'),value:state(item,'Value')});
  }
  if(items.length!==count)throw Error('Changed attribute count');
  if(performance.now()>=deadline)throw expired;
  return sources.attributeSample(rows);
}
async function observe(host: Host | undefined, timeoutMs: number, mode:Mode, capture?:(raw:string)=>void,
    expected?:Staged['side']['receipt'], captureSource?:(document:PageSourceCapture)=>void,
    collectAttributes=false,pairedOptions?:PairedReadOptions) {
  const digest=mode==='digest', archiveNetlist=mode==='archive-netlist', ipcPads=mode==='ipc-pads';
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > timeoutFor(mode)) throw Error('Invalid probe deadline');
  try {
    if (typeof host?.sys_Environment?.isClient !== 'function') return stop('api-unavailable');
    if (host.sys_Environment.isClient() !== false) return stop('browser-required');
    const project = host.dmt_Project, selection = host.dmt_SelectControl;
    if (typeof project?.getCurrentProjectInfo !== 'function' || typeof selection?.getCurrentDocumentInfo !== 'function')
      return stop('api-unavailable');
    const deadline = pairedOptions?.deadline??performance.now()+timeoutMs;
    const bounded=until(deadline);
    if(batch(mode) && typeof Blob!=='function') return stop('api-unavailable');
    const selectedPcb=mode==='pads'||mode==='model-pads';
    const isPcb=selectedPcb||mode==='board'||mode==='paired'||ipcPads;
    const page=mode==='page'?host.sch_PrimitiveComponent:undefined;
    if(mode==='page' && typeof page?.getAll!=='function')return stop('api-unavailable');
    if(captureSource&&(mode!=='page'||typeof host.sys_FileManager?.getDocumentSource!=='function'))
      return stop('api-unavailable');
    const attributes=collectAttributes?host.sch_PrimitiveAttribute:undefined;
    if(collectAttributes&&(!captureSource||typeof attributes?.getAll!=='function'))return stop('api-unavailable');
    const schematic=mode==='page'||archiveNetlist?schematicNetlistReader(host,bounded):null;
    const pcbNet=mode==='paired'?host.pcb_Net:undefined, pcbReader=pcbNet?.getNetlist;
    const archiveManager=archiveNetlist?host.sys_FileManager:undefined, archiveReader=archiveManager?.getProjectFile;
    const ipcManager=ipcPads?host.pcb_ManufactureData:undefined, ipcReader=ipcManager?.getIpcD356AFile;
    if(((mode==='page'||archiveNetlist)&&!schematic)||(mode==='paired'&&typeof pcbReader!=='function')||
      ((mode==='paired'||mode==='page'||archiveNetlist||ipcPads)&&typeof globalThis.crypto?.subtle?.digest!=='function')||
      (archiveNetlist&&typeof archiveReader!=='function')||(ipcPads&&typeof ipcReader!=='function'))
      return stop('api-unavailable');
    const pcb=isPcb?host.dmt_Pcb:undefined, components=isPcb?host.pcb_PrimitiveComponent:undefined;
    if(isPcb && (typeof pcb?.getCurrentPcbInfo!=='function' ||
      typeof components?.[selectedPcb?'get':'getAll']!=='function')) return stop('api-unavailable');
    let modified:string|null|undefined;
    let observed:ReturnType<typeof shared.boardLink>|undefined;
    const sample = async () => {
      const info=record(await bounded(()=>project.getCurrentProjectInfo!()));
      const projectId=shared.id(info?.uuid);
      if(batch(mode)){
        const stamp=info?.lastModifiedAt;
        const value=stamp===undefined?null:shared.field(stamp);
        if(modified!==undefined && value!==modified) return null;
        modified=value;
      }
      if (projectId === null) return null;
      const links=mode==='paired'||mode==='page'?snapshotLinks(info!,projectId):undefined;
      const doc = record(await bounded(() => selection.getCurrentDocumentInfo!()));
      if (doc?.parentProjectUuid !== projectId) return null;
      if(doc.documentType!==(isPcb?3:1)) return null;
      const scope=isPcb?shared.pcbContext(projectId,doc.uuid,doc.tabId):shared.context(projectId,doc.uuid,doc.tabId);
      if(!scope) return null;
      if(links){
        const key=scope.document_type===3?scope.pcb_id:scope.page_id;
        const link=shared.boardLink(links.get(key)??null,scope);
        if(observed!==undefined && JSON.stringify(observed)!==JSON.stringify(link)) return null;
        observed=link;
      }
      if(scope.document_type===3){
        const board=record(await bounded(()=>pcb!.getCurrentPcbInfo!()));
        if(board?.itemType!=='PCB' || board.parentProjectUuid!==projectId || board.uuid!==scope.pcb_id) return null;
        if(observed && board.parentBoardName!==undefined && board.parentBoardName!==observed.board_name) return null;
      }
      return scope;
    };
    const first = await sample();
    if (!first) return stop('identity-unavailable');
    // Reject unrelated tabs before requesting PCB netlists or components.
    if(expected && (expected.state!=='page-candidate'||expected.context.project_id!==first.project_id||
      !observed||!('board_link' in expected)||JSON.stringify(observed)!==JSON.stringify(expected.board_link)||
      (pairedOptions?.targetTab!==undefined
        ? first.tab_id!==pairedOptions.targetTab||modified!==expected.project_modified_at
        : modified!=null && expected.project_modified_at!==null && modified!==expected.project_modified_at)))
      return stop('identity-conflict');
    const stable=async()=>JSON.stringify(await sample())===JSON.stringify(first) && host.sys_Environment!.isClient!()===false;
    if(archiveNetlist){
      if(first.document_type!==1||!schematic||!archiveReader)return stop('identity-unavailable');
      if(host.sys_Environment.isClient()!==false)return stop('identity-changed');
      const maximum=pairedOptions?.capture?maxPrivateArchiveBytes:maxArchiveBytes;
      const readArchive=()=>readStampedBlob(()=>archiveReader.call(archiveManager,undefined,undefined,'epro2'),maximum,bounded);
      const before=await readArchive();
      if(!before)return stop('invalid-export');
      if(!await stable())return stop('identity-changed');
      const enet=netlistInput(await schematic.readFirst(stable));
      if(!enet)return stop('invalid-export');
      if(!await stable())return stop('identity-changed');
      if(await schematic.read()!==enet.text)return stop('invalid-export');
      if(!await stable())return stop('identity-changed');
      let data:ReturnType<typeof record>;
      try{data=record(JSON.parse(enet.text.replace(/^\uFEFF/u,'')));}catch{return stop('invalid-export');}
      if(!data||!record(data.components))return stop('invalid-export');
      if(data.projectId!==first.project_id)return stop('identity-changed');
      const after=await readArchive();
      if(!after)return stop('invalid-export');
      const bytes=await blobBytes(enet.blob,shared.maxNetlistBytes,bounded);
      if(!bytes)return stop('invalid-export');
      const sha256=await digestHex(bytes,bounded);
      if(!sha256)return stop('invalid-export');
      const same=before.stamp.sha256===after.stamp.sha256&&equalBytes(before.raw,after.raw,deadline);
      if(!await stable())return stop('identity-changed');
      pairedOptions?.capture?.({text:enet.text,before:before.raw,after:after.raw});
      return {...shared.header(),state:'archive-netlist-candidate',reason:null,context:first,
        project_modified_at:modified??null,project_export:'paired-digests',archive_before:before.stamp,archive_after:after.stamp,
        archive_byte_state:same?'same-bytes':'different-bytes',schematic_netlist:shared.netlist(schematic.api,bytes.byteLength,sha256),
        design_wide_coverage:'unverified'} as const;
    }
    if(ipcPads){
      if(first.document_type!==3||!components||!ipcReader)return stop('identity-unavailable');
      if(host.sys_Environment.isClient()!==false)return stop('identity-changed');
      const readIpc=()=>readStampedBlob(()=>ipcReader.call(ipcManager),maxIpcBytes,bounded);
      const readPads=async()=>{
        const rows:PositionedPad[]=[];
        const board=await readBoard(components,bounded,first,modified??null,rows);
        if(!board)return null;
        rows.sort((a,b)=>a.component_id!==b.component_id?(a.component_id<b.component_id?-1:1):
          a.primitive_id<b.primitive_id?-1:a.primitive_id>b.primitive_id?1:0);
        return {text:JSON.stringify(rows),count:rows.length};
      };
      const before=await readIpc();
      if(!before)return stop('invalid-export');
      if(!await stable())return stop('identity-changed');
      const pads=await readPads();
      if(!pads)return stop('invalid-selection');
      if(!await stable())return stop('identity-changed');
      const other=await readPads();
      if(!await stable())return stop('identity-changed');
      if(!other||other.text!==pads.text)return stop('selection-changed');
      const after=await readIpc();
      if(!after)return stop('invalid-export');
      const bytes=await blobBytes(new Blob([pads.text]),sources.maxCaptureBytes,bounded);
      if(!bytes)return stop('invalid-export');
      const sha256=await digestHex(bytes,bounded);
      if(!sha256)return stop('invalid-export');
      const same=before.stamp.sha256===after.stamp.sha256&&equalBytes(before.raw,after.raw,deadline);
      if(!await stable())return stop('identity-changed');
      pairedOptions?.capture?.({text:pads.text,before:before.raw,after:after.raw});
      return {...shared.header(),state:'ipc-pad-candidate',reason:null,context:first,project_modified_at:modified??null,
        ipc_api:'PCB_ManufactureData.getIpcD356AFile',ipc_before:before.stamp,ipc_after:after.stamp,
        ipc_byte_state:same?'same-bytes':'different-bytes',pad_observation:{bytes:bytes.byteLength,sha256,count:pads.count,position_unit:'mil'},
        physical_mapping:'not-run',design_wide_coverage:'unverified'} as const;
    }
    if(mode==='pins'||mode==='bindings'||isPcb||mode==='page'){
      if(host.sys_Environment.isClient()!==false) return stop('identity-changed');
      if(batch(mode)){
        const readItems=()=>first.document_type===3 ? readBoard(components!,bounded,first,modified!) : readPage(page!,bounded);
        // Bracket both component observations with independent reads of the original netlist.
        const readPcbNet=()=>bounded(()=>pcbReader!.call(pcbNet,'JLCEDA'));
        const readSource=()=>bounded(()=>host.sys_FileManager!.getDocumentSource!());
        let document:string|undefined;
        if(captureSource){
          const text=await readSource();
          if(typeof text!=='string')return stop('invalid-export');
          try{sources.sourceBlob(text);}catch{return stop('invalid-export');}
          document=text;
          if(!await stable())return stop('identity-changed');
        }
        let netlist:ReturnType<typeof netlistInput>=null;
        if(mode!=='board'){
          netlist=netlistInput(await (schematic?schematic.readFirst(stable):readPcbNet()));
          if(!netlist)return stop('invalid-export');
          if(!await stable())return stop('identity-changed');
        }
        let before:AttributeSample|undefined;
        if(attributes){
          before=await readAttributes(attributes,bounded,deadline);
          if(!await stable())return stop('identity-changed');
        }
        const a=await readItems();
        if(!a) return stop('invalid-selection');
        if(!await stable()) return stop('identity-changed');
        const b=await readItems();
        if(!await stable()) return stop('identity-changed');
        if(JSON.stringify(a)!==JSON.stringify(b)) return stop('selection-changed');
        if(attributes){
          const after=await readAttributes(attributes,bounded,deadline);
          if(!await stable())return stop('identity-changed');
          if(JSON.stringify(before)!==JSON.stringify(after))return stop('selection-changed');
        }

        if(netlist){
          const {text:raw,blob}=netlist;
          if(await (schematic?schematic.read():readPcbNet())!==raw)return stop('invalid-export');
          const data=record(JSON.parse(raw.replace(/^\uFEFF/u,'')));
          if(!data || data.projectId!==first.project_id)return stop('identity-changed');
          const bytes=await bounded(()=>blob.arrayBuffer());
          if(!(bytes instanceof ArrayBuffer))return stop('invalid-export');
          const hash=await digestHex(bytes,bounded);
          if(!hash)return stop('invalid-export');
          if(!await stable())return stop('identity-changed');
          const candidate=a.state==='page'&&first.document_type===1
            ? {...shared.pageCandidate(first,modified!,a.items,bytes.byteLength,hash,
                schematic!.api),board_link:observed}:undefined;
          if(captureSource&&document!==undefined){
            const repeat=await readSource();
            if(!candidate||typeof repeat!=='string')return stop('invalid-export');
            let readback:SourceReadback|undefined;
            if(repeat!==document){
              let blob:Blob;
              try{
                blob=sources.sourceBlob(repeat);
                if(!sources.sameActivePageRecords(document,repeat,candidate.context.page_id))return stop('invalid-export');
              }catch{return stop('invalid-export');}
              const repeatBytes=await bounded(()=>blob.arrayBuffer());
              if(!(repeatBytes instanceof ArrayBuffer))return stop('invalid-export');
              const repeatSha=await digestHex(repeatBytes,bounded);
              if(!repeatSha)return stop('invalid-export');
              readback={state:'same-page-records',repeat_sha256:repeatSha};
            }
            const sourceBytes=await bounded(()=>new Blob([document!]).arrayBuffer());
            if(!(sourceBytes instanceof ArrayBuffer))return stop('invalid-export');
            const sha=await digestHex(sourceBytes,bounded);
            if(!sha||sha===readback?.repeat_sha256)return stop('invalid-export');
            let binding:string|undefined;
            if(before){
              const text=sources.attributeBinding(shared.projectReceipt(candidate),sha,before,readback);
              const data=await bounded(()=>new Blob([text]).arrayBuffer());
              if(!(data instanceof ArrayBuffer))return stop('invalid-export');
              binding=await digestHex(data,bounded)??undefined;
              if(!binding)return stop('invalid-export');
            }
            if(!await stable())return stop('identity-changed');
            captureSource({text:document,hash:sha,attributes:before,binding,readback});
          }
          if(performance.now()>=deadline)return stop('timeout');
          capture?.(raw);
          if(candidate)return candidate;
          if(a.state==='board-candidate')
            return {...a,pcb_netlist:shared.netlist('pcb_Net.getNetlist',bytes.byteLength,hash),board_link:observed};
        }
        if(a.state!=='board-candidate')return stop('invalid-export');
        return performance.now()>=deadline?stop('timeout'):a;
      }
      const control=first.document_type===3 ? host.pcb_SelectControl : host.sch_SelectControl;
      if(typeof control?.getAllSelectedPrimitives!=='function') return stop('api-unavailable');
      const a=await selectedPart(control,bounded,mode,components);
      if(!a) return stop('invalid-selection');
      if(!await stable()) return stop('identity-changed');
      const b=await selectedPart(control,bounded,mode,components);
      if(!await stable()) return stop('identity-changed');
      if(JSON.stringify(a)!==JSON.stringify(b)) return stop('selection-changed');
      if(performance.now()>=deadline) return stop('timeout');
      if(a.pcb && first.document_type===3) return 'model_3d' in a?
        shared.padsCandidate(first,a.component,a.bindings,a.model_3d):shared.padsCandidate(first,a.component,a.bindings);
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
      const bytes=await blobBytes(file,maxArchiveBytes,bounded);
      if(!bytes)return stop('invalid-export');
      const sha256=await digestHex(bytes,bounded);
      if(!sha256)return stop('invalid-export');
      artifact={requested_type:'epro2',bytes:bytes.byteLength,sha256,content_validation:'not-run',persisted:false};
    }
    const second = await sample();
    if (!second || first.document_type!==1 || second.document_type!==1 || first.project_id !== second.project_id || first.page_id !== second.page_id ||
        first.tab_id !== second.tab_id || host.sys_Environment.isClient() !== false) return stop('identity-changed');
    return {...shared.header(), state: artifact?'digest-candidate':'context-candidate', reason: null,capabilities,artifact,
      project_export: artifact?'digest-only':capabilities.read_project&&capabilities.save_file?'candidate':'unsupported', context: second} as const;
  } catch (error) {
    return stop(error===expired?'timeout':error===identityChanged?'identity-changed':
      error===modelApiUnavailable?'api-unavailable':'host-error');
  }
}

let active = false;
let pendingFocus = false;
export const observeBrowserContext=(host:Host|undefined,timeoutMs=5000)=>observe(host,timeoutMs,'context');
export const probeOnlineContext=()=>menu('context');
export const probeOnlineDigest=()=>menu('digest');
export const probeOnlinePairedPage=()=>menu('page');
export const probeOnlinePairedBoard=()=>menu('paired');
export const probeOnlineCheckPage=()=>menu('page','local');
export const probeOnlineSource=()=>menu('page','source');
export const probeOnlineAttributes=()=>menu('page','attributes');
export const probeOnlinePrivateAttributes=()=>menu('page','private-attributes');
export const probeOnlineArchiveNetlist=()=>menu('archive-netlist');
export const probeOnlinePrivateArchiveNetlist=()=>menu('archive-netlist',true);
export const probeOnlinePrivateIpcPads=()=>menu('ipc-pads',true);
export const probeOnlineCheckBoard=()=>menu('paired','local');
export const probeOnlineStagePage=()=>menu('page','stage');
export const probeOnlineCompareBoard=()=>menu('paired','join');
export const probeOnlineSerialBoard=()=>menu('page','serial');
export const probeOnlinePrivatePage=()=>menu('page',true);
export const probeOnlinePrivateBoard=()=>menu('paired',true);
export const probeOnlineBoard=()=>menu('board');
export const probeOnlinePads=()=>menu('pads');
export const probeOnlineModelPads=()=>menu('model-pads');
export const probeOnlinePins=()=>menu('pins');
export const probeOnlineBindings=()=>menu('bindings');
function reviewPositions(result:ReturnType<typeof checks.compare>){
  const sample:{instance:number;reason:string;terminal?:number}[]=[];
  let total=0;
  const add=(instance:number,reason:string,terminal?:number)=>{
    if(++total<=12)sample.push({instance,reason,terminal});
  };
  const refs=(i:number,bindings:Record<string,string|undefined>)=>{
    for(const [key,value] of Object.entries(bindings))if(value && value!=='equal-uuid')add(i,key+'-'+value);
  };
  if('logical' in result && result.logical){
    for(const {indices,comparison:c} of result.logical){
      if(!c){for(const i of indices)add(i,'网表缺件');continue;}
      for(const u of c.units){
        for(const j of u.pin_indices.missing)add(u.index,'网表缺脚',j);
        for(const j of u.pin_indices.different_names)add(u.index,'脚名不同',j);
        for(const j of u.pin_indices.marked_with_named_net)add(u.index,'未连接标记与具名网络并存',j);
      }
    }
    for(const g of result.logical)for(const u of g.comparison?.units??[])refs(u.index,u.bindings);
  }else if('items' in result && result.items){
    const labels={different_named:'网名不同',missing:'网表缺号',unreported:'焊盘网名未报告',
      empty_pad:'焊盘网名为空',empty_enet:'网表网名为空',both_empty:'两侧网名均为空'};
    for(const {index,comparison:c} of result.items){
      if(!c){add(index,'网表缺件');continue;}
      if(!('pad_indices' in c))throw Error();
      for(const key of Object.keys(labels) as (keyof typeof labels)[])
        for(const j of c.pad_indices[key])add(index,labels[key],j);
    }
    for(const {index,comparison:c} of result.items)if(c && 'pad_indices' in c)refs(index,c.bindings);
  }else throw Error();
  return {total,sample,truncated:total>sample.length};
}
function localInput(raw:unknown,enet:string){
  const receipt=shared.projectReceipt(raw);
  if(receipt.state!=='page-candidate' && receipt.state!=='board-candidate')throw Error();
  const stamp=receipt.state==='page-candidate'?receipt.schematic_netlist:'pcb_netlist' in receipt?receipt.pcb_netlist:null;
  if(!stamp)throw Error();
  const source=checks.indexEnet(enet,stamp.bytes,stamp.sha256);
  return {receipt,source,stamp};
}
function localSummary(raw:unknown,enet:string){
  const {receipt,source,stamp}=localInput(raw,enet);
  const comparison=checks.compare(receipt,source);
  const summary=checks.summarizeSide(comparison);
  const page=receipt.state==='page-candidate';
  const rows=receipt.items;
  return {提示:'网表缺件 '+summary.missing_in_enet+'，仅网表可见 '+summary.enet_only+
      ('different_names' in summary?'，脚名不同 '+summary.different_names+'，未连接标记带网 '+summary.marked_with_named_net:
        '，焊盘异网 '+(summary.pads.different_named??0)+'，网名未报告 '+(summary.pads.unreported??0))+
      '。空网不能认定为 NC。位置从 0 起，仅限本次采样。',positions:reviewPositions(comparison),
    ...shared.header(),kind:'single-side-summary',state:'candidate-checked',side:page?'page':'pcb',
    source_sha256:stamp.sha256,summary,...checks.pcbObservations(receipt),
    components:new Set(rows.map(x=>x.component.unique_id)).size,instances:rows.length,
    terminals:checks.sum(rows.map(({component:c})=>'pins' in c?c.pins.length:c.pads.length)),
    board_link_observed:'board_link' in receipt && !!receipt.board_link,
    host_authenticated:false,common_revision:'unknown',design_wide_coverage:'unverified',
    unit_coverage:'unverified',physical_mapping:'not-run'} as const;
}
const lifetime=120000;
type Staged={side:ReturnType<typeof checks.pairSide>;expires:number;timer:ReturnType<typeof setTimeout>};
let staged:Staged|undefined;
function takePage(){
  const previous=staged;
  staged=undefined;
  if(previous)clearTimeout(previous.timer);
  return previous;
}
function rememberPage(side:Staged['side']){
  const expires=performance.now()+lifetime;
  const timer=setTimeout(()=>{if(staged?.timer===timer)staged=undefined;},lifetime);
  staged={side,expires,timer};
}
async function readPairSide(host:Host, page:boolean, deadline:number, expected?:Staged['side']['receipt'], targetTab?:string){
  const mode=page?'page':'paired';
  const remaining=Math.min(timeoutFor(mode),Math.floor(deadline-performance.now()));
  if(remaining<1)return stop('timeout');
  let enet:string|undefined;
  const result=await observe(host,remaining,mode,text=>{enet=text;},expected,
    undefined,false,{deadline:Math.min(performance.now()+remaining,deadline),...(targetTab?{targetTab}:{})});
  if(result.state==='incomplete')return result;
  if(!enet||!('board_link' in result)||!result.board_link)return stop('identity-unavailable');
  const {receipt,source}=localInput(result,enet);
  const bounded=until(deadline);
  const bytes=await bounded(()=>new Blob([JSON.stringify(receipt)]).arrayBuffer());
  if(!(bytes instanceof ArrayBuffer)||bytes.byteLength>shared.maxNetlistBytes)return stop('invalid-export');
  const hash=await digestHex(bytes,bounded);
  if(!hash)return stop('invalid-export');
  return checks.pairSide(receipt,hash,source);
}

function summarizePair(page:Staged['side'],board:Staged['side']){
  const pair=checks.joinSides(page,board);
  if(pair.rejected)return stop('identity-conflict');
  const summary=checks.summarize(pair.result);
  return {提示:'仅原理图 '+summary.page_only_components+' 件，仅 PCB '+summary.board_only_components+
    ' 件。匹配范围中缺同号焊盘 '+summary.without_pad+' 脚，同号多焊盘 '+summary.multiple_pads+
    ' 脚。编号相同不能证明物理映射。空网不能认定为 NC。',...summary};
}

async function serialBoardMenu(host:Host){
  const show=(result:ReturnType<typeof summarizePair>,focus_restored:boolean|null)=>{
    const report={...result,focus_restored};
    try{host.sys_Dialog!.showInformationMessage!(JSON.stringify(report),
      result.state==='incomplete'?'同板核对未完成':'原理图与同板 PCB · 只读核对');}
    catch{return {...stop('host-error'),focus_restored};}
    return report;
  };
  const editor=host.dmt_EditorControl;
  if(typeof editor?.openDocument!=='function'||typeof editor.activateDocument!=='function'||
    typeof editor.waitForDocumentReady!=='function')return show(stop('api-unavailable'),null);
  const deadline=performance.now()+60000;
  const bounded=until(deadline);
  let page:Awaited<ReturnType<typeof readPairSide>>|undefined;
  let pcbId:string|undefined, pcbTab:string|undefined;
  let attemptedSwitch=false;
  const follow=async (bound:Bounded, action:()=>Promise<unknown>)=>bound(async()=>{
    pendingFocus=true;
    try{return await action();}finally{pendingFocus=false;}
  });
  async function focusIs(bound:Bounded, id:string, tab:string, type:1|3){
    if(!page||'state' in page||page.receipt.state!=='page-candidate')return false;
    const {context,project_modified_at}=page.receipt;
    const info=record(await bound(()=>host.dmt_Project!.getCurrentProjectInfo!()));
    const doc=record(await bound(()=>host.dmt_SelectControl!.getCurrentDocumentInfo!()));
    return host.sys_Environment!.isClient!()===false&&info?.uuid===context.project_id&&
      (info.lastModifiedAt??null)===project_modified_at&&doc?.parentProjectUuid===context.project_id&&
      doc.uuid===id&&doc.tabId===tab&&doc.documentType===type;
  }
  const run=async()=>{
    page=await readPairSide(host,true,deadline);
    if('state' in page)return page;
    const receipt=page.receipt;
    if(receipt.state!=='page-candidate'||!('board_link' in receipt)||!receipt.board_link)return stop('identity-unavailable');
    const {page_id,tab_id,project_id}=receipt.context;
    if(!await focusIs(bounded,page_id,tab_id,1))return stop('identity-conflict');
    const target=receipt.board_link.pcb_id;
    pcbId=target;
    attemptedSwitch=true;
    const opened=shared.pcbContext(project_id,target,await follow(bounded,()=>editor.openDocument!(target)));
    if(!opened||opened.tab_id===tab_id)return stop('identity-conflict');
    pcbTab=opened.tab_id;
    if(!await focusIs(bounded,target,opened.tab_id,3)&&!await focusIs(bounded,page_id,tab_id,1))return stop('identity-conflict');
    if(await follow(bounded,()=>editor.activateDocument!(pcbTab!))!==true)return stop('host-error');
    if(await bounded(()=>editor.waitForDocumentReady!(pcbTab!,6000))!==true)return stop('timeout');
    if(!await focusIs(bounded,target,opened.tab_id,3))return stop('identity-conflict');
    const board=await readPairSide(host,false,deadline,receipt,pcbTab);
    return 'state' in board?board:summarizePair(page,board);
  };
  let result:Awaited<ReturnType<typeof run>>;
  try{result=await run();}
  catch(error){result=stop(error===expired?'timeout':'host-error');}

  let focus_restored:boolean|null=null;
  // A pending focus change may still complete. Do not send another one before it settles.
  if(attemptedSwitch&&!pendingFocus&&page&&!('state' in page)&&page.receipt.state==='page-candidate'){
    const restore=until(performance.now()+7000);
    const {page_id,tab_id}=page.receipt.context;
    try{
      focus_restored=await focusIs(restore,page_id,tab_id,1);
      if(!focus_restored&&pcbId&&pcbTab&&await focusIs(restore,pcbId,pcbTab,3)){
        focus_restored=await follow(restore,()=>editor.activateDocument!(tab_id))===true&&
          await restore(()=>editor.waitForDocumentReady!(tab_id,6000))===true&&await focusIs(restore,page_id,tab_id,1);
      }
    }catch{focus_restored=pendingFocus?null:false;}
  }
  if(result.state!=='incomplete'&&focus_restored!==true)result=stop('focus-not-restored');
  return show(result,focus_restored);
}

async function pairMenu(host:Host,step:'stage'|'join',previous?:Staged){
  const dialog=host.sys_Dialog!;
  const show=(report:object,title:string)=>dialog.showInformationMessage!(JSON.stringify(report),title);
  const fail=(result:ReturnType<typeof stop>)=>{
    show(result,'未完成 · 请从原理图重新暂存，再切到对应 PCB');
    return result;
  };
  try{
    const page=step==='stage';
    if(!page && (!previous||performance.now()>=previous.expires))return fail(stop('page-unavailable'));
    const mode=page?'page':'paired';
    const deadline=Math.min(performance.now()+timeoutFor(mode),previous?.expires??Infinity);
    const side=await readPairSide(host,page,deadline,previous?.side.receipt);
    if('state' in side)return fail(side);
    if(page){
      const report={...shared.header(),state:'page-staged',expires_in_seconds:lifetime/1000,
        提示:'请在 120 秒内切到同板 PCB 并完成第②步。其他菜单或重载将清除暂存。'};
      if(performance.now()>=deadline)return fail(stop('timeout'));
      rememberPage(side);
      show(report,'当前页已暂存 · 仅供本次核对');
      return report;
    }
    const report=summarizePair(previous!.side,side);
    if('reason' in report)return fail(report);
    if(performance.now()>=deadline)return fail(stop('timeout'));
    show(report,'原理图与 PCB · 匹配 '+report.matched_components+' 件 · '+report.matched_pins+' 脚');
    return report;
  }catch(error){
    takePage();
    try{return fail(stop(error===expired?'timeout':'invalid-export'));}catch{return stop('host-error');}
  }
}
function base64(bytes:ArrayBuffer,deadline:number){
  const input=new Uint8Array(bytes);
  let binary='';
  for(let offset=0;offset<input.length;offset+=32768){
    if(performance.now()>=deadline)throw expired;
    binary+=String.fromCharCode(...input.subarray(offset,offset+32768));
  }
  return btoa(binary);
}
async function pairedArtifactMenu(host:Host|undefined,mode:'archive-netlist'|'ipc-pads',showPrivate:boolean){
  const dialog=host?.sys_Dialog;
  if(typeof dialog?.showInformationMessage!=='function'||(showPrivate&&typeof btoa!=='function'))return stop('api-unavailable');
  const timeoutMs=timeoutFor(mode), deadline=performance.now()+timeoutMs;
  let receipt:Awaited<ReturnType<typeof observe>>;
  let capture:string|undefined;
  try{
    let originals:PairedOriginals|undefined;
    receipt=await observe(host,timeoutMs,mode,undefined,undefined,undefined,false,{
      deadline,capture:showPrivate?value=>{originals=value;}:undefined,
    });
    if(showPrivate&&(receipt.state==='archive-netlist-candidate'||receipt.state==='ipc-pad-candidate')){
      if(!originals)throw Error('Missing paired samples');
      const before=base64(originals.before,deadline), after=base64(originals.after,deadline);
      capture=sources.dialogJson(receipt.state==='ipc-pad-candidate'
        ? {kind:'eda-browser-ipc-pad-capture',schema_version:1,receipt,ipc_before:before,ipc_after:after,pads_json:originals.text}
        : {kind:'eda-browser-archive-netlist-capture',schema_version:1,receipt,enet:originals.text,archive_before:before,archive_after:after});
      if(new Blob([capture]).size>sources.maxCaptureBytes)receipt=stop('invalid-export');
    }
    if(performance.now()>=deadline)receipt=stop('timeout');
  }catch(error){receipt=stop(error===expired?'timeout':'invalid-export');}
  const privateCapture=receipt.state==='archive-netlist-candidate'||receipt.state==='ipc-pad-candidate'?capture:undefined;
  try{
    const title=mode==='ipc-pads'
      ? (privateCapture===undefined?'IPC-D-356A 与焊盘 · 核对未完成':'含私有 IPC-D-356A 与焊盘坐标 · 仅供本地核对 · 未放行')
      : (privateCapture===undefined?'工程归档与原理图网表 · 仅核对本次采样':'含私有工程归档与网表 · 仅供本地核对 · 未放行');
    dialog.showInformationMessage(privateCapture??sources.dialogJson(receipt),title);
    return receipt;
  }catch{return stop('host-error');}
}
async function menu(mode:Mode, includeEnet:boolean|'local'|'stage'|'join'|'serial'|'source'|'attributes'|'private-attributes'=false) {
  if (active||pendingFocus) return stop('busy');
  active = true;
  try {
    const previous=takePage();
    const host = typeof eda === 'undefined' ? undefined : eda;
    if(mode==='archive-netlist'||mode==='ipc-pads')return await pairedArtifactMenu(host,mode,mode==='ipc-pads'||includeEnet===true);
    if(includeEnet && typeof host?.sys_Dialog?.showInformationMessage!=='function')return stop('api-unavailable');
    if(includeEnet==='serial')return await serialBoardMenu(host!);
    if(includeEnet==='stage'||includeEnet==='join')
      return await pairMenu(host!,includeEnet,includeEnet==='join'?previous:undefined);
    let enet:string|undefined;
    const privateAttributes=includeEnet==='private-attributes';
    const collectAttributes=includeEnet==='attributes'||privateAttributes;
    const sourceMode=includeEnet==='source'||collectAttributes;
    const deadline=includeEnet==='local'||sourceMode?performance.now()+timeoutFor(mode):0;
    let document:PageSourceCapture|undefined;
    let result = await observe(host,timeoutFor(mode),mode,includeEnet?raw=>{enet=raw;}:undefined,
      undefined,sourceMode?value=>{document=value;}:undefined,collectAttributes);
    if(includeEnet==='local'||sourceMode){
      let capture:string|undefined;
      const report=(()=>{
        if(result.state==='incomplete')return result;
        if(enet===undefined)return stop('invalid-export');
        try{
          if(sourceMode){
            if(!document||(collectAttributes&&(!document.attributes||!document.binding))) return stop('invalid-export');
            const {receipt,source}=localInput(result,enet);
            const report={...sources.sourceReport(receipt,source,document.text,document.hash,false,document.attributes),
              ...(document.readback?{source_readback:document.readback}:{})};
            if(privateAttributes){
              if(!report.attributes||report.state!=='candidate-checked'||report.engineering_gate!=='blocked')
                return stop('invalid-export');
              if(performance.now()>=deadline)return stop('timeout');
              capture=sources.captureJson(receipt,enet,document.text,document.attributes!,document.binding!,document.readback);
            }
            if(performance.now()>=deadline)return stop('timeout');
            return document.binding?{...report,attribute_binding_sha256:document.binding}:report;
          }
          const summary=localSummary(result,enet);
          return performance.now()>=deadline?stop('timeout'):summary;
        }catch{return stop('invalid-export');}
      })();
      try{
        if(typeof host?.sys_Dialog?.showInformationMessage!=='function')return stop('api-unavailable');
        if(privateAttributes&&'attribute_binding_sha256' in report){
          if(!capture)return stop('invalid-export');
          const title='含私有源码、属性与网表 · 仅供本地核对 · 未放行 · '+report.attribute_binding_sha256;
          if(performance.now()>=deadline){
            const failure=stop('timeout');
            host.sys_Dialog.showInformationMessage(JSON.stringify(failure),'核对未完成');
            return failure;
          }
          host.sys_Dialog.showInformationMessage(capture,title);
          return report;
        }
        const attr='fields' in report?report.attributes:undefined;
        const title=attr?'属性图元 · 一致 '+attr.match+' · 不一致 '+attr.mismatch+
          ' · 仅源码 '+attr.source_only+' · 仅宿主 '+attr.host_only+' · 未放行':
          'fields' in report?'源码直接属性 · '+report.observed_units+' 单元 · 封装缺失 '+
          report.fields.footprint.absent+' · 直接封装与声明冲突 '+report.declarations.footprint.direct_conflict+' · 未放行':
          !('side' in report)?'核对未完成':(report.side==='page'?'当前页':'PCB')+
          ' · '+report.components+' 件 · '+report.terminals+(report.side==='page'?' 脚':' 焊盘')+' · 仅核对本侧网表';
        host.sys_Dialog.showInformationMessage(JSON.stringify(report),title);
      }catch{return stop('host-error');}
      return report;
    }
    // Only the explicit local dialog gets the original. Never return it to the caller.
    const payload=enet!==undefined && (result.state==='page-candidate'||result.state==='board-candidate')
      ? {receipt:result,enet} : result;
    let message=sources.dialogJson(payload,batch(mode)?0:2);
    if(result.state==='board-candidate'||result.state==='page-candidate'){
      try {
        if(new Blob([message]).size>1024*1024) result=stop('invalid-export');
      } catch { result=stop('host-error'); }
      if(result.state==='incomplete') message=JSON.stringify(result);
    }
    try {
      if(includeEnet && typeof host?.sys_Dialog?.showInformationMessage!=='function' && result.state!=='incomplete')
        return stop('api-unavailable');
      host?.sys_Dialog?.showInformationMessage?.(message, includeEnet?'含私有网表 · 仅供本地核对':'AI 在线上下文');
    } catch { if(includeEnet)return stop('host-error'); }
    return result;
  } finally { active = false; }
}
