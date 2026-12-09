/** Official community detail observations and candidate editor identities, never native content. */
import {createHash} from 'node:crypto';
import {parseEnvelope} from './probe.js';
import type {HttpBytes, PublicReadRequest} from './community-read.js';

const limit=4*1024*1024, uuid=/^[a-f0-9]{32}$/;
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const text=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=512&&!/[\u0000-\u001f\u007f]/u.test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{16}(?:[a-f0-9]{16})?$/.test(v);
export interface ProjectLinksRequest {community_uuid:string; path:string;}
export interface LinkObservation {
  role:'detail'|'images';url:string;started_at:string;finished_at:string;
  http_status:number|null;body_bytes:number|null;body_sha256:string|null;body_base64:string|null;error:string|null;
}
export interface NativeLinkCandidate {
  document_id:string;kind:'schs'|'pcbs'|'panels';source_pointer:string;
  editor_url:string;reader_request:PublicReadRequest|null;
  reader_compatibility:'compatible-identity-shape'|'unsupported-document-id';
}
export interface ProjectLinksReport {
  schema_version:1;operation:'oshwhub-project-links';request:ProjectLinksRequest;
  state:'link-candidates'|'unresolved'|'authentication-required'|'access-denied'|'rate-limited'|'error';
  error:string|null;observations:LinkObservation[];origin:string|null;
  declared_license:{state:'unknown'|'declared';literal:string|null};
  links:NativeLinkCandidate[];
  mapping_profile:'oshwhub-editor-links-20261210-v1';
  native_content_verified:false;complete_project_verified:false;
  pcb_layers:'unknown';electrical_verification:'not-run';host_verification:'not-run';
}
export type ProjectLinksGetter=(url:string,communityUuid:string)=>Promise<HttpBytes>;
export function checkProjectLinksRequest(r:ProjectLinksRequest):void {
  if(!object(r)||Object.keys(r).sort().join(',')!=='community_uuid,path'||
     typeof r.community_uuid!=='string'||!uuid.test(r.community_uuid)||
     typeof r.path!=='string'||!(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,255}$/).test(r.path))
    throw new Error('Exact community UUID and two-segment community path required');
}
export const getProjectLinksBytes:ProjectLinksGetter=async(url,communityUuid)=>{
  const u=new URL(url);
  if(!uuid.test(communityUuid)||u.origin!=='https://oshwhub.com'||u.username||u.password||u.search||u.hash||
     ![`/api/project/${communityUuid}`,`/api/project/${communityUuid}/proImages`].includes(u.pathname))
    throw new Error('Only fixed official detail/image read routes allowed');
  const control=new AbortController(),timer=setTimeout(()=>control.abort(),30000);
  try {
    const response=await fetch(u,{method:'GET',credentials:'omit',redirect:'error',signal:control.signal,headers:{Accept:'application/json'}});
    const reader=response.body?.getReader();if(!reader)throw new Error('Missing HTTP body');
    const chunks:Uint8Array[]=[];let count=0;
    try{for(;;){const item=await reader.read();if(item.done)break;count+=item.value.byteLength;if(count>limit)throw new Error('Response exceeds 4 MiB');chunks.push(item.value);}}
    finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    return {status:response.status,bytes:Buffer.concat(chunks,count)};
  } finally{clearTimeout(timer);}
};

