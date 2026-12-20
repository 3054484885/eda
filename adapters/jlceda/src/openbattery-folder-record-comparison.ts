/** Offline regression for observed OpenBattery EPRU-to-folder records. Never accepts a source witness. */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parseEnvelope} from './probe.js';

type Obj=Record<string,unknown>;
class ExactNumber {
  readonly decimal: string;
  constructor(source:string) {
    const match=/^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source);
    if(!match||source.length>256)throw Error('Unsupported JSON number token');
    const fraction=match[3]??'';
    const digits=(match[2]+fraction).replace(/^0+/,'');
    const coefficient=digits.replace(/0+$/,'');
    this.decimal=coefficient?`${match[1]}${coefficient}e${BigInt(match[4]??'0')-BigInt(fraction.length)+BigInt(digits.length-coefficient.length)}`:'0';
  }
}
const object=(v:unknown):v is Obj=>typeof v==='object'&&v!==null&&!Array.isArray(v)&&!(v instanceof ExactNumber);
const string=(v:unknown):v is string=>typeof v==='string'&&v.length>0;
const own=(o:Obj,k:string)=>Object.hasOwn(o,k);
const same=isDeepStrictEqual;
const ticket=(v:unknown)=>v instanceof ExactNumber&&/^(?:0|\d+e(?:0|[1-9]\d*))$/.test(v.decimal);
const opposite=(a:unknown,b:unknown)=>a instanceof ExactNumber&&b instanceof ExactNumber&&
  (a.decimal==='0'?b.decimal==='0':b.decimal===(a.decimal.startsWith('-')?a.decimal.slice(1):'-'+a.decimal));
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
function strictJson(text:string):unknown {
  // One standalone value, duplicate keys rejected by the adapter's strict parser.
  // The second pass preserves decimal semantics before JavaScript rounding.
  const value:unknown=JSON.parse(text,(_key,value:unknown,context?:{source?:string})=>{
    if(typeof value!=='number')return value;
    if(context?.source===undefined)throw Error('Runtime lacks lossless JSON number token support');
    return new ExactNumber(context.source);
  });
  parseEnvelope('{"ok":true,"value":'+text+'}');
  return value;
}

