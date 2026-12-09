/**
 * Lossless static schematic inventory over the observed native archive v2.
 * Compound ATTR parents of the form componentId-pinId are instance-pin
 * observations; they are not promoted to electrical connectivity or ERC.
 */
import {nativeIdentity,type NativeObject,type NativeLocator} from './native-records.js';
import {inspectNativeStaticArchiveV2} from './native-static-archive-v2.js';

export interface NativeInventoryV2Attribute {key:string;value:unknown;value_state:'present'|'missing';locator:NativeLocator;association:'direct'|'instance-pin'|'symbol-part-default'|'unknown';parent_id:string;}
export interface NativeInventoryV2Field {state:'missing'|'null'|'string'|'other';value:unknown;locator:NativeLocator|null;}
export interface NativeInventoryV2Pin {
  id:string;part_id:string;attributes:NativeInventoryV2Attribute[];number:NativeInventoryV2Field;name:NativeInventoryV2Field;electrical_type:NativeInventoryV2Field;
  locator:NativeLocator;
}
export interface NativeInventoryV2InstancePin extends NativeInventoryV2Pin {
  instance_parent_id:string;instance_attribute_state:'observed'|'ambiguous'|'unresolved';no_connect:'yes'|'no'|'absent'|'unknown';
}
export interface NativeInventoryV2Component {page_uuid:string;id:string;part_id:string;attributes:NativeInventoryV2Attribute[];symbol_uuid:string|null;symbol_resolution:'resolved'|'unknown';symbol_doc_type:unknown;pins:NativeInventoryV2Pin[];instance_pin_attributes:NativeInventoryV2Attribute[];instance_pins:NativeInventoryV2InstancePin[];locator:NativeLocator;}
export interface NativeSchematicInventoryV2 {
  schema_version:2;kind:'jlceda-native-schematic-inventory';profile_id:'jlceda-native-static-inventory-v2';source_sha256:string;documents:unknown[];components:NativeInventoryV2Component[];
  network_membership:'unknown';host_verification:'not-run';engineering_verification:'not-run';unsupported_features:string[];
}
function check(v:unknown,message:string):asserts v {if(!v)throw new Error(message);}
function object(v:unknown):v is NativeObject {return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function id(row:{outer:NativeObject}):string {check(typeof row.outer.id==='string','Native atom id required');return row.outer.id;}
function data(row:{payload:NativeObject}):NativeObject{return row.payload;}
function field(attributes:NativeInventoryV2Attribute[],key:string):NativeInventoryV2Field {
  const a=attributes.find(v=>v.key===key);if(!a||a.value_state==='missing')return {state:'missing',value:null,locator:a?.locator??null};
  return {state:a.value===null?'null':typeof a.value==='string'?'string':'other',value:a.value,locator:a.locator};
}
function noConnect(attributes:NativeInventoryV2Attribute[]):NativeInventoryV2InstancePin['no_connect'] {
  const values=attributes.filter(a=>a.key==='NO_CONNECT').map(a=>a.value_state==='present'?a.value:undefined);
  if(values.length===0)return 'absent';
  if(values.length!==1)return 'unknown';
  return values[0]==='yes'||values[0]==='1'?'yes':values[0]==='no'||values[0]==='0'?'no':'unknown';
}
function inspectAttrs(doc:{doc_type:string;records:Array<{outer:NativeObject;payload:NativeObject;locator:NativeLocator}>}) {
  const rows=doc.records, owners=new Map(rows.map(r=>[id(r),r])), direct=new Map<string,NativeInventoryV2Attribute[]>(), instance=new Map<string,NativeInventoryV2Attribute[]>();
  for(const row of rows.filter(r=>r.outer.type==='ATTR')) {
    const d=data(row), parent=d.parentId, key=d.key;
    check(typeof parent==='string','Native ATTR parentId required');check(typeof key==='string'&&key.length>0,'Native ATTR key required');
    const empty=parent==='';const target=empty?d.partId:parent;
    check(typeof target==='string'&&target.length>0,'Native ATTR target required');
    const owner=owners.get(target);
    const compound=parent.includes('-') && !owner;
    if(!owner&&!compound)throw new Error('Unknown native attribute parent');
    if(empty)check(doc.doc_type==='SYMBOL'&&owner?.outer.type==='PART','Unsupported native root attribute association');
    const a:NativeInventoryV2Attribute={key,value:Object.hasOwn(d,'value')?d.value:null,value_state:Object.hasOwn(d,'value')?'present':'missing',locator:row.locator,association:empty?'symbol-part-default':compound?'instance-pin':'direct',parent_id:parent};
    const map=compound?instance:direct, list=map.get(target)??[];check(!list.some(v=>v.key===key),'Duplicate native attribute key for parent');list.push(a);map.set(target,list);
  }
  return {direct,instance};
}
export function inspectNativeSchematicV2(source:string):NativeSchematicInventoryV2 {
  const parsed=inspectNativeStaticArchiveV2(source), symbols=new Map<string,{doc:any;parts:Set<string>;pins:NativeInventoryV2Pin[];docType:unknown}>(), components:NativeInventoryV2Component[]=[];
  for(const doc of parsed.documents.filter(d=>d.doc_type==='SYMBOL')) {
    const attrs=inspectAttrs(doc), parts=new Set(doc.records.filter(r=>r.outer.type==='PART').map(id));
    const metas=doc.records.filter(r=>r.outer.type==='META');check(metas.length<=1,'Duplicate native symbol META');
    const pins=doc.records.filter(r=>r.outer.type==='PIN').map(row=>{const part_id=nativeIdentity(data(row).partId,'pin part');check(parts.has(part_id),'Unknown native pin PART');const a=attrs.direct.get(id(row))??[];return {id:id(row),part_id,attributes:a,number:field(a,'Pin Number'),name:field(a,'Pin Name'),electrical_type:field(a,'Pin Type'),locator:row.locator};});
    symbols.set(doc.uuid,{doc,parts,pins,docType:metas.length&&object(data(metas[0]!))?data(metas[0]!).docType:null});
  }
  for(const doc of parsed.documents.filter(d=>d.doc_type==='SCH_PAGE')) {
    const attrs=inspectAttrs(doc);
    for(const row of doc.records.filter(r=>r.outer.type==='COMPONENT')) {
      const component_id=id(row), part_id=nativeIdentity(data(row).partId,'component part'), direct=attrs.direct.get(component_id)??[], symbolField=field(direct,'Symbol');
      const symbol_uuid=symbolField.state==='string'&&symbolField.value!==''?nativeIdentity(symbolField.value as string,'symbol uuid'):null, symbol=symbol_uuid?symbols.get(symbol_uuid):undefined, resolved=!!symbol&&symbol.parts.has(part_id), pins=resolved?symbol!.pins.filter(p=>p.part_id===part_id):[];
      const instanceAttrs=[...attrs.instance.entries()].filter(([parent])=>parent.startsWith(`${component_id}-`)).flatMap(([,list])=>list);
      const instancePins=instanceAttrs.map(a=>{const pinId=a.parent_id.slice(component_id.length+1), pin=pins.find(p=>p.id===pinId);if(!pin)return null;const all=[...pin.attributes,a];return {...pin,instance_parent_id:a.parent_id,instance_attribute_state:'observed',attributes:all,no_connect:noConnect(all)} as NativeInventoryV2InstancePin;}).filter((v):v is NativeInventoryV2InstancePin=>v!==null);
      components.push({page_uuid:doc.uuid,id:component_id,part_id,attributes:direct,symbol_uuid,symbol_resolution:resolved?'resolved':'unknown',symbol_doc_type:symbol?.docType??null,pins,instance_pin_attributes:instanceAttrs,instance_pins:instancePins,locator:row.locator});
    }
  }
  return {schema_version:2,kind:'jlceda-native-schematic-inventory',profile_id:'jlceda-native-static-inventory-v2',source_sha256:parsed.source_sha256,documents:parsed.documents,components,network_membership:'unknown',host_verification:'not-run',engineering_verification:'not-run',unsupported_features:['electrical-connectivity','erc','physical-pin-mapping','host-open-save-reopen']};
}
