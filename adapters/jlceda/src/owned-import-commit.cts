/** Fixed second phase after owner-side archive/content/instance recomputation.
 * Never places a second component. Any uncertainty stops further writes.
 */
export async function commitOwnedRemappedImport(api:any,request:any,projected:any,prior:any,
  read:(api:any,page:any)=>Promise<any>,verify:(...args:any[])=>any){
  const r:any={schema_version:1,kind:'owned-remapped-import-commit',status:'incomplete',
    mutation_state:'unknown',engineering_verified:false,fresh_process_verified:false,steps:[]};
  const canonical=(v:any):string=>JSON.stringify(v!==null&&typeof v==='object'?Array.isArray(v)
    ?v.map(x=>JSON.parse(canonical(x))):Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,JSON.parse(canonical(v[k]))])):v);
  const call=async(label:string,f:()=>Promise<any>)=>{
    let timer:ReturnType<typeof setTimeout>|undefined;r.steps.push(label+'-started');
    try{const value=await Promise.race([Promise.resolve().then(f),new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error(label+' timed out; pending call not cancelled; no replay')),8000);
    })]);r.steps.push(label+'-returned');return value;}finally{if(timer!==undefined)clearTimeout(timer);}
  };
  try{
    const doc=prior.immediate.after,page=request.page;
    const check=async(label:string)=>{
      const pageRead=await call(label+'-page',()=>read(api,page));
      const wires=await call(label+'-wires',()=>api.sch_PrimitiveWire.getAll());
      const response=await call(label+'-source',()=>api.sch_SourcePrimitiveComponent.get({projectId:page.project_uuid,
        ...request.context,designator:prior.add.value.designator}));
      if(response?.ok!==true||!response.value)throw Error('Commit source read failed');
      const sample={source:response.value,wires};
      const checked=verify(projected,prior.before,pageRead,{before:prior.old_wires,current:wires},prior.add.value,response.value);
      return {page:pageRead,sample,checked};
    };
    r.presave=await check('presave');
    const original=verify(projected,prior.before,prior.immediate,{before:prior.old_wires,current:prior.verification_observations[0].wires},
      prior.add.value,prior.verification_observations[0].source);
    if(canonical(r.presave.checked)!==canonical(original))throw Error('Import changed after owner content verification');
    // Fresh whole-project bytes must still match the owner-checked archive.
    // Export nondeterminism is an incomplete result, never a reason to save.
    const currentFile=await call('presave-export',()=>api.sys_FileManager.getProjectFileByProjectUuid(page.project_uuid,'import-evidence',undefined,'epro2'));
    if(!currentFile||!Number.isSafeInteger(currentFile.size)||currentFile.size<1||currentFile.size>512*1024||
      typeof currentFile.name!=='string'||!currentFile.name.endsWith('.epro2'))throw Error('Presave archive missing');
    const currentBytes=new Uint8Array(await call('presave-export-bytes',()=>currentFile.arrayBuffer()));
    if(currentBytes.length!==currentFile.size)throw Error('Presave archive byte length mismatch');
    let currentBinary='';for(let i=0;i<currentBytes.length;i+=8192)currentBinary+=String.fromCharCode(...currentBytes.subarray(i,i+8192));
    r.presave_archive_observation={state:'value',archive_kind:'epro2',name:currentFile.name,size:currentFile.size,base64:btoa(currentBinary)};
    r.presave_archive_unchanged=currentFile.size===prior.target_archive_observation?.size&&
      btoa(currentBinary)===prior.target_archive_observation?.base64;
    if(r.presave_archive_unchanged!==true)throw Error('Project archive changed after owner verification; no save');
    const context=async()=>{
      const d=await call('commit-context',()=>api.dmt_SelectControl.getCurrentDocumentInfo());
      if(d?.uuid!==page.page_uuid||d.parentProjectUuid!==page.project_uuid||d.tabId!==doc.tabId||d.documentType!==1)
        throw Error('Commit document context changed');
    };
    await context();
    r.saved=await call('commit-save',()=>api.sch_Document.save());if(r.saved!==true)throw Error('Save must return true');
    await context();
    r.closed=await call('commit-close',()=>api.dmt_EditorControl.closeDocument(doc.tabId));if(r.closed!==true)throw Error('Close must return true');
    r.reopened=await check('reopened');
    if(canonical(r.presave.checked)!==canonical(r.reopened.checked))throw Error('Import changed after save/reopen');
    const file=await call('reopened-export',()=>api.sys_FileManager.getProjectFileByProjectUuid(page.project_uuid,'import-evidence',undefined,'epro2'));
    if(!file||!Number.isSafeInteger(file.size)||file.size<1||file.size>512*1024||typeof file.name!=='string'||!file.name.endsWith('.epro2'))
      throw Error('Reopened project archive outside bounded contract');
    const bytes=new Uint8Array(await call('reopened-export-bytes',()=>file.arrayBuffer()));
    if(bytes.length!==file.size)throw Error('Reopened project archive byte length mismatch');
    let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    r.target_archive_observation={state:'value',archive_kind:'epro2',name:file.name,size:file.size,base64:btoa(binary)};
    r.drc=await call('commit-drc-details',()=>api.sch_Drc.check(true,false,true));
    r.drc_passed=await call('commit-drc-gate',()=>api.sch_Drc.check(true,false,false));
    if(!Array.isArray(r.drc)||typeof r.drc_passed!=='boolean')throw Error('Commit DRC evidence missing');
    r.mutation_state='saved-closed-reopened-import-matched';
    r.status=r.drc_passed&&r.drc.length===0?'library-import-persisted-drc-clean':'library-import-persisted-drc-findings';
  }catch(error){r.error=error instanceof Error?error.message:String(error);}
  return r;
}
