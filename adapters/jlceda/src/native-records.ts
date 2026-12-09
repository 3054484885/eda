/** Bounded static native record inventory. Source strings are data, never code. */
import {createHash} from 'node:crypto';
import {parseEnvelope} from './probe.js';

export type NativeObject = Record<string, unknown>;
export interface NativeLocator {line:number;byte_start:number;byte_end:number;quote:string;}
export interface NativeRecord {
  outer:NativeObject; payload:NativeObject|null; payload_state:'object'|'empty';
  outer_quote:string; payload_quote:string; locator:NativeLocator;
}
export interface NativeDocument {
  uuid:string;doc_type:string;head:NativeRecord;records:NativeRecord[];live_records:NativeRecord[];
}
export interface NativeRecordInventory {
  source_sha256:string;profile_id:'jlceda-native-static-records-v1';documents:NativeDocument[];
}
const MAX_BYTES=4*1024*1024,MAX_RECORDS=20000,MAX_DOCS=256;
function check(v:unknown,message:string):asserts v {if(!v)throw new Error(message);}
function wellFormed(s:string):boolean {
  for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);if(c>=0xd800&&c<=0xdbff){const d=s.charCodeAt(++i);if(!(d>=0xdc00&&d<=0xdfff))return false;}else if(c>=0xdc00&&c<=0xdfff)return false;}
  return true;
}
export function nativeIdentity(v:unknown,label='identity'):string {
  check(typeof v==='string'&&v.length>0&&v.length<=512&&wellFormed(v)&&!/[\u0000-\u001f\u007f|]/.test(v),`Bounded exact native ${label} required`);return v;
}
function object(v:unknown):v is NativeObject {return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function parseObject(text:string):NativeObject {
  // Bound depth before JSON.parse and the duplicate-key walker, including hostile valid JSON.
  let depth=0,quoted=false,escaped=false;
  for(const ch of text){if(quoted){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')quoted=false;}else if(ch==='"')quoted=true;else if(ch==='{'||ch==='['){check(++depth<=48,'Native JSON depth budget exceeded');}else if(ch==='}'||ch===']')depth--;}
  // Validate the whole isolated value before wrapping: a suffix must not become envelope fields.
  JSON.parse(text);
  const value=parseEnvelope('{"ok":true,"value":'+text+'}');check(object(value),'Native payload must be an object; literal null is not a tombstone');
  const pending:unknown[]=[value];let nodes=0;
  while(pending.length){check(++nodes<=200000,'Native JSON node budget exceeded');const next=pending.pop();
    if(typeof next==='string')check(wellFormed(next),'Lone surrogate in native JSON');
    else if(next!==null&&typeof next==='object')for(const [key,child] of Object.entries(next)){check(wellFormed(key),'Lone surrogate in native JSON key');pending.push(child);}
  }
  return value;
}

/** No general collaborative replay: repeated document/atom identities are explicitly unsupported. */
export function parseNativeRecords(source:string):NativeRecordInventory {
  check(typeof source==='string'&&wellFormed(source),'Well-formed native source required');
  check(Buffer.byteLength(source,'utf8')<=MAX_BYTES,'Native source exceeds 4 MiB');
  const source_sha256=createHash('sha256').update(source,'utf8').digest('hex');
  const documents:NativeDocument[]=[],uuids=new Set<string>();let current:NativeDocument|undefined;
  let pos=source.startsWith('\uFEFF')?1:0,bytePos=pos?3:0,line=1,count=0;let ids=new Set<string>();
  while(pos<source.length){
    check(++count<=MAX_RECORDS,'Native record budget exceeded');
    const next=source.indexOf('\n',pos),hasLF=next>=0,physical=source.slice(pos,hasLF?next:source.length);
    const raw=hasLF&&physical.endsWith('\r')?physical.slice(0,-1):physical;
    check(raw.length>0&&!raw.includes('\r'),'Unsupported blank/bare-CR native record');
    const split=raw.indexOf('||');check(split>0,'Malformed native record boundary');
    const outer_quote=raw.slice(0,split),tail=raw.slice(split+2),terminated=tail.endsWith('|');
    check(!hasLF||terminated,'Unsupported bare-newline native record recovery');
    const payload_quote=terminated?tail.slice(0,-1):tail;
    const outer=parseObject(outer_quote),type=outer.type;
    check(typeof type==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(type),'Invalid native atom type');
    check(!['EDIT_HEAD','DELETE_DOC','NET','RULE_SELECTOR','X_NET_GROUP','X_SIGNAL_GROUP','X_SIGNALS_GROUP'].includes(type),'Unsupported collaborative/deletion/normalized native atom');
    const head=type==='DOCHEAD',allowed=head?['type','ticket']:['type','ticket','id'];
    check(Object.keys(outer).every(k=>allowed.includes(k)),'Unsupported native outer fields/collaboration');
    if(!head||Object.hasOwn(outer,'ticket'))check(Number.isSafeInteger(outer.ticket)&&(outer.ticket as number)>=0,'Native ticket must be a safe nonnegative integer');
    if(!head)nativeIdentity(outer.id,'atom id');
    const payload=payload_quote===''?null:parseObject(payload_quote);
    const locator={line,byte_start:bytePos,byte_end:bytePos+Buffer.byteLength(raw,'utf8'),quote:raw};
    const record:NativeRecord={outer,payload,payload_state:payload===null?'empty':'object',outer_quote,payload_quote,locator};
    if(head){
      check(payload!==null,'Native DOCHEAD cannot be a tombstone');
      const uuid=nativeIdentity(payload.uuid,'document uuid'),doc_type=nativeIdentity(payload.docType,'document type');
      check(/^[A-Z][A-Z0-9_]{0,63}$/.test(doc_type),'Invalid native document type');
      nativeIdentity(payload.client,'document client');
      check(!uuids.has(uuid),'Repeated native document identity unsupported');check(documents.length<MAX_DOCS,'Native document budget exceeded');
      uuids.add(uuid);ids=new Set();current={uuid,doc_type,head:record,records:[],live_records:[]};documents.push(current);
    }else{
      check(current!==undefined,'Native record precedes DOCHEAD');
      const id=outer.id as string;
      // These protocol aliases can also be carried in array-shaped ids.
      if(id.startsWith('[')){const parsed=parseEnvelope('{"ok":true,"value":'+id+'}');check(!Array.isArray(parsed)||!['NET','RULE_SELECTOR','X_NET_GROUP','X_SIGNAL_GROUP','X_SIGNALS_GROUP'].includes(String(parsed[0])),'Unsupported normalized native identity');}
      check(!ids.has(id),'Repeated native atom identity unsupported (type is not identity)');ids.add(id);
      check(!(payload===null&&type==='META'),'Native META tombstone unsupported');
      current.records.push(record);if(payload!==null)current.live_records.push(record);
    }
    const consumed=physical.length+(hasLF?1:0);bytePos+=Buffer.byteLength(source.slice(pos,pos+consumed),'utf8');pos+=consumed;line++;
  }
  check(documents.length>0,'Native source needs DOCHEAD');
  return {source_sha256,profile_id:'jlceda-native-static-records-v1',documents};
}
