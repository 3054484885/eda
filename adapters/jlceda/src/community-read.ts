/** Public Professional server reads. No credentials, retries, clone or writes. */
import {createHash} from 'node:crypto';
import {parseEnvelope} from './probe.js';

export const PUBLIC_READ_LIMIT = 4 * 1024 * 1024;
const uuid = /^[a-f0-9]{32}$/;
const categories = ['schematics','schs','pcbs','panels','symbols','footprints','devices','blobs'] as const;
type Role = 'project'|'tickets'|'document';
export interface PublicReadRequest {project_uuid:string; document_uuid:string;}
export interface HttpBytes {status:number; bytes:Uint8Array;}
export type PublicGetter = (url:string,projectUuid:string)=>Promise<HttpBytes>;
export interface PublicObservation {
  role:Role; url:string; started_at:string; finished_at:string;
  http_status:number|null; body_bytes:number|null; body_sha256:string|null;
  body_base64:string|null; error:string|null;
}
export interface PublicReadReport {
  schema_version:1; operation:'jlceda-public-project-read';
  project_uuid:string; document_uuid:string;
  state:'document-response-candidate'|'authentication-required'|'access-denied'|'error';
  observations:PublicObservation[];
  manifest_counts:Record<string,number>|null;
  document_kind:'schs'|'pcbs'|'panels'|null;
  error:string|null;
  native_content_verified:false; complete_project_verified:false;
  host_verification:'not-run'; electrical_verification:'not-run';
}
const object=(v:unknown):v is Record<string,unknown> => v!==null && typeof v==='object' && !Array.isArray(v);
const counter=(v:unknown):v is number => typeof v==='number' && Number.isSafeInteger(v) && v>=0;
export function checkPublicReadRequest(r:PublicReadRequest):void {
  if (!object(r) || Object.keys(r).sort().join(',')!=='document_uuid,project_uuid' ||
      typeof r.project_uuid!=='string' || !uuid.test(r.project_uuid) ||
      typeof r.document_uuid!=='string' || !uuid.test(r.document_uuid)) throw new Error('Exact lowercase project/document UUIDs required');
}

/** Abort covers both headers and streamed body. Redirects never forward to another origin. */
export const getPublicBytes:PublicGetter = async(url,projectUuid)=>{
  const u=new URL(url);
  if (!uuid.test(projectUuid)||u.origin!=='https://pro.lceda.cn' || u.username || u.password || u.hash ||
      !((u.pathname===`/api/v4/projects/${projectUuid}`&&!u.search)||
        (u.pathname===`/api/projects/${projectUuid}/ticket`&&u.search==='?g_ticket=-1')||
        (/^\/api\/v2\/documents\/[a-f0-9]{32}$/.test(u.pathname)&&!u.search))) throw new Error('Only fixed official public read routes allowed');
  const control=new AbortController(),timer=setTimeout(()=>control.abort(),30000);
  try {
    const response=await fetch(u,{method:'GET',redirect:'error',credentials:'omit',signal:control.signal,headers:{Accept:'application/json',path:projectUuid}});
    const reader=response.body?.getReader();
    if (!reader) throw new Error('Missing HTTP body');
    const chunks:Uint8Array[]=[];let count=0;
    try {for(;;){const item=await reader.read();if(item.done)break;count+=item.value.byteLength;if(count>PUBLIC_READ_LIMIT)throw new Error('Public response exceeds 4 MiB');chunks.push(item.value);}}
    finally {await reader.cancel().catch(()=>{});reader.releaseLock();}
    return {status:response.status,bytes:Buffer.concat(chunks,count)};
  } finally {clearTimeout(timer);}
};

