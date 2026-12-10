/** Literal schematic placement declarations; no units, transforms or proximity inference. */
import {inspectNativeStaticArchiveV3} from './native-static-archive-v3.js';
import {inspectNativeSchematicV3} from './native-schematic-inventory-v2.js';
import {nativeIdentity,type NativeObject} from './native-records.js';

function check(v:unknown,message:string):asserts v{if(!v)throw new Error(message);}
function observed(payload:NativeObject,key:string){
 const present=Object.hasOwn(payload,key),value=present?payload[key]:null;
 return {state:!present?'missing':value===null?'null':'reported',value};
}
export function inspectNativeComponentPlacement(source:string,page_uuid:string){
 nativeIdentity(page_uuid,'page identity');
 const archive=inspectNativeStaticArchiveV3(source),inventory=inspectNativeSchematicV3(source);
 const doc=archive.documents.find(d=>d.uuid===page_uuid&&d.doc_type==='SCH_PAGE');
 check(doc,'Selected schematic page not found');
 const components=inventory.components.filter(c=>c.page_uuid===page_uuid).map(component=>{
  const record=doc.records.find(r=>r.outer.type==='COMPONENT'&&r.outer.id===component.id);
  check(record?.payload_state==='object','Live component record required');
  const declarations=Object.fromEntries(['x','y','rotation','isMirror','groupId','locked','partId'].map(key=>[key,observed(record.payload,key)]));
  return {component_id:component.id,page_uuid,attributes:component.attributes,
   declarations,locator:record.locator,geometry_interpretation:'not-established',
   grouping_interpretation:'not-established'};
 });
 return {schema_version:1,kind:'jlceda-native-component-placement',source_sha256:archive.source_sha256,
  selection:{page_uuid},components,
  deleted_components:doc.records.filter(r=>r.outer.type==='COMPONENT'&&r.payload_state==='empty'),
  unresolved_instance_attributes:inventory.unresolved_instance_attributes.filter(r=>doc.records.some(d=>d.locator.byte_start===r.attribute.locator.byte_start)),
  coordinate_units:'unknown',coordinate_frame:'unknown',effective_transform:'not-computed',
  host_verification:'not-run',design_use:'not-authorized'};
}
