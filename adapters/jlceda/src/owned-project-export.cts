/** Read-only typed EPRO2 export from the current project. No save/close/reopen. */
export function validateProjectExportRequest(value:any,page:{project_uuid:string;page_uuid:string}){
 const object=(v:any)=>v!==null&&typeof v==='object'&&!Array.isArray(v);
 const id=(v:any)=>typeof v==='string'&&/^[a-f0-9]{16,64}$/.test(v);
 if(!object(value)||!['kind,maxBytes,page,schema_version','archiveOnly,kind,maxBytes,page,schema_version','archiveOnly,capturePageSource,kind,maxBytes,page,schema_version','archiveOnly,captureEnet,kind,maxBytes,page,schema_version','archiveOnly,captureEnet,capturePageSource,kind,maxBytes,page,schema_version'].includes(Object.keys(value).sort().join(','))||('archiveOnly' in value&&value.archiveOnly!==true)||
   ('capturePageSource' in value && (value.capturePageSource!==true || value.archiveOnly!==true))||
   ('captureEnet' in value && (value.captureEnet!==true || value.archiveOnly!==true))||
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
  if(request.captureEnet===true){
   if(typeof api.sch_Document?.waitForAllDocsConsistent!=='function'||typeof api.sch_Netlist?.getNetlist!=='function'||typeof api.dmt_Project?.getCurrentProjectInfo!=='function')throw Error('Scoped ENET APIs unavailable');
   const checkContext=async(label:string)=>{
    const project=await call(label+'-project',()=>api.dmt_Project.getCurrentProjectInfo());
    if(project?.uuid!==request.page.project_uuid)throw Error('Active project changed during ENET capture');
    const pinned=await identity(label);
    if(JSON.stringify(pinned)!==JSON.stringify(report.before))throw Error('Active tab changed during ENET capture');
   };
   await checkContext('before-enet-barrier');
   const barrier=await call('enet-barrier',()=>api.sch_Document.waitForAllDocsConsistent({timeoutMs:5000}));
   if(barrier?.ok!==true||barrier.timeout!==false)throw Error('Scoped ENET canvas consistency not established');
   await checkContext('before-enet');
   const source:unknown=await call('enet',()=>api.sch_Netlist.getNetlist('JLCEDA'));
   await checkContext('after-enet');
   if(typeof source!=='string'||!source.length||source.length>1048576)throw Error('Scoped ENET missing or exceeds UTF-8 budget');
   const raw=new TextEncoder().encode(source);
   if(raw.length>1048576)throw Error('Scoped ENET exceeds UTF-8 budget');
   if(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw)!==source)throw Error('Scoped ENET cannot round trip as UTF-8');
   let envelope:any;
   try{envelope=JSON.parse(source);}catch{throw Error('Scoped ENET invalid JSON');}
   if(envelope?.projectId!==request.page.project_uuid||!envelope.components||typeof envelope.components!=='object'||Array.isArray(envelope.components))throw Error('Scoped ENET project identity or inventory missing');
   let payload='';for(let i=0;i<raw.length;i+=8192)payload+=String.fromCharCode(...raw.subarray(i,i+8192));
   report.enet={size:raw.length,base64:btoa(payload),sha256:null,project_uuid:request.page.project_uuid,
    context_page_uuid:request.page.page_uuid,context_tab_id:report.before.tabId,page_scope:'unknown',revision_authority:'unknown',component_count:Object.keys(envelope.components).length};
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
  if(request.captureEnet===true){
   const project=await call('after-export-project',()=>api.dmt_Project.getCurrentProjectInfo());
   if(project?.uuid!==request.page.project_uuid)throw Error('Active project changed during export');
  }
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
 const enet=value.enet;
 if(request.captureEnet===true){
  if(!enet||Object.keys(enet).sort().join(',')!=='base64,component_count,context_page_uuid,context_tab_id,page_scope,project_uuid,revision_authority,sha256,size'||
     enet.project_uuid!==request.page.project_uuid||enet.context_page_uuid!==request.page.page_uuid||enet.context_tab_id!==value.before.tabId||
     enet.page_scope!=='unknown'||enet.revision_authority!=='unknown'||!Number.isSafeInteger(enet.component_count)||enet.component_count<0||
     !Number.isSafeInteger(enet.size)||enet.size<1||enet.size>1048576||typeof enet.base64!=='string'||enet.base64.length>1398104||typeof enet.sha256!=='string'||!/^[a-f0-9]{64}$/.test(enet.sha256))throw Error('Invalid bounded scoped ENET receipt');
  const raw=Buffer.from(enet.base64,'base64');
  if(raw.length!==enet.size||raw.toString('base64')!==enet.base64||require('node:crypto').createHash('sha256').update(raw).digest('hex')!==enet.sha256)throw Error('Scoped ENET bytes or SHA-256 mismatch');
  let envelope:any;
  try{envelope=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw));}catch{throw Error('Scoped ENET invalid UTF-8 JSON');}
  if(envelope?.projectId!==request.page.project_uuid||!envelope.components||typeof envelope.components!=='object'||Array.isArray(envelope.components)||Object.keys(envelope.components).length!==enet.component_count)throw Error('Scoped ENET envelope disagrees with receipt');
 }else if(Object.hasOwn(value,'enet'))throw Error('Unexpected scoped ENET');
 const bytes=Buffer.from(value.file.base64,'base64');if(bytes.length!==value.file.size||bytes.toString('base64')!==value.file.base64||require('node:crypto').createHash('sha256').update(bytes).digest('hex')!==value.file.sha256)throw Error('Project export bytes or SHA-256 mismatch');return bytes;
}
