/** Read-only typed EPRO2 export from the current project. No save/close/reopen. */
import fs = require('node:fs');
import path = require('node:path');
import crypto = require('node:crypto');

export interface OriginalReadonlyRequest {
 schema_version:1;kind:'owned-original-source-readonly-request';operation:'capture-original-source';run_id:string;
 project_path:string;project_uuid:string;board_uuid:string;page_uuid:string;manifest_sha256:string;inventory_sha256:string;
 inventory:{path:string;bytes:number;sha256:string}[];reconciles_readback_id:string;reconciles_receipt_sha256:string;
}
export type OriginalReadonlyStage='source'|'enet'|'epro2';
const originalKeys=['schema_version','kind','operation','run_id','project_path','project_uuid','board_uuid','page_uuid','manifest_sha256','inventory_sha256','inventory','reconciles_readback_id','reconciles_receipt_sha256'];
const originalObject=(v:unknown):v is Record<string,any>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const originalSha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}(?![\s\S])/u.test(v);
const originalHash=(v:Buffer|string)=>crypto.createHash('sha256').update(v).digest('hex');
const originalUuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![\s\S])/u.test(v);
function originalRows(value:unknown){
 if(!Array.isArray(value)||!value.length||value.length>512)throw Error('Original inventory requires 1..512 rows');
 let total=0,previous:string|undefined;const folded=new Set<string>();
 return value.map(row=>{
  if(!originalObject(row)||Object.keys(row).sort().join(',')!=='bytes,path,sha256'||typeof row.path!=='string'||
    row.path.split('/').some((segment:string)=>!segment||segment==='.'||segment==='..'||/[<>:"\\|?*\x00-\x1f\x7f]/u.test(segment)||/[. ]$/u.test(segment)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(segment))||
    !Number.isSafeInteger(row.bytes)||row.bytes<0||row.bytes>16*1048576||!originalSha(row.sha256)||
    (total+=row.bytes)>128*1048576||folded.has(row.path.toLowerCase())||(previous!==undefined&&previous>=row.path))throw Error('Original inventory row/order/case/bytes invalid');
  previous=row.path;folded.add(row.path.toLowerCase());return {path:row.path,bytes:row.bytes,sha256:row.sha256};
 });
}
export function parseOriginalReadonlyRequest(text:string):Readonly<OriginalReadonlyRequest>{
 if(typeof text!=='string'||Buffer.byteLength(text,'utf8')>262144)throw Error('Original read-only request exceeds budget');
 const v=parseUniqueJson(text);
 if(!originalObject(v)||Object.keys(v).length!==13||originalKeys.some(k=>!Object.hasOwn(v,k))||v.schema_version!==1||v.kind!=='owned-original-source-readonly-request'||v.operation!=='capture-original-source'||
   !originalUuid(v.run_id)||!originalUuid(v.reconciles_readback_id)||v.run_id===v.reconciles_readback_id||
   typeof v.project_path!=='string'||!/^D:\\/u.test(v.project_path)||path.win32.normalize(v.project_path)!==v.project_path||
   !v.project_path.endsWith('.eprj3')||/[\x00-\x1f\x7f]/u.test(v.project_path)||v.project_path.slice(3).split('\\').some((s:string)=>!s||s==='.'||s==='..'||/[<>:"/|?*]/u.test(s)||/[. ]$/u.test(s))||
   !originalSha(v.project_uuid)||!originalSha(v.manifest_sha256)||!originalSha(v.inventory_sha256)||!originalSha(v.reconciles_receipt_sha256)||
   typeof v.board_uuid!=='string'||!/^[a-f0-9]{16,64}(?![\s\S])/u.test(v.board_uuid)||typeof v.page_uuid!=='string'||!/^[a-f0-9]{32}(?![\s\S])/u.test(v.page_uuid))throw Error('Invalid fixed original read-only request');
 const rows=originalRows(v.inventory);
 if(originalHash(JSON.stringify(rows))!==v.inventory_sha256||originalHash(path.win32.dirname(v.project_path))!==v.project_uuid)throw Error('Original inventory or directory project digest mismatch');
 if(rows.filter(row=>row.path.toLowerCase().endsWith('.eprj3')).length!==1||rows.find(row=>row.path===path.win32.basename(v.project_path))?.sha256!==v.manifest_sha256)throw Error('Original manifest inventory mismatch');
 return Object.freeze({...v,inventory:Object.freeze(rows.map(row=>Object.freeze(row)))}) as unknown as Readonly<OriginalReadonlyRequest>;
}
/** Reject reparse ancestors and case aliases, including outside the input tree. */
export function canonicalOriginalD(value:string,kind:'file'|'directory'){
 if(!/^D:\\/u.test(value)||path.resolve(value)!==value||fs.realpathSync.native(value)!==value)throw Error('Canonical exact-case D: path required');
 for(let part=value;part!==path.dirname(part);part=path.dirname(part))if(fs.lstatSync(part).isSymbolicLink())throw Error('Original path reparse point rejected');
 const stat=fs.lstatSync(value);if(kind==='file'?(!stat.isFile()||stat.nlink!==1):!stat.isDirectory())throw Error('Original path kind/hardlink invalid');return value;
}
export async function validateOriginalReadonlySnapshot(request:Readonly<OriginalReadonlyRequest>,files:ReadonlyMap<string,Buffer>){
 const checked=parseOriginalReadonlyRequest(JSON.stringify(request));
 const rows=[...files].map(([name,raw])=>({path:name,bytes:raw.length,sha256:originalHash(raw)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 originalRows(rows);
 if(JSON.stringify(rows)!==JSON.stringify(checked.inventory))throw Error('Original complete inventory changed');
 const manifest=files.get(path.win32.basename(request.project_path));if(!manifest||originalHash(manifest)!==request.manifest_sha256)throw Error('Original manifest bytes changed');
 const {observeScopedPagePreflight}=await import('./scoped-page-preflight.js');
 return observeScopedPagePreflight(path.win32.basename(request.project_path),files,{board_uuid:request.board_uuid,page_uuid:request.page_uuid,inventory_sha256:request.inventory_sha256});
}

/** Self-contained fixed renderer action; stringified into the reviewed framework. */
export async function captureOriginalReadonlyArtifact(api:any,request:Pick<OriginalReadonlyRequest,'project_uuid'|'page_uuid'>&{board_uuid?:string;schematic_uuid?:string;board_title?:string},stage:OriginalReadonlyStage,expectedContext?:unknown){
 let stopped=false;const deadline=Date.now()+25000;
 const call=async<T,>(label:string,fn:()=>Promise<T>):Promise<T>=>{
  if(stopped||Date.now()>=deadline)throw Error('Original capture stopped; no replay');let timer:ReturnType<typeof setTimeout>|undefined;
  try{const result=await Promise.race([Promise.resolve().then(()=>{if(stopped)throw Error('Original capture stopped');return fn();}),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{stopped=true;reject(Error(label+' timed out; no replay'));},Math.min(8000,deadline-Date.now()));})]);
   if(stopped||Date.now()>=deadline){stopped=true;throw Error('Original capture deadline exceeded');}return result;
  }catch(error){stopped=true;throw error;}finally{if(timer!==undefined)clearTimeout(timer);}
 };
 const membership=(p:any)=>{
  if(request.schematic_uuid===undefined)return;
  if(p?.uuid!==request.project_uuid||p.itemType!=='Project'||!Array.isArray(p.data))throw Error('Original project tree unavailable');
  const boards=p.data.filter((b:any)=>b?.itemType==='Board'&&b.schematic?.itemType==='Schematic'&&b.schematic.uuid===request.schematic_uuid);
  if(boards.length!==1)throw Error('Original schematic membership ambiguous');const b=boards[0],s=b.schematic;
  const pages=Array.isArray(s.page)?s.page.filter((d:any)=>d?.itemType==='Schematic Page'&&d.uuid===request.page_uuid):[];
  if(pages.length!==1||s.parentProjectUuid!==request.project_uuid||b.parentProjectUuid!==request.project_uuid||b.name!==request.board_title||s.parentBoardName!==request.board_title||pages[0].parentSchematicUuid!==request.schematic_uuid||
    (Object.hasOwn(b,'uuid')&&b.uuid!==request.board_uuid))throw Error('Original board/schematic/page membership mismatch');
 };
 const context=async()=>{
  const p:any=await call('context-project',()=>api.dmt_Project.getCurrentProjectInfo());
  membership(p);
  const d:any=await call('context-page',()=>api.dmt_SelectControl.getCurrentDocumentInfo());
  if(p?.uuid!==request.project_uuid||d?.uuid!==request.page_uuid||d?.parentProjectUuid!==request.project_uuid||d?.documentType!==1||typeof d.tabId!=='string'||!d.tabId||d.tabId.length>256||/[\x00-\x1f\x7f]/u.test(d.tabId))throw Error('Original project/page/tab context mismatch');
  return {project_uuid:p.uuid,page_uuid:d.uuid,tab_id:d.tabId,document_type:1};
 };
 if(!['source','enet','epro2'].includes(stage))throw Error('Unknown original capture stage');
 if(stage==='source'&&expectedContext===undefined&&request.schematic_uuid!==undefined){
  let project:any=await call('initial-project',()=>api.dmt_Project.getCurrentProjectInfo());
  if(project?.uuid!==request.project_uuid)throw Error('Original initial project identity mismatch');
  if(Array.isArray(project.data)&&project.data.length===0){
   if(await call('project-ready',()=>api.dmt_Project.waitForReady(request.project_uuid,5000))!==true)throw Error('Original project not ready');
   project=await call('ready-project',()=>api.dmt_Project.getCurrentProjectInfo());
  }
  membership(project);
  if(await call('project-state',()=>api.dmt_Project.getReadyState(request.project_uuid))!=='ready')throw Error('Original project readiness unavailable');
  const tab=await call('page-open',()=>api.dmt_EditorControl.openDocument(request.page_uuid));
  if(typeof tab!=='string'||!tab||await call('page-ready',()=>api.dmt_EditorControl.waitForDocumentReady(tab,5000))!==true)throw Error('Original page open/readiness failed; no replay');
  const opened=await context();if(opened.tab_id!==tab)throw Error('Original opened tab identity mismatch');
 }
 const before=await context();if(expectedContext!==undefined&&JSON.stringify(expectedContext)!==JSON.stringify(before))throw Error('Original context changed between stages');
 let raw:Uint8Array;
 if(stage==='epro2'){
  const file:any=await call('project-export',()=>api.sys_FileManager.getProjectFileByProjectUuid(request.project_uuid,'original-source-readonly',undefined,'epro2'));
  if(!file||!Number.isSafeInteger(file.size)||file.size<1||file.size>4*1048576||typeof file.arrayBuffer!=='function')throw Error('Original EPRO2 file missing or over budget');
  raw=new Uint8Array(await call<ArrayBuffer>('project-export-bytes',()=>file.arrayBuffer()));if(raw.length!==file.size)throw Error('Original EPRO2 byte size mismatch');
 }else{
  if(stage==='enet'){
   const barrier:any=await call('canvas-barrier',()=>api.sch_Document.waitForAllDocsConsistent({timeoutMs:5000}));
   if(barrier?.ok!==true||barrier.timeout!==false)throw Error('Original canvas consistency unknown');
  }
  const value:unknown=stage==='source'?await call('page-source',()=>api.sys_FileManager.getDocumentSource()):await call('enet',()=>api.sch_Netlist.getNetlist('JLCEDA'));
  const limit=(stage==='source'?8:4)*1048576;
  if(typeof value!=='string'||!value.length||value.length>limit)throw Error('Original text empty/non-string/over budget');raw=new TextEncoder().encode(value);
  if(raw.length>limit||new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw)!==value)throw Error('Original UTF-8 byte budget/roundtrip failed');
 }
 const after=await context();if(JSON.stringify(before)!==JSON.stringify(after))throw Error('Original project/page/tab changed during stage');
 let encoded='';for(let i=0;i<raw.length;i+=8192)encoded+=String.fromCharCode(...raw.subarray(i,i+8192));
 return {schema_version:1,kind:'owned-original-source-readonly-artifact',stage,before,after,file:{size:raw.length,base64:btoa(encoded)}};
}
export function validateOriginalReadonlyArtifact(result:unknown,request:Readonly<OriginalReadonlyRequest>,stage:OriginalReadonlyStage):Buffer{
 if(!['source','enet','epro2'].includes(stage)||!originalObject(result)||Object.keys(result).sort().join(',')!=='after,before,file,kind,schema_version,stage'||result.schema_version!==1||result.kind!=='owned-original-source-readonly-artifact'||result.stage!==stage)throw Error('Original artifact envelope mismatch');
 const valid=(v:any)=>originalObject(v)&&Object.keys(v).sort().join(',')==='document_type,page_uuid,project_uuid,tab_id'&&v.project_uuid===request.project_uuid&&v.page_uuid===request.page_uuid&&v.document_type===1&&typeof v.tab_id==='string'&&!!v.tab_id&&v.tab_id.length<=256&&!/[\x00-\x1f\x7f]/u.test(v.tab_id);
 if(!valid(result.before)||!valid(result.after)||JSON.stringify(result.before)!==JSON.stringify(result.after))throw Error('Original artifact context mismatch');
 const limit=(stage==='source'?8:4)*1048576,file=result.file;
 if(!originalObject(file)||Object.keys(file).sort().join(',')!=='base64,size'||!Number.isSafeInteger(file.size)||file.size<1||file.size>limit||typeof file.base64!=='string'||file.base64.length>4*Math.ceil(limit/3))throw Error('Original artifact byte budget invalid');
 const raw=Buffer.from(file.base64,'base64');if(raw.length!==file.size||raw.toString('base64')!==file.base64)throw Error('Original artifact base64 mismatch');
 if(stage!=='epro2'){
  const decoded=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);if(!Buffer.from(decoded,'utf8').equals(raw))throw Error('Original artifact UTF-8 mismatch');
  if(stage==='enet'){const v=parseUniqueJson(decoded),allowed=['components','designRule','differentialPair','differentialPairGroups','equalLengthNetGroup','netClass','projectId','version'];
   if(!originalObject(v)||v.projectId!==request.project_uuid||!originalObject(v.components)||Object.keys(v).some(k=>!allowed.includes(k)))throw Error('Original ENET project/envelope mismatch');}
 }
 return raw;
}
/** Parse bounded JSON while rejecting duplicate decoded object keys at every depth. */
export type ScopedEnetParseErrorCode='malformed-json'|'duplicate-key'|'nesting-limit';
export class ScopedEnetParseError extends Error{
 constructor(readonly code:ScopedEnetParseErrorCode){super(`Scoped ENET JSON ${code}`);this.name='ScopedEnetParseError';}
}

export function parseUniqueJson(source:string,ParseError:typeof ScopedEnetParseError=ScopedEnetParseError):any{
 let i=0;
 const malformed=()=>new ParseError('malformed-json');
 const ws=()=>{while(i<source.length&&/\s/.test(source[i]!))i++;};
 const string=()=>{const start=i++;let escaped=false;while(i<source.length){const c=source[i++]!;if(escaped){escaped=false;continue;}if(c==='\\'){escaped=true;continue;}if(c==='"'){try{return JSON.parse(source.slice(start,i));}catch{throw malformed();}}}throw malformed();};
 const value=(depth:number):void=>{
  if(depth>256)throw new ParseError('nesting-limit');ws();const c=source[i];
  if(c==='{'){
   i++;ws();const keys=new Set<string>();if(source[i]==='}') {i++;return;}
   while(i<source.length){ws();if(source[i]!=='"')throw malformed();const key=string();if(keys.has(key))throw new ParseError('duplicate-key');keys.add(key);ws();if(source[i++]!==':')throw malformed();value(depth+1);ws();const end=source[i++];if(end==='}')return;if(end!==',')throw malformed();}
   throw malformed();
  }
  if(c==='['){i++;ws();if(source[i]===']'){i++;return;}while(i<source.length){value(depth+1);ws();const end=source[i++];if(end===']')return;if(end!==',')throw malformed();}throw malformed();}
  if(c==='"'){string();return;}
  const start=i;while(i<source.length&&!/[\s,\]}]/.test(source[i]!))i++;if(i===start)throw malformed();
 };
 try{value(0);ws();if(i!==source.length)throw malformed();return JSON.parse(source);}catch(error){if(error instanceof ParseError)throw error;throw malformed();}
}
export function validateProjectExportRequest(value:any,page:{project_uuid:string;page_uuid:string}){
 const object=(v:any)=>v!==null&&typeof v==='object'&&!Array.isArray(v);
 const id=(v:any)=>typeof v==='string'&&/^[a-f0-9]{16,64}$/.test(v);
 if(!object(value)||!['kind,maxBytes,page,schema_version','archiveOnly,kind,maxBytes,page,schema_version','archiveOnly,capturePageSource,kind,maxBytes,page,schema_version','archiveOnly,captureEnet,kind,maxBytes,page,schema_version','archiveOnly,captureEnet,capturePageSource,kind,maxBytes,page,schema_version'].includes(Object.keys(value).sort().join(','))||('archiveOnly' in value&&value.archiveOnly!==true)||
   ('capturePageSource' in value && (value.capturePageSource!==true || value.archiveOnly!==true))||
   ('captureEnet' in value && (value.captureEnet!==true || value.archiveOnly!==true))||
   value.schema_version!==1||value.kind!=='owned-project-export-request'||!object(value.page)||
   Object.keys(value.page).sort().join(',')!=='page_uuid,project_uuid'||value.page.project_uuid!==page.project_uuid||
   value.page.page_uuid!==page.page_uuid||!/^[a-f0-9]{64}$/.test(value.page.project_uuid)||!id(value.page.page_uuid)||
   !Number.isSafeInteger(value.maxBytes)||value.maxBytes<1||value.maxBytes>(value.archiveOnly===true?768:512)*1024) throw Error('Invalid bounded project export request or page identity');
 return JSON.parse(JSON.stringify(value));
}

