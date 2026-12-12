/** Fixed read-only official SDK capture. No source/model text is evaluated. */
import {stableJson} from './project-tree.js';
import type {compileModuleConnectivity} from './module-connectivity.js';

export interface LibraryRequest {deviceUuid:string; libraryUuid:string; subParts:string[];}
type ReadResult = {state:'value';value:unknown}|{state:'undefined'|'unsupported'}|{state:'error';message:string};
type LibraryApi = {
 lib_Device?:{get?:(uuid:string,library:string)=>Promise<unknown>};
 lib_Symbol?:{getGeometry?:(uuid:string,library:string,part?:string)=>Promise<unknown>;getDocumentSource?:(uuid:string,library:string)=>Promise<unknown>};
 lib_Footprint?:{getGeometry?:(uuid:string,library:string)=>Promise<unknown>;getDocumentSource?:(uuid:string,library:string)=>Promise<unknown>};
};
declare const eda:LibraryApi;
const obj=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const str=(v:unknown):v is string=>typeof v==='string'&&v.length<=4096&&!/[\u0000-\u001f\ud800-\udfff]/u.test(v);
export function checkLibraryRequest(v:unknown):asserts v is LibraryRequest {
 if(!obj(v)||Object.keys(v).sort().join(',')!=='deviceUuid,libraryUuid,subParts'||!id(v.deviceUuid)||!id(v.libraryUuid)||
  !Array.isArray(v.subParts)||v.subParts.length>32||v.subParts.some(x=>!str(x)||!x)||new Set(v.subParts).size!==v.subParts.length)
  throw new Error('Explicit device/library and complete subParts request required');
}

/** Standalone function also serialized into LIBRARY_SOURCE; helpers must stay local. */
export async function readLibraryHost(request:LibraryRequest, api:LibraryApi=eda){
 const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
 const identity=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
 if(!object(request)||Object.keys(request).sort().join(',')!=='deviceUuid,libraryUuid,subParts'||!identity(request.deviceUuid)||!identity(request.libraryUuid)||
  !Array.isArray(request.subParts)||request.subParts.length>32||request.subParts.some(p=>typeof p!=='string'||!p||p.length>4096||/[\u0000-\u001f\ud800-\udfff]/u.test(p))||
  new Set(request.subParts).size!==request.subParts.length)throw new Error('Invalid library request');
 // Snapshot caller input before any asynchronous work.
 const req:LibraryRequest=JSON.parse(JSON.stringify(request));
 const read=async(target:unknown,name:string,args:string[]):Promise<ReadResult>=>{
  if(!target||typeof target!=='object'||typeof (target as Record<string,unknown>)[name]!=='function')return {state:'unsupported'};
  try{
   const value=await ((target as Record<string,unknown>)[name] as (...args:string[])=>Promise<unknown>).apply(target,args);
   if(value===undefined)return {state:'undefined'};
   return {state:'value',value:JSON.parse(JSON.stringify(value,(_key,item:unknown)=>{
    if(typeof item==='number'&&(!Number.isFinite(item)||(Number.isInteger(item)&&!Number.isSafeInteger(item))))throw new Error('Unsafe numeric SDK value');
    if(typeof item==='function'||typeof item==='symbol'||typeof item==='bigint')throw new Error('Non-JSON SDK value');
    return item;
   }))};
  }catch(e){return {state:'error',message:e instanceof Error?e.message.slice(0,4096):'SDK read failed'};}
 };
 const sample=async()=>{
  const device=await read(api.lib_Device,'get',[req.deviceUuid,req.libraryUuid]);
  const symbols:Array<{part:string|null;geometry:ReadResult}>=[];
  let symbol_source:ReadResult={state:'unsupported'},footprint_geometry:ReadResult={state:'unsupported'},footprint_source:ReadResult={state:'unsupported'};
  let dependency_state='device-unavailable';
  if(device.state==='value'){
   const d=device.value;
   if(!object(d)||d.uuid!==req.deviceUuid||d.libraryUuid!==req.libraryUuid||d.libraryType!=='3'||!Array.isArray(d.subPartNames)||
    d.subPartNames.some(p=>typeof p!=='string'||!p)||new Set(d.subPartNames).size!==d.subPartNames.length||
    JSON.stringify([...d.subPartNames].sort())!==JSON.stringify([...req.subParts].sort()))throw new Error('Device identity/subpart inventory mismatch');
   const a=d.association;
   if(!object(a)||!object(a.symbol)||a.symbol.type!==2||!identity(a.symbol.uuid)||!identity(a.symbol.libraryUuid))throw new Error('Ordinary component symbol association required');
   const s=a.symbol;
   for(const part of req.subParts.length?req.subParts:[null]){
    symbols.push({part,geometry:await read(api.lib_Symbol,'getGeometry',part===null?[s.uuid as string,s.libraryUuid as string]:[s.uuid as string,s.libraryUuid as string,part])});
   }
   symbol_source=await read(api.lib_Symbol,'getDocumentSource',[s.uuid as string,s.libraryUuid as string]);
   dependency_state='no-footprint-association';
   if(Object.hasOwn(a,'footprint')){
    const f=a.footprint;
    if(!object(f)||!identity(f.uuid)||!identity(f.libraryUuid))throw new Error('Invalid footprint association');
    footprint_geometry=await read(api.lib_Footprint,'getGeometry',[f.uuid,f.libraryUuid]);
    footprint_source=await read(api.lib_Footprint,'getDocumentSource',[f.uuid,f.libraryUuid]);
    dependency_state='associated-footprint';
   }
  }
  return {device,symbols,symbol_source,footprint_geometry,footprint_source,dependency_state};
 };
 const started_at=new Date().toISOString(),before=await sample(),after=await sample();
 return {schema_version:1,kind:'jlceda-library-observation',request:req,started_at,finished_at:new Date().toISOString(),before,after};
}
export const LIBRARY_SOURCE=`return await (${readLibraryHost.toString()})(__CLI__.args);`;

