/** Read-only library row comparison. Never chooses a winner in edit history. */
import {createHash} from 'node:crypto';
import {parseEnvelope} from './probe.js';

type Obj=Record<string,unknown>;
const object=(v:unknown):v is Obj=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const canonical=(v:unknown):string=>JSON.stringify(v!==null&&typeof v==='object'
  ?Array.isArray(v)?v.map(x=>JSON.parse(canonical(x))):Object.fromEntries(Object.keys(v).sort().map(k=>[k,JSON.parse(canonical((v as Obj)[k]))])):v);
const parse=(s:string):unknown=>{JSON.parse(s);return parseEnvelope('{"ok":true,"value":'+s+'}');};
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/.test(v);

/** Compare one explicitly selected SYMBOL/FOOTPRINT in two original sources.
 * Identical repeated rows collapse; any changed payload or shell is unsupported.
 * This is content evidence only, not a device association, pin-pad map or DRC. */
export function compareLibrarySources(source:string,target:string,binding:{docType:'SYMBOL'|'FOOTPRINT';sourceUuid:string;targetUuid:string}) {
  if(!object(binding)||Object.keys(binding).sort().join(',')!=='docType,sourceUuid,targetUuid'||
    !['SYMBOL','FOOTPRINT'].includes(binding.docType)||!uuid(binding.sourceUuid)||!uuid(binding.targetUuid))throw Error('Explicit library source binding required');
  const capture=(text:string,selectedUuid:string)=>{
    if(typeof text!=='string'||!text.length||Buffer.byteLength(text)>16*1024*1024||text.includes('\uFFFD'))throw Error('Bounded lossless UTF-8 source required');
    const lines=text.replace(/^\uFEFF/,'').split('\n');
    if(lines.length>100001)throw Error('Library source row budget exceeded');
    const rows=new Map<string,{type:string;id:string;shell:Obj;data:Obj;lines:number[]}>();
    const headers:Array<{line:number;shell:Obj;data:Obj}>=[];
    let active=false,seenHeader=false;
    for(const [index,raw] of lines.entries()){
      const line=raw.endsWith('\r')?raw.slice(0,-1):raw;
      if(!line.trim())continue;
      if(Buffer.byteLength(line)>1024*1024||(!line.endsWith('|')&&index!==lines.length-1))throw Error('Invalid library row framing');
      const value=line.endsWith('|')?line.slice(0,-1):line,sep=value.indexOf('||');
      if(sep<0)throw Error('Library row separator missing');
      const shell=parse(value.slice(0,sep)),payload=value.slice(sep+2);
      if(!object(shell)||typeof shell.type!=='string'||!shell.type||
        Object.keys(shell).some(k=>!['type','id','ticket','client','firstTicket'].includes(k))||
        !Number.isSafeInteger(shell.ticket)||(shell.ticket as number)<0||
        (Object.hasOwn(shell,'firstTicket')&&(!Number.isSafeInteger(shell.firstTicket)||(shell.firstTicket as number)<0))||
        (Object.hasOwn(shell,'client')&&(typeof shell.client!=='string'||!shell.client)))throw Error('Unsupported library shell');
      if(['EDIT_HEAD','DELETE_DOC','X_NET_GROUP','XNET_GROUP'].includes(shell.type))throw Error('Library edit control unsupported');
      if(!payload)throw Error('Library deletion/history unsupported');
      const data=parse(payload);if(!object(data))throw Error('Library object payload required');
      if(shell.type==='DOCHEAD'){
        if(Object.hasOwn(shell,'id')||Object.hasOwn(shell,'firstTicket')||!uuid(data.uuid)||typeof data.docType!=='string'||!data.docType||
          typeof data.client!=='string'||!data.client)throw Error('Library header identity invalid');
        if(data.uuid===selectedUuid&&data.docType!==binding.docType)throw Error('Library UUID document type collision');
        active=data.uuid===selectedUuid&&data.docType===binding.docType;seenHeader=true;
        if(active){
          if(Object.keys(data).some(k=>!['docType','uuid','client','updateTime','version','editVersion','user'].includes(k))||
            (Object.hasOwn(data,'updateTime')&&(!Number.isSafeInteger(data.updateTime)||(data.updateTime as number)<0))||
            typeof data.version!=='string'||!data.version||typeof data.editVersion!=='string'||!data.editVersion||!object(data.user))throw Error('Unsupported selected header metadata');
          headers.push({line:index+1,shell,data});
        }
        continue;
      }
      if(!seenHeader)throw Error('Library row precedes document header');
      if(typeof shell.id!=='string'||!shell.id)throw Error('Library row identity missing');
      if(!active)continue;
      // IDs are not decoded, renamed or conflated across types. Preserve all
      // non-ticket shell fields, including client and firstTicket, in comparison.
      const {ticket:_ticket,...kept}=shell,existing=rows.get(shell.id);
      if(existing){
        if(canonical(existing.shell)!==canonical(kept)||canonical(existing.data)!==canonical(data))throw Error('Conflicting repeated library row; history replay unsupported');
        existing.lines.push(index+1);
      }else rows.set(shell.id,{type:shell.type,id:shell.id,shell:kept,data,lines:[index+1]});
    }
    if(!headers.length||!rows.size)throw Error('Selected library document missing or empty');
    const versions=[...new Set(headers.map(h=>h.data.version))].sort();
    if(versions.length!==1)throw Error('Multiple selected library revisions unsupported');
    const content=[...rows.values()].map(({shell,data})=>({shell,data})).sort((a,b)=>{
      const left=canonical(a.shell),right=canonical(b.shell);return left<right?-1:left>right?1:0;
    });
    return {sha256:sha(text),bytes:Buffer.byteLength(text),headers,versions,rows:[...rows.values()],
      identical_duplicate_rows:[...rows.values()].reduce((sum,row)=>sum+row.lines.length-1,0),
      row_content_sha256:sha(canonical(content)),content};
  };
  const before=capture(source,binding.sourceUuid),after=capture(target,binding.targetUuid);
  const rowsMatched=canonical(before.content)===canonical(after.content),revisionMatched=canonical(before.versions)===canonical(after.versions);
  return {schema_version:1,kind:'jlceda-library-source-comparison',binding:{...binding},
    status:rowsMatched&&revisionMatched?'selected-library-rows-matched':'selected-library-rows-differ',
    rows_matched:rowsMatched,revision_matched:revisionMatched,source:before,target:after,
    excluded_header_fields:['uuid','client','updateTime','editVersion','user','ticket'],
    engineering_verified:false,device_association_verified:false,content_equivalence_verified:false,
    limits:['Only explicitly selected library rows compared; identical duplicate records collapsed, conflicting edits and tombstones rejected.',
      'DOCHEAD UUID binding and revision checked; provenance differences retained but not compared as geometry.',
      'No full primitive schema validation, active history replay, device association, physical pin-pad map, persistence or DRC proof.']};
}
