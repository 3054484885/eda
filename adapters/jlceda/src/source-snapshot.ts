/** Conservative, offline source observation. No log arbitration or electrical inference. */
import { createHash } from 'node:crypto';
import { parseStrictJson } from './probe.js';

type ObjectValue = Record<string, unknown>;
export interface SourceAtom { line: number; type: string; id: string; ticket: number; shell: ObjectValue; deleted: boolean; data: ObjectValue | null }
export interface SourceDocument { doc_type: string; uuid: string; header: ObjectValue; shell: ObjectValue; start_line: number; atoms: SourceAtom[] }
const object = (v: unknown): v is ObjectValue => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonempty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// Canonicalize JSON-array keys conservatively, rejecting equivalent encodings even
// when a vendor version might keep them separate. Do not reinterpret ordinary IDs.
function key(id: string): string {
  if (!id.startsWith('[')) return 'literal:'+id;
  const decoded = parseStrictJson(id);
  if (!Array.isArray(decoded)) throw new Error('Array ID required');
  return 'array:'+JSON.stringify(decoded);
}

export function observeSource(bytes: Buffer) {
  if (bytes.length === 0 || bytes.length > 16*1024*1024) throw new Error('Source must be 1..16 MiB');
  return parseSource(bytes,100000);
}

function parseSource(bytes:Buffer,maxRecords:number,digest?:string) {
  const text = new TextDecoder('utf-8', {fatal:true}).decode(bytes).replace(/^\uFEFF/,'');
  const documents: SourceDocument[] = [], identities = new Set<string>();
  let current: SourceDocument | undefined, ids = new Set<string>(), records = 0;
  let offset=0, lineNumber=0;
  while(offset<text.length) {
    const start=offset, lf=text.indexOf('\n',start), end=lf<0?text.length:lf;
    offset=lf<0?end:end+1;
    lineNumber++;
    const line=text.slice(start,end-(text[end-1]==='\r'?1:0));
    if (line.trim() === '') continue;
    if (++records > maxRecords) throw new Error(`Source exceeds ${maxRecords} records`);
    const separator=line.indexOf('||');
    if (separator < 0) throw new Error('Missing shell separator at line '+lineNumber);
    // The separator's second pipe is not the row trailer. A final tombstone
    // may end at that separator, but interior records still need a trailer.
    const hasTrailer=line.length>separator+2 && line.endsWith('|');
    if (!hasTrailer && lf!==-1) throw new Error('Missing row terminator at line '+lineNumber);
    const shell=parseStrictJson(line.slice(0,separator)), payload=line.slice(separator+2,hasTrailer?-1:undefined);
    if (!object(shell) || !nonempty(shell.type)) throw new Error('Invalid row shell');
    if (Object.keys(shell).some(k => !['type','id','ticket','client','firstTicket'].includes(k))) {
      throw new Error('Unsupported shell state (including pend/revoke) at line '+lineNumber);
    }
    if (Object.hasOwn(shell,'client') && !nonempty(shell.client)) throw new Error('Invalid shell client');
    if (Object.hasOwn(shell,'ticket') && (!Number.isSafeInteger(shell.ticket) || (shell.ticket as number)<0)) throw new Error('Invalid ticket');
    if (Object.hasOwn(shell,'firstTicket') && (!Number.isSafeInteger(shell.firstTicket) || (shell.firstTicket as number)<0)) throw new Error('Invalid firstTicket metadata');
    if (['EDIT_HEAD','DELETE_DOC','X_NET_GROUP','XNET_GROUP'].includes(shell.type)) throw new Error('Unsupported history/control atom '+shell.type);
    if (shell.type === 'DOCHEAD') {
      if (Object.hasOwn(shell,'id') || !payload) throw new Error('Invalid DOCHEAD shell/payload');
      const header=parseStrictJson(payload);
      if (!object(header) || !nonempty(header.docType) || !nonempty(header.uuid) || !nonempty(header.client)) throw new Error('Invalid document identity');
      // UUID repetition is ambiguous even across different document types.
      if (identities.has(header.uuid)) throw new Error('Repeated document UUID; log replay unsupported');
      identities.add(header.uuid);
      current={doc_type:header.docType,uuid:header.uuid,header,shell,start_line:lineNumber,atoms:[]};
      documents.push(current); ids=new Set<string>();
      continue;
    }
    if (!current || !nonempty(shell.id) || !Number.isSafeInteger(shell.ticket)) throw new Error('Atom requires document, ID and ticket');
    const normalized=key(shell.id);
    if (ids.has(normalized)) throw new Error('Repeated atom ID; log replay unsupported at line '+lineNumber);
    ids.add(normalized);
    const data=payload==='' ? null : parseStrictJson(payload);
    if (data!==null && !object(data)) throw new Error('Atom payload must be object or empty tombstone');
    if (payload!=='' && data===null) throw new Error('JSON null is not an empty tombstone');
    current.atoms.push({line:lineNumber,type:shell.type,id:shell.id,ticket:shell.ticket as number,shell,deleted:payload==='',data});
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
      const decoded=parseStrictJson(a.id);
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
    source:{bytes:bytes.length,sha256:digest??sha(bytes)},documents,views,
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

/** Byte cap used only by the explicitly separate same-board diagnostic. */
export const DIAGNOSTIC_PCB_MAX_BYTES=40*1024*1024;
const DIAGNOSTIC_PCB_MAX_RECORDS=250000;
const diagnosticEmbeddedTypes=new Set(['SYMBOL','FOOTPRINT','DEVICE','FONT']);

export interface DiagnosticPcbBinding {
  uuid:string;
  title:string;
  board:string;
  parent:string;
  sha256?:string;
}

function diagnosticPcbDigest(bytes:Buffer,expected:DiagnosticPcbBinding):string {
  if(bytes.length===0||bytes.length>DIAGNOSTIC_PCB_MAX_BYTES) throw new Error('Diagnostic PCB must be 1..40 MiB');
  if(!nonempty(expected.uuid)||!nonempty(expected.title)||!nonempty(expected.board)||typeof expected.parent!=='string') {
    throw new Error('Invalid diagnostic PCB manifest identity');
  }
  const digest=sha(bytes);
  if(expected.sha256!==undefined&&digest!==expected.sha256) throw new Error('Diagnostic PCB digest mismatch');
  return digest;
}

/** Observe strict source rows only for a pinned, manifest-bound diagnostic PCB. */
export function observeDiagnosticPcbSource(bytes:Buffer,expected:DiagnosticPcbBinding&{sha256:string}):ReturnType<typeof observeSource> {
  if(typeof expected.sha256!=='string'||!/^[a-f0-9]{64}$/.test(expected.sha256)) throw new Error('Diagnostic PCB requires a SHA-256 digest');
  const digest=diagnosticPcbDigest(bytes,expected);
  const observation=parseSource(bytes,DIAGNOSTIC_PCB_MAX_RECORDS,digest);
  const boards=observation.documents.filter(document=>document.doc_type==='PCB');
  const board=boards[0];
  if(boards.length!==1||!board||board.uuid!==expected.uuid) throw new Error('Diagnostic PCB DOCHEAD mismatch');
  for(const document of observation.documents) {
    if(document.doc_type!=='PCB'&&!diagnosticEmbeddedTypes.has(document.doc_type)) {
      throw new Error('Unexpected document in diagnostic PCB: '+document.doc_type);
    }
  }
  const meta=board.atoms.filter(atom=>atom.type==='META'||atom.id==='META');
  const declaration=meta[0];
  if(meta.length!==1||declaration?.type!=='META'||declaration.id!=='META'||!declaration.data||
    declaration.data.title!==expected.title||declaration.data.board!==expected.board||declaration.data.parent!==expected.parent) {
    throw new Error('Diagnostic PCB META mismatch');
  }
  return observation;
}

/** Bind the sole PCB identity to caller-selected manifest fields. Opaque PCB
 * atoms are not interpreted, and this result is not a source observation. */
export function observeDiagnosticPcbIdentity(bytes:Buffer, expected:DiagnosticPcbBinding) {
  const digest=diagnosticPcbDigest(bytes,expected);
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,'');
  const seen=new Set<string>();
  const allowedShell=['type','id','ticket','client','firstTicket'];
  const unsupportedShell=['EDIT_HEAD','DELETE_DOC','X_NET_GROUP','XNET_GROUP'];
  let offset=0,line=0,records=0,headLine=0,metaLine=0,pcb=false;
  while(offset<text.length) {
    const start=offset, lf=text.indexOf('\n',offset);
    const end=lf===-1?text.length:lf;
    offset=lf===-1?text.length:lf+1;
    ++line;
    const row=text.slice(start,end-(text[end-1]==='\r'?1:0));
    if(row.trim()==='') continue;
    if(++records>DIAGNOSTIC_PCB_MAX_RECORDS) throw new Error('Diagnostic PCB exceeds 250000 records');
    const separator=row.indexOf('||');
    if(separator<1||separator>4096) throw new Error('Invalid diagnostic PCB row envelope at line '+line);
    const trailer=row.length>separator+2&&row.endsWith('|');
    if(!trailer&&lf!==-1) throw new Error('Missing diagnostic PCB row terminator at line '+line);
    const shell=parseStrictJson(row.slice(0,separator));
    if(!object(shell)||!nonempty(shell.type)||unsupportedShell.includes(shell.type)||
       Object.keys(shell).some(k=>!allowedShell.includes(k))||
       (Object.hasOwn(shell,'client')&&!nonempty(shell.client))||
       (Object.hasOwn(shell,'ticket')&&(!Number.isSafeInteger(shell.ticket)||(shell.ticket as number)<0))||
       (Object.hasOwn(shell,'firstTicket')&&(!Number.isSafeInteger(shell.firstTicket)||(shell.firstTicket as number)<0))) {
      throw new Error('Invalid diagnostic PCB shell at line '+line);
    }
    if(shell.type!=='DOCHEAD'&&(!seen.size||!nonempty(shell.id)||!Number.isSafeInteger(shell.ticket))) {
      throw new Error('Diagnostic PCB atom requires document, ID and ticket at line '+line);
    }
    if(shell.type!=='DOCHEAD'&&!(pcb&&(shell.type==='META'||shell.id==='META'))) continue;
    if(row.length-separator>64*1024) throw new Error('Diagnostic PCB identity row exceeds 64 KiB');
    const body=parseStrictJson(row.slice(separator+2,trailer?-1:undefined));
    if(!object(body)) throw new Error('Invalid diagnostic PCB identity payload at line '+line);
    if(shell.type==='DOCHEAD') {
      if(Object.hasOwn(shell,'id')||!nonempty(body.docType)||!nonempty(body.uuid)||!nonempty(body.client)||seen.has(body.uuid)) {
        throw new Error('Invalid or duplicate diagnostic PCB DOCHEAD at line '+line);
      }
      seen.add(body.uuid);
      pcb=body.docType==='PCB';
      if(pcb) {
        if(headLine||body.uuid!==expected.uuid) throw new Error('Diagnostic PCB DOCHEAD mismatch');
        headLine=line;
      } else if(!diagnosticEmbeddedTypes.has(body.docType)) throw new Error('Unexpected document in diagnostic PCB: '+body.docType);
      continue;
    }
    if(metaLine||shell.type!=='META'||shell.id!=='META'||body.title!==expected.title||
       body.board!==expected.board||body.parent!==expected.parent) throw new Error('Diagnostic PCB META mismatch');
    metaLine=line;
  }
  if(!headLine||!metaLine) throw new Error('Missing diagnostic PCB DOCHEAD or META');
  return {kind:'jlceda-diagnostic-pcb-identity' as const,source:{bytes:bytes.length,sha256:digest},
    head_line:headLine,meta_line:metaLine,records,pcb_semantics:'not-run' as const};
}