function result(v:unknown):ReadResult {
 if(!obj(v)||!['value','undefined','unsupported','error'].includes(v.state as string))throw new Error('Invalid library read status');
 const expected=v.state==='value'?['state','value']:v.state==='error'?['message','state']:['state'];
 if(Object.keys(v).sort().join(',')!==expected.sort().join(',')||(v.state==='error'&&typeof v.message!=='string'))throw new Error('Invalid library read result');
 return v as ReadResult;
}
const numeric=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&(!Number.isInteger(v)||Number.isSafeInteger(v));
function bbox(v:unknown){
 if(!obj(v)||!['minX','minY','maxX','maxY'].every(k=>numeric(v[k]))||(v.minX as number)>(v.maxX as number)||(v.minY as number)>(v.maxY as number))throw new Error('Invalid library bbox');
}
export function validateLibraryObservation(value:unknown,request:LibraryRequest){
 checkLibraryRequest(request);
 if(!obj(value)||value.schema_version!==1||value.kind!=='jlceda-library-observation'||stableJson(value.request)!==stableJson(request)||
  Object.keys(value).sort().join(',')!=='after,before,finished_at,kind,request,schema_version,started_at'||
  typeof value.started_at!=='string'||typeof value.finished_at!=='string'||!Number.isFinite(Date.parse(value.started_at))||
  !Number.isFinite(Date.parse(value.finished_at))||Date.parse(value.finished_at)<Date.parse(value.started_at)||
  !obj(value.before)||!obj(value.after)||stableJson(value.before)!==stableJson(value.after))throw new Error('Invalid or changed library observation');
 const s=value.before;
 if(Object.keys(s).sort().join(',')!=='dependency_state,device,footprint_geometry,footprint_source,symbol_source,symbols'||!Array.isArray(s.symbols))throw new Error('Invalid library sample');
 const device=result(s.device),source=result(s.symbol_source),fg=result(s.footprint_geometry),fs=result(s.footprint_source);
 const blockers:string[]=[];
 const note=(r:ReadResult,label:string)=>{if(r.state!=='value')blockers.push(`${label}:${r.state}`);};
 note(device,'device');
 const pins:Array<{part:string|null;pinId:string;number:string;name:string;x:number;y:number;side:string;direction:string}>=[];
 const pads:Array<{padId:string;number:string;x:number;y:number}>=[];
 if(device.state==='value'){
  const d=device.value;
  if(!obj(d)||d.libraryType!=='3'||d.uuid!==request.deviceUuid||d.libraryUuid!==request.libraryUuid||!str(d.name)||!obj(d.property)||
   !Array.isArray(d.subPartNames)||d.subPartNames.some(p=>!str(p)||!p)||new Set(d.subPartNames).size!==d.subPartNames.length||
   stableJson([...d.subPartNames].sort())!==stableJson([...request.subParts].sort())||!obj(d.association)||!obj(d.association.symbol))throw new Error('Invalid device identity/subparts');
  const a=d.association,symbol=a.symbol as Record<string,unknown>;
  if(symbol.type!==2||!id(symbol.uuid)||!id(symbol.libraryUuid))throw new Error('Invalid component symbol association');
  const expectedParts:Array<string|null>=request.subParts.length?request.subParts:[null];
  if(s.symbols.length!==expectedParts.length)throw new Error('Incomplete symbol parts');
  const seenParts=new Set<unknown>();
  for(const item of s.symbols){
   if(!obj(item)||Object.keys(item).sort().join(',')!=='geometry,part'||!expectedParts.includes(item.part as string|null)||seenParts.has(item.part))throw new Error('Invalid symbol part capture');
   seenParts.add(item.part);const geometry=result(item.geometry);note(geometry,`symbol:${item.part??'single'}`);
   if(geometry.state!=='value')continue;
   const g=geometry.value;
   if(!obj(g)||g.uuid!==symbol.uuid||(item.part===null?Object.hasOwn(g,'subPartName')&&g.subPartName!==undefined:g.subPartName!==item.part)||
    !Array.isArray(g.pins)||g.pins.length>4096||!Array.isArray(g.textAnchors)||g.textAnchors.length>4096)throw new Error('Invalid symbol geometry identity');
   bbox(g.bodyBBox);bbox(g.fullBBox);
   for(const t of g.textAnchors){
    if(!obj(t)||!str(t.key)||!t.key||!['x','y','rotation'].every(k=>numeric(t[k]))||
     (Object.hasOwn(t,'alignHorizontal')&&!['left','center','right'].includes(t.alignHorizontal as string))||
     (Object.hasOwn(t,'alignVertical')&&!['top','middle','bottom'].includes(t.alignVertical as string)))throw new Error('Invalid symbol text anchor');
   }
   const pinIds=new Set<string>();
   for(const p of g.pins){
    if(!obj(p)||!str(p.pinId)||!p.pinId||!str(p.pinNumber)||!str(p.pinName)||pinIds.has(p.pinId)||
     !['x','y','rotation','length'].every(k=>numeric(p[k]))||(p.length as number)<0||
     !['left','right','top','bottom','unknown'].includes(p.side as string)||
     !['IN','OUT','BI','Passive','Open Collector','Open Emitter','Power','Ground','HIZ','Terminator','Undefined'].includes(p.direction as string))throw new Error('Invalid symbol pin geometry');
    pinIds.add(p.pinId);
    pins.push({part:item.part as string|null,pinId:p.pinId,number:p.pinNumber,name:p.pinName,x:p.x as number,y:p.y as number,side:p.side as string,direction:p.direction as string});
   }
   if(!g.pins.length)blockers.push('empty-symbol-pin-inventory');
  }
  if(Object.hasOwn(a,'footprint')){
   if(s.dependency_state!=='associated-footprint'||!obj(a.footprint)||!id(a.footprint.uuid)||!id(a.footprint.libraryUuid))throw new Error('Invalid footprint dependency');
   note(fg,'footprint-geometry');note(fs,'footprint-source');
   if(fg.state==='value'){
    const f=fg.value;
    if(!obj(f)||f.uuid!==a.footprint.uuid||!Array.isArray(f.pads)||f.pads.length>16384)throw new Error('Invalid footprint geometry identity');
    bbox(f.bodyBBox);bbox(f.fullBBox);
    for(const k of ['courtyardBBox','model3DBBox'])if(Object.hasOwn(f,k))bbox(f[k]);
    const padIds=new Set<string>();
    for(const p of f.pads){
     if(!obj(p)||!str(p.padId)||!p.padId||!str(p.padNumber)||padIds.has(p.padId)||
      !['x','y','rotation','width','height'].every(k=>numeric(p[k]))||(p.width as number)<=0||(p.height as number)<=0||typeof p.plated!=='boolean'||
      !['ELLIPSE','RECT','OVAL','POLYGON'].includes(p.shape as string)||!['NORMAL','TEST','MARKER'].includes(p.type as string)||
      !Array.isArray(p.layerIds)||!p.layerIds.length||p.layerIds.some(l=>!Number.isSafeInteger(l))||new Set(p.layerIds).size!==p.layerIds.length)throw new Error('Invalid footprint pad geometry');
     if(Object.hasOwn(p,'holeDiameter')&&(!numeric(p.holeDiameter)||(p.holeDiameter as number)<=0))throw new Error('Invalid pad hole diameter');
     if(Object.hasOwn(p,'holeType')&&!['ROUND','RECT','SLOT','ROUND_RECT','HEXAGON','OCTAGON'].includes(p.holeType as string))throw new Error('Invalid pad hole type');
     if(Object.hasOwn(p,'slotSize')&&(!obj(p.slotSize)||!numeric(p.slotSize.length)||!numeric(p.slotSize.width)||
      (p.slotSize.length as number)<=0||(p.slotSize.width as number)<=0))throw new Error('Invalid pad slot size');
     bbox(p.bbox);padIds.add(p.padId);pads.push({padId:p.padId,number:p.padNumber,x:p.x as number,y:p.y as number});
    }
    if(!f.pads.length)blockers.push('empty-footprint-pad-inventory');
   }
  }else{
   if(s.dependency_state!=='no-footprint-association'||fg.state!=='unsupported'||fs.state!=='unsupported')throw new Error('Unexpected footprint read');
   blockers.push('no-footprint-association');
  }
  note(source,'symbol-source');
 }else if(s.dependency_state!=='device-unavailable'||s.symbols.length||[source,fg,fs].some(r=>r.state!=='unsupported'))throw new Error('Unexpected dependencies without device');
 for(const r of [source,fs])if(r.state==='value'&&(typeof r.value!=='string'||!r.value.length||r.value.length>2*1024*1024))throw new Error('Invalid library document source');
 return {schema_version:1,kind:'jlceda-library-inventory-candidate',request:structuredClone(request),
  units:{symbol:'10mil',footprint:'mil'},pins,pads,raw:structuredClone(value),
  blockers:[...new Set([...blockers,'capture-origin-not-authenticated','library-revision-and-persistence-not-verified',
   'device-pin-to-pad-map-not-verified','electrical-and-package-equivalence-not-verified'])]};
}

