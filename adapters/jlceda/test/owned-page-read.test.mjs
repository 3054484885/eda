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

