/** Conservative, offline source observation. No log arbitration or electrical inference. */
import { createHash } from 'node:crypto';
import { parseEnvelope } from './probe.js';

type ObjectValue = Record<string, unknown>;
export interface SourceAtom { line: number; type: string; id: string; ticket: number; shell: ObjectValue; deleted: boolean; data: ObjectValue | null }
export interface SourceDocument { doc_type: string; uuid: string; header: ObjectValue; shell: ObjectValue; start_line: number; atoms: SourceAtom[] }
const object = (v: unknown): v is ObjectValue => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonempty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const parse = (text: string): unknown => {
  JSON.parse(text); // Exactly one standalone JSON value before the trusted wrapper.
  return parseEnvelope('{"ok":true,"value":'+text+'}');
};
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// Canonicalize JSON-array keys conservatively, rejecting equivalent encodings even
// when a vendor version might keep them separate. Do not reinterpret ordinary IDs.
function key(id: string): string {
  if (!id.startsWith('[')) return 'literal:'+id;
  const decoded = parse(id);
  if (!Array.isArray(decoded)) throw new Error('Array ID required');
  return 'array:'+JSON.stringify(decoded);
}

export function observeSource(bytes: Buffer) {
  if (bytes.length === 0 || bytes.length > 16*1024*1024) throw new Error('Source must be 1..16 MiB');
  const text = new TextDecoder('utf-8', {fatal:true}).decode(bytes).replace(/^\uFEFF/,'');
  const documents: SourceDocument[] = [], identities = new Set<string>();
  let current: SourceDocument | undefined, ids = new Set<string>(), records = 0;
  const rows=text.split('\n');
  for (const [index, raw] of rows.entries()) {
    const line = raw.endsWith('\r') ? raw.slice(0,-1) : raw;
    if (line.trim() === '') continue;
    if (++records > 100000) throw new Error('Source exceeds 100000 records');
    const separator=line.indexOf('||');
    if (separator < 0) throw new Error('Missing shell separator at line '+(index+1));
    // The separator's second pipe is not the row trailer. A final tombstone
    // may end at that separator, but interior records still need a trailer.
    const hasTrailer=line.length>separator+2 && line.endsWith('|');
    if (!hasTrailer && index!==rows.length-1) throw new Error('Missing row terminator at line '+(index+1));
    const shell=parse(line.slice(0,separator)), payload=line.slice(separator+2,hasTrailer?-1:undefined);
    if (!object(shell) || !nonempty(shell.type)) throw new Error('Invalid row shell');
    if (Object.keys(shell).some(k => !['type','id','ticket','client','firstTicket'].includes(k))) {
      throw new Error('Unsupported shell state (including pend/revoke) at line '+(index+1));
    }
    if (Object.hasOwn(shell,'client') && !nonempty(shell.client)) throw new Error('Invalid shell client');
    if (Object.hasOwn(shell,'ticket') && (!Number.isSafeInteger(shell.ticket) || (shell.ticket as number)<0)) throw new Error('Invalid ticket');
    if (Object.hasOwn(shell,'firstTicket') && (!Number.isSafeInteger(shell.firstTicket) || (shell.firstTicket as number)<0)) throw new Error('Invalid firstTicket metadata');
    if (['EDIT_HEAD','DELETE_DOC','X_NET_GROUP','XNET_GROUP'].includes(shell.type)) throw new Error('Unsupported history/control atom '+shell.type);
    if (shell.type === 'DOCHEAD') {
      if (Object.hasOwn(shell,'id') || !payload) throw new Error('Invalid DOCHEAD shell/payload');
      const header=parse(payload);
      if (!object(header) || !nonempty(header.docType) || !nonempty(header.uuid) || !nonempty(header.client)) throw new Error('Invalid document identity');
      // UUID repetition is ambiguous even across different document types.
      if (identities.has(header.uuid)) throw new Error('Repeated document UUID; log replay unsupported');
      identities.add(header.uuid);
      current={doc_type:header.docType,uuid:header.uuid,header,shell,start_line:index+1,atoms:[]};
      documents.push(current); ids=new Set<string>();
      continue;
    }
    if (!current || !nonempty(shell.id) || !Number.isSafeInteger(shell.ticket)) throw new Error('Atom requires document, ID and ticket');
    const normalized=key(shell.id);
    if (ids.has(normalized)) throw new Error('Repeated atom ID; log replay unsupported at line '+(index+1));
    ids.add(normalized);
    const data=payload==='' ? null : parse(payload);
    if (data!==null && !object(data)) throw new Error('Atom payload must be object or empty tombstone');
    if (payload!=='' && data===null) throw new Error('JSON null is not an empty tombstone');
    current.atoms.push({line:index+1,type:shell.type,id:shell.id,ticket:shell.ticket as number,shell,deleted:payload==='',data});
  }
  if (documents.length===0) throw new Error('No documents');
  const librariesByUuid=new Map(documents.map(d=>[d.uuid,d]));
  const views=documents.filter(d=>d.doc_type==='SCH_PAGE'||d.doc_type==='PCB').map(d=>{
    const active=d.atoms.filter(a=>!a.deleted);
    const attributesByParent=new Map<unknown,SourceAtom[]>(), linesByGroup=new Map<unknown,SourceAtom[]>();
    for(const atom of active) {
      const map=atom.type==='ATTR'?attributesByParent:atom.type==='LINE'?linesByGroup:null;
      if(map) {
        const parent=atom.type==='ATTR'?atom.data?.parentId:atom.data?.lineGroup;
        const bucket=map.get(parent)??[]; bucket.push(atom); map.set(parent,bucket);
      }
    }
    const components=active.filter(a=>a.type==='COMPONENT').map(a=>{
      const attributes=attributesByParent.get(a.id)??[];
      // Library values remain separate from instance overrides; no null inheritance assumed.
      const libraries=['Symbol','Footprint','Device'].map(name=>{
        const claims=attributes.filter(b=>b.data?.key===name);
        const expected={Symbol:'SYMBOL',Footprint:'FOOTPRINT',Device:'DEVICE'}[name];
        return {attribute:name,claims,matches:claims.flatMap(b=>{
          const value=b.data?.value,lib=typeof value==='string'?librariesByUuid.get(value):undefined;
          return lib && lib.doc_type===expected?[{uuid:lib.uuid,doc_type:lib.doc_type,start_line:lib.start_line}]:[];
        })};
      });
      return {id:a.id,line:a.line,data:a.data,attributes,libraries};
    });
    const componentIds=new Set(components.map(c=>c.id));
    const pad_nets=active.filter(a=>a.type==='PAD_NET').map(a=>{
      const decoded=parse(a.id);
      if (!Array.isArray(decoded)||decoded.length!==4||decoded[0]!=='PAD_NET'||
          !decoded.slice(1).every(v=>typeof v==='string')||!nonempty(decoded[1])||!nonempty(decoded[2])||
          !componentIds.has(decoded[1] as string)||typeof a.data?.padNet!=='string') throw new Error('Invalid/orphan PAD_NET');
      return {component_id:decoded[1] as string,pad_number:decoded[2] as string,local_pad_id:decoded[3] as string,
        net_name:a.data.padNet,line:a.line,id:a.id,data:a.data};
    });
    const non_component_attributes=active.filter(a=>a.type==='ATTR'&&
      (typeof a.data?.parentId!=='string'||!componentIds.has(a.data.parentId)));
    return {doc_type:d.doc_type,uuid:d.uuid,components,pad_nets,non_component_attributes,
      wires:active.filter(a=>a.type==='WIRE').map(a=>({...a,
        attributes:attributesByParent.get(a.id)??[],
        lines:linesByGroup.get(a.id)??[]})),lines:active.filter(a=>a.type==='LINE'),
      nets:active.filter(a=>a.type==='NET'),polygons:active.filter(a=>a.type==='POLY')};
  });
  return {schema_version:1,kind:'jlceda-source-snapshot-observation',
    source:{bytes:bytes.length,sha256:sha(bytes)},documents,views,
    summary:{state:'observed-supported-subset',documents:documents.length,records,
      tombstones:documents.reduce((n,d)=>n+d.atoms.filter(a=>a.deleted).length,0),
      host_verification:'not-run',electrical_verification:'not-run',connectivity:'not-inferred'},
    limits:['Offline observation of distinct-ID rows only; repeated IDs/documents and collaborative history rejected.',
      'Empty payload tombstones retained; no winner selection, resurrection or history replay.',
      'Optional firstTicket is preserved as opaque safe-integer metadata; it does not authorize history replay or change identity/order.',
      'All atoms retained; views separate embedded libraries from page/PCB instances. No complete semantic/schema validation.',
      'PAD_NET keys decoded as source claims, not verified physical pad matches or electrical continuity.',
      'No project-wide coverage, manifest binding, module classification, geometry transforms, DRC or host acceptance.']};
}