export async function exportOwnedProjectArchive(api:any,request:any,parseJson:typeof parseUniqueJson=parseUniqueJson,ParseError:typeof ScopedEnetParseError=ScopedEnetParseError){
 const report:any={schema_version:1,kind:'owned-project-export',status:'incomplete',design_write:'not-run',engineering_verified:false,request,steps:[]};
 const call=async(label:string,fn:()=>Promise<any>)=>{report.steps.push(label+'-started');let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([Promise.resolve().then(fn),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out; no cancellation or replay')),8000);})]);}finally{if(timer!==undefined)clearTimeout(timer);}};
 const identity=async(label:string)=>{const d=await call(label+'-page',()=>api.dmt_SelectControl.getCurrentDocumentInfo());if(d?.uuid!==request.page.page_uuid||d.parentProjectUuid!==request.page.project_uuid||d.documentType!==1||typeof d.tabId!=='string'||!d.tabId)throw Error('Project/page identity changed');return {uuid:d.uuid,parentProjectUuid:d.parentProjectUuid,tabId:d.tabId,documentType:d.documentType};};
 try{
  report.before=await identity('before');
  if(request.capturePageSource===true){
   if(typeof api.sys_FileManager.getDocumentSource!=='function')throw Error('Active page source API unavailable');
   const source:unknown=await call('page-source',()=>api.sys_FileManager.getDocumentSource());
   if(typeof source!=='string')throw Error(`Active page source returned a non-string (${source===null?'null':typeof source})`);
   if(!source.length)throw Error('Active page source returned an empty string');
   if(source.length>524288)throw Error(`Active page source exceeds UTF-8 budget lower bound: ${source.length} UTF-16 code units > 524288`);
   const raw=new TextEncoder().encode(source);
   if(raw.length>524288)throw Error(`Active page source exceeds UTF-8 budget: ${raw.length} bytes > 524288`);
   if(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw)!==source)throw Error('Active page source cannot round trip as UTF-8');
   const pinned=await identity('after-source');
   if(JSON.stringify(pinned)!==JSON.stringify(report.before))throw Error('Active tab changed during page source capture');
   let payload='';for(let i=0;i<raw.length;i+=8192)payload+=String.fromCharCode(...raw.subarray(i,i+8192));
   report.page_source={size:raw.length,base64:btoa(payload),sha256:null};
  }
  if(request.captureEnet===true){
   if(typeof api.sch_Document?.waitForAllDocsConsistent!=='function'||typeof api.sch_Netlist?.getNetlist!=='function'||typeof api.dmt_Project?.getCurrentProjectInfo!=='function')throw Error('Scoped ENET APIs unavailable');
   const checkContext=async(label:string)=>{
    const project=await call(label+'-project',()=>api.dmt_Project.getCurrentProjectInfo());
    if(project?.uuid!==request.page.project_uuid)throw Error('Active project changed during ENET capture');
    const pinned=await identity(label);
    if(JSON.stringify(pinned)!==JSON.stringify(report.before))throw Error('Active tab changed during ENET capture');
   };
   await checkContext('before-enet-barrier');
   const barrier=await call('enet-barrier',()=>api.sch_Document.waitForAllDocsConsistent({timeoutMs:5000}));
   if(barrier?.ok!==true||barrier.timeout!==false)throw Error('Scoped ENET canvas consistency not established');
   await checkContext('before-enet');
   const source:unknown=await call('enet',()=>api.sch_Netlist.getNetlist('JLCEDA'));
   await checkContext('after-enet');
   if(typeof source!=='string'||!source.length||source.length>1048576)throw Error('Scoped ENET missing or exceeds UTF-8 budget');
   const raw=new TextEncoder().encode(source);
   if(raw.length>1048576)throw Error('Scoped ENET exceeds UTF-8 budget');
   if(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw)!==source)throw Error('Scoped ENET cannot round trip as UTF-8');
   let envelope:any;
   try{envelope=parseJson(source,ParseError);}catch(error){
    if(error instanceof ParseError){report.error_code=`scoped_enet_${error.code}`;throw Error(`Scoped ENET rejected (${error.code})`);}
    report.error_code='scoped_enet_parser_failure';throw Error('Scoped ENET parser failure');
   }
   if(envelope?.projectId!==request.page.project_uuid||!envelope.components||typeof envelope.components!=='object'||Array.isArray(envelope.components))throw Error('Scoped ENET project identity or inventory missing');
   let payload='';for(let i=0;i<raw.length;i+=8192)payload+=String.fromCharCode(...raw.subarray(i,i+8192));
   report.enet={size:raw.length,base64:btoa(payload),sha256:null,project_uuid:request.page.project_uuid,
    context_page_uuid:request.page.page_uuid,context_tab_id:report.before.tabId,page_scope:'unknown',revision_authority:'unknown',component_count:Object.keys(envelope.components).length};
  }
  const file=await call('project-export',()=>api.sys_FileManager.getProjectFileByProjectUuid(request.page.project_uuid,'independent-readback',undefined,'epro2'));
  if(!file)throw Error('Project export returned no EPRO2 file');
  if(typeof file.name!=='string'||!file.name.endsWith('.epro2')||typeof file.arrayBuffer!=='function')throw Error('Project export returned an unsupported EPRO2 file shape');
  if(!Number.isSafeInteger(file.size)||file.size<1)throw Error('Project export returned an invalid EPRO2 size');
  if(file.size>request.maxBytes)throw Error(`EPRO2 project file exceeds byte budget: ${file.size} > ${request.maxBytes}`);
  const bytes=new Uint8Array(await call('file-bytes',()=>file.arrayBuffer()));if(bytes.length!==file.size)throw Error('Project export size changed');
  let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  // The vendor renderer does not expose WebCrypto in every 4.1.128 offline
  // page.  The main-process handshake binds the digest after receiving these
  // exact bytes; keeping the field null here makes that boundary explicit.
  report.file={name:file.name,size:bytes.length,base64:btoa(binary),sha256:null};
  if(request.captureEnet===true){
   const project=await call('after-export-project',()=>api.dmt_Project.getCurrentProjectInfo());
   if(project?.uuid!==request.page.project_uuid)throw Error('Active project changed during export');
   const net=report.enet;
   const parsed=parseJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Uint8Array.from(atob(net.base64), c=>c.charCodeAt(0))),ParseError);
   const keys=(v:any)=>Object.keys(v).sort();
   // EasyEDA Pro 4.1.128 emits the ENET envelope with version and optional
   // project-level rule collections in addition to projectId/components. Keep
   // the envelope closed against unknown top-level fields while accepting the
   // documented vendor payload shape; parseUniqueJson still rejects duplicate
   // keys (including escaped aliases).
   const allowedEnetKeys=['components','designRule','differentialPair','differentialPairGroups','equalLengthNetGroup','netClass','projectId','version'];
   const actualEnetKeys=keys(parsed);
   if(parsed===null||typeof parsed!=='object'||Array.isArray(parsed)||actualEnetKeys.some(k=>!allowedEnetKeys.includes(k))||
      !actualEnetKeys.includes('projectId')||!actualEnetKeys.includes('components')||
      parsed.projectId!==request.page.project_uuid||parsed.components===null||typeof parsed.components!=='object'||Array.isArray(parsed.components)||
      keys(parsed.components).length!==net.component_count)throw Error('Scoped ENET envelope has duplicate or unexpected keys');
  }
  report.after=await identity('after');
  if(JSON.stringify(report.before)!==JSON.stringify(report.after))throw Error('Project/page identity changed during export');
  report.status='project-archive-exported-unverified';
 }catch(error){report.error=error instanceof Error?error.message:String(error);}
 return report;
}