/** In-process candidates only. Match full pin inventory before exposing layout input.
 * Multi-part placement requires a future explicit part binding in connectivity. */
export function prepareModuleLibraryInputs(candidate:ReturnType<typeof compileModuleConnectivity>,
 observations:Array<ReturnType<typeof validateLibraryObservation>>){
 const seen=new Set<string>();
 for(const observation of observations){
  // Revalidate raw bytes represented by the capture, not caller-mutated derived pins.
  const key=JSON.stringify([observation.request.deviceUuid,observation.request.libraryUuid]);
  if(seen.has(key))throw new Error('Duplicate device library observation');seen.add(key);
 }
 const checked=observations.map(o=>validateLibraryObservation(o.raw,o.request));
 const components=candidate.connectivity.components.map(component=>{
  const inventory=checked.find(o=>o.request.deviceUuid===component.device.deviceUuid&&o.request.libraryUuid===component.device.libraryUuid);
  if(!inventory)return {componentId:component.id,state:'unavailable',blockers:['missing-target-library-observation'],pins:[]};
  const blockers=[...inventory.blockers];
  if(inventory.request.subParts.length)blockers.push('multipart-placement-binding-not-supported');
  const expected=component.pins.map(p=>({number:p.number,name:p.name??''}));
  const actual=inventory.pins.map(p=>({number:p.number,name:p.name}));
  if(new Set(actual.map(p=>p.number)).size!==actual.length)blockers.push('duplicate-symbol-pin-number');
  if(actual.some(p=>p.number===''))blockers.push('empty-symbol-pin-number');
  const canonical=(items:Array<{number:string;name:string}>)=>stableJson([...items].sort((a,b)=>a.number<b.number?-1:a.number>b.number?1:a.name<b.name?-1:a.name>b.name?1:0));
  const matches=expected.length>0&&canonical(expected)===canonical(actual);
  if(!matches)blockers.push('target-pin-inventory-mismatch');
  const supported=matches&&!inventory.request.subParts.length&&!blockers.includes('duplicate-symbol-pin-number')&&!blockers.includes('empty-symbol-pin-number');
  return {componentId:component.id,state:supported?'inventory-matched-candidate':'unavailable',
   blockers:[...new Set(blockers)],pins:supported?structuredClone(inventory.pins):[],
   units:inventory.units,device:structuredClone(component.device)};
 });
 return {schema_version:1,kind:'jlceda-module-library-inputs',components,
  observations:checked,host_write:'not-authorized-by-this-result',
  limits:['Inventory agreement is not authenticated live origin, source revision freshness, a physical pin-pad map, electrical equivalence or save/reload acceptance.',
   'Unknown library results never authorize a guessed symbol or NC state. Raw source is retained as data; it is not evaluated or rewritten.']};
}
