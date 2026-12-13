import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {writeOwnedStub}=createRequire(import.meta.url)('../build/owned-schematic-write.cjs');
function fixture(){
 const request={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16),source_unique_id:'old',x:800,y:500,pin_number:'2',net:'EDA_STUB'};
 const source={uniqueId:'old',designator:'R1',component:{uuid:'dev',libraryUuid:'lib'},subPartName:'R.1',x:100,y:100};
 const entry={props:{Device:'dev',Designator:'R1'},pinInfoMap:{'1':{number:'1',name:'1',net:'GND'},'2':{number:'2',name:'2',net:'VDD'}}};
 const calls=[];let created=false,wired=false;
 const pins=(x,y)=>[{pinNumber:'1',x:x-20,y},{pinNumber:'2',x:x+20,y}];
 const api={
  lib_Device:{get:async()=>({uuid:'dev',libraryUuid:'lib'})},
  sch_PrimitiveComponent:{getAll:async()=>[{getState_UniqueId:()=> 'old',getAllPins:async()=>pins(100,100)}],
   create:async()=>{calls.push('create');created=true;return {getState_UniqueId:()=> 'new',getAllPins:async()=>pins(800,500)};}},
  sch_PrimitiveWire:{getAll:async()=>[],create:async(line,net)=>{calls.push('wire');wired=true;return {line,net};}},
  sch_Document:{save:async()=>{calls.push('save');return true;}},
  dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:request.page_uuid,parentProjectUuid:request.project_uuid,documentType:1,tabId:'tab'})},
  dmt_EditorControl:{closeDocument:async()=>{calls.push('close');return true;}}
 };
 const read=async()=>({components:[source,...(created?[{...source,uniqueId:'new',x:800,y:500}]:[])],
  netlist:JSON.stringify({components:{old:entry,...(created?{new:{props:{Device:'dev',Designator:'R2'},pinInfoMap:{'1':{number:'1',name:'1',net:''},'2':{number:'2',name:'2',net:wired?'EDA_STUB':''}}}}:{})}})});
 return {api,request,read,calls,entry};
}
test('typed write explicitly saves and closes before fresh reopen check; disk persistence stays unproven',async()=>{
 const f=fixture(),r=await writeOwnedStub(f.api,f.read,f.request);
 assert.equal(r.status,'save-close-reopen-read-matched');assert.deepEqual(f.calls,['create','wire','save','close']);
 assert.equal(r.persistence_verified,false);assert.equal(r.engineering_verified,false);
});
test('preflight failures do not mutate; context drift blocks mutation',async()=>{
 for(const alter of [f=>f.request.x=NaN,f=>f.request.x=801,f=>f.request.source_unique_id='missing',
  f=>f.api.sch_PrimitiveWire.getAll=async()=>[{line:[790,500,850,500]}],
  f=>f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:'other'})]){
  const f=fixture();alter(f);const r=await writeOwnedStub(f.api,f.read,f.request);
  assert.equal(r.status,'incomplete');assert.equal(f.calls.length,0);assert.ok(r.error);
 }
});
test('save false never closes/reopens or retries writes; partial state is retained',async()=>{
 const f=fixture();f.api.sch_Document.save=async()=>{f.calls.push('save');return false;};
 const r=await writeOwnedStub(f.api,f.read,f.request);
 assert.equal(r.status,'incomplete');assert.equal(r.saved,false);assert.match(r.error,/Save/);
 assert.deepEqual(f.calls,['create','wire','save']);assert.equal(r.created_unique_id,'new');
});
test('existing pin network changes prevent save',async()=>{
 const f=fixture(),read=f.read;let n=0;
 const r=await writeOwnedStub(f.api,async()=>{if(++n>1)f.entry.pinInfoMap['1'].net='WRONG';return read();},f.request);
 assert.equal(r.status,'incomplete');assert.match(r.error,/Existing pin/);assert.deepEqual(f.calls,['create','wire']);
});

test('unavailable or mismatched source library rejects before any mutation',async()=>{
 for(const device of [undefined,null,{}, {uuid:'wrong',libraryUuid:'lib'},{uuid:'dev',libraryUuid:'wrong'}]){
  const f=fixture();f.api.lib_Device.get=async()=>device;
  const r=await writeOwnedStub(f.api,f.read,f.request);
  assert.match(r.error,/Source library device/);assert.deepEqual(f.calls,[]);assert.equal(r.mutation_state,'not-started');
 }
});

test('mutation rejection remains unknown and is never retried',async()=>{
 const f=fixture();f.api.sch_PrimitiveComponent.create=async()=>{f.calls.push('create');throw Error('RPC disconnected');};
 const r=await writeOwnedStub(f.api,f.read,f.request);
 assert.equal(r.mutation_state,'unknown');assert.deepEqual(f.calls,['create']);assert.match(r.error,/RPC disconnected/);
});

test('net trailing newline is rejected before reads or writes',async()=>{
 const f=fixture();f.request.net+='\n';
 const r=await writeOwnedStub(f.api,async()=>{throw Error('should not read');},f.request);
 assert.match(r.error,/Invalid explicit write request/);assert.deepEqual(f.calls,[]);
});

test('create timeout preserves unknown mutation without replaying or attempting save',async()=>{
 const f=fixture();f.api.sch_PrimitiveComponent.create=()=>{f.calls.push('create');return new Promise(()=>{});};
 const r=await writeOwnedStub(f.api,f.read,f.request);
 assert.match(r.error,/Component create timed out/);assert.equal(r.mutation_state,'unknown');
 assert.deepEqual(f.calls,['create']);assert.equal(r.saved,undefined);
});