export function validateProjectExportResult(value:any,request:any){
 const canon=(v:any):string=>Array.isArray(v)?'['+v.map(canon).join(',')+']':(v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v));
 if(value?.schema_version!==1||value.kind!=='owned-project-export'||value.status!=='project-archive-exported-unverified'||value.design_write!=='not-run'||value.engineering_verified!==false||canon(value.request)!==canon(request)||value.before?.uuid!==request.page.page_uuid||value.before?.parentProjectUuid!==request.page.project_uuid||value.before?.documentType!==1||typeof value.before?.tabId!=='string'||!value.before.tabId||!value.after||JSON.stringify(value.before)!==JSON.stringify(value.after)||typeof value.file?.name!=='string'||!value.file.name.endsWith('.epro2')||!Number.isSafeInteger(value.file.size)||value.file.size<1||value.file.size>request.maxBytes||typeof value.file.base64!=='string'||typeof value.file.sha256!=='string'||!/^[a-f0-9]{64}$/.test(value.file.sha256))throw Error('Project export result identity or bounded file mismatch');
 const source=value.page_source;
 if(request.capturePageSource===true){
  if(!source||!Number.isSafeInteger(source.size)||source.size<1||source.size>524288||typeof source.base64!=='string'||source.base64.length>699052||typeof source.sha256!=='string'||!/^[a-f0-9]{64}$/.test(source.sha256))throw Error('Invalid bounded active page source receipt');
  const raw=Buffer.from(source.base64,'base64');
  if(raw.length!==source.size||raw.toString('base64')!==source.base64||require('node:crypto').createHash('sha256').update(raw).digest('hex')!==source.sha256)throw Error('Active page source bytes or SHA-256 mismatch');
  new TextDecoder('utf-8',{fatal:true}).decode(raw);
 }else if(Object.hasOwn(value,'page_source'))throw Error('Unexpected active page source');
 const enet=value.enet;
 if(request.captureEnet===true){
  if(!enet||Object.keys(enet).sort().join(',')!=='base64,component_count,context_page_uuid,context_tab_id,page_scope,project_uuid,revision_authority,sha256,size'||
     enet.project_uuid!==request.page.project_uuid||enet.context_page_uuid!==request.page.page_uuid||enet.context_tab_id!==value.before.tabId||
     enet.page_scope!=='unknown'||enet.revision_authority!=='unknown'||!Number.isSafeInteger(enet.component_count)||enet.component_count<0||
     !Number.isSafeInteger(enet.size)||enet.size<1||enet.size>1048576||typeof enet.base64!=='string'||enet.base64.length>1398104||typeof enet.sha256!=='string'||!/^[a-f0-9]{64}$/.test(enet.sha256))throw Error('Invalid bounded scoped ENET receipt');
  const raw=Buffer.from(enet.base64,'base64');
  if(raw.length!==enet.size||raw.toString('base64')!==enet.base64||require('node:crypto').createHash('sha256').update(raw).digest('hex')!==enet.sha256)throw Error('Scoped ENET bytes or SHA-256 mismatch');
  let envelope:any;
  let text:string;
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);}catch{throw Error('Scoped ENET invalid UTF-8');}
  try{envelope=parseUniqueJson(text);}catch(error){
   if(error instanceof ScopedEnetParseError)throw Error(`Scoped ENET rejected (${error.code})`);
   throw Error('Scoped ENET parser failure');
  }
  const allowedEnetKeys=['components','designRule','differentialPair','differentialPairGroups','equalLengthNetGroup','netClass','projectId','version'];
  const actualEnetKeys=Object.keys(envelope).sort();
  if(actualEnetKeys.some(k=>!allowedEnetKeys.includes(k))||!actualEnetKeys.includes('projectId')||!actualEnetKeys.includes('components')||
     envelope.projectId!==request.page.project_uuid||envelope.components===null||typeof envelope.components!=='object'||Array.isArray(envelope.components)||Object.keys(envelope.components).length!==enet.component_count)throw Error('Scoped ENET envelope disagrees with receipt');
 }else if(Object.hasOwn(value,'enet'))throw Error('Unexpected scoped ENET');
 const bytes=Buffer.from(value.file.base64,'base64');if(bytes.length!==value.file.size||bytes.toString('base64')!==value.file.base64||require('node:crypto').createHash('sha256').update(bytes).digest('hex')!==value.file.sha256)throw Error('Project export bytes or SHA-256 mismatch');return bytes;
}