interface Row { key:string; type:string; id:string|null; shell:Obj; body:Obj; line:number }
interface Document {key:string; type:string; uuid:string; rows:Map<string,Row>}
type Role='schematic-page'|'pcb'|'schematic-collection';
const types={ 'schematic-page':['SCH_PAGE','DEVICE','SYMBOL','FOOTPRINT'], pcb:['PCB','DEVICE','SYMBOL','FOOTPRINT'], 'schematic-collection':['SCH'] } as const;
const library=new Set(['DEVICE','SYMBOL','FOOTPRINT']);
const knownCoordinateFields=new Set(['centerY','dotY1','dotY2','endY','referY','startY','y']);
const knownTicketTypes:Readonly<Record<string,readonly string[]>>={FOOTPRINT:['ACTIVE_LAYER'], PCB:['ACTIVE_LAYER','LAYER','META'], SCH:['META'], SCH_PAGE:['ATTR','TEXT']};
function parseDocuments(bytes:Buffer,label:string) {
  if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>16*1024*1024)throw Error(`${label}: source must be 1..16 MiB`);
  const lines=new TextDecoder('utf-8',{fatal:true}).decode(bytes).split('\n');
  if(lines.length>100001)throw Error(`${label}: line budget exceeded`);
  const docs=new Map<string,Document>(), uuids=new Set<string>();
  let doc:Document|undefined;
  for(const [index,raw] of lines.entries()) {
    const line=raw.endsWith('\r')?raw.slice(0,-1):raw;
    if(/^\s*$/.test(line))continue;
    const at=`${label}:${index+1}`;
    if(line.length>1024*1024)throw Error(`${at}: record exceeds line budget`);
    // Quoted shell strings may contain literal pipes. Locate the first unquoted pair.
    let sep=-1,quoted=false;
    for(let n=0;n<line.length;n++) {
      if(quoted&&line[n]==='\\'){n++;continue;}
      if(line[n]==='"')quoted=!quoted;
      else if(!quoted&&line[n]==='|'&&line[n+1]==='|'){sep=n;break;}
    }
    if(sep<0)throw Error(`${at}: missing shell separator`);
    const trailer=line.length>sep+2&&line.endsWith('|');
    if(!trailer&&index!==lines.length-1)throw Error(`${at}: missing interior row terminator`);
    const shell=strictJson(line.slice(0,sep)),body=strictJson(line.slice(sep+2,trailer?-1:undefined));
    if(!object(shell)||!object(body)||!string(shell.type)||
      Object.keys(shell).some(k=>!['type','id','ticket','client','firstTicket'].includes(k))||
      (own(shell,'ticket')&&!ticket(shell.ticket))||(own(shell,'firstTicket')&&!ticket(shell.firstTicket))||
      (own(shell,'client')&&!string(shell.client))||['EDIT_HEAD','DELETE_DOC','X_NET_GROUP','XNET_GROUP'].includes(shell.type))throw Error(`${at}: unsupported record`);
    if(shell.type==='DOCHEAD') {
      if(own(shell,'id')||!string(body.docType)||!string(body.uuid)||!string(body.client)||uuids.has(body.uuid))throw Error(`${at}: invalid or repeated document identity`);
      const key=JSON.stringify([body.docType,body.uuid]);
      doc={key,type:body.docType,uuid:body.uuid,rows:new Map()};
      docs.set(key,doc);uuids.add(doc.uuid);
    } else if(!doc||!string(shell.id)||!ticket(shell.ticket))throw Error(`${at}: record without document, ID or ticket`);
    if(!doc)throw Error(`${at}: record without document`);
    const id=shell.type==='DOCHEAD'?null:shell.id as string,key=JSON.stringify([shell.type,id]);
    if(doc.rows.has(key))throw Error(`${at}: repeated record key`);
    doc.rows.set(key,{key,type:shell.type,id,shell,body,line:index+1});
  }
  if(docs.size===0)throw Error(`${label}: no documents`);
  return docs;
}

interface Issue {code:string; role:Role; document_type:string; uuid:string; source_line?:number; local_line?:number; record_type?:string; record_id?:string|null; fields?:string[]}
function differences(before:Obj,after:Obj) {
  return [...new Set([...Object.keys(before),...Object.keys(after)])].sort().filter(k=>own(before,k)!==own(after,k)||!same(before[k],after[k]));
}
function oppositePoints(before:unknown,after:unknown):boolean {
  return Array.isArray(before)&&Array.isArray(after)&&before.length===after.length&&before.length>0&&before.every((p,i)=>{
    const q:unknown=after[i];
    return object(p)&&object(q)&&Object.keys(p).sort().join(',')==='x,y'&&Object.keys(q).sort().join(',')==='x,y'&&
      p.x instanceof ExactNumber&&same(p.x,q.x)&&opposite(p.y,q.y);
  });
}

