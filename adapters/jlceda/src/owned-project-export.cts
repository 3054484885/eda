/** Read-only typed EPRO2 export from the current project. No save/close/reopen. */
export function validateProjectExportRequest(value:any,page:{project_uuid:string;page_uuid:string}){
 const object=(v:any)=>v!==null&&typeof v==='object'&&!Array.isArray(v);
 const id=(v:any)=>typeof v==='string'&&/^[a-f0-9]{16,64}$/.test(v);
 if(!object(value)||!['kind,maxBytes,page,schema_version','archiveOnly,kind,maxBytes,page,schema_version','archiveOnly,capturePageSource,kind,maxBytes,page,schema_version'].includes(Object.keys(value).sort().join(','))||('archiveOnly' in value&&value.archiveOnly!==true)||
   ('capturePageSource' in value && (value.capturePageSource!==true || value.archiveOnly!==true))||
   value.schema_version!==1||value.kind!=='owned-project-export-request'||!object(value.page)||
   Object.keys(value.page).sort().join(',')!=='page_uuid,project_uuid'||value.page.project_uuid!==page.project_uuid||
   value.page.page_uuid!==page.page_uuid||!/^[a-f0-9]{64}$/.test(value.page.project_uuid)||!id(value.page.page_uuid)||
   !Number.isSafeInteger(value.maxBytes)||value.maxBytes<1||value.maxBytes>(value.archiveOnly===true?768:512)*1024) throw Error('Invalid bounded project export request or page identity');
 return JSON.parse(JSON.stringify(value));
}

export async function exportOwnedProjectArchive(api:any,request:any){
 const report:any={schema_version:1,kind:'owned-project-export',status:'incomplete',design_write:'not-run',engineering_verified:false,request,steps:[]};
 const call=async(label:string,fn:()=>Promise<any>)=>{report.steps.push(label+'-started');let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([Promise.resolve().then(fn),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out; no cancellation or replay')),8000);})]);}finally{if(timer!==undefined)clearTimeout(timer);}};
 const identity=async(label:string)=>{const d=await call(label+'-page',()=>api.dmt_SelectControl.getCurrentDocumentInfo());if(d?.uuid!==request.page.page_uuid||d.parentProjectUuid!==request.page.project_uuid||d.documentType!==1||typeof d.tabId!=='string'||!d.tabId)throw Error('Project/page identity changed');return {uuid:d.uuid,parentProjectUuid:d.parentProjectUuid,tabId:d.tabId,documentType:d.documentType};};
 try{
  report.before=await identity('before');
  if(request.capturePageSource===true){
   if(typeof api.sys_FileManager.getDocumentSource!=='function')throw Error('Active page source API unavailable');
   const source:unknown=await call('page-source',()=>api.sys_FileManager.getDocumentSource());
   if(typeof source!=='string')throw Error(`Active page source returned a non-string (${source===null?'null':typeof source})`);
   if(!source.length)throw Error('Active page source returned an empty string');
   if(source.length>524288)throw Error(`Active page source exceeds UTF-8 budget lower bound: ${source.length} UTF-16 code units > 524288`);
   const raw=new TextEncoder().encode(source);
   if(raw.length>524288)throw Error(`Active page source exceeds UTF-8 budget: ${raw.length} bytes > 524288`);
   if(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw)!==source)throw Error('Active page source cannot round trip as UTF-8');
   const pinned=await identity('after-source');
   if(JSON.stringify(pinned)!==JSON.stringify(report.before))throw Error('Active tab changed during page source capture');
   let payload='';for(let i=0;i<raw.length;i+=8192)payload+=String.fromCharCode(...raw.subarray(i,i+8192));
   report.page_source={size:raw.length,base64:btoa(payload),sha256:null};
  }
  const file=await call('project-export',()=>api.sys_FileManager.getProjectFileByProjectUuid(request.page.project_uuid,'independent-readback',undefined,'epro2'));
  if(!file)throw Error('Project export returned no EPRO2 file');
  if(typeof file.name!=='string'||!file.name.endsWith('.epro2')||typeof file.arrayBuffer!=='function')throw Error('Project export returned an unsupported EPRO2 file shape');
  if(!Number.isSafeInteger(file.size)||file.size<1)throw Error('Project export returned an invalid EPRO2 size');
  if(file.size>request.maxBytes)throw Error(`EPRO2 project file exceeds byte budget: ${file.size} > ${request.maxBytes}`);
  const bytes=new Uint8Array(await call('file-bytes',()=>file.arrayBuffer()));if(bytes.length!==file.size)throw Error('Project export size changed');
  let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  // The vendor renderer does not expose WebCrypto in every 4.1.128 offline
  // page.  The main-process handshake binds the digest after receiving these
  // exact bytes; keeping the field null here makes that boundary explicit.
  report.file={name:file.name,size:bytes.length,base64:btoa(binary),sha256:null};
  report.after=await identity('after');
  if(JSON.stringify(report.before)!==JSON.stringify(report.after))throw Error('Project/page identity changed during export');
  report.status='project-archive-exported-unverified';
 }catch(error){report.error=error instanceof Error?error.message:String(error);}
 return report;
}

export function validateProjectExportResult(value:any,request:any){
 const canon=(v:any):string=>Array.isArray(v)?'['+v.map(canon).join(',')+']':(v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v));
 if(value?.schema_version!==1||value.kind!=='owned-project-export'||value.status!=='project-archive-exported-unverified'||value.design_write!=='not-run'||value.engineering_verified!==false||canon(value.request)!==canon(request)||value.before?.uuid!==request.page.page_uuid||value.before?.parentProjectUuid!==request.page.project_uuid||value.before?.documentType!==1||typeof value.before?.tabId!=='string'||!value.before.tabId||!value.after||JSON.stringify(value.before)!==JSON.stringify(value.after)||typeof value.file?.name!=='string'||!value.file.name.endsWith('.epro2')||!Number.isSafeInteger(value.file.size)||value.file.size<1||value.file.size>request.maxBytes||typeof value.file.base64!=='string'||typeof value.file.sha256!=='string'||!/^[a-f0-9]{64}$/.test(value.file.sha256))throw Error('Project export result identity or bounded file mismatch');
 const source=value.page_source;
 if(request.capturePageSource===true){
  if(!source||!Number.isSafeInteger(source.size)||source.size<1||source.size>524288||typeof source.base64!=='string'||source.base64.length>699052||typeof source.sha256!=='string'||!/^[a-f0-9]{64}$/.test(source.sha256))throw Error('Invalid bounded active page source receipt');
  const raw=Buffer.from(source.base64,'base64');
  if(raw.length!==source.size||raw.toString('base64')!==source.base64||require('node:crypto').createHash('sha256').update(raw).digest('hex')!==source.sha256)throw Error('Active page source bytes or SHA-256 mismatch');
  new TextDecoder('utf-8',{fatal:true}).decode(raw);
 }else if(Object.hasOwn(value,'page_source'))throw Error('Unexpected active page source');
 const bytes=Buffer.from(value.file.base64,'base64');if(bytes.length!==value.file.size||bytes.toString('base64')!==value.file.base64||require('node:crypto').createHash('sha256').update(bytes).digest('hex')!==value.file.sha256)throw Error('Project export bytes or SHA-256 mismatch');return bytes;
}
