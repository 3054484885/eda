/** Lossless observation of bounded, unique-record native archives. Never replays collaboration. */
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {parseEnvelope} from './probe.js';
import {nativeIdentity,type NativeObject,type NativeLocator} from './native-records.js';

export const NATIVE_STATIC_V2_PROFILE_ID='jlceda-native-static-archive-v2';
export const NATIVE_STATIC_V2_LIMITS=Object.freeze({max_source_bytes:4*1024*1024,max_records:20000,max_documents:1024,max_json_depth:48,max_json_nodes:200000});
export const NATIVE_STATIC_V2_UNSUPPORTED=Object.freeze([
  'collaborative-history-replay','pending-revoke-and-client-overrides','document-edit-and-deletion-controls',
  'empty-payload-tombstones','legacy-signal-alias-normalization','native-payload-schema-validation',
  'topology-and-physical-connectivity','dependency-closure','official-host-open-save-reopen',
]);
export interface NativeStaticV2Record {
  outer:NativeObject;payload:NativeObject;payload_state:'object';outer_quote:string;payload_quote:string;
  locator:NativeLocator;raw_id:string|null;normalized_id:string|null;
  identity_normalization:'document-head'|'exact'|'whole-id-uppercase';
}
export interface NativeStaticV2Document {
  uuid:string;doc_type:string;client:string;head:NativeStaticV2Record;records:NativeStaticV2Record[];
}
export interface NativeStaticV2Report {
  schema_version:2;kind:'jlceda-native-static-archive';profile_id:typeof NATIVE_STATIC_V2_PROFILE_ID;state:'observed';
  identity_unicode_version:'17.0';
  source_text:string;source_sha256:string;documents:NativeStaticV2Document[];
  summary:{document_count:number;record_count:number;atom_count:number;first_ticket_count:number;normalized_identity_count:number;document_types:Record<string,number>;atom_types:Record<string,number>};
  network_membership:'unknown';dependency_closure:'not-proven';host_verification:'not-run';engineering_verification:'not-run';
  limits:typeof NATIVE_STATIC_V2_LIMITS;unsupported_features:string[];
}
export type NativeStaticV3Record=NativeStaticV2Record|(
  Omit<NativeStaticV2Record,'payload'|'payload_state'>&{payload:null;payload_state:'empty'});
