/** Fixed commit transport, called only after owner recomputation in this process. */
import {randomUUID} from 'node:crypto';
import {commitOwnedRemappedImport} from './owned-import-commit.cjs';
import {readOwnedPage} from './owned-page-read.cjs';
import {verifyLibraryImportObservation} from './owned-library-import.cjs';
import {verifyLibraryImportEvidence} from './library-import-evidence.js';
import {stableJson} from './project-tree.js';

export async function invokeOwnedImportCommit(ipc:any,contents:any,build:(v:any)=>string,sessionId:string,
  request:any,prior:any,timeoutMs:number){
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>45000)throw Error('Commit invocation budget exhausted');
  const started=Date.now();
  const evidence=verifyLibraryImportEvidence(request,prior);
  const projected=structuredClone(request),mapping=evidence.mapping;
  projected.expected.properties=Object.fromEntries(Object.entries(evidence.device.source_device.attributes as Record<string,string>).filter(([key])=>
    !['Device','Symbol','Footprint','Unique ID','Designator'].includes(key)));
  for(const [key,kind] of [['deviceUuid','device'],['symbolUuid','symbol'],['footprintUuid','footprint']])
    projected.expected[key!]=mapping.find((m:any)=>m.kind===kind).target_uuid;
  for(const [key,kind] of [['SymbolName','symbol'],['FootprintName','footprint']]){
    if(Object.hasOwn(projected.expected.properties,key!)){
      const ref=JSON.parse(projected.expected.properties[key!]);ref.uuid=mapping.find((m:any)=>m.kind===kind).target_uuid;
      projected.expected.properties[key!]=JSON.stringify(ref);
    }
  }
  const remaining=timeoutMs-(Date.now()-started);
  if(remaining<1)throw Error('Commit budget exhausted during archive verification');
  const invocationId=randomUUID();
  let listener:any,timer:ReturnType<typeof setTimeout>|undefined;
  const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Commit result timed out; owner teardown required; no retry')),remaining);});
  void deadline.catch(()=>{});
  const frame=new Promise<any>((resolve,reject)=>{
    listener=(event:any,raw:any)=>{
      if(event.sender?.id!==contents.id||typeof raw!=='string')return;
      try{
        if(Buffer.byteLength(raw)>8*1048576)throw Error('Commit frame limit');
        const value=JSON.parse(raw);if(value.sessionId===sessionId&&value.invocationId===invocationId)resolve(value);
      }catch(error){reject(error);}
    };ipc.on('cliResult',listener);
  });void frame.catch(()=>{});
  const result:any={schema_version:1,kind:'owned-remapped-import-commit-invocation',status:'incomplete',
    owner_immediate_evidence:evidence,invocation_id:invocationId,mutation_state:'unknown'};
  try{
    const code=`const read=(${readOwnedPage.toString()});return await (${commitOwnedRemappedImport.toString()})(eda,${JSON.stringify(request)},${JSON.stringify(projected)},${JSON.stringify(prior)},(api,page)=>read(api,page,{allowEmpty:true}),(${verifyLibraryImportObservation.toString()}));`;
    const expression=build({code,args:{},sessionId,renderId:contents.id,invocationId,asyncResults:true,maxResultBytes:8*1048576});
    result.ack=await Promise.race([contents.executeJavaScript(expression),deadline,frame.then(()=>new Promise<never>(()=>{}))]);
    if(result.ack?.ok!==true||result.ack?.accepted!==true||result.ack.invocationId!==invocationId)throw Error('Commit acknowledgement mismatch');
    result.frame=await Promise.race([frame,deadline]);
    if(result.frame.reply?.ok!==true||typeof result.frame.reply.json!=='string')throw Error('Commit execution failed');
    result.payload=JSON.parse(result.frame.reply.json);const p=result.payload;
    if(p?.schema_version!==1||p.kind!=='owned-remapped-import-commit'||p.saved!==true||p.closed!==true||p.presave_archive_unchanged!==true||
      p.mutation_state!=='saved-closed-reopened-import-matched'||p.engineering_verified!==false||p.fresh_process_verified!==false||
      !['library-import-persisted-drc-clean','library-import-persisted-drc-findings'].includes(p.status)||
      typeof p.drc_passed!=='boolean'||!Array.isArray(p.drc)||
      (p.status==='library-import-persisted-drc-clean')!==(p.drc_passed&&p.drc.length===0))throw Error('Commit persistence evidence incomplete');
    for(const phase of ['presave','reopened']){
      const sample=p[phase];
      const checked=verifyLibraryImportObservation(projected,prior.before,sample.page,{before:prior.old_wires,current:sample.sample.wires},prior.add.value,sample.sample.source);
      if(stableJson(checked)!==stableJson(sample.checked)||stableJson(checked)!==stableJson(evidence.instance))throw Error('Commit observed instance changed');
    }
    // Re-extract the newly exported archive after reopen. Old evidence cannot
    // satisfy this check merely by preserving a success status string.
    result.owner_reopened_evidence=verifyLibraryImportEvidence(request,{...prior,immediate:p.reopened.page,
      verification_observations:[p.reopened.sample],target_archive_observation:p.target_archive_observation});
    if(stableJson(result.owner_reopened_evidence.mapping)!==stableJson(evidence.mapping))throw Error('Reopened mapping changed');
    result.status=p.status;result.mutation_state=p.mutation_state;
  }catch(error){result.error=error instanceof Error?error.message:String(error);}
  finally{if(timer!==undefined)clearTimeout(timer);ipc.removeListener('cliResult',listener);}
  return result;
}