export function compareOpenBatteryFolderRecords(sourceEpru:Buffer,folder:Readonly<Record<Role,Buffer>>) {
  if(!object(folder)||!same(Object.keys(folder).sort(),Object.keys(types).sort()))throw Error('Exactly the three named native folder roles are required');
  const upstream=parseDocuments(sourceEpru,'source EPRU');
  const observed=new Set<string>(),issues:Issue[]=[];
  const files=(Object.keys(types) as Role[]).map(role=>{
    const bytes=folder[role],docs=parseDocuments(bytes,role),primary=types[role][0];
    if([...docs.values()].filter(d=>d.type===primary).length!==1)throw Error(`${role}: exactly one primary document required`);
    const counts={documents:docs.size,records:0,whole_records_equal:0,ticket_collapses:0,axis_additions:0,y_coordinates_checked:0,point_arrays_checked:0};
    for(const doc of docs.values()) {
      const loc={role,document_type:doc.type,uuid:doc.uuid};
      counts.records+=doc.rows.size;
      if(doc.type!==primary&&!library.has(doc.type)||role==='schematic-collection'&&doc.type!==primary) {
        issues.push({code:'unexpected-document-role',...loc});continue;
      }
      const original=upstream.get(doc.key);
      if(!original){issues.push({code:'document-not-in-epru',...loc});continue;}
      observed.add(doc.key);
      const beforeKeys=[...original.rows.keys()],afterKeys=[...doc.rows.keys()];
      if(!same(beforeKeys,afterKeys))issues.push({code:'ordered-record-keys-differ',...loc});
      for(const before of original.rows.values())if(!doc.rows.has(before.key))issues.push({code:'missing-record',...loc,source_line:before.line,record_type:before.type,record_id:before.id});
      for(const after of doc.rows.values()) {
        const before=original.rows.get(after.key),at={...loc,local_line:after.line,record_type:after.type,record_id:after.id};
        if(!before){issues.push({code:'unexpected-record',...at});continue;}
        const both={...at,source_line:before.line};
        const shell=differences(before.shell,after.shell),body=differences(before.body,after.body);
        if(!shell.length&&!body.length)counts.whole_records_equal++;
        if(shell.length) {
          if(knownTicketTypes[doc.type]?.includes(after.type)&&same(shell,['firstTicket','ticket'])&&
            own(before.shell,'firstTicket')&&!own(after.shell,'firstTicket')&&same(before.shell.firstTicket,after.shell.ticket))counts.ticket_collapses++;
          else issues.push({code:'unmodeled-shell-change',...both,fields:shell});
        }
        const changed:string[]=[];
        const flip=after.type!=='DOCHEAD'&&(doc.type==='SYMBOL'||doc.type==='SCH_PAGE')&&!own(before.body,'yAxisDirection')&&after.body.yAxisDirection==='up';
        // An axis switch must also transform every supported coordinate that is present.
        // Checking changed fields alone would accept an unchanged nonzero coordinate.
        const fields=flip?[...new Set([...body,...Object.keys(before.body).filter(field=>
          (knownCoordinateFields.has(field)&&before.body[field] instanceof ExactNumber)||after.type==='POLY'&&field==='points'&&Array.isArray(before.body[field]))])]:body;
        for(const field of fields) {
          if(flip&&field==='yAxisDirection')counts.axis_additions++;
          else if(flip&&knownCoordinateFields.has(field)&&opposite(before.body[field],after.body[field]))counts.y_coordinates_checked++;
          else if(flip&&after.type==='POLY'&&field==='points'&&oppositePoints(before.body[field],after.body[field]))counts.point_arrays_checked++;
          else changed.push(field);
        }
        if(changed.length)issues.push({code:'unmodeled-payload-change',...both,fields:changed});
      }
    }
    return {role,sha256:sha(bytes),bytes:bytes.length,...counts};
  });
  const omitted=new Map<string,number>();
  for(const doc of upstream.values())if(!observed.has(doc.key))omitted.set(doc.type,(omitted.get(doc.type)??0)+1);
  return {
    schema_version:1,kind:'openbattery-folder-record-comparison',
    status:issues.length?'record-differences':'compared-records-match-observed-rules',
    source:{sha256:sha(sourceEpru),bytes:sourceEpru.length,documents:upstream.size},files,issues,
    upstream_documents_outside_compared_files:Object.fromEntries([...omitted.entries()].sort(([a],[b])=>a.localeCompare(b))),
    retention:{manifest_config:'not-compared',archive_resources:'not-compared',library_dependency_closure:'not-verified'},
    source_revision_witness:'blocked',engineering_verified:false,
  } as const;
}
