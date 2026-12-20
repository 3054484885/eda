/** A project-scoped export under an observed active page. This is not saved-revision authority. */
export type ActiveProjectArchiveRequest = {project_uuid:string; document_uuid:string; tab_id:string};
type MissingArchive = {state:'unsupported'|'undefined'|'error'|'oversized'};
type ArchiveFrame = ActiveProjectArchiveRequest & {schema_version:1; kind:'active-project-archive'; document_type:1} & (
  MissingArchive | {state:'value'; base64:string; byte_length:number}
);

/** Self-contained when compiled and serialized into the editor context. */
export async function observeActiveProjectArchive(eda:any, request:ActiveProjectArchiveRequest):Promise<ArchiveFrame> {
  const validId=(v:unknown)=>typeof v==='string' && /^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/u.test(v);
  if (!request || !validId(request.project_uuid) || !validId(request.document_uuid) || typeof request.tab_id!=='string' ||
      !request.tab_id.trim() || request.tab_id.trim()!==request.tab_id || request.tab_id.length>256 || /[\x00-\x1f\x7f]/u.test(request.tab_id))
    throw Error('Invalid active project archive request');
  const {project_uuid,document_uuid,tab_id}=request;
  const basis={schema_version:1,kind:'active-project-archive',project_uuid,document_uuid,tab_id,document_type:1} as const;
  const timeout=Symbol('active-project-archive-deadline');
  const call=async <T>(fn:()=>T|Promise<T>, ms:number):Promise<T>=>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      return await Promise.race([Promise.resolve().then(fn),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(timeout),ms);})]);
    } finally {if(timer!==undefined)clearTimeout(timer);}
  };
  const checkIdentity=async()=>{
    let d:any;
    try {d=await call(()=>eda.dmt_SelectControl.getCurrentDocumentInfo(),3000);}
    catch {throw Error('Active archive document identity unavailable');}
    if(d?.uuid!==document_uuid || d.parentProjectUuid!==project_uuid || d.documentType!==1 || d.tabId!==tab_id)
      throw Error('Active archive document identity changed');
  };
  await checkIdentity();
  const manager=eda.sys_FileManager;
  let observation:ArchiveFrame;
  if(typeof manager?.getProjectFileByProjectUuid!=='function') observation={...basis,state:'unsupported'};
  else {
    try {
      const file=await call(()=>manager.getProjectFileByProjectUuid(project_uuid,'m41-project-observation',undefined,'epro2'),7000);
      const size=file?.size;
      if(file===undefined) observation={...basis,state:'undefined'};
      else if(typeof file?.name!=='string'||!file.name.endsWith('.epro2')||!Number.isSafeInteger(size)||size<1||typeof file.arrayBuffer!=='function')
        observation={...basis,state:'error'};
      else if(size>1024*1024) observation={...basis,state:'oversized'};
      else {
        const raw:unknown=await call(()=>file.arrayBuffer(),3000);
        if(!(raw instanceof ArrayBuffer)||raw.byteLength!==size) observation={...basis,state:'error'};
        else {
          const bytes=new Uint8Array(raw);
          let binary='';
          for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
          observation={...basis,state:'value',base64:btoa(binary),byte_length:bytes.length};
        }
      }
    } catch (error) {
      // The browser cannot cancel a pending call. Stop rather than issuing another call after timeout.
      if(error===timeout) throw Error('Active project archive read timed out; not retried');
      // SDK errors may include private paths or content. Do not return such diagnostics.
      observation={...basis,state:'error'};
    }
  }
  await checkIdentity();
  return observation;
}

export function buildActiveProjectArchiveScript(request:ActiveProjectArchiveRequest):string {
  const args=JSON.stringify(request).replace(/[\u2028\u2029]/gu,c=>`\\u${c.charCodeAt(0).toString(16)}`);
  return `return await (${observeActiveProjectArchive.toString()})(eda, ${args});`;
}

/** Validates the transport envelope and decodes exact bytes. ZIP and project semantics are separate checks. */
export function decodeActiveProjectArchiveResult(response:unknown, expected:ActiveProjectArchiveRequest):MissingArchive | {state:'value'; bytes:Buffer; byte_length:number} {
  if(!response || typeof response!=='object' || Array.isArray(response)) throw Error('Invalid active project archive response');
  const r=response as Record<string,unknown>;
  const keys='document_type,document_uuid,kind,project_uuid,schema_version,state,tab_id';
  if(r.schema_version!==1 || r.kind!=='active-project-archive' || r.document_type!==1 || r.project_uuid!==expected.project_uuid ||
      r.document_uuid!==expected.document_uuid || r.tab_id!==expected.tab_id ||
      Object.keys(r).sort().join(',')!==(r.state==='value'?`base64,byte_length,${keys}`:keys))
    throw Error('Invalid active project archive response identity or shape');
  if(r.state==='unsupported'||r.state==='undefined'||r.state==='error'||r.state==='oversized') return {state:r.state};
  if(r.state!=='value'||typeof r.byte_length!=='number'||!Number.isSafeInteger(r.byte_length)||r.byte_length<1||r.byte_length>1024*1024||
      typeof r.base64!=='string'||r.base64.length!==4*Math.ceil(r.byte_length/3)) throw Error('Active project archive transport size or state is invalid');
  const bytes=Buffer.from(r.base64,'base64');
  if(bytes.length!==r.byte_length||bytes.toString('base64')!==r.base64) throw Error('Active project archive has noncanonical base64');
  return {state:'value',bytes,byte_length:bytes.length};
}
