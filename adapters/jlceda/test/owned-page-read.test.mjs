import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {readOwnedPage}=createRequire(import.meta.url)('../build/owned-page-read.cjs');
const request={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16)};
function fixture(){
 const calls=[];
 const project={uuid:request.project_uuid,itemType:'Project',data:[{itemType:'Board',schematic:{page:[{itemType:'Schematic Page',uuid:request.page_uuid}]}}]};
 const api={dmt_Project:{getCurrentProjectInfo:async()=>project,getReadyState:async()=> 'ready'},
 dmt_EditorControl:{openDocument:async id=>{calls.push(id);return 'tab';},waitForDocumentReady:async()=>true},
 dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:request.page_uuid,parentProjectUuid:request.project_uuid,tabId:'tab',documentType:1})},
 sch_PrimitiveComponent:{getAll:async(type,all)=>{assert.equal(type,'part');assert.equal(all,false);return [{primitiveId:'x',uniqueId:'u',designator:'U1',component:{uuid:'device'}}];}},
 sch_Netlist:{getNetlist:async type=>{assert.equal(type,'JLCEDA');return JSON.stringify({projectId:request.project_uuid,components:{u:{props:{Designator:'U1',Device:'device'},pinInfoMap:{'1':{number:'1',name:'VCC',net:'VDD'}}}}});}}};
 return {api,calls,project};
}
test('fixed page sequence opens exactly once and retains raw inventory and netlist',async()=>{
 const f=fixture(),r=await readOwnedPage(f.api,request);
 assert.deepEqual(f.calls,[request.page_uuid]);assert.equal(r.design_write,'not-run');assert.equal(r.components.length,1);
 assert.equal(r.selected_pin_count,1);assert.equal(r.engineering_verified,false);assert.notEqual(r.project,f.project);
});
test('wrong project or missing/duplicate page stops before opening',async()=>{
 for(const alter of [f=>f.project.uuid='wrong',f=>f.project.data=[],f=>f.project.data.push(f.project.data[0])]){
 const f=fixture();alter(f);await assert.rejects(readOwnedPage(f.api,request));assert.equal(f.calls.length,0);
 }
});
test('identities reject numeric coercion and trailing line terminators before API reads',async()=>{
 for(const bad of [1234567890123456, request.page_uuid+'\n',request.page_uuid+'\r\n', null, undefined]){
  const f=fixture();let reads=0;
  f.api.dmt_Project.getCurrentProjectInfo=async()=>{reads++;return f.project;};
  for(const key of ['project_uuid','page_uuid']) await assert.rejects(readOwnedPage(f.api,{...request,[key]:bad}),/Explicit project/);
  assert.equal(reads,0);assert.equal(f.calls.length,0);
 }
});
test('failed open, false readiness, active drift and absent inventory fail without retry',async()=>{
 for(const alter of [f=>f.api.dmt_EditorControl.openDocument=async id=>{f.calls.push(id);return undefined;},
 f=>f.api.dmt_EditorControl.waitForDocumentReady=async()=>false,
 f=>f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:'other'}),
 f=>f.api.sch_PrimitiveComponent.getAll=async()=>[],f=>f.api.sch_Netlist.getNetlist=async()=> '']){
 const f=fixture();alter(f);await assert.rejects(readOwnedPage(f.api,request));assert.equal(f.calls.length,1);
 }
});
test('wrong netlist project, changed device and absent pinInfoMap are not empty connectivity success',async()=>{
 for(const change of [n=>n.projectId='other',n=>n.components.u.props.Device='other',n=>delete n.components.u.pinInfoMap,
 n=>n.components.u.pinInfoMap['1'].number='2',n=>n.components.u.pinInfoMap['1'].net=null]){
 const f=fixture(),get=f.api.sch_Netlist.getNetlist;
 f.api.sch_Netlist.getNetlist=async type=>{const n=JSON.parse(await get(type));change(n);return JSON.stringify(n);};
 await assert.rejects(readOwnedPage(f.api,request));assert.equal(f.calls.length,1);
 }
});
test('matching absent, blank or non-string identities never count as supported component identities',async()=>{
 for(const bad of [undefined,'',' ',42,null]) for(const which of ['designator','device']){
  const f=fixture(),parts=f.api.sch_PrimitiveComponent.getAll,netlist=f.api.sch_Netlist.getNetlist;
  f.api.sch_PrimitiveComponent.getAll=async(...args)=>{const c=await parts(...args);if(which==='designator')c[0].designator=bad;else c[0].component.uuid=bad;return c;};
  f.api.sch_Netlist.getNetlist=async(...args)=>{const n=JSON.parse(await netlist(...args));n.components.u.props[which==='designator'?'Designator':'Device']=bad;return JSON.stringify(n);};
  await assert.rejects(readOwnedPage(f.api,request),/identity/);assert.equal(f.calls.length,1);
 }
});

