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
 sch_PrimitiveWire:{getAll:async()=>calls.includes('connect')?[{primitiveId:'wire',net:'NET',line:[0,0,10,0]}]:[]},sch_Drc:{check:async(_s,_u,details)=>details?[{type:'warn',rule:'CHECKFLOATPIN',primitives:[]}]:false}};
 const helpers={read:async()=>({after:doc,project:{data:[{itemType:'Board',schematic:{name:'sch',page:[{uuid:'page',name:'p'}]}}]}}),
 connect:async()=>{calls.push('connect');return {status:'source-connection-pending-fresh-verification',mutation_state:'source-accepted-persist-queue-drained',add:{value:{primitiveId:'wire'}}};},verify:()=>({status:'matched'})};
 return {api,helpers,request,calls};
}
test('formal workflow preserves strict DRC failure despite successful save-close-reopen',async()=>{
 const f=fixture(),r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
 assert.equal(r.status,'connection-persisted-drc-findings');assert.equal(r.drc_passed,false);
 assert.equal(r.saved,true);assert.equal(r.closed,true);assert.equal(r.fresh_process_verified,false);
 assert.deepEqual(f.calls,['connect','save','close']);
 assert.deepEqual(r.drc_delta.added,[]);assert.deepEqual(r.drc_delta.removed,[]);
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

test('changed preexisting wire blocks save and is not silently accepted',async()=>{
 const f=fixture();f.api.sch_PrimitiveWire.getAll=async()=>[
  {primitiveId:'old',net:f.calls.includes('connect')?'WRONG':'OLD',line:[0,0,10,0]},
  ...(f.calls.includes('connect')?[{primitiveId:'wire',net:'NET',line:[0,0,10,0]}]:[])];
 const r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
 assert.match(r.error,/Existing wire changed/);assert.deepEqual(f.calls,['connect']);
});

test('DRC delta preserves added and removed primitive-specific findings',async()=>{
 const f=fixture();f.api.sch_Drc.check=async(_s,_u,details)=>details?[{type:'warn',rule:'CHECKFLOATPIN',
  primitives:[{primitiveId:f.calls.includes('connect')?'new-pin':'old-pin'}]}]:false;
 const r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
 assert.equal(r.drc_delta.added.length,1);assert.equal(r.drc_delta.removed.length,1);
 assert.equal(r.drc_delta.added[0].primitives[0].primitiveId,'new-pin');
 assert.equal(r.drc_passed,false);
});

test('unknown baseline DRC data rejects before mutation',async()=>{
 for(const findings of [undefined,{},[{type:'unknown',rule:'X',primitives:[]}],[{type:'warn',rule:'X'}]]){
  const f=fixture();f.api.sch_Drc.check=async()=>findings;
  const r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
  assert.equal(r.mutation_state,'not-started');assert.deepEqual(f.calls,[]);assert.ok(r.error);
 }
});

test('optional undefined DRC fields follow JSON omission without losing primitive identity',async()=>{
 const f=fixture();f.api.sch_Drc.check=async(_s,_u,details)=>details?[{type:'warn',rule:'CHECKFLOATPIN',net:undefined,
  primitives:[{primitiveId:'pin',optional:undefined}]}]:false;
 const r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
 assert.equal(r.status,'connection-persisted-drc-findings');assert.deepEqual(r.drc_delta.added,[]);
});

test('regrouping two floating pins to one reports only removed pin in primitive delta',async()=>{
 const f=fixture();f.api.sch_Drc.check=async(_s,_u,details)=>details?[{type:'warn',rule:'CHECKFLOATPIN',
  primitives:f.calls.includes('connect')?[{primitiveId:'p1'}]:[{primitiveId:'p2'},{primitiveId:'p1'}]}]:false;
 const r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
 assert.deepEqual(r.drc_primitive_delta.added,[]);assert.equal(r.drc_primitive_delta.removed.length,1);
 assert.equal(r.drc_primitive_delta.removed[0].primitives[0].primitiveId,'p2');
});

function batchFixture(){
 const f=fixture(),one=f.request.connection;
 delete f.request.connection;f.request.module={};
 const plan={connections:[one,{...one,points:[[0,0],[0,10],[10,10]],net:'OTHER'}]};
 f.helpers.planModule=async()=>plan;
 f.helpers.verifyModule=(_b,_a,_old,_w,_p,ids,preflight)=>{
  if(!preflight)assert.deepEqual(ids,['wire1','wire2']);return {status:'matched'};
 };
 let writes=0;
 f.helpers.connect=async(_api,p)=>{
  if(p.preflightOnly){f.calls.push('preflight');return {status:'source-connection-preflight-matched',mutation_state:'not-started'};}
  f.calls.push('connect');writes++;
  return {status:'source-connection-pending-fresh-verification',add:{value:{primitiveId:'wire'+writes}}};
 };
 f.api.sch_PrimitiveWire.getAll=async()=>plan.connections.slice(0,writes).map((c,i)=>({primitiveId:'wire'+(i+1),net:c.net,line:c.points.flat()}));
 return f;
}
test('module workflow preflights entire batch before first mutation and verifies whole baseline twice',async()=>{
 const f=batchFixture(),r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
 assert.equal(r.status,'module-persisted-drc-findings');assert.equal(r.connections.length,2);
 assert.deepEqual(f.calls,['preflight','preflight','connect','connect','save','close']);
});
test('last route preflight failure prevents all writes; partial batch failure never saves or replays',async()=>{
 for(const phase of ['preflight','write']){
  const f=batchFixture(),connect=f.helpers.connect;let count=0;
  f.helpers.connect=async(a,p)=>{
   if(Boolean(p.preflightOnly)===(phase==='preflight')&&++count===2)throw Error('last route failed');
   return connect(a,p);
  };
  const r=await runOwnedSourceConnection(f.api,f.request,f.helpers);
  assert.equal(r.status,'incomplete');assert.ok(r.error);assert.equal(f.calls.includes('save'),false);
  assert.equal(f.calls.filter(c=>c==='connect').length,phase==='preflight'?0:1);
  assert.equal(r.mutation_state,phase==='preflight'?'not-started':'unknown');
 }
});
