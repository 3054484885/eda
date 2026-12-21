import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {connectOwnedSourcePins,verifyOwnedSourceConnection}=createRequire(import.meta.url)('../build/owned-source-connect.cjs');
function fixture(){
 const calls=[];
 const request={projectId:'a'.repeat(64),schematicName:'sch',pageName:'p',
  from:{designator:'R1',device:'dev',uniqueId:'gge1',pin:'2'},
  to:{designator:'R2',device:'dev',uniqueId:'gge2',pin:'1'},net:'SIGNAL',points:[[100,100],[200,100]]};
 const api={sch_SourcePrimitiveComponent:{get:async o=>({ok:true,value:{primitiveId:o.designator,designator:o.designator,
  properties:{Device:'dev','Unique ID':o.designator==='R1'?'gge1':'gge2'},pins:[{pinNumber:o.designator==='R1'?'2':'1',x:o.designator==='R1'?100:200,y:100}]}})},
  sch_SourcePrimitiveWire:{add:async o=>{calls.push(o);return {ok:true,value:{primitiveId:'wire',net:o.net}};}},
  sch_SourceDocument:{getPersistState:async()=>({ok:true,value:{isFolder:true,pendingDocs:[],pendingManifest:false}}),waitForPersistReady:async()=>({ok:true,value:{pendingDocs:[],waitedMs:2}})}};
 return {api,request,calls};
}
test('exact pin endpoints accepted but queue drain never claims fresh verification',async()=>{
 const f=fixture(),r=await connectOwnedSourcePins(f.api,f.request);
 assert.equal(r.status,'source-connection-pending-fresh-verification');assert.equal(r.persistence_verified,false);
 assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0].line,f.request.points);
});
test('preflight resolves fresh pin coordinates without adding wire or draining persistence',async()=>{
 const f=fixture();f.request.preflightOnly=true;
 f.api.sch_SourceDocument.waitForPersistReady=async()=>{throw Error('must not persist');};
 const r=await connectOwnedSourcePins(f.api,f.request);
 assert.equal(r.status,'source-connection-preflight-matched');assert.equal(r.mutation_state,'not-started');
 assert.deepEqual(f.calls,[]);
});
test('identity, geometry and malformed requests fail before mutations',async()=>{
 for(const change of [f=>f.request.from.device='other',f=>f.request.from.uniqueId='wrong',f=>f.request.from.pin='missing',
  f=>f.request.points=[[105,100],[200,100]],f=>f.request.points=[[100,100],[200,200]],
  f=>f.request.points=[[100,100],[100,100]],f=>f.request.net+='\n',f=>f.request.projectId+='\n',f=>f.request.preflightOnly='true']){
  const f=fixture();change(f);const r=await connectOwnedSourcePins(f.api,f.request);
  assert.equal(r.status,'incomplete');assert.equal(r.mutation_state,'not-started');assert.equal(f.calls.length,0);
 }
});
test('wait success cannot advance a wire write when the folder snapshot is missing, busy or failed',async()=>{
 for(const state of [undefined,{isFolder:true,pendingDocs:[]},{isFolder:true,pendingDocs:[],pendingManifest:true},
   {isFolder:true,pendingDocs:['page'],pendingManifest:false},{isFolder:false,pendingDocs:[],pendingManifest:false},
   {isFolder:true,pendingDocs:[],pendingManifest:false,lastError:'disk write failed'}]){
  const f=fixture();let reads=0;
  if(state===undefined) delete f.api.sch_SourceDocument.getPersistState;
  else f.api.sch_SourceDocument.getPersistState=async request=>{reads++;assert.equal(request.projectId,f.request.projectId);return {ok:true,value:state};};
  const r=await connectOwnedSourcePins(f.api,f.request);
  assert.equal(r.status,'incomplete');assert.equal(r.mutation_state,state===undefined?'not-started':'unknown');
  assert.equal(f.calls.length,state===undefined?0:1);assert.equal(reads,state===undefined?0:1);
 }
});
test('write rejection and persistence failure remain unknown without replay',async()=>{
 for(const change of [f=>f.api.sch_SourcePrimitiveWire.add=async()=>{f.calls.push('attempt');throw Error('disconnect');},
  f=>f.api.sch_SourceDocument.waitForPersistReady=async()=>({ok:false,error:{code:'PERSIST_FAILED'}}),
  f=>f.api.sch_SourceDocument.waitForPersistReady=async()=>({ok:true,value:{notApplicable:true}})]){
  const f=fixture();change(f);const r=await connectOwnedSourcePins(f.api,f.request);
  assert.equal(r.status,'incomplete');assert.equal(r.mutation_state,'unknown');assert.equal(f.calls.length,1);
 }
});

function observed(){
 const c={props:{Device:'dev',Designator:'R1'},pinInfoMap:{'1':{number:'1',name:'1',net:'OLD'},'2':{number:'2',name:'2',net:'OTHER'}}};
 const before={components:[{uniqueId:'gge1',x:100,y:100}],netlist:JSON.stringify({components:{gge1:c}})};
 const after=structuredClone(before),n=JSON.parse(after.netlist);n.components.gge1.pinInfoMap['1'].net='SIGNAL';n.components.gge1.pinInfoMap['2'].net='SIGNAL';after.netlist=JSON.stringify(n);
 const expected={wireId:'wire',points:[[100,100],[200,100],[200,200]],net:'SIGNAL',fromId:'gge1',fromPin:'1',toId:'gge1',toPin:'2'};
 const wires=[{primitiveId:'wire',net:'SIGNAL',line:[200,200,200,100,200,100,100,100]}];
 return {before,after,expected,wires};
}
test('fresh verification compares undirected independent segments and exact pin networks',()=>{
 const f=observed();assert.equal(verifyOwnedSourceConnection(f.before,f.after,f.wires,f.expected).status,'fresh-pin-net-and-segments-matched');
});
test('net name, changed geometry, missing endpoint and hidden extra segment cannot pass',()=>{
 for(const change of [f=>f.wires[0].line.push(200,200,300,200),f=>f.wires[0].net='WRONG',
  f=>f.after.components[0].x=105,f=>f.expected.fromPin='99',f=>f.wires=[],
  f=>{let n=JSON.parse(f.after.netlist);n.components.gge1.pinInfoMap['2'].net='WRONG';f.after.netlist=JSON.stringify(n);}]){
  const f=observed();change(f);assert.throws(()=>verifyOwnedSourceConnection(f.before,f.after,f.wires,f.expected));
 }
});