test('same-count inventory changes between samples fail; never reopen to repair them',async()=>{
 const f=fixture(), get=f.api.sch_PrimitiveComponent.getAll;let n=0;
 f.api.sch_PrimitiveComponent.getAll=async(...args)=>{const parts=await get(...args);parts[0].x=++n;return parts;};
 await assert.rejects(readOwnedPage(f.api,request),/changed between samples/);
 assert.equal(n,2);assert.equal(f.calls.length,1);
});

test('initially pending tree is observed again before the one page open',async()=>{
 const f=fixture();let reads=0;
 f.api.dmt_Project.getCurrentProjectInfo=async()=>++reads===1?{...f.project,data:[]}:f.project;
 const result=await readOwnedPage(f.api,request);
 assert.equal(result.stability,'two-consecutive-samples-equal');
 assert.equal(result.samples.length,2);assert.equal(result.atomic_snapshot,false);
 assert.equal(f.calls.length,1);
});

test('explicit empty baseline requires three stable samples and a truly empty project netlist',async()=>{
 const empty=()=>{const f=fixture();f.api.sch_PrimitiveComponent.getAll=async()=>[];
  f.api.sch_Netlist.getNetlist=async()=>JSON.stringify({projectId:request.project_uuid,components:{}});return f;};
 const f=empty(),r=await readOwnedPage(f.api,request,{allowEmpty:true});
 assert.equal(r.samples.length,3);assert.equal(r.stability,'three-consecutive-empty-samples-equal');
 assert.equal(r.selected_pin_count,0);assert.equal(f.calls.length,1);
 await assert.rejects(readOwnedPage(empty().api,request),/Nonempty/);
 const mismatch=empty();mismatch.api.sch_Netlist.getNetlist=fixture().api.sch_Netlist.getNetlist;
 await assert.rejects(readOwnedPage(mismatch.api,request,{allowEmpty:true}),/explicit empty project netlist/);
 const drift=empty();let n=0;drift.api.sch_Netlist.getNetlist=async()=>JSON.stringify({projectId:request.project_uuid,components:{},epoch:++n===3?2:1});
 await assert.rejects(readOwnedPage(drift.api,request,{allowEmpty:true}),/changed between samples/);
 for(const bad of [{allowEmpty:'true'},{allowEmpty:true,skip:true}])await assert.rejects(readOwnedPage(empty().api,request,bad),/option/);
});

test('archive context preserves owner and tab checks without calling electrical APIs', async()=>{
 const f=fixture();
 f.api.sch_PrimitiveComponent.getAll=f.api.sch_Netlist.getNetlist=async()=>assert.fail('electrical read called');
 const r=await readOwnedPage(f.api,request,{archiveContextOnly:true});
 assert.deepEqual(f.calls,[request.page_uuid]);
 assert.equal(r.scope,'archive-context-only');assert.equal(r.netlist_scope,'not-run');
 assert.equal('netlist' in r,false);assert.equal('samples' in r,false);assert.equal(r.engineering_verified,false);
 const drift=fixture();drift.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({...r.after,tabId:'other'});
 await assert.rejects(readOwnedPage(drift.api,request,{archiveContextOnly:true}),/Active context changed/);
 await assert.rejects(readOwnedPage(f.api,request,{archiveContextOnly:true,allowEmpty:true}),/option/);
});
