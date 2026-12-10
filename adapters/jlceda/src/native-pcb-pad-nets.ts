/** Explicit PAD_NET declarations only. Copper connectivity and pin mapping remain unproven. */
import {inspectNativeStaticArchiveV3} from './native-static-archive-v3.js';
import {nativeIdentity,type NativeObject} from './native-records.js';
function check(value:unknown,message:string):asserts value{if(!value)throw new Error(message);}
function object(value:unknown):value is NativeObject{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function field(payload:NativeObject,key:string){return Object.hasOwn(payload,key)?{state:payload[key]===null?'null':'present',value:payload[key]}:{state:'missing',value:null};}

export function inspectNativePcbPadNets(source:string,pcb_uuid:string){
  nativeIdentity(pcb_uuid,'selected PCB uuid');
  const archive=inspectNativeStaticArchiveV3(source),doc=archive.documents.find(d=>d.uuid===pcb_uuid);
  check(doc?.doc_type==='PCB','Selected native PCB document not found');
  const live=doc.records.filter(r=>r.payload!==null),components=live.filter(r=>r.outer.type==='COMPONENT');
  check(components.length<=2048,'PCB component inventory budget exceeded');
  const componentIds=new Set(components.map(r=>r.raw_id!));
  const attributes=live.filter(r=>r.outer.type==='ATTR').map(row=>({row,payload:row.payload!}));
  const declarations=doc.records.filter(r=>r.outer.type==='PAD_NET').map(row=>{
    // The static parser already strictly parsed this keyed identity. Never split by commas/hyphens.
    const key:unknown=JSON.parse(row.raw_id!);
    check(Array.isArray(key)&&key.length===4&&key[0]==='PAD_NET'&&key.slice(1).every(k=>typeof k==='string'),'Malformed PCB PAD_NET identity');
    const [,component_id,pad_number,pad_id]=key as string[];
    nativeIdentity(component_id,'PAD_NET component identity');
    const net= row.payload===null?{state:'deleted',value:null}:field(row.payload,'padNet');
    const issues:string[]=[];
    if(!componentIds.has(component_id!))issues.push('missing-live-component');
    if(!pad_number)issues.push('empty-pad-number');
    if(!pad_id)issues.push('empty-local-pad-id');
    if(net.state==='missing'||net.state==='null'||net.state==='present'&&typeof net.value!=='string')issues.push('unknown-net-declaration');
    if(net.state==='present'&&net.value==='')issues.push('empty-net-name');
    return {component_id:component_id!,pad_number:pad_number!,pad_id:pad_id!,raw_id:row.raw_id!,
      payload_state:row.payload_state,net,payload:row.payload,locator:row.locator,issues};
  });
  const decodedCounts=new Map<string,number>();
  for(const d of declarations){const key=JSON.stringify([d.component_id,d.pad_number,d.pad_id]);decodedCounts.set(key,(decodedCounts.get(key)??0)+1);}
  for(const d of declarations)if(decodedCounts.get(JSON.stringify([d.component_id,d.pad_number,d.pad_id]))!>1)d.issues.push('ambiguous-decoded-pad-key');
  const inventory=components.map(row=>{
    const id=row.raw_id!,payload=row.payload!;
    const attrs=attributes.filter(a=>a.payload.parentId===id).map(a=>({id:a.row.raw_id!,payload:a.payload,locator:a.row.locator}));
    // Retain repeated/unknown attributes; never resolve inherited defaults or expressions here.
    return {id,payload,locator:row.locator,attributes:attrs,
      device:object(payload.attrs)?field(payload.attrs,'DeviceName'):{state:'missing',value:null},
      pad_nets:declarations.filter(d=>d.component_id===id)};
  });
  const active=declarations.filter(d=>d.payload_state==='object');
  return {schema_version:1,kind:'jlceda-native-pcb-pad-net-inventory',state:'observed',source_sha256:archive.source_sha256,
    selection:{pcb_uuid},components:inventory,pad_net_declarations:declarations,
    orphan_declarations:declarations.filter(d=>!componentIds.has(d.component_id)),
    tombstones:doc.records.filter(r=>r.payload===null),
    counts:{components:inventory.length,pad_net_records:declarations.length,active_pad_net_declarations:active.length,
      deleted_pad_net_declarations:declarations.length-active.length,unresolved_declarations:active.filter(d=>d.issues.length>0).length},
    declaration_scope:'explicit-file-PAD_NET-only',pad_coverage:'not-proven',physical_pad_correspondence:'not-proven',
    copper_connectivity:'not-verified',schematic_correspondence:'not-verified',
    host_verification:'not-run',engineering_verification:'not-run',design_use:'not-authorized'};
}
