import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {runIndependentHostReadback} from '../build/owned-independent-readback-runner.js';

const sha=b=>createHash('sha256').update(b).digest('hex');
const inventoryHash=files=>sha(JSON.stringify([...files].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([path,b])=>({path,bytes:b.byteLength,sha256:sha(b)}))));

test('runner creates two isolated lifecycle runs and a verifier-ready evidence package', async()=>{
  const root=await mkdtemp('D:\\gptwork\\m41-e5-runner-');
  const source=join(root,'source'), first=join(root,'first'), second=join(root,'second'), out=join(root,'out');
  await mkdir(join(source,'sch','Main'),{recursive:true}); await mkdir(join(source,'pcb'),{recursive:true});
  const manifest=JSON.stringify({format:'folder',profile:{boards:{b:{uuid:'b'}},schematics:{s:{uuid:'s',name:'Main',board:'b'}},sheets:{p:{uuid:'p',schematic_uuid:'s',title:'Page'}},pcbs:{c:{uuid:'c',title:'Power',board:'b'}},panels:{}}});
  await writeFile(join(source,'Power.eprj3'),manifest); await writeFile(join(source,'sch','Main','Main.ecfg'),'sch config'); await writeFile(join(source,'sch','Main','Page.esch2'),'sch page'); await writeFile(join(source,'pcb','Power.epcb2'),'pcb page');
  let starts=0; const baseTime=Date.now(); const driver={start:async({runId,isolationRoot,projectRoot,sourceSnapshot})=>{ starts++;
    const ids=[{kind:'manifest',id:'Power.eprj3'},{kind:'inventory',id:'whole-tree'},{kind:'schematic-page',id:'sch/Main/Page.esch2'},{kind:'pcb-page',id:'pcb/Power.epcb2'},{kind:'enet',id:'power.enet'}];
    const enet=sha('enet'); const artifactHash=id=>id.kind==='inventory'?inventoryHash(sourceSnapshot):id.kind==='enet'?enet:sha(sourceSnapshot.get(id.id));
    const read=()=>({manifest_path:'Power.eprj3',snapshot_id:'frozen',artifacts:ids.map(id=>({kind:id.kind,id:id.id,state:'observed',comparison_sha256:artifactHash(id)}))});
    return {run_id:runId,pid:starts===1?101:202,process_started_ms:Date.now(),isolation_root:isolationRoot,project_root:projectRoot,save:async()=>({result:'saved'}),persist:async()=>({result:'ready',pending_documents:[]}),close:async()=>({result:'project-closed'}),waitForExit:async()=>({exit_code:0,child_tree:'census-complete',remaining_pids:[]}),readback:async()=>read(),dispose:async()=>{}};
  }};
  const result=await runIndependentHostReadback({sourceRoot:source,manifestPath:'Power.eprj3',runtimeRoot:root,firstIsolationRoot:first,secondIsolationRoot:second,outputRoot:out,driver});
  assert.equal(result.verification.state,'consistent-receipts');
  assert.equal(result.verification.source_authenticated,false);
  await rm(root,{recursive:true,force:true});
});

test('runner rejects a driver that reuses the first process', async()=>{
  const root=await mkdtemp('D:\\gptwork\\m41-e5-runner-fail-'); const source=join(root,'source');
  await mkdir(join(source,'sch','Main'),{recursive:true}); await mkdir(join(source,'pcb'),{recursive:true});
  await writeFile(join(source,'Power.eprj3'),JSON.stringify({format:'folder',profile:{boards:{b:{uuid:'b'}},schematics:{s:{uuid:'s',name:'Main',board:'b'}},sheets:{p:{uuid:'p',schematic_uuid:'s',title:'Page'}},pcbs:{c:{uuid:'c',title:'Power',board:'b'}},panels:{}}})); await writeFile(join(source,'sch','Main','Main.ecfg'),'x'); await writeFile(join(source,'sch','Main','Page.esch2'),'x'); await writeFile(join(source,'pcb','Power.epcb2'),'x');
  const driver={start:async({runId,isolationRoot,projectRoot})=>({run_id:runId,pid:77,process_started_ms:100,isolation_root:isolationRoot,project_root:projectRoot,save:async()=>({result:'saved'}),persist:async()=>({result:'ready',pending_documents:[]}),close:async()=>({result:'project-closed'}),waitForExit:async()=>({exit_code:0,child_tree:'census-complete',remaining_pids:[]}),readback:async()=>({manifest_path:'Power.eprj3',snapshot_id:'frozen',artifacts:[]}),dispose:async()=>{}})};
  await assert.rejects(()=>runIndependentHostReadback({sourceRoot:source,manifestPath:'Power.eprj3',runtimeRoot:root,firstIsolationRoot:join(root,'a'),secondIsolationRoot:join(root,'b'),outputRoot:join(root,'out'),driver}),/Second process is not independent/);
  await rm(root,{recursive:true,force:true});
});








