/** Fixed second phase after owner-side archive/content/instance recomputation.
 * Never places a second component. Any uncertainty stops further writes.
 */
export async function commitOwnedRemappedImport(api:any,request:any,projected:any,prior:any,
  read:(api:any,page:any)=>Promise<any>,verify:(...args:any[])=>any){
  const r:any={schema_version:1,kind:'owned-remapped-import-commit',status:'incomplete',
    mutation_state:'unknown',engineering_verified:false,fresh_process_verified:false,steps:[]};
  const canonical=(v:any):string=>JSON.stringify(v!==null&&typeof v==='object'?Array.isArray(v)
    ?v.map(x=>JSON.parse(canonical(x))):Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,JSON.parse(canonical(v[k]))])):v);
  const bytesToBase64=(bytes:Uint8Array)=>{let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(s);};
  const u16=(v:Uint8Array,o:number)=>(v[o]!|(v[o+1]!<<8));
  const u32=(v:Uint8Array,o:number)=>((v[o]!|(v[o+1]!<<8)|(v[o+2]!<<16)|(v[o+3]!<<24))>>>0);
  const zipMembers=async(bytes:Uint8Array)=>{
    if(bytes.length<22)throw Error('EPRO2 archive too small');
    let eocd=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(u32(bytes,i)===0x06054b50){eocd=i;break;}
    if(eocd<0)throw Error('EPRO2 end record missing');
    const count=u16(bytes,eocd+10),offset=u32(bytes,eocd+16),members:any[]=[];let p=offset;
    for(let i=0;i<count;i++){
      if(u32(bytes,p)!==0x02014b50)throw Error('EPRO2 central directory invalid');
      const method=u16(bytes,p+10),compressed=u32(bytes,p+20),size=u32(bytes,p+24),nameLen=u16(bytes,p+28),extraLen=u16(bytes,p+30),commentLen=u16(bytes,p+32),local=u32(bytes,p+42);
      const name=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(p+46,p+46+nameLen));
      if(!name||name.includes('\\')||name.startsWith('/')||name.includes('..'))throw Error('EPRO2 member path invalid');
      if(local+30>bytes.length||u32(bytes,local)!==0x04034b50)throw Error('EPRO2 local header invalid');
      const localNameLen=u16(bytes,local+26),localExtraLen=u16(bytes,local+28),start=local+30+localNameLen+localExtraLen;
      if(start+compressed>bytes.length)throw Error('EPRO2 member exceeds archive');
      const packed=bytes.subarray(start,start+compressed);let content:Uint8Array;
      if(method===0)content=new Uint8Array(packed);else if(method===8){
        const packedBuffer=packed.buffer.slice(packed.byteOffset,packed.byteOffset+packed.byteLength) as ArrayBuffer;
        const ds=new DecompressionStream('deflate-raw'),writer=ds.writable.getWriter(),reader=ds.readable.getReader();
        const chunks:Uint8Array[]=[];let total=0;
        const drain=(async()=>{for(;;){const part=await reader.read();if(part.done)break;const chunk=new Uint8Array(part.value);chunks.push(chunk);total+=chunk.length;if(total>64*1024*1024)throw Error('EPRO2 decompressed member exceeds bound');}})();
        await writer.write(packedBuffer);await writer.close();await drain;
        content=new Uint8Array(total);let at=0;for(const chunk of chunks){content.set(chunk,at);at+=chunk.length;}
      }else throw Error('EPRO2 compression method unsupported');
      if(content.length!==size)throw Error('EPRO2 member size mismatch');
      members.push({name,method,size,base64:bytesToBase64(content)});
      p+=46+nameLen+extraLen+commentLen;
    }
    if(p>bytes.length||new Set(members.map(x=>x.name)).size!==members.length)throw Error('EPRO2 duplicate or truncated members');
    return members;
  };
  const semantic=(beforeText:string,afterText:string)=>{
    const object=(v:any)=>typeof v==='object'&&v!==null&&!Array.isArray(v);
    const canonicalValue=(v:any):any=>Array.isArray(v)?v.map(canonicalValue):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonicalValue(v[k])])):v;
    const equal=(a:any,b:any)=>JSON.stringify(canonicalValue(a))===JSON.stringify(canonicalValue(b));
    const parse=(raw:string,line:number,allowUnterminated=false)=>{const text=raw.endsWith('\r')?raw.slice(0,-1):raw;if(!text||(!text.endsWith('|')&&!allowUnterminated))throw Error('EPRU row invalid');const row=text.endsWith('|')?text.slice(0,-1):text,sep=row.indexOf('||');if(sep<0)throw Error('EPRU separator missing');let shell:any,data:any;try{shell=JSON.parse(row.slice(0,sep));data=row.slice(sep+2)===''?null:JSON.parse(row.slice(sep+2));}catch{throw Error('EPRU JSON invalid');}if(!object(shell)||typeof shell.type!=='string'||(data!==null&&!object(data)))throw Error('EPRU row shape invalid');return {shell,data};};
    const left=beforeText.split('\n').filter(x=>x.trim()!==''),right=afterText.split('\n').filter(x=>x.trim()!=='');if(left.length!==right.length)throw Error('EPRU record count changed');
    for(let i=0;i<left.length;i++){const a=parse(left[i]!,i+1,i===left.length-1),b=parse(right[i]!,i+1,i===right.length-1);if(a.shell.type!==b.shell.type)throw Error('EPRU record type changed');
      const docA=object(a.data)&&typeof a.data.docType==='string'?a.data.docType:'';const docB=object(b.data)&&typeof b.data.docType==='string'?b.data.docType:'';
      if(a.shell.type==='DOCHEAD'&&b.shell.type==='DOCHEAD'&&docA!==docB)throw Error('EPRU document type changed');
      const walk=(x:any,y:any,path:string,allow:Set<string>|undefined)=>{if(equal(x,y))return;if(allow?.has(path))return;if(object(x)&&object(y)){const keys=new Set([...Object.keys(x),...Object.keys(y)]);for(const k of [...keys].sort())walk(x[k],y[k],path+'.'+k,allow);return;}throw Error('EPRU semantic content changed at '+path);};
      walk(a.shell,b.shell,'$['+i+'].shell',undefined);const allow=a.shell.type==='DOCHEAD'&&docA==='SCH'?new Set(['$['+i+'].payload.version','$['+i+'].payload.updateTime']):undefined;walk(a.data,b.data,'$['+i+'].payload',allow);
    }
  };
  const compareArchives=async(before:Uint8Array,after:Uint8Array)=>{
    const a=await zipMembers(before),b=await zipMembers(after),am=new Map(a.map(x=>[x.name,x])),bm=new Map(b.map(x=>[x.name,x]));
    if(a.length!==b.length||[...am.keys()].some(k=>!bm.has(k)))throw Error('EPRO2 member set changed');
    const epru=a.filter(x=>x.name.toLowerCase().endsWith('.epru')),epruAfter=b.filter(x=>x.name.toLowerCase().endsWith('.epru'));if(epru.length!==1||epruAfter.length!==1||epru[0].name!==epruAfter[0].name)throw Error('EPRO2 EPRU member ambiguous');
    for(const x of a)if(x.name!==epru[0]!.name&&x.base64!==bm.get(x.name)!.base64)throw Error('EPRO2 non-EPRU member changed: '+x.name);
    const decoder=new TextDecoder('utf-8',{fatal:true});semantic(decoder.decode(Uint8Array.from(atob(epru[0]!.base64),c=>c.charCodeAt(0))),decoder.decode(Uint8Array.from(atob(epruAfter[0]!.base64),c=>c.charCodeAt(0))));
    return {state:'allowed-container-revision',epru_member:epru[0].name,changed_members:[epru[0].name]};
  };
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
    const currentBase64=btoa(currentBinary), priorBase64=prior.target_archive_observation?.base64;
    if(typeof priorBase64!=='string')throw Error('Prior project archive evidence missing');
    try{r.presave_archive_semantic=await compareArchives(Uint8Array.from(atob(priorBase64),c=>c.charCodeAt(0)),currentBytes);r.presave_archive_unchanged=true;}
    catch(error){r.presave_archive_unchanged=false;throw error;}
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