export interface NativeStaticV3Document extends Omit<NativeStaticV2Document,'records'> {records:NativeStaticV3Record[];}
export interface NativeStaticV3Report extends Omit<NativeStaticV2Report,'schema_version'|'profile_id'|'documents'|'summary'> {
  schema_version:3;profile_id:'jlceda-native-static-archive-v3';documents:NativeStaticV3Document[];
  summary:NativeStaticV2Report['summary']&{tombstone_count:number;live_atom_count:number};
}
function check(value:unknown,message:string):asserts value {if(!value)throw new Error(message);}
function object(value:unknown):value is NativeObject {return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function wellFormed(value:string):boolean {
  for(let i=0;i<value.length;i++){
    const code=value.charCodeAt(i);
    if(code>=0xd800&&code<=0xdbff){const next=value.charCodeAt(++i);if(!(next>=0xdc00&&next<=0xdfff))return false;}
    else if(code>=0xdc00&&code<=0xdfff)return false;
  }
  return true;
}
/** Budgets apply independently to each isolated outer JSON, payload JSON and array-id JSON. */
function parseValue(text:string):unknown {
  let depth=0,quoted=false,escaped=false;
  for(const ch of text){
    if(quoted){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')quoted=false;}
    else if(ch==='"')quoted=true;
    else if(ch==='{'||ch==='[')check(++depth<=NATIVE_STATIC_V2_LIMITS.max_json_depth,'Native static JSON depth budget exceeded');
    else if(ch==='}'||ch===']')depth--;
  }
  // Validate the isolated value first: suffix text must not become fields of the wrapper.
  JSON.parse(text);
  const value=parseEnvelope('{"ok":true,"value":'+text+'}'),pending:unknown[]=[value];let nodes=0;
  while(pending.length){
    check(++nodes<=NATIVE_STATIC_V2_LIMITS.max_json_nodes,'Native static JSON node budget exceeded');
    const next=pending.pop();
    if(typeof next==='string')check(wellFormed(next),'Lone surrogate in native static JSON');
    else if(next!==null&&typeof next==='object')for(const [key,child] of Object.entries(next)){
      check(wellFormed(key),'Lone surrogate in native static JSON key');pending.push(child);
    }
  }
  return value;
}
function parseObject(text:string):NativeObject {const value=parseValue(text);check(object(value),'Native static outer/payload must be an object');return value;}
const aliases=new Set(['X_SIGNALS','X_SIGNAL_GROUP','X_SIGNALS_GROUP','X_NET_GROUP','X_NET']);
const uppercaseConfigText=readFileSync(new URL('../../../knowledge/config/jlceda-native-uppercase-v17.json',import.meta.url),'utf8');
// One immutable process snapshot. Normalize checkout line endings before the pinned artifact check.
check(createHash('sha256').update(uppercaseConfigText.replace(/\r\n/g,'\n'),'utf8').digest('hex')==='284ee062d00dd9f8a330ed9de97c17515132718cba13e6d24ba319c2b3ef1658','Native Unicode17 uppercase mapping fingerprint mismatch');
JSON.parse(uppercaseConfigText);
const uppercaseConfig=parseEnvelope('{"ok":true,"value":'+uppercaseConfigText+'}');
check(object(uppercaseConfig)&&uppercaseConfig.schema_version===1&&uppercaseConfig.unicode_version==='17.0'&&object(uppercaseConfig.mapping),'Unsupported native uppercase mapping configuration');
check(Object.keys(uppercaseConfig.mapping).length===1580,'Incomplete native Unicode17 uppercase mapping');
const uppercaseMap=new Map<number,string>();
for(const [key,value] of Object.entries(uppercaseConfig.mapping)){
  const point=Number(key);
  check(/^(0|[1-9][0-9]*)$/.test(key)&&Number.isSafeInteger(point)&&point<=0x10ffff&&!(point>=0xd800&&point<=0xdfff),'Invalid native uppercase codepoint');
  check(typeof value==='string'&&value.length>0&&wellFormed(value)&&value!==String.fromCodePoint(point),'Invalid native uppercase mapping value');
  uppercaseMap.set(point,value);
}
/** Default Unicode17 full uppercase is pinned data, independent of runtime ICU/Python versions. */
function upper17(raw:string):string {return [...raw].map(ch=>uppercaseMap.get(ch.codePointAt(0)!)??ch).join('');}
function normalizedId(raw:string,type:string):string {
  if(raw.startsWith('[')){
    const value=parseValue(raw);
    check(Array.isArray(value)&&value.length>=2&&typeof value[0]==='string','Malformed native static array identity');
    check(!aliases.has(value[0]),'Unsupported native signal alias identity');
    check(value[0]===type,'Unsupported mismatched native array identity type');
    // Keep nested contents opaque, including RULE_SELECTOR arrays and empty NET names.
  }
  return type==='NET'||type==='RULE_SELECTOR'?upper17(raw):raw;
}
const counted=(counts:Map<string,number>,name:string):void=>{counts.set(name,(counts.get(name)??0)+1);};
const sortedCounts=(counts:Map<string,number>):Record<string,number>=>Object.fromEntries([...counts].sort(([a],[b])=>a<b?-1:a>b?1:0));

/** Throws before returning any partial observation when input needs unsupported replay or repair. */
export function inspectNativeStaticArchiveV2(source:string):NativeStaticV2Report {
  return inspectNativeStaticArchiveVersion(source,2);
}

/** Shared scanner; v3 is explicit and never changes any v2 consumer's contract. */
export function inspectNativeStaticArchiveVersion(source:string,version:2):NativeStaticV2Report;
export function inspectNativeStaticArchiveVersion(source:string,version:3):NativeStaticV3Report;
export function inspectNativeStaticArchiveVersion(source:string,version:2|3):NativeStaticV2Report|NativeStaticV3Report {
  check(version===2||version===3,'Supported native static observation version required');
  check(typeof source==='string'&&wellFormed(source),'Well-formed native static source required');
  check(Buffer.byteLength(source,'utf8')<=NATIVE_STATIC_V2_LIMITS.max_source_bytes,'Native static source exceeds 4 MiB');
  const documents:NativeStaticV3Document[]=[],uuids=new Set<string>(),docTypes=new Map<string,number>(),atomTypes=new Map<string,number>();
  let current:NativeStaticV3Document|undefined,rawIds=new Set<string>(),ids=new Set<string>();
  let pos=source.startsWith('\uFEFF')?1:0,bytePos=pos?3:0,line=1,count=0,firstTickets=0,normalizedIdentities=0,tombstones=0;
  while(pos<source.length){
    check(++count<=NATIVE_STATIC_V2_LIMITS.max_records,'Native static record budget exceeded');
    const next=source.indexOf('\n',pos),hasLF=next>=0,physical=source.slice(pos,hasLF?next:source.length);
    const raw=hasLF&&physical.endsWith('\r')?physical.slice(0,-1):physical;
    check(raw.length>0&&!raw.includes('\r'),'Unsupported blank/bare-CR native static record');
    const split=raw.indexOf('||');check(split>0,'Malformed native static record boundary');
    const outer_quote=raw.slice(0,split),tail=raw.slice(split+2),terminated=tail.endsWith('|');
    check(!hasLF||terminated,'Unsupported bare-newline native static record recovery');
    const payload_quote=terminated?tail.slice(0,-1):tail;
    check(version===3||payload_quote!=='','Unsupported native static empty-payload tombstone');
    const outer=parseObject(outer_quote),type=outer.type;
    check(typeof type==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(type),'Invalid native static atom type');
    check(!['EDIT_HEAD','DELETE_DOC','REVOKE','PEND'].includes(type),'Unsupported native static collaboration/deletion control');
    check(!aliases.has(type),'Unsupported native signal alias type');
    const head=type==='DOCHEAD',allowed=head?['type','ticket']:['type','ticket','id','firstTicket'];
    check(Object.keys(outer).every(key=>allowed.includes(key)),'Unsupported native static outer fields/collaboration');
    if(!head||Object.hasOwn(outer,'ticket'))check(Number.isSafeInteger(outer.ticket)&&(outer.ticket as number)>=0,'Native static ticket must be a safe nonnegative integer');
    if(Object.hasOwn(outer,'firstTicket')){
      check(Number.isSafeInteger(outer.firstTicket)&&(outer.firstTicket as number)>=0,'Native static firstTicket must be a safe nonnegative integer');firstTickets++;
    }
    check(payload_quote!==''||!['DOCHEAD','META'].includes(type),'Native static DOCHEAD/META cannot be an empty-payload tombstone');
    const payload=payload_quote===''?null:parseObject(payload_quote),raw_id=head?null:nativeIdentity(outer.id,'atom id');
    const normalized_id=raw_id===null?null:normalizedId(raw_id,type);
    const identity_normalization:NativeStaticV2Record['identity_normalization']=head?'document-head':type==='NET'||type==='RULE_SELECTOR'?'whole-id-uppercase':'exact';
    const locator={line,byte_start:bytePos,byte_end:bytePos+Buffer.byteLength(raw,'utf8'),quote:raw};
    const fields={outer,outer_quote,payload_quote,locator,raw_id,normalized_id,identity_normalization};
    const record:NativeStaticV3Record=payload===null?{...fields,payload:null,payload_state:'empty'}:{...fields,payload,payload_state:'object'};
    if(head){
      check(payload!==null&&record.payload_state==='object','Native static document head must have an object payload');
      const uuid=nativeIdentity(payload.uuid,'document uuid'),doc_type=nativeIdentity(payload.docType,'document type'),client=nativeIdentity(payload.client,'document client');
      check(/^[A-Z][A-Z0-9_]{0,63}$/.test(doc_type),'Invalid native static document type');
      check(!uuids.has(uuid),'Repeated native static document identity unsupported');
      check(documents.length<NATIVE_STATIC_V2_LIMITS.max_documents,'Native static document budget exceeded');
      uuids.add(uuid);rawIds=new Set();ids=new Set();current={uuid,doc_type,client,head:record,records:[]};documents.push(current);counted(docTypes,doc_type);
    }else{
      check(current!==undefined,'Native static atom precedes DOCHEAD');
      check(!rawIds.has(raw_id!)&&!ids.has(normalized_id!),'Repeated native static atom identity unsupported (type is not identity)');
      rawIds.add(raw_id!);ids.add(normalized_id!);current.records.push(record);
      if(payload===null)tombstones++;
      if(identity_normalization==='whole-id-uppercase')normalizedIdentities++;
    }
    counted(atomTypes,type);
    const consumed=physical.length+(hasLF?1:0);bytePos+=Buffer.byteLength(source.slice(pos,pos+consumed),'utf8');pos+=consumed;line++;
  }
  check(documents.length>0,'Native static source needs DOCHEAD');
  const result={schema_version:version,kind:'jlceda-native-static-archive',profile_id:version===2?NATIVE_STATIC_V2_PROFILE_ID:'jlceda-native-static-archive-v3',state:'observed',identity_unicode_version:'17.0',
    source_text:source,source_sha256:createHash('sha256').update(source,'utf8').digest('hex'),documents,
    summary:{document_count:documents.length,record_count:count,atom_count:count-documents.length,first_ticket_count:firstTickets,normalized_identity_count:normalizedIdentities,document_types:sortedCounts(docTypes),atom_types:sortedCounts(atomTypes),...(version===3?{tombstone_count:tombstones,live_atom_count:count-documents.length-tombstones}:{})},
    network_membership:'unknown',dependency_closure:'not-proven',host_verification:'not-run',engineering_verification:'not-run',
    limits:{...NATIVE_STATIC_V2_LIMITS},unsupported_features:NATIVE_STATIC_V2_UNSUPPORTED.filter(feature=>version===2||feature!=='empty-payload-tombstones')};
  // v2 rejects empty payloads before constructing a record; all its public payloads remain objects.
  return result as NativeStaticV2Report|NativeStaticV3Report;
}
