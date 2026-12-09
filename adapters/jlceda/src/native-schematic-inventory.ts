/** Static attribute observations only. No topology, pin-net inference, or pose transform. */
import {parseNativeRecords,nativeIdentity,type NativeObject,type NativeRecord,type NativeDocument,type NativeLocator} from './native-records.js';
export interface NativeAttribute {key:string;value:unknown;value_state:'present'|'missing';locator:NativeLocator;}
export interface NativeField {state:'missing'|'null'|'string'|'other';value:unknown;locator:NativeLocator|null;}
export interface NativePin {id:string;part_id:string;attributes:NativeAttribute[];number:NativeField;name:NativeField;electrical_type:NativeField;locator:NativeLocator;}
export interface NativeComponent {
  page_uuid:string;id:string;part_id:string;attributes:NativeAttribute[];symbol_uuid:string|null;
  symbol_resolution:'resolved'|'unknown';symbol_doc_type:unknown;pins:NativePin[];locator:NativeLocator;
}
export interface NativeSchematicInventory {
  schema_version:1;kind:'jlceda-native-schematic-inventory';profile_id:'jlceda-native-static-inventory-v1';source_sha256:string;
  documents:NativeDocument[];components:NativeComponent[];network_membership:'unknown';host_verification:'not-run';engineering_verification:'not-run';
}
function check(v:unknown,message:string):asserts v {if(!v)throw new Error(message);}
function field(attributes:NativeAttribute[],key:string):NativeField {
  const a=attributes.find(a=>a.key===key);
  if(!a||a.value_state==='missing')return {state:'missing',value:null,locator:a?.locator??null};
  return {state:a.value===null?'null':typeof a.value==='string'?'string':'other',value:a.value,locator:a.locator};
}
function id(row:NativeRecord):string {return row.outer.id as string;}
function data(row:NativeRecord):NativeObject {return row.payload!;}
function docAttributes(doc:NativeDocument):Map<string,NativeAttribute[]> {
  const live=new Map(doc.live_records.map(row=>[id(row),row])),result=new Map<string,NativeAttribute[]>();
  const seen=new Set<string>();
  for(const row of doc.live_records.filter(row=>row.outer.type==='ATTR')){
    const d=data(row),parent=d.parentId;
    check(typeof parent==='string','Native ATTR parentId required');
    const key=nativeIdentity(d.key,'attribute key');
    // Empty parent is used for part-level defaults in vendor SYMBOL files.
    const target=parent===''?d.partId:parent;
    check(typeof target==='string'&&target.length>0,'Unknown native attribute parent');
    const owner=live.get(target);check(owner!==undefined,'Unknown native attribute parent');
    if(parent==='')check(doc.doc_type==='SYMBOL'&&owner.outer.type==='PART','Unsupported native root attribute association');
    const identity=JSON.stringify([target,key]);check(!seen.has(identity),'Duplicate native attribute key for parent');seen.add(identity);
    const attrs=result.get(target)??[];attrs.push({key,value:Object.hasOwn(d,'value')?d.value:null,value_state:Object.hasOwn(d,'value')?'present':'missing',locator:row.locator});result.set(target,attrs);
  }
  return result;
}
export function inspectNativeSchematic(source:string):NativeSchematicInventory {
  const parsed=parseNativeRecords(source),symbols=new Map<string,{doc:NativeDocument;attrs:Map<string,NativeAttribute[]>;pins:NativePin[];parts:Set<string>;docType:unknown}>();
  let totalPins=0;
  for(const doc of parsed.documents.filter(d=>d.doc_type==='SYMBOL')){
    const attrs=docAttributes(doc),parts=new Set(doc.live_records.filter(r=>r.outer.type==='PART').map(id));
    const metas=doc.live_records.filter(r=>r.outer.type==='META');check(metas.length<=1,'Duplicate native symbol META');
    const pins=doc.live_records.filter(r=>r.outer.type==='PIN').map(row=>{
      check(++totalPins<=4096,'Native pin inventory budget exceeded');const part_id=nativeIdentity(data(row).partId,'pin part');check(parts.has(part_id),'Unknown native pin PART');
      const attributes=attrs.get(id(row))??[];
      return {id:id(row),part_id,attributes,number:field(attributes,'Pin Number'),name:field(attributes,'Pin Name'),electrical_type:field(attributes,'Pin Type'),locator:row.locator};
    });
    symbols.set(doc.uuid,{doc,attrs,pins,parts,docType:metas.length&&Object.hasOwn(data(metas[0]!), 'docType')?data(metas[0]!).docType:null});
  }
  const components:NativeComponent[]=[];let instancePins=0,instancePinBytes=0;
  const pinBytes=new Map<NativePin,number>();
  for(const symbol of symbols.values())for(const pin of symbol.pins)pinBytes.set(pin,Buffer.byteLength(JSON.stringify(pin),'utf8'));
  for(const doc of parsed.documents.filter(d=>d.doc_type==='SCH_PAGE')){
    const attrs=docAttributes(doc);
    for(const row of doc.live_records.filter(r=>r.outer.type==='COMPONENT')){
      check(components.length<4096,'Native component inventory budget exceeded');
      const part_id=nativeIdentity(data(row).partId,'component part'),attributes=attrs.get(id(row))??[],symbolField=field(attributes,'Symbol');
      const symbol_uuid=symbolField.state==='string'&&typeof symbolField.value==='string'&&symbolField.value!==''?nativeIdentity(symbolField.value,'symbol uuid'):null;
      const symbol=symbol_uuid===null?undefined:symbols.get(symbol_uuid);
      const resolved=symbol!==undefined&&symbol.parts.has(part_id);
      const selected=resolved?symbol.pins.filter(pin=>pin.part_id===part_id):[];
      instancePins+=selected.length;check(instancePins<=16384,'Native aggregate instance pin budget exceeded');
      for(const pin of selected)instancePinBytes+=pinBytes.get(pin)!;
      check(instancePinBytes<=16*1024*1024,'Native aggregate instance pin byte budget exceeded');
      components.push({page_uuid:doc.uuid,id:id(row),part_id,attributes,symbol_uuid,symbol_resolution:resolved?'resolved':'unknown',symbol_doc_type:symbol?.docType??null,pins:selected.map(pin=>structuredClone(pin)),locator:row.locator});
    }
  }
  return {schema_version:1,kind:'jlceda-native-schematic-inventory',profile_id:'jlceda-native-static-inventory-v1',source_sha256:parsed.source_sha256,documents:parsed.documents,components,network_membership:'unknown',host_verification:'not-run',engineering_verification:'not-run'};
}
