/** Bounded, credential-free functional discovery. Search metadata is unverified evidence. */
import {createHash} from 'node:crypto';
import {parseEnvelope} from './probe.js';

export const DISCOVERY_LIMIT=4*1024*1024;
export const DISCOVERY_URL='https://oshwhub.com/api/search/data';
export interface DiscoveryRequest {keywords:string;page:number;pageSize:number;}
export interface DiscoveryHttpBytes {status:number;bytes:Uint8Array;}
export type DiscoveryTransport=(request:DiscoveryRequest)=>Promise<DiscoveryHttpBytes>;
export interface DiscoveryCandidate {
  community_uuid:string; identity_namespace:'oshwhub-community-project';
  name:string;path:string;origin:string;public:boolean;canonical_url:string;
  source_pointer:string;rank:number;page_rank:number;
  layer_count:null;license:null;electrical_ratings:null;
  native_mapping:'unresolved';engineering_verification:'not-run';
}
export type DiscoveryState='search-results-candidate'|'no-results'|'authentication-required'|'access-denied'|'rate-limited'|'application-error'|'http-error'|'schema-error'|'fetch-error';
export interface DiscoveryReport {
  schema_version:1;operation:'oshwhub-project-discovery';request:DiscoveryRequest;
  endpoint:typeof DISCOVERY_URL;method:'POST';state:DiscoveryState;
  observation:{started_at:string;finished_at:string;http_status:number|null;body_bytes:number|null;body_sha256:string|null;body_base64:string|null;body_complete:boolean;error:string|null};
  pagination:{page:number;pageSize:number;totalPage:number;total:number}|null;
  candidates:DiscoveryCandidate[];error:string|null;
  native_mapping:'unresolved';host_verification:'not-run';engineering_verification:'not-run';
}
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const natural=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const unicode=(s:string)=>!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(s);
const literal=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&unicode(v)&&!/[\u0000-\u001f\u007f]/u.test(v);
const boundedError=(e:unknown)=> (e instanceof Error?e.message:String(e)).slice(0,512);

export function checkDiscoveryRequest(r:DiscoveryRequest):void {
  if(!object(r)||Object.keys(r).sort().join(',')!=='keywords,page,pageSize'||
    !literal(r.keywords,256)||r.keywords.trim().length===0||Buffer.byteLength(r.keywords,'utf8')>1024||
    !natural(r.page)||r.page<1||r.page>100||!natural(r.pageSize)||r.pageSize<1||r.pageSize>20)
    throw new Error('Exact keywords/page/pageSize required; bounded nonempty functional keywords, page 1..100, pageSize 1..20');
}

/** Fixed read-only search POST; 30 seconds covers headers and the entire streamed body. */
export const postDiscoveryBytes:DiscoveryTransport=async(request)=>{
  checkDiscoveryRequest(request);
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
  try {
    const response=await fetch(DISCOVERY_URL,{method:'POST',credentials:'omit',redirect:'error',signal:controller.signal,
      headers:{Accept:'application/json','Content-Type':'application/json'},
      body:JSON.stringify({type:'project',keywords:request.keywords,category:'all',sort:'',page:request.page,pageSize:request.pageSize})});
    const reader=response.body?.getReader();if(!reader)throw new Error('Missing discovery HTTP body');
    const chunks:Uint8Array[]=[];let length=0;
    try {for(;;){const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.byteLength;if(length>DISCOVERY_LIMIT)throw new Error('Discovery response exceeds 4 MiB');chunks.push(chunk.value);}}
    finally {await reader.cancel().catch(()=>{});reader.releaseLock();}
    return {status:response.status,bytes:Buffer.concat(chunks,length)};
  } finally {clearTimeout(timer);}
};

function canonical(path:unknown):string {
  if(typeof path!=='string'||!(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,255}$/).test(path))
    throw new Error('Schema drift: unsafe or unsupported community project path');
  const url=new URL('/'+path,'https://oshwhub.com');
  if(url.origin!=='https://oshwhub.com'||url.pathname!=='/'+path||url.search||url.hash||url.username||url.password)
    throw new Error('Schema drift: noncanonical community path');
  return url.href;
}

