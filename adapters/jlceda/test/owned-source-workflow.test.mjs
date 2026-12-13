import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {runOwnedSourceConnection}=createRequire(import.meta.url)('../build/owned-source-workflow.cjs');
function fixture(){
 const calls=[],doc={uuid:'page',parentProjectUuid:'project',tabId:'tab',documentType:1};
 const request={schema_version:1,page:{project_uuid:'project',page_uuid:'page'},connection:{projectId:'project',schematicName:'sch',pageName:'p',from:{uniqueId:'a',pin:'1'},to:{uniqueId:'b',pin:'2'},points:[[0,0],[10,0]],net:'NET'}};
 const api={dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},
 sch_Document:{waitForAllDocsConsistent:async()=>({ok:true}),save:async()=>{calls.push('save');return true;}},
 dmt_EditorControl:{closeDocument:async()=>{calls.push('close');return true;}},
 sch_PrimitiveWire:{getAll:async()=>[]},sch_Drc:{check:async(_s,_u,details)=>details?[{type:'warn',rule:'CHECKFLOATPIN'}]:false}};
 const helpers={read:async()=>({after:doc,project:{data:[{itemType:'Board',schematic:{name:'sch',page:[{uuid:'page',name:'p'}]}}]}}),
 connect:async()=>{calls.push('connect');return {status:'source-connection-pending-fresh-verification',mutation_state:'source-accepted-persist-queue-drained',add:{value:{primitiveId:'wire'}}};},verify:()=>({status:'matched'})};
 return {api,helpers,request,calls};
}
test('formal workflow preserves strict DRC failure despite successful save-close-reopen',async()=>{
 const f=fixture(),r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
 assert.equal(r.status,'connection-persisted-drc-findings');assert.equal(r.drc_passed,false);
 assert.equal(r.saved,true);assert.equal(r.closed,true);assert.equal(r.fresh_process_verified,false);
 assert.deepEqual(f.calls,['connect','save','close']);
});
test('wrong source page names cannot mutate',async()=>{
 const f=fixture();f.request.connection.pageName='other';const r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
 assert.match(r.error,/Source page names/);assert.deepEqual(f.calls,[]);
});
test('failed consistency, save and reopened verification stop subsequent operations',async()=>{
 for(const alter of [f=>f.api.sch_Document.waitForAllDocsConsistent=async()=>({ok:false}),
  f=>f.api.sch_Document.save=async()=>{f.calls.push('save');return false;},
  f=>{let count=0;f.helpers.verify=()=>{if(++count===2)throw Error('reopen mismatch');return {};};}]){
  const f=fixture();alter(f);const r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
  assert.equal(r.status,'incomplete');assert.ok(r.error);assert.equal(r.drc,undefined);
 }
});
test('unknown nested mutation cannot become not-started on helper rejection',async()=>{
 const f=fixture();f.helpers.connect=async()=>{throw Error('frame lost');};
 const r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
 assert.equal(r.mutation_state,'unknown');assert.equal(r.status,'incomplete');
});