export async function observeProjectLinks(input:ProjectLinksRequest,get:ProjectLinksGetter=getProjectLinksBytes):Promise<ProjectLinksReport>{
  checkProjectLinksRequest(input);
  const request={...input};
  const r:ProjectLinksReport={schema_version:1,operation:'oshwhub-project-links',request:{...request},state:'error',error:null,observations:[],origin:null,
    declared_license:{state:'unknown',literal:null},links:[],mapping_profile:'oshwhub-editor-links-20261210-v1',native_content_verified:false,complete_project_verified:false,
    pcb_layers:'unknown',electrical_verification:'not-run',host_verification:'not-run'};
  const stop=(state:ProjectLinksReport['state'],message:string):never=>{r.state=state;throw new Error(message);};
  async function read(role:LinkObservation['role']):Promise<Record<string,unknown>>{
    const url=`https://oshwhub.com/api/project/${request.community_uuid}${role==='images'?'/proImages':''}`;
    const o:LinkObservation={role,url,started_at:new Date().toISOString(),finished_at:'',http_status:null,body_bytes:null,body_sha256:null,body_base64:null,error:null};r.observations.push(o);
    try{
      const raw=await get(url,request.community_uuid);
      if(!Number.isInteger(raw.status)||raw.status<100||raw.status>599||!(raw.bytes instanceof Uint8Array))throw new Error('Malformed HTTP observation');
      o.http_status=raw.status;if(raw.bytes.byteLength>limit)throw new Error('Response exceeds 4 MiB');
      const bytes=Buffer.from(raw.bytes);o.body_bytes=bytes.length;o.body_sha256=createHash('sha256').update(bytes).digest('hex');o.body_base64=bytes.toString('base64');
      if(raw.status===401)stop('authentication-required','HTTP authentication required');
      if(raw.status===403)stop('access-denied','HTTP access denied');
      if(raw.status===429)stop('rate-limited','HTTP rate limited');
      if(raw.status!==200)throw new Error(`HTTP status ${raw.status}`);
      const decoded=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      let depth=0,quoted=false,escaped=false;
      for(const ch of decoded){if(quoted){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')quoted=false;}
        else if(ch==='"')quoted=true;else if(ch==='{'||ch==='['){if(++depth>64)throw new Error('JSON nesting exceeds 64');}else if(ch==='}'||ch===']')depth--;}
      JSON.parse(decoded);
      const e=parseEnvelope('{"ok":true,"value":'+decoded+'}');
      if(!object(e)||typeof e.success!=='boolean'||!Number.isSafeInteger(e.code)||Number(e.code)<0)throw new Error('Explicit success and integer code required');
      if(!e.success){
        if(e.code===401)stop('authentication-required','Application authentication required');
        if(e.code===403)stop('access-denied','Application access denied');
        if(e.code===100001||e.code===429)stop('rate-limited','Application rate limited');
        throw new Error(`Application failure code ${e.code}`);
      }
      if(e.code!==0||!object(e.result))throw new Error('Successful response requires code 0 and object result');return e.result;
    }catch(e:unknown){o.error=e instanceof Error?e.message:String(e);throw e;}finally{o.finished_at=new Date().toISOString();}
  }
  try{
    const detail=await read('detail');
    if(detail.uuid!==request.community_uuid||detail.path!==request.path||detail.public!==true||detail.publish!==true||!text(detail.origin))
      throw new Error('Published public detail identity/path/origin missing or mismatched');
    r.origin=detail.origin;
    if(Object.hasOwn(detail,'license')&&detail.license!==null&&detail.license!==''){
      if(!text(detail.license))throw new Error('Malformed declared license');
      r.declared_license={state:'declared',literal:detail.license};
    }
    if(detail.origin!=='pro')stop('unresolved','Professional origin not established; no image or native read');
    const images=await read('images');
    const lists=['boards','out_schematics','out_pcbs','panels'] as const;
    for(const k of lists)if(!Array.isArray(images[k])||(images[k] as unknown[]).length>256)throw new Error(`Missing or oversized image category ${k}; unknown is not empty`);
    const links:NativeLinkCandidate[]=[],seen=new Set<string>();
    const add=(value:unknown,kind:NativeLinkCandidate['kind'],pointer:string):void=>{
      if(!id(value))throw new Error('Unsupported or missing image document identity');
      if(seen.has(value))throw new Error('Ambiguous repeated document identity');seen.add(value);
      if(links.length>=1024)throw new Error('Too many linked documents');
      links.push({document_id:value,kind,source_pointer:pointer,editor_url:`https://pro.lceda.cn/editor#id=${request.community_uuid},tab=*${value}`,
        reader_request:uuid.test(value)?{project_uuid:request.community_uuid,document_uuid:value}:null,
        reader_compatibility:uuid.test(value)?'compatible-identity-shape':'unsupported-document-id'});
    };
    const schematic=(s:unknown,pointer:string):void=>{
      if(!object(s)||!id(s.uuid)||!Array.isArray(s.documents)||s.documents.length>256)throw new Error('Explicit schematic and document list required');
      for(const [i,d]of s.documents.entries()){
        if(!object(d)||d.schematic_uuid!==s.uuid)throw new Error('Schematic/document parent mismatch');
        add(d.uuid,'schs',`${pointer}/documents/${i}/uuid`);
      }
    };
    for(const [i,b]of (images.boards as unknown[]).entries()){
      if(!object(b))throw new Error('Malformed board');
      // Null or absent branches stay outside this profile; no fabricated document IDs.
      if(b.schematic!==null&&b.schematic!==undefined){
        if(!object(b.schematic)||b.sch!==b.schematic.uuid)throw new Error('Board/schematic identity mismatch');
        schematic(b.schematic,`/result/boards/${i}/schematic`);
      }else if(b.sch!==null&&b.sch!==undefined&&b.sch!=='')throw new Error('Board schematic reference without metadata');
      if(b.pcb_info!==null&&b.pcb_info!==undefined){
        if(!object(b.pcb_info)||b.pcb!==b.pcb_info.uuid)throw new Error('Board/PCB identity mismatch');
        add(b.pcb_info.uuid,'pcbs',`/result/boards/${i}/pcb_info/uuid`);
      }else if(b.pcb!==null&&b.pcb!==undefined&&b.pcb!=='')throw new Error('Board PCB reference without metadata');
    }
    for(const [i,s]of (images.out_schematics as unknown[]).entries())schematic(s,`/result/out_schematics/${i}`);
    for(const k of ['out_pcbs','panels'] as const)for(const [i,d]of (images[k] as unknown[]).entries()){
      if(!object(d))throw new Error('Malformed standalone document');add(d.uuid,k==='panels'?'panels':'pcbs',`/result/${k}/${i}/uuid`);
    }
    r.links=links;r.state=links.length?'link-candidates':'unresolved';
    if(!links.length)r.error='No explicit editor document identities observed';
  }catch(e:unknown){r.links=[];r.error=e instanceof Error?e.message:String(e);}
  return r;
}