export async function readPublicProject(input:PublicReadRequest,get:PublicGetter=getPublicBytes):Promise<PublicReadReport> {
  checkPublicReadRequest(input);
  // Callers retain their object during awaits. Bind URLs, headers and the report
  // to one validated primitive snapshot, never to later caller mutations.
  const request:PublicReadRequest={...input};
  checkPublicReadRequest(request);
  const r:PublicReadReport={schema_version:1,operation:'jlceda-public-project-read',...request,state:'error',observations:[],manifest_counts:null,document_kind:null,error:null,native_content_verified:false,complete_project_verified:false,host_verification:'not-run',electrical_verification:'not-run'};
  const fail=(state:PublicReadReport['state'],message:string):never=>{r.state=state;throw new Error(message);};
  async function read(role:Role,url:string):Promise<Record<string,unknown>> {
    const observation:PublicObservation={role,url,started_at:new Date().toISOString(),finished_at:'',http_status:null,body_bytes:null,body_sha256:null,body_base64:null,error:null};
    r.observations.push(observation);
    try {
      const raw=await get(url,request.project_uuid);
      if (!Number.isInteger(raw.status)||raw.status<100||raw.status>599||!(raw.bytes instanceof Uint8Array)) throw new Error('Malformed HTTP observation');
      observation.http_status=raw.status;
      if (raw.bytes.byteLength>PUBLIC_READ_LIMIT) throw new Error('Public response exceeds 4 MiB');
      const bytes=Buffer.from(raw.bytes);
      observation.body_bytes=bytes.length;observation.body_sha256=createHash('sha256').update(bytes).digest('hex');observation.body_base64=bytes.toString('base64');
      if(raw.status===401)fail('authentication-required','HTTP authentication required');
      if(raw.status===403)fail('access-denied','HTTP access denied');
      if(raw.status!==200)throw new Error(`HTTP status ${raw.status}`);
      const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      // Check standalone syntax before wrapping for the shared strict walker.
      // Otherwise a trailing member could be smuggled into the outer envelope.
      JSON.parse(text);
      const envelope=parseEnvelope('{"ok":true,"value":'+text+'}');
      if(!object(envelope)||typeof envelope.success!=='boolean'||!counter(envelope.code)) throw new Error('Explicit boolean success and integer code required');
      if(envelope.success===false){
        if(envelope.code===401)fail('authentication-required','Application authentication required (code 401)');
        if(envelope.code===403)fail('access-denied','Application access denied (code 403)');
        throw new Error(`Application failure code ${envelope.code}`);
      }
      if(envelope.code!==0||!object(envelope.result))throw new Error('Successful application response requires code 0 and object result');
      return envelope.result;
    } catch(e:unknown){observation.error=e instanceof Error?e.message:String(e);throw e;}
    finally{observation.finished_at=new Date().toISOString();}
  }
  try {
    const p=request.project_uuid,d=request.document_uuid,base='https://pro.lceda.cn';
    const project=await read('project',`${base}/api/v4/projects/${p}`);
    if(project.uuid!==p||project.public!==true||project.origin!=='pro'||!counter(project.g_ticket)||!counter(project.ticket))throw new Error('Public Professional project identity/version missing or mismatched');
    const tickets=await read('tickets',`${base}/api/projects/${p}/ticket?g_ticket=-1`);
    if(tickets.project_uuid!==p||tickets.g_ticket!==project.g_ticket||tickets.ticket!==project.ticket)throw new Error('Project/ticket identity or version drift');
    const counts:Record<string,number>={};
    for(const category of categories){
      const values=tickets[category];
      if(!object(values))throw new Error(`Missing ticket category ${category}; unknown is not empty`);
      for(const [id,ticket] of Object.entries(values)){
        if(!(category==='blobs'?/^[a-f0-9]{64}$/:uuid).test(id)||!counter(ticket))throw new Error(`Invalid ${category} identity/ticket`);
      }
      counts[category]=Object.keys(values).length;
    }
    r.manifest_counts=counts;
    const matches=(['schs','pcbs','panels'] as const).filter(k=>Object.hasOwn(tickets[k] as object,d));
    if(matches.length!==1)throw new Error('Requested document must occur in exactly one native document category');
    r.document_kind=matches[0]!;
    const document=await read('document',`${base}/api/v2/documents/${d}`);
    if(document.uuid!==d || (Object.hasOwn(document,'project_uuid')&&document.project_uuid!==p))throw new Error('Document identity missing or mismatched');
    r.state='document-response-candidate';
    // Metadata identity is not proof of native content, dependency closure or host persistence.
  } catch(e:unknown){r.error=e instanceof Error?e.message:String(e);}
  return r;
}