/** Pure transport-injectable observation; never resolves community UUIDs as Professional UUIDs. */
export async function discoverCommunityProjects(request:DiscoveryRequest,transport:DiscoveryTransport=postDiscoveryBytes):Promise<DiscoveryReport> {
  checkDiscoveryRequest(request);
  // Snapshot primitives before asynchronous transport; callers cannot change the observed query in flight.
  const query={...request};
  const r:DiscoveryReport={schema_version:1,operation:'oshwhub-project-discovery',request:query,endpoint:DISCOVERY_URL,method:'POST',
    state:'fetch-error',observation:{started_at:new Date().toISOString(),finished_at:'',http_status:null,body_bytes:null,body_sha256:null,body_base64:null,body_complete:false,error:null},
    pagination:null,candidates:[],error:null,native_mapping:'unresolved',host_verification:'not-run',engineering_verification:'not-run'};
  const fail=(state:DiscoveryState,message:string):never=>{r.state=state;throw new Error(message);};
  try {
    const raw=await transport({...query});
    if(!natural(raw.status)||raw.status<100||raw.status>599||!(raw.bytes instanceof Uint8Array))throw new Error('Malformed discovery HTTP observation');
    r.observation.http_status=raw.status;
    if(raw.bytes.byteLength>DISCOVERY_LIMIT)throw new Error('Discovery response exceeds 4 MiB');
    const bytes=Buffer.from(raw.bytes);
    Object.assign(r.observation,{body_bytes:bytes.length,body_sha256:createHash('sha256').update(bytes).digest('hex'),body_base64:bytes.toString('base64'),body_complete:true});
    if(raw.status===401)fail('authentication-required','HTTP authentication required');
    if(raw.status===403)fail('access-denied','HTTP access denied');
    if(raw.status===429)fail('rate-limited','HTTP rate limit');
    if(raw.status!==200)fail('http-error',`HTTP status ${raw.status}`);
    r.state='schema-error';
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    // The shared strict walker rejects duplicate keys/unsafe numbers; bound nesting first.
    let depth=0,quoted=false,escaped=false;
    for(const ch of text){if(quoted){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')quoted=false;}
      else if(ch==='"')quoted=true;else if(ch==='{'||ch==='['){if(++depth>64)throw new Error('Schema drift: discovery JSON nesting exceeds 64');}else if(ch==='}'||ch===']')depth--;}
    JSON.parse(text); // Reject trailing JSON before embedding in the strict envelope.
    const envelope=parseEnvelope('{"ok":true,"value":'+text+'}');
    if(!object(envelope)||typeof envelope.success!=='boolean'||!natural(envelope.code))throw new Error('Schema drift: explicit boolean success and integer code required');
    if(!envelope.success){
      if(envelope.code===401)fail('authentication-required','Application authentication required (code 401)');
      if(envelope.code===403)fail('access-denied','Application access denied (code 403)');
      if(envelope.code===429||envelope.code===100001)fail('rate-limited',`Application rate limit (code ${envelope.code})`);
      fail('application-error',`Application failure code ${envelope.code}`);
    }
    const result=envelope.result;
    if(envelope.code!==0||!object(result)||!natural(result.page)||!natural(result.pageSize)||!natural(result.totalPage)||!natural(result.total)||!Array.isArray(result.lists))
      throw new Error('Schema drift: successful code 0 and paginated result required');
    if(result.page!==query.page||result.pageSize!==query.pageSize||
      (result.total===0?![0,1].includes(result.totalPage):result.totalPage!==Math.ceil(result.total/result.pageSize))||
      result.lists.length!==Math.min(query.pageSize,Math.max(0,result.total-(query.page-1)*query.pageSize)))
      throw new Error('Schema drift: inconsistent discovery pagination');
    const seen=new Set<string>(),paths=new Set<string>();
    const candidates:DiscoveryCandidate[]=result.lists.map((item:unknown,index:number)=>{
      if(!object(item)||typeof item.uuid!=='string'||!(/^[a-f0-9]{32}$/).test(item.uuid)||!literal(item.name,1024)||!literal(item.origin,32)||typeof item.public!=='boolean')
        throw new Error('Schema drift: missing or invalid community candidate identity');
      const url=canonical(item.path);
      if(seen.has(item.uuid)||paths.has(item.path as string))throw new Error('Schema drift: duplicate community candidate identity/path');
      seen.add(item.uuid);paths.add(item.path as string);
      return {community_uuid:item.uuid,identity_namespace:'oshwhub-community-project',name:item.name,path:item.path as string,origin:item.origin,public:item.public,
        canonical_url:url,source_pointer:`/result/lists/${index}`,rank:(query.page-1)*query.pageSize+index+1,page_rank:index+1,
        layer_count:null,license:null,electrical_ratings:null,native_mapping:'unresolved',engineering_verification:'not-run'};
    });
    r.pagination={page:result.page,pageSize:result.pageSize,totalPage:result.totalPage,total:result.total};
    r.candidates=candidates;r.state=candidates.length?'search-results-candidate':'no-results';
  } catch(e:unknown){r.error=boundedError(e);r.observation.error=r.error;}
  finally {r.observation.finished_at=new Date().toISOString();}
  return r;
}
