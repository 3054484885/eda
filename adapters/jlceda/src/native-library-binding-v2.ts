/** Explicit deletion-retaining library consumer; v1 stays strict. No history replay. */
import type {NativeStaticV3Document,NativeStaticV3Report,NativeStaticV2Record} from './native-static-archive-v2.js';
import {inspectNativeStaticArchiveV3} from './native-static-archive-v3.js';
import {inspectNativeSchematicV3,type NativeSchematicInventoryV3,type NativeInventoryV2Component} from './native-schematic-inventory-v2.js';
import type {NativeObject} from './native-records.js';

function object(value:unknown):value is NativeObject{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function check(value:unknown,message:string):asserts value{if(!value)throw new Error(message);}
function reference(value:unknown):string|null{return typeof value==='string'&&value.length>0?value:null;}
function meta(doc:NativeStaticV3Document|undefined){
  const rows=doc?.records.filter((r):r is NativeStaticV2Record=>r.payload_state==='object'&&r.outer.type==='META')??[];
  check(rows.length<=1,'Duplicate library META');return rows[0]??null;
}

export function inspectNativeLibraryBindingV2(source:string,page_uuid:string,component_id:string){
  check(typeof page_uuid==='string'&&page_uuid.length>0&&typeof component_id==='string'&&component_id.length>0,'Explicit page and component identities required');
  const archive=inspectNativeStaticArchiveV3(source),inventory=inspectNativeSchematicV3(source);
  const component=inventory.components.find(c=>c.page_uuid===page_uuid&&c.id===component_id);
  check(component,'Selected schematic component not found');
  return inspectBinding(archive,inventory,component);
}

/** Internal parsed data only; callers cannot supply model-authored observations. */
function inspectBinding(archive:NativeStaticV3Report,inventory:NativeSchematicInventoryV3,
  component:NativeInventoryV2Component){
  const {page_uuid,id:component_id}=component;
  const shortages:string[]=[],documents=new Map(archive.documents.map(d=>[d.uuid,d]));
  const attr=(key:string)=>component.attributes.find(a=>a.key===key)??null;
  const getDoc=(uuid:string|null,type:string)=>{
    if(!uuid){shortages.push('missing-'+type.toLowerCase()+'-reference');return undefined;}
    const doc=documents.get(uuid);
    if(!doc){shortages.push('missing-'+type.toLowerCase()+'-document');return undefined;}
    if(doc.doc_type!==type){shortages.push('wrong-'+type.toLowerCase()+'-document-type');return undefined;}
    return doc;
  };
  const deviceReference=attr('Device'),device=getDoc(reference(deviceReference?.value),'DEVICE'),deviceMeta=meta(device);
  const declarations=deviceMeta&&object(deviceMeta.payload.attributes)?deviceMeta.payload.attributes:null;
  if(device&&!declarations)shortages.push('missing-device-attributes');
  const symbolDeclaration=declarations?.Symbol,footprintDeclaration=declarations?.Footprint;
  const declaredSymbol=getDoc(reference(symbolDeclaration),'SYMBOL');
  if(component.symbol_resolution!=='resolved')shortages.push('unresolved-instance-symbol');
  if(component.symbol_doc_type!==2)shortages.push('unsupported-symbol-document-kind');
  if(!declaredSymbol||component.symbol_uuid!==declaredSymbol.uuid)shortages.push('instance-device-symbol-not-matched');
  const footprint=getDoc(reference(footprintDeclaration),'FOOTPRINT'),footprintMeta=meta(footprint);
  const instanceFootprint=attr('Footprint');
  // Missing/null values are retained, never silently replaced by a DEVICE default.
  if(instanceFootprint&&reference(instanceFootprint.value)!==footprint?.uuid)shortages.push('instance-footprint-not-matched');
  const pageOffsets=new Set(documents.get(page_uuid)!.records.map(r=>r.locator.byte_start));
  const selectedUnresolved=inventory.unresolved_instance_attributes.filter(r=>pageOffsets.has(r.attribute.locator.byte_start));
  if(selectedUnresolved.length)shortages.push('unresolved-page-instance-attributes');
  const overrides=component.instance_pin_attributes.filter(a=>['Pin Number','Pin Name','Pin Type','NO_CONNECT'].includes(a.key));
  if(overrides.length)shortages.push('unresolved-effective-pin-attributes');
  const pads=(footprint?.records??[]).filter((r):r is NativeStaticV2Record=>r.payload_state==='object'&&r.outer.type==='PAD').map(row=>({id:row.outer.id as string,
    number:Object.hasOwn(row.payload,'num')?row.payload.num:null,number_state:!Object.hasOwn(row.payload,'num')?'missing':row.payload.num===null?'null':typeof row.payload.num==='string'?'string':'other',
    payload:row.payload,locator:row.locator}));
  const related=new Set([page_uuid,device?.uuid,declaredSymbol?.uuid,footprint?.uuid]);
  const deleted_records=archive.documents.filter(d=>related.has(d.uuid)).flatMap(d=>d.records.filter(r=>r.payload_state==='empty').map(record=>({document_uuid:d.uuid,doc_type:d.doc_type,record})));
  if(deleted_records.length)shortages.push('deleted-library-records-require-review');
  if(!component.pins.length)shortages.push('empty-selected-pin-inventory');
  if(!pads.length)shortages.push('empty-pad-inventory');
  const pinNumbers=new Map<string,number>(),padNumbers=new Map<string,number>();
  for(const pin of component.pins){if(pin.number.state!=='string'||!reference(pin.number.value))shortages.push('unknown-pin-number');else pinNumbers.set(pin.number.value as string,(pinNumbers.get(pin.number.value as string)??0)+1);}
  for(const pad of pads){if(pad.number_state!=='string'||!reference(pad.number))shortages.push('unknown-pad-number');else padNumbers.set(pad.number as string,(padNumbers.get(pad.number as string)??0)+1);}
  if([...pinNumbers.values()].some(n=>n!==1))shortages.push('duplicate-pin-number');
  if([...padNumbers.values()].some(n=>n!==1))shortages.push('duplicate-pad-number');
  const pinOnly=[...pinNumbers.keys()].filter(n=>!padNumbers.has(n)),padOnly=[...padNumbers.keys()].filter(n=>!pinNumbers.has(n));
  if(pinOnly.length||padOnly.length)shortages.push('pin-pad-number-set-difference');
  const padByNumber=new Map(pads.filter(p=>p.number_state==='string').map(p=>[p.number as string,p]));
  const pairs=component.pins.filter(p=>p.number.state==='string'&&pinNumbers.get(p.number.value as string)===1&&padNumbers.get(p.number.value as string)===1)
    .map(pin=>({number:pin.number.value as string,pin_id:pin.id,pin_locator:pin.locator,pin_number_locator:pin.number.locator,
      pad_id:padByNumber.get(pin.number.value as string)!.id,pad_locator:padByNumber.get(pin.number.value as string)!.locator}));
  return {schema_version:2,kind:'jlceda-native-library-binding',state:'observed',source_sha256:archive.source_sha256,
    selection:{page_uuid,component_id},component,device_reference:deviceReference,
    device:device?{uuid:device.uuid,head:device.head,meta:deviceMeta}:null,
    device_declarations:declarations,declared_symbol:declaredSymbol?{uuid:declaredSymbol.uuid,head:declaredSymbol.head,meta:meta(declaredSymbol)}:null,
    footprint:footprint?{uuid:footprint.uuid,head:footprint.head,meta:footprintMeta,pads}:null,
    instance_footprint:instanceFootprint,unresolved_instance_attributes:selectedUnresolved,
    number_comparison:{state:shortages.length?'incomplete':'matching-number-candidate',pairs,pin_only:pinOnly,pad_only:padOnly,shortages:[...new Set(shortages)]},
    deleted_records,archive_profile:archive.profile_id,scalar_prediction:'not-requested',
    inheritance:'not-resolved',physical_pin_correspondence:'not-proven',datasheet_applicability:'not-verified',
    host_verification:'not-run',engineering_verification:'not-run',design_use:'not-authorized'};
}

/** Page-wide declarations for module discovery; no implicit module boundary or BOM. */
export function inspectNativeLibraryPageV2(source:string,page_uuid:string){
  check(typeof page_uuid==='string'&&page_uuid.length>0,'Explicit page identity required');
  const archive=inspectNativeStaticArchiveV3(source),inventory=inspectNativeSchematicV3(source);
  check(archive.documents.some(d=>d.uuid===page_uuid&&d.doc_type==='SCH_PAGE'),'Selected schematic page not found');
  const selected=inventory.components.filter(c=>c.page_uuid===page_uuid);
  check(selected.length<=512,'Page library component budget exceeded');
  // Both parsers run a fixed number of times per page, rather than once per component.
  // Any parser/binding error rejects the entire operation; do not silently skip a component.
  const bindings=selected.map(c=>inspectBinding(archive,inventory,c));
  const document=archive.documents.find(d=>d.uuid===page_uuid)!;
  const offsets=new Set(document.records.map(r=>r.locator.byte_start));
  const unresolved=inventory.unresolved_instance_attributes.filter(r=>offsets.has(r.attribute.locator.byte_start));
  const matching=bindings.filter(b=>b.number_comparison.state==='matching-number-candidate').length;
  const result={schema_version:2,kind:'jlceda-native-library-page',state:'observed',source_sha256:archive.source_sha256,
    selection:{page_uuid},coverage:'selected-page-static-components-only',
    counts:{components:bindings.length,matching_number_candidates:matching,incomplete_number_comparisons:bindings.length-matching,
      unresolved_page_attributes:unresolved.length},
    bindings,unresolved_instance_attributes:unresolved,archive_profile:archive.profile_id,
    deleted_records:archive.documents.flatMap(d=>d.records.filter(r=>r.payload_state==='empty').map(record=>({document_uuid:d.uuid,doc_type:d.doc_type,record}))),
    module_boundary:'not-inferred',network_membership:'unknown',inheritance:'not-resolved',
    physical_pin_correspondence:'not-proven',datasheet_applicability:'not-verified',
    host_verification:'not-run',engineering_verification:'not-run',design_use:'not-authorized'};
  check(Buffer.byteLength(JSON.stringify(result),'utf8')<=64*1024*1024,'Page library report exceeds 64 MiB budget');
  return result;
}
