/**
 * Lossless static schematic inventory over the observed native archive v2.
 * Compound ATTR parents are associated only by a globally unique exact match
 * against componentId + "-" + selected symbol pinId on the same page.
 */
import {nativeIdentity,type NativeObject,type NativeLocator} from './native-records.js';
import {inspectNativeStaticArchiveV2,inspectNativeStaticArchiveVersion,type NativeStaticV2Document,type NativeStaticV2Record,type NativeStaticV3Report} from './native-static-archive-v2.js';

export interface NativeInventoryV2Attribute {key:string;value:unknown;value_state:'present'|'missing';locator:NativeLocator;association:'direct'|'instance-pin'|'symbol-part-default'|'unknown';parent_id:string;}
export interface NativeInventoryV2Field {state:'missing'|'null'|'string'|'other';value:unknown;locator:NativeLocator|null;}
export interface NativeInventoryV2Pin {
  id:string;part_id:string;attributes:NativeInventoryV2Attribute[];number:NativeInventoryV2Field;name:NativeInventoryV2Field;electrical_type:NativeInventoryV2Field;
  locator:NativeLocator;
}
export interface NativeInventoryV2InstancePin extends NativeInventoryV2Pin {
  component_id:string;instance_parent_id:string;instance_attribute_state:'observed';field_scope:'symbol-pin-default';instance_attributes:NativeInventoryV2Attribute[];
  overlapping_attribute_keys:string[];no_connect_scope:'instance-attribute-assertion-only';no_connect:'yes'|'absent'|'unknown';
}
export interface NativeInventoryV2UnresolvedInstanceAttribute {
  attribute:NativeInventoryV2Attribute;resolution:'ambiguous'|'unresolved';
  candidate_instance_pins:Array<{page_uuid:string;component_id:string;pin_id:string}>;
}
export interface NativeInventoryV2Component {page_uuid:string;id:string;part_id:string;attributes:NativeInventoryV2Attribute[];symbol_uuid:string|null;symbol_resolution:'resolved'|'unknown';symbol_doc_type:unknown;pins:NativeInventoryV2Pin[];instance_pin_attributes:NativeInventoryV2Attribute[];instance_pins:NativeInventoryV2InstancePin[];locator:NativeLocator;}
export interface NativeSchematicInventoryV2 {
  schema_version:2;kind:'jlceda-native-schematic-inventory';profile_id:'jlceda-native-static-inventory-v2';source_sha256:string;documents:unknown[];components:NativeInventoryV2Component[];
  unresolved_instance_attributes:NativeInventoryV2UnresolvedInstanceAttribute[];
  network_membership:'unknown';host_verification:'not-run';engineering_verification:'not-run';unsupported_features:string[];
}
export interface NativeSchematicInventoryV3 extends Omit<NativeSchematicInventoryV2,'schema_version'|'profile_id'|'documents'> {
  schema_version:3;profile_id:'jlceda-native-static-inventory-v3';documents:NativeStaticV3Report['documents'];
  deleted_records:Array<{document_uuid:string;document_type:string;record:NativeStaticV3Report['documents'][number]['records'][number]}>;
  deletion_semantics:'unique-record-static-observation-only';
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
  const values=attributes.filter(a=>a.key==='NO_CONNECT');
  if(values.length===0)return 'absent';
  if(values.length!==1||values[0]!.value_state!=='present')return 'unknown';
  return values[0]!.value==='yes'||values[0]!.value==='1'?'yes':'unknown';
}
function inspectAttrs(doc:{doc_type:string;records:Array<{outer:NativeObject;payload:NativeObject;locator:NativeLocator}>},allowOrphans=false) {
  const rows=doc.records, owners=new Map(rows.map(r=>[id(r),r])), direct=new Map<string,NativeInventoryV2Attribute[]>(), unresolved:NativeInventoryV2Attribute[]=[], keysByTarget=new Map<string,Set<string>>();
  for(const row of rows.filter(r=>r.outer.type==='ATTR')) {
    const d=data(row), parent=d.parentId, key=d.key;
    check(typeof parent==='string','Native ATTR parentId required');check(typeof key==='string'&&key.length>0,'Native ATTR key required');
    const empty=parent==='',target=empty?d.partId:parent;
    check(typeof target==='string'&&target.length>0,'Native ATTR target required');
    const owner=owners.get(target);
    if(empty)check(doc.doc_type==='SYMBOL'&&owner?.outer.type==='PART','Unsupported native root attribute association');
    const a:NativeInventoryV2Attribute={key,value:Object.hasOwn(d,'value')?d.value:null,value_state:Object.hasOwn(d,'value')?'present':'missing',locator:row.locator,association:empty?'symbol-part-default':owner?'direct':'unknown',parent_id:parent};
    const duplicateKey=empty?target:parent,seen=keysByTarget.get(duplicateKey)??new Set<string>();
    check(!seen.has(key),'Duplicate native attribute key for parent');seen.add(key);keysByTarget.set(duplicateKey,seen);
    if(owner||empty){const list=direct.get(target)??[];list.push(a);direct.set(target,list);continue;}
    check(allowOrphans||parent.includes('-'),'Unknown native attribute parent');
    unresolved.push(a);
  }
  return {direct,unresolved};
}
type ComponentPinCandidate={component:NativeInventoryV2Component;pin:NativeInventoryV2Pin};
function candidateKey(component:NativeInventoryV2Component,pin:NativeInventoryV2Pin):string{return JSON.stringify([component.page_uuid,component.id,pin.id]);}
export function inspectNativeSchematicV2(source:string):NativeSchematicInventoryV2 {
  return inspectInventory(source,2);
}
export function inspectNativeSchematicV3(source:string):NativeSchematicInventoryV3 {
  return inspectInventory(source,3);
}
function inspectInventory(source:string,version:2):NativeSchematicInventoryV2;
function inspectInventory(source:string,version:3):NativeSchematicInventoryV3;
function inspectInventory(source:string,version:2|3):NativeSchematicInventoryV2|NativeSchematicInventoryV3 {
  const parsed=version===2?inspectNativeStaticArchiveV2(source):inspectNativeStaticArchiveVersion(source,3);
  const rawDocuments:NativeStaticV3Report['documents']=parsed.documents;
  const documents:NativeStaticV2Document[]=rawDocuments.map(d=>({...d,records:d.records.filter((r):r is NativeStaticV2Record=>r.payload!==null)}));
  const symbols=new Map<string,{doc:NativeStaticV2Document;parts:Set<string>;pins:NativeInventoryV2Pin[];docType:unknown}>(), components:NativeInventoryV2Component[]=[], unresolved_instance_attributes:NativeInventoryV2UnresolvedInstanceAttribute[]=[];
  for(const doc of documents.filter(d=>d.doc_type==='SYMBOL')) {
    const attrs=inspectAttrs(doc,version===3), parts=new Set(doc.records.filter(r=>r.outer.type==='PART').map(id));
    if(version===3)for(const attribute of attrs.unresolved)unresolved_instance_attributes.push({attribute,resolution:'unresolved',candidate_instance_pins:[]});
    const metas=doc.records.filter(r=>r.outer.type==='META');check(metas.length<=1,'Duplicate native symbol META');
    const pins=doc.records.filter(r=>r.outer.type==='PIN').map(row=>{const part_id=nativeIdentity(data(row).partId,'pin part');check(parts.has(part_id),'Unknown native pin PART');const a=attrs.direct.get(id(row))??[];return {id:id(row),part_id,attributes:a,number:field(a,'Pin Number'),name:field(a,'Pin Name'),electrical_type:field(a,'Pin Type'),locator:row.locator};});
    symbols.set(doc.uuid,{doc,parts,pins,docType:metas.length&&object(data(metas[0]!))?data(metas[0]!).docType:null});
  }
  for(const doc of documents.filter(d=>d.doc_type==='SCH_PAGE')) {
    const attrs=inspectAttrs(doc,version===3), pageComponents:NativeInventoryV2Component[]=[];
    for(const row of doc.records.filter(r=>r.outer.type==='COMPONENT')) {
      const component_id=id(row), part_id=nativeIdentity(data(row).partId,'component part'), direct=attrs.direct.get(component_id)??[], symbolField=field(direct,'Symbol');
      const symbol_uuid=symbolField.state==='string'&&symbolField.value!==''?nativeIdentity(symbolField.value as string,'symbol uuid'):null, symbol=symbol_uuid?symbols.get(symbol_uuid):undefined, resolved=!!symbol&&symbol.parts.has(part_id), pins=resolved?symbol!.pins.filter(p=>p.part_id===part_id):[];
      pageComponents.push({page_uuid:doc.uuid,id:component_id,part_id,attributes:direct,symbol_uuid,symbol_resolution:resolved?'resolved':'unknown',symbol_doc_type:symbol?.docType??null,pins,instance_pin_attributes:[],instance_pins:[],locator:row.locator});
    }
    const candidates=new Map<string,ComponentPinCandidate[]>();let candidateCount=0;
    for(const component of pageComponents)for(const pin of component.pins){
      check(++candidateCount<=200000,'Native instance pin candidate budget exceeded');
      const fullParent=component.id+'-'+pin.id,list=candidates.get(fullParent)??[];list.push({component,pin});candidates.set(fullParent,list);
    }
    const attributesByCandidate=new Map<string,NativeInventoryV2Attribute[]>();
    for(const attribute of attrs.unresolved){
      const matches=candidates.get(attribute.parent_id)??[];
      if(matches.length!==1){
        unresolved_instance_attributes.push({attribute,resolution:matches.length?'ambiguous':'unresolved',candidate_instance_pins:matches.map(({component,pin})=>({page_uuid:component.page_uuid,component_id:component.id,pin_id:pin.id}))});
        continue;
      }
      const {component,pin}=matches[0]!,associated={...attribute,association:'instance-pin' as const},key=candidateKey(component,pin);
      component.instance_pin_attributes.push(associated);const list=attributesByCandidate.get(key)??[];list.push(associated);attributesByCandidate.set(key,list);
    }
    for(const component of pageComponents){
      for(const pin of component.pins){
        const instance_attributes=attributesByCandidate.get(candidateKey(component,pin));if(!instance_attributes?.length)continue;
        const pinAttributeKeys=new Set(pin.attributes.map(a=>a.key));
        component.instance_pins.push({...pin,component_id:component.id,instance_parent_id:component.id+'-'+pin.id,instance_attribute_state:'observed',field_scope:'symbol-pin-default',
          instance_attributes,overlapping_attribute_keys:[...new Set(instance_attributes.filter(a=>pinAttributeKeys.has(a.key)).map(a=>a.key))],no_connect_scope:'instance-attribute-assertion-only',no_connect:noConnect(instance_attributes)});
      }
    }
    components.push(...pageComponents);
  }
  const fields={kind:'jlceda-native-schematic-inventory' as const,source_sha256:parsed.source_sha256,components,unresolved_instance_attributes,network_membership:'unknown' as const,host_verification:'not-run' as const,engineering_verification:'not-run' as const,unsupported_features:['electrical-connectivity','erc','physical-pin-mapping','host-open-save-reopen']};
  if(version===3)return {...fields,schema_version:3,profile_id:'jlceda-native-static-inventory-v3',documents:parsed.documents as NativeStaticV3Report['documents'],
    deleted_records:parsed.documents.flatMap(d=>d.records.filter(r=>r.payload===null).map(record=>({document_uuid:d.uuid,document_type:d.doc_type,record}))),deletion_semantics:'unique-record-static-observation-only'};
  return {...fields,schema_version:2,profile_id:'jlceda-native-static-inventory-v2',documents:parsed.documents};
}
