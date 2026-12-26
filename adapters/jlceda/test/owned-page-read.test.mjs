import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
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

const scopedRequest={...request,board_uuid:'c'.repeat(16)};
const otherBoardUuid='d'.repeat(16);
function scopedFixture(){
 const f=fixture();
 f.project.data[0].uuid=scopedRequest.board_uuid;
 f.project.data[0].name='Board';
 f.project.data.push({itemType:'Board',uuid:otherBoardUuid,name:'Board',schematic:{page:[]}});
 return f;
}

test('scoped page read binds the exact board UUID in every returned sample; legacy payload stays unchanged',async()=>{
 const f=scopedFixture();
 const standalone=Function('return ('+readOwnedPage.toString()+')')();
 const result=await standalone(f.api,scopedRequest);
 assert.deepEqual(f.calls,[request.page_uuid]);
 assert.equal(result.board_uuid,scopedRequest.board_uuid);
 assert.deepEqual(result.samples.map(s=>s.board_uuid),[scopedRequest.board_uuid,scopedRequest.board_uuid]);
 const unscoped=await readOwnedPage(fixture().api,request);
 assert.equal(Object.hasOwn(unscoped,'board_uuid'),false);
 assert.ok(unscoped.samples.every(s=>!Object.hasOwn(s,'board_uuid')));
 const archive=await standalone(scopedFixture().api,scopedRequest,{archiveContextOnly:true});
 assert.equal(archive.board_uuid,scopedRequest.board_uuid);
 assert.equal(archive.netlist_scope,'not-run');
});

test('scoped page read rejects invalid, missing, different or duplicate board identity before page open',async()=>{
 for(const bad of [undefined,null,12,'',scopedRequest.board_uuid+'\n','C'.repeat(16)]){
  const f=scopedFixture();
  f.api.dmt_Project.getCurrentProjectInfo=async()=>assert.fail('malformed identity must fail before API reads');
  await assert.rejects(readOwnedPage(f.api,{...request,board_uuid:bad}),/Explicit board identity/);
  assert.equal(f.calls.length,0);
 }
 for(const change of [
  f=>delete f.project.data[0].uuid,
  f=>{f.project.data[0].uuid='e'.repeat(16);},
  f=>{f.project.data[1].uuid=scopedRequest.board_uuid;},
  f=>{f.project.data[1].schematic.page.push(f.project.data[0].schematic.page[0]);},
  f=>{f.project.data[1].schematic.page.push(f.project.data[0].schematic.page.pop());},
 ]){
  const f=scopedFixture();change(f);
  await assert.rejects(readOwnedPage(f.api,scopedRequest),/[Bb]oard|membership/);
  assert.equal(f.calls.length,0);
 }
});

test('scoped page read stops on board drift at any of the six sample context fences',async()=>{
 // Initial project read followed by before-components, before-netlist and
 // after-netlist fences for each of the two samples. Do not reopen on drift.
 for(let driftAt=2;driftAt<=7;driftAt++){
  const f=scopedFixture();let reads=0;
  f.api.dmt_Project.getCurrentProjectInfo=async()=>{
   if(++reads!==driftAt)return f.project;
   const drift=structuredClone(f.project);
   if(driftAt%2) drift.data[1].uuid=scopedRequest.board_uuid;
   else drift.data[1].schematic.page.push(drift.data[0].schematic.page.pop());
   return drift;
  };
  await assert.rejects(readOwnedPage(f.api,scopedRequest),/[Bb]oard|membership/);
  assert.equal(reads,driftAt);
  assert.deepEqual(f.calls,[request.page_uuid]);
 }
});

const manifestRequest={...scopedRequest,board_title:'地奇星RA6E2',schematic_uuid:'e'.repeat(16)};
function manifestFixture(withUuid=false){
 const f=scopedFixture(), b=f.project.data[0], s=b.schematic;
 if(!withUuid)delete b.uuid;
 Object.assign(b,{name:manifestRequest.board_title,parentProjectUuid:request.project_uuid});
 Object.assign(s,{itemType:'Schematic',uuid:manifestRequest.schematic_uuid,parentProjectUuid:request.project_uuid,parentBoardName:b.name});
 s.page[0].parentSchematicUuid=s.uuid;
 return f;
}

test('manifest context distinguishes a missing host board UUID from an explicit match',async()=>{
 for(const [withUuid,expected] of [[false,'manifest-bound-host-board-uuid-unavailable'],[true,'host-board-uuid']]){
  const f=manifestFixture(withUuid), r=await readOwnedPage(f.api,manifestRequest);
  assert.equal(r.board_uuid,manifestRequest.board_uuid);
  assert.equal(r.board_identity,expected);
  assert.deepEqual(r.samples.map(s=>s.board_identity),[expected,expected]);
  assert.deepEqual(f.calls,[request.page_uuid]);
  const archive=await readOwnedPage(manifestFixture(withUuid).api,manifestRequest,{archiveContextOnly:true});
  assert.equal(archive.board_identity,expected);
 }
 await assert.rejects(readOwnedPage(manifestFixture().api,scopedRequest),/Board membership/);
});

test('manifest context must be paired and cannot waive explicit board or parent conflicts',async()=>{
 for(const bad of [{...scopedRequest,board_title:manifestRequest.board_title},{...scopedRequest,schematic_uuid:manifestRequest.schematic_uuid},
   {...manifestRequest,board_title:'\t'}, {...manifestRequest,board_title:manifestRequest.board_title+'\n'}, {...manifestRequest,board_uuid:undefined}]){
  const f=manifestFixture();f.api.dmt_Project.getCurrentProjectInfo=async()=>assert.fail('invalid request called host');
  await assert.rejects(readOwnedPage(f.api,bad),/[Ii]dentity/);
 }
 for(const change of [
  b=>{b[0].uuid=null;}, b=>{b[0].uuid='';}, b=>{b[0].uuid=otherBoardUuid;}, b=>{b[1].uuid=manifestRequest.board_uuid;},
  b=>{delete b[0].parentProjectUuid;}, b=>{b[0].schematic.parentProjectUuid=otherBoardUuid;},
  b=>{b[0].name='different';}, b=>{b[0].schematic.parentBoardName='different';},
  b=>{b[0].schematic.page[0].parentSchematicUuid=otherBoardUuid;},
  b=>{b[1].schematic.uuid=manifestRequest.schematic_uuid;},
  b=>{b[1].schematic.page.push(b[0].schematic.page[0]);},
 ]){
  const f=manifestFixture();change(f.project.data);
  await assert.rejects(readOwnedPage(f.api,manifestRequest),/[Bb]oard|membership/);
  assert.equal(f.calls.length,0);
 }
});

test('manifest context refuses board identity mode changes and parent drift after sampling starts',async()=>{
 for(const [withUuid,change,expected] of [
  [false,b=>{b.uuid=manifestRequest.board_uuid;},/mode changed/],
  [true,b=>{delete b.uuid;},/mode changed/],
  [false,b=>{b.schematic.page[0].parentSchematicUuid=otherBoardUuid;},/membership mismatch/],
 ]){
  const f=manifestFixture(withUuid), get=f.api.sch_Netlist.getNetlist;let exports=0;
  f.api.sch_Netlist.getNetlist=async(...args)=>{exports++;change(f.project.data[0]);return await get(...args);};
  await assert.rejects(readOwnedPage(f.api,manifestRequest),expected);
  assert.equal(exports,1);
  assert.deepEqual(f.calls,[request.page_uuid]);
 }
});

test('scoped duplicate primitives produce counts and never return a successful sample',async()=>{
 const f=manifestFixture();
 const get=f.api.sch_PrimitiveComponent.getAll;
 f.api.sch_PrimitiveComponent.getAll=async(...args)=>{
  const [component]=await get(...args);
  return [component,{...component,primitiveId:'second-unit'},{...component,uniqueId:undefined}];
 };
 await assert.rejects(readOwnedPage(f.api,manifestRequest),/page=3, missing=1, duplicates=1, missing_with_designator=1, missing_with_device=1, project_enet=1/);
 assert.deepEqual(f.calls,[request.page_uuid]);
});

function duplicatePinFixture(getSecondPins){
 const f=manifestFixture();
 f.api.sch_PrimitiveComponent.getAll=async()=>[
  {primitiveId:'x',uniqueId:'u',designator:'U1',component:{uuid:'device'},subPartName:'first',getAllPins:async()=>[{primitiveId:'x-p1',pinNumber:'1',pinName:'VCC'},{primitiveId:'x-p2',pinNumber:2}]},
  {primitiveId:'y',uniqueId:'u',designator:'U1',component:{uuid:'device'},subPartName:'second',getAllPins:getSecondPins},
 ];
 return f;
}

test('duplicate diagnostics preserve units and ENET separately, and never guess absent pin fields',async()=>{
 for(const [read,status] of [[undefined,'unsupported'],[async()=>{throw Error('private error');},'read-failed'],[async()=>({}),'invalid-shape']]){
  const f=duplicatePinFixture(read);
  await assert.rejects(readOwnedPage(f.api,manifestRequest),err=>{
   assert.match(err.message,/duplicate/);
   assert.doesNotMatch(err.message,/private error/);
   const d=JSON.parse(err.message.split('; ')[1]);
   assert.equal(d.kind,'scoped-duplicate-identity-observation-v1');
   assert.equal(d.duplicate_group_count,1);
   const [g]=d.groups;
   assert.equal(g.unique_id,'u');
   assert.deepEqual(g.primitives.map(p=>p.subpart),['first','second']);
   assert.deepEqual(g.primitives[0].pins,[{id:'x-p1',number:'1',name:'VCC'},{id:'x-p2',number:null,name:null}]);
   assert.equal(g.primitives[1].pin_status,status);
   assert.equal(g.primitives[1].pin_count,null);
   assert.deepEqual(g.enet,{present:true,designator:'U1',device:'device',pin_count:1,pin_numbers:['1']});
   return true;
  });
 }
});

test('scope drift during duplicate pin collection suppresses the diagnostic and aborts further reads',async()=>{
 let drift=false, secondReads=0;
 const f=duplicatePinFixture(async()=>{secondReads++;return [];});
 const get=f.api.sch_PrimitiveComponent.getAll;
 f.api.sch_PrimitiveComponent.getAll=async()=>{
  const components=await get();
  components[0].getAllPins=async()=>{drift=true;return [];};
  return components;
 };
 const context=f.api.dmt_SelectControl.getCurrentDocumentInfo;
 f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({...await context(),tabId:drift?'different':'tab'});
 await assert.rejects(readOwnedPage(f.api,manifestRequest),err=>{
  assert.match(err.message,/Active context changed/);
  assert.doesNotMatch(err.message,/scoped-duplicate-identity-observation-v1/);
  return true;
 });
 assert.equal(secondReads,0);
});

const {verifyScopedMultiunitSample}=createRequire(import.meta.url)('../build/scoped-multiunit-match.cjs');
const serializedRead=Function('api','args',`return (${readOwnedPage.toString()})(api,args,{},(${verifyScopedMultiunitSample.toString()}))`);
function multiunitFixture(){
 const f=manifestFixture(true), schematic=manifestRequest.schematic_uuid;
 const args={...manifestRequest,source_identity:{
  contract:'scoped-multiunit-page-read-v1',source_identity_sha256:'f'.repeat(64),board_uuid:scopedRequest.board_uuid,
  schematic_uuid:schematic,page_uuid:request.page_uuid,groups:[{unique_id:'p',designator:'U1',device:'dev',symbol:'sym',units:[
   {primitive_id:'x',part_id:'A',pins:[{source_pin_id:'src',number:'01',name:'IN'}]},
   {primitive_id:'y',part_id:'B',pins:[{source_pin_id:'src',number:'1',name:'OUT'}]},
  ]}]}};
 const state={samples:0,pinReads:0,drift:false,whitespace:false,changeTab:false,tab:'tab'};
 f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:request.page_uuid,parentProjectUuid:request.project_uuid,tabId:state.tab,documentType:1});
 f.api.sch_PrimitiveComponent.getAll=async()=>{
  const sample=++state.samples;
  return [['x','A','01','IN'],['y','B','1','OUT']].map(([primitiveId,subPartName,pinNumber,pinName])=>({
   primitiveId,subPartName,uniqueId:'p',designator:'U1',component:{uuid:'dev'},getAllPins:async()=>{
    state.pinReads++;
    if(sample===2&&state.changeTab) state.tab='other';
    return [{primitiveId:primitiveId+'-src',pinNumber,pinName:sample===2&&state.drift?'changed':pinName}];
   }
  }));
 };
 f.api.sch_Netlist.getNetlist=async()=>JSON.stringify({projectId:request.project_uuid,components:{p:{
  props:{Designator:'U1',Device:'dev',Symbol:'sym','Unique ID':'p'},pinInfoMap:{'01':{number:'01',name:'IN',net:'A'},'1':{number:'1',name:'OUT',net:''}}
 }}})+(state.samples===2&&state.whitespace?' ':'');
 return {...f,args,state};
}

test('serialized host read and matcher preserve all units and raw ENET through two samples',async()=>{
 const f=multiunitFixture();const r=await serializedRead(f.api,f.args);
 assert.equal(f.state.samples,2);assert.equal(f.state.pinReads,4);assert.deepEqual(f.calls,[request.page_uuid]);
 assert.equal(r.components.length,2);assert.equal(r.selected_component_count,1);assert.equal(r.selected_pin_count,2);
 assert.deepEqual(r.samples.map(s=>s.multiunit.observed_pins.length),[2,2]);
 assert.equal(r.samples[0].netlist,r.samples[1].netlist);assert.equal(r.engineering_verified,false);
 const {source_identity,...legacy}=f.args;
 await assert.rejects(readOwnedPage(multiunitFixture().api,legacy),/identity missing or duplicate/);
 await assert.rejects(readOwnedPage(multiunitFixture().api,f.args),/fixed verifier required/);
});

for(const [flag,problem] of [['whitespace',/changed between samples/],['drift',/number or name mismatch/],['changeTab',/Active context changed/]]) {
 test(`serialized scoped multiunit rejects second-sample ${flag}`,async()=>{
  const f=multiunitFixture();f.state[flag]=true;
  await assert.rejects(serializedRead(f.api,f.args),problem);
  assert.equal(f.state.samples,2);
 });
}

test('manifest-bound empty page records project export count only on a rejected path',async()=>{
  const standalone=Function('return ('+readOwnedPage.toString()+')')();
  for(const [state,count,make] of [
    ['project-envelope-matched',1,get=>get('JLCEDA')],
    ['project-envelope-matched',0,()=>JSON.stringify({projectId:request.project_uuid,components:{}})],
    ['project-identity-unverified',null,()=>JSON.stringify({projectId:'other',components:{secretPart:{}}})],
    ['invalid-json',null,()=>'{broken'],
    ['read-failed',null,()=>{throw Error('private detail');}],
  ]){
    const f=manifestFixture(),get=f.api.sch_Netlist.getNetlist; let exports=0;
    f.api.sch_PrimitiveComponent.getAll=async()=>[];
    f.api.sch_Netlist.getNetlist=async kind=>{assert.equal(kind,'JLCEDA');exports++;return make(get);};
    await assert.rejects(standalone(f.api,manifestRequest),error=>{
      assert.match(error.message,/^Nonempty component inventory required; /);
      assert.doesNotMatch(error.message,/private detail|secretPart|Designator/);
      const obs=JSON.parse(error.message.split('; ')[1]);
      assert.deepEqual(obs,{kind:'scoped-empty-page-enet-observation-v1',board_identity:'manifest-bound-host-board-uuid-unavailable',
        page_component_count:0,enet_state:state,enet_component_count:count,enet_page_scope:'unknown',engineering_verified:false});
      return true;
    });
    assert.equal(exports,1);assert.deepEqual(f.calls,[request.page_uuid]);
  }
 });

test('empty-page diagnostics fail on context drift without retaining ENET metadata',async()=>{
  for(const at of ['before','after']){
    const f=manifestFixture(),context=f.api.dmt_SelectControl.getCurrentDocumentInfo,exportEnet=f.api.sch_Netlist.getNetlist;
    let drift=false,exports=0;
    f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({...await context(),...(drift ? {tabId:'other'} : {})});
    f.api.sch_PrimitiveComponent.getAll=async()=>{drift=at==='before';return [];};
    f.api.sch_Netlist.getNetlist=async kind=>{exports++;drift=true;return exportEnet(kind);};
    await assert.rejects(readOwnedPage(f.api,manifestRequest),error=>error.message==='Active context changed');
    assert.equal(exports,at==='before'?0:1);
  }
 });

const {observeOwnedEnetContextSequence}=createRequire(import.meta.url)('../build/owned-page-read.cjs');
function scopeControlFixture(){
 const f=manifestFixture(true), a=manifestRequest;
 const b={...a, board_uuid:'1'.repeat(16), board_title:'Second', schematic_uuid:'2'.repeat(16),page_uuid:'3'.repeat(16)};
 const other=structuredClone(f.project.data[0]);
 Object.assign(other,{name:b.board_title,uuid:b.board_uuid});
 Object.assign(other.schematic,{uuid:b.schematic_uuid,parentBoardName:b.board_title});
 Object.assign(other.schematic.page[0],{uuid:b.page_uuid,parentSchematicUuid:b.schematic_uuid});
 f.project.data.push(other);
 let active;
 f.api.dmt_EditorControl.openDocument=async id=>{f.calls.push(id);active=id;return `tab-${id}`;};
 f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:active,parentProjectUuid:a.project_uuid,tabId:`tab-${active}`,documentType:1});
 f.api.dmt_EditorControl.waitForDocumentReady=async id=>{assert.equal(id,`tab-${active}`);return true;};
 f.api.sch_Document={waitForAllDocsConsistent:async options=>{assert.deepEqual(options,{timeoutMs:5000});return {ok:true,timeout:false};}};
 f.api.sch_PrimitiveComponent.getAll=async()=>active===a.page_uuid ? [{}] : [];
 f.api.sch_Netlist.getNetlist=async()=>JSON.stringify({projectId:a.project_uuid,components:active===a.page_uuid ? {c:{}} : {}});
 return {...f,a,b};
}

test('only census grants the longer consistency wait and still stops on timeout',async()=>{
 const {api,a}=scopeControlFixture();
 const options={scopeControl:true,census:true};
 let waits=0;
 api.sch_Document.waitForAllDocsConsistent=async arg=>{
   assert.deepEqual(arg,{timeoutMs:10000});waits++;return {ok:false,timeout:true};
 };
 for(const bad of [{census:true},{...options,census:false},{...options,netlistFile:true},{...options,instancePins:true}])
   await assert.rejects(readOwnedPage(api,a,bad));
 await assert.rejects(readOwnedPage(api,a,options),/consistency timed out/);
 assert.equal(waits,1);
});

const instanceOptions={scopeControl:true,instancePins:true};
function instanceFixture(){
 const f=scopeControlFixture(),reads=[];
 const pin=(id,number,name,nc)=>({getState_PrimitiveId:()=>id,getState_PinNumber:()=>number,
  getState_PinName:()=>name,getState_NoConnected:()=>nc,extra:'private'});
 const rows=[[pin('p2','01','时钟',false),pin('p1','2','',undefined)],[pin('p3','1','NC',true)]];
 const parts=rows.map((pins,i)=>({getState_ComponentType:()=>'part',getState_PrimitiveId:()=>'e'+i,
  getState_UniqueId:()=>'uid'+i,getState_Designator:()=>'U'+(i+1),getState_SubPartName:()=>i?'B':undefined,
  getAllPins:async()=>{reads.push(i);return pins;},extra:'private'}));
 f.api.sch_PrimitiveComponent.getAll=async(...args)=>{assert.deepEqual(args,['part',false]);return parts;};
 f.api.sch_Netlist.getNetlist=async()=>JSON.stringify({projectId:f.a.project_uuid,components:{uid0:{},uid1:{}}});
 return {...f,parts,rows,reads};
}

test('serialized page read preserves instance order, exact labels and all three NC states',async()=>{
 const {api,a,reads,calls}=instanceFixture();
 const portable=Function('return ('+readOwnedPage.toString()+')')();
 const result=await portable(api,a,instanceOptions);
 assert.deepEqual(calls,[a.page_uuid]);
 assert.deepEqual(reads,[0,1]);
 assert.deepEqual(result.instance_pins,[
  {primitive_id:'e0',unique_id:'uid0',designator:'U1',subpart_name:null,pins:[
   {primitive_id:'p2',number:'01',name:'时钟',no_connected:false},
   {primitive_id:'p1',number:'2',name:'',no_connected:null}]},
  {primitive_id:'e1',unique_id:'uid1',designator:'U2',subpart_name:'B',pins:[
   {primitive_id:'p3',number:'1',name:'NC',no_connected:true}]},
 ]);
 assert.equal(result.page_component_count,2);
 assert.equal(result.netlist_file,undefined);
 assert.equal(result.engineering_verified,false);
 assert.equal(result.enet_page_scope,'unknown');
 assert.equal(result.revision_authority,'unknown');
});

test('instance reads reject empty, malformed or missing component and pin values',async()=>{
 for(const breakInput of [
  f=>{f.parts.length=0;}, f=>{f.parts[0].getState_ComponentType=()=>'netflag';},
  f=>{delete f.parts[0].getAllPins;},f=>{f.parts[0].getState_UniqueId=()=>undefined;},
  f=>{f.parts[0].getState_Designator=()=>'';},f=>{f.parts[0].getAllPins=async()=>undefined;},
  f=>{f.rows[0].length=0;},f=>{delete f.rows[0][0].getState_NoConnected;},
  f=>{f.rows[0][0].getState_PrimitiveId=()=>'';},f=>{f.rows[0][0].getState_PinName=()=>undefined;},
  f=>{f.rows[0][0].getState_PinNumber=()=>1;},f=>{f.rows[0][0].getState_NoConnected=()=>null;},
  f=>{f.rows[0][0].getState_NoConnected=()=>'false';},
  f=>{f.rows[0][0].getState_PinName=()=>'a'.repeat(129);},
  f=>{f.rows[0][0].getState_PinName=()=>'A\n';},
  f=>{f.parts.push(...Array(511).fill(f.parts[1]));},
  f=>{f.rows[0].push(...Array(255).fill(f.rows[0][0]));},
  f=>{f.rows[0].push(...Array(254).fill(f.rows[0][0]));f.parts.unshift(...Array(7).fill(f.parts[0]));},
 ]){
  const f=instanceFixture();breakInput(f);
  await assert.rejects(readOwnedPage(f.api,f.a,instanceOptions),breakInput.toString());
 }
});

test('a rejected pin read or changed tab stops the next component without retry',async()=>{
 for(const fails of [true,false]){
  const {api,a,parts,rows,reads}=instanceFixture();
  parts[0].getAllPins=async()=>{
   reads.push(0);
   if(fails)throw Error('host rejected');
   const current=api.dmt_SelectControl.getCurrentDocumentInfo;
   api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({...await current(),tabId:'another'});
   return rows[0];
  };
  await assert.rejects(readOwnedPage(api,a,instanceOptions));
  assert.deepEqual(reads,[0]);
 }
});

test('instance option is explicit and exclusive, legacy control never reads pins',async()=>{
 for(const options of [{instancePins:true},{scopeControl:true,instancePins:false},
   {...instanceOptions,netlistFile:true},{...instanceOptions,archiveContextOnly:true},
   {...instanceOptions,allowEmpty:true},{...instanceOptions,captureEnet:true}]){
  const {api,a,calls}=instanceFixture();
  await assert.rejects(readOwnedPage(api,a,options));
  assert.deepEqual(calls,[]);
 }
 const {api,a,reads}=instanceFixture();
 assert.equal((await readOwnedPage(api,a,{scopeControl:true})).instance_pins,undefined);
 assert.deepEqual(reads,[]);
});

test('file observation brackets one fixed export with barriers and preserves the original bytes',async()=>{
 const {api,a,calls}=scopeControlFixture(),options={scopeControl:true,netlistFile:true};
 const sequence=[],bytes=Buffer.from('\ufeff{"示例":1}\r\n');
 api.sch_Document.waitForAllDocsConsistent=async()=>{sequence.push('settle');return {ok:true,timeout:false};};
 const text=api.sch_Netlist.getNetlist;
 api.sch_Netlist.getNetlist=async()=>{sequence.push('text');return text();};
 api.sch_ManufactureData={getNetlistFile:async(...args)=>{
   sequence.push(args);return new File([bytes],'../ignored.enet');
 }};
 const read=Function('return ('+readOwnedPage.toString()+')')();
 const result=await read(api,a,options);
 assert.deepEqual(sequence,['settle','text','settle',[undefined,'JLCEDA'],'settle']);
 assert.deepEqual(calls,[a.page_uuid]);
 assert.deepEqual(result.netlist_file,{base64:bytes.toString('base64'),size:bytes.length});
 assert.equal(result.enet_page_scope,'unknown');
});

test('file array buffers from a different renderer realm retain their byte identity',async()=>{
 const {api,a}=scopeControlFixture();
 const buffer=runInNewContext('new Uint8Array([0,128,255]).buffer');
 assert.equal(buffer instanceof ArrayBuffer,false);
 api.sch_ManufactureData={getNetlistFile:async()=>({size:3,arrayBuffer:async()=>buffer})};
 const result=await readOwnedPage(api,a,{scopeControl:true,netlistFile:true});
 assert.deepEqual(result.netlist_file,{size:3,base64:'AID/'});
});

test('file observation fails closed without retry, including late drift and barrier failure',async()=>{
 for(const cause of ['unavailable','missing','reject','size','oversize','bytes','shape','drift','late','before','after']){
  const {api,a,calls}=scopeControlFixture();
  let attempts=0,waits=0;
  api.sch_Document.waitForAllDocsConsistent=async()=>{
   waits++;
   return (cause==='before'&&waits===2)||(cause==='after'&&waits===3)?{ok:false,timeout:true}:{ok:true,timeout:false};
  };
  const drift=()=>{api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:'wrong'});};
  if(cause!=='unavailable')api.sch_ManufactureData={getNetlistFile:async()=>{
    attempts++;
    if(cause==='missing')return;
    if(cause==='reject')throw Error('rejected');
    if(cause==='drift')drift();
    return {size:cause==='size'?0:cause==='oversize'?1048577:2,arrayBuffer:async()=>{
      if(cause==='late')drift();
      return cause==='shape'?[1,2]:new ArrayBuffer(cause==='bytes'?1:2);
    }};
  }};
  await assert.rejects(readOwnedPage(api,a,{scopeControl:true,netlistFile:true}),cause);
  assert.equal(attempts,['unavailable','before'].includes(cause)?0:1,cause);
  assert.deepEqual(calls,[a.page_uuid]);
 }
 const {api,a,calls}=scopeControlFixture();
 for(const options of [{netlistFile:true},{netlistFile:false,scopeControl:true},{netlistFile:true,scopeControl:true,allowEmpty:true}])
   await assert.rejects(readOwnedPage(api,a,options));
 assert.deepEqual(calls,[]);
});

test('scope sequence samples A, B, A serially in one project without certifying ENET scope',async()=>{
 const {api,calls,a,b}=scopeControlFixture();
 const result=await observeOwnedEnetContextSequence(api,[a,b],readOwnedPage);
 assert.deepEqual(calls,[a.page_uuid,b.page_uuid,a.page_uuid]);
 assert.deepEqual(result.observations.map(x=>[x.page_component_count,x.enet_component_count]),[[1,1],[0,0],[1,1]]);
 assert.equal(result.first_page_exact_enet_repeat,true);
 assert.equal(result.board_changed,true);
 assert.equal(result.enet_page_scope,'unknown');
 assert.equal(result.revision_authority,'unknown');
 assert.equal(result.engineering_verified,false);
});

function sameBoardScopeFixture(mode){
 const f=scopeControlFixture(), b={...f.b,board_uuid:f.a.board_uuid,board_title:f.a.board_title,schematic_uuid:f.a.schematic_uuid};
 const secondPage=f.project.data.pop().schematic.page[0];
 f.project.data[0].schematic.page.push({...secondPage,parentSchematicUuid:b.schematic_uuid});
 const anchors=[{designator:'R17',net:'LOCAL_A'},{designator:'C32',net:'LOCAL_B'}];
 f.api.sch_PrimitiveComponent.getAll=async()=>[{}];
 f.api.sch_Netlist.getNetlist=async()=>{
  const second=f.calls.at(-1)===b.page_uuid;
  const indices=mode==='board-wide'?[0,1]:[second&&mode!=='stale-middle'?1:0];
  const components=Object.fromEntries(indices.map(i=>[`uid${i}`,{props:{Designator:anchors[i].designator},pinInfoMap:{'1':{net:anchors[i].net}}}]));
  return JSON.stringify({projectId:f.a.project_uuid,components});
 };
 return {...f,b};
}

test('same-board nonempty pages retain distinct electrical anchors even when their counts match',async()=>{
 const {api,calls,a,b}=sameBoardScopeFixture('page-local');
 const r=await observeOwnedEnetContextSequence(api,[a,b],readOwnedPage);
 assert.deepEqual(calls,[a.page_uuid,b.page_uuid,a.page_uuid]);
 assert.equal(r.board_changed,false);
 assert.deepEqual(r.observations.map(x=>[x.page_component_count,x.enet_component_count]),[[1,1],[1,1],[1,1]]);
 assert.deepEqual(r.observations.map(x=>Object.values(JSON.parse(x.raw_enet).components)
   .map(c=>[c.props.Designator,c.pinInfoMap['1'].net])),[[['R17','LOCAL_A']],[['C32','LOCAL_B']],[['R17','LOCAL_A']]]);
 assert.notEqual(r.observations[0].raw_enet,r.observations[1].raw_enet);
 assert.equal(r.first_page_exact_enet_repeat,true);
 assert.equal(r.enet_page_scope,'unknown');
 assert.equal(r.revision_authority,'unknown');
});

test('same-board board-wide or stale middle ENET remains diagnostic even with an exact A repeat',async()=>{
 for(const mode of ['board-wide','stale-middle']){
  const {api,a,b}=sameBoardScopeFixture(mode);
  const r=await observeOwnedEnetContextSequence(api,[a,b],readOwnedPage);
  assert.equal(r.observations[0].raw_enet,r.observations[1].raw_enet);
  assert.equal(r.first_page_exact_enet_repeat,true);
  assert.equal(r.enet_page_scope,'unknown');
  assert.equal(r.revision_authority,'unknown');
  assert.equal(r.design_write,'not-run');
  assert.equal(r.engineering_verified,false);
 }
});

test('scope sequence stops on wrong active page or wrong ENET project without a third sample',async()=>{
 for(const failure of ['active','enet']){
  const {api,calls,a,b}=scopeControlFixture();
  if(failure==='active'){
   const get=api.dmt_SelectControl.getCurrentDocumentInfo;
   api.dmt_SelectControl.getCurrentDocumentInfo=async()=>{const doc=await get();return calls.length===2 ? {...doc,uuid:a.page_uuid}:doc;};
  }else{
   const get=api.sch_Netlist.getNetlist;
   api.sch_Netlist.getNetlist=async()=>calls.length===2 ? JSON.stringify({projectId:'wrong',components:{}}):get();
  }
  await assert.rejects(observeOwnedEnetContextSequence(api,[a,b],readOwnedPage),/Active context changed|ENET project identity/);
  assert.deepEqual(calls,[a.page_uuid,b.page_uuid]);
 }
});

test('scope sequence does not query ENET if canvas consistency is missing, times out or returns unavailable',async()=>{
 for(const sample of [undefined,{ok:false,timeout:true},{ok:false,timeout:false},{ok:true,timeout:true}]){
  const {api,calls,a,b}=scopeControlFixture();
  api.sch_Document=sample ? {waitForAllDocsConsistent:async()=>sample} : undefined;
  api.sch_Netlist.getNetlist=async()=>assert.fail('Unexpected ENET call');
  await assert.rejects(observeOwnedEnetContextSequence(api,[a,b],readOwnedPage),/canvas consistency/);
  assert.deepEqual(calls,[a.page_uuid]);
 }
});


test('scope sequence reports the failing sample and preserves the read boundary',async()=>{
 for(const [index,label] of ['A-first','B','A-return'].entries()){
  const {api,calls,a,b}=scopeControlFixture();
  let reads=0, waits=0;
  const getNetlist=api.sch_Netlist.getNetlist;
  api.sch_Netlist.getNetlist=async(...args)=>{reads++;return getNetlist(...args);};
  api.sch_Document.waitForAllDocsConsistent=async()=>waits++===index ? {ok:false,timeout:true} : {ok:true,timeout:false};
  await assert.rejects(observeOwnedEnetContextSequence(api,[a,b],readOwnedPage),
    {message:`ENET context sample ${label}: Scope control canvas consistency timed out`});
  assert.deepEqual(calls,[a.page_uuid,b.page_uuid,a.page_uuid].slice(0,index+1));
  assert.equal(reads,index);
 }
});

test('cold ENET archive waits beyond 4s once, but cannot open after the watchdog',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const opts={archiveContextOnly:true,captureEnet:true};
 for(const late of [false,true]){
  const f=manifestFixture(true);
  let reads=0, waits=0, ready;
  f.api.dmt_Project.getCurrentProjectInfo=async()=>reads++ ? f.project : {...f.project,data:[]};
  f.api.dmt_Project.waitForReady=async(id,ms)=>{
   waits++; assert.equal(id,manifestRequest.project_uuid); assert.equal(ms,10000);
   return new Promise(resolve=>{ready=resolve;});
  };
  const result=readOwnedPage(f.api,manifestRequest,opts);
  const rejected=late && assert.rejects(result,/empty project tree wait timed-out/);
  await new Promise(setImmediate);
  t.mock.timers.tick(late ? 10000 : 4500);
  if(late)await rejected;
  ready(true);
  if(!late)assert.equal((await result).empty_tree_wait.state,'ready');
  await new Promise(setImmediate);
  assert.equal(waits,1);
  assert.equal(f.calls.length,late ? 0 : 1);
 }
 await assert.rejects(readOwnedPage(fixture().api,request,opts),/manifest-bound archive/);
});

test('manifest-bound archive requires successful wait and unique live membership',async()=>{
 for(const failure of ['wait','duplicate','drift']){
  const f=manifestFixture(true), base=f.project; let reads=0;
  f.api.dmt_Project.getCurrentProjectInfo=async()=>{
   reads++;
   if(reads===1)return {...base,data:[]};
   if(failure==='duplicate')return {...base,data:[...base.data,base.data[0]]};
   if(failure==='drift'&&reads===3)return {...base,data:[]};
   return base;
  };
  f.api.dmt_Project.waitForReady=async(id,ms)=>{assert.equal(id,manifestRequest.project_uuid);assert.equal(ms,4000);return failure!=='wait';};
  f.api.dmt_EditorControl.waitForDocumentReady=async(tab,ms)=>{assert.equal(tab,'tab');assert.equal(ms,5000);return true;};
  await assert.rejects(readOwnedPage(f.api,manifestRequest,{archiveContextOnly:true}),failure==='wait'?/empty project tree wait false/:/Page membership missing or ambiguous/);
  assert.equal(f.calls.length,failure==='drift'?1:0);
  assert.equal(reads,{wait:1,duplicate:2,drift:3}[failure]);
 }
});


test('scoped A/B sequence identifies rejected host operations without exporting or retrying',async()=>{
 for(const [apiName,method,stage,opened,sqlite] of [
  ['dmt_Project','getReadyState','project-ready-state',0,true],
  ['dmt_EditorControl','openDocument','document-open',0,true],
  ['dmt_EditorControl','waitForDocumentReady','document-ready',1,true],
  ['dmt_SelectControl','getCurrentDocumentInfo','active-document-read',1,true],
  ['sch_Document','waitForAllDocsConsistent','canvas-consistency',1,true],
  ['sch_Netlist','getNetlist','enet-read',1,false],
 ]){
  const {api,calls,a,b}=scopeControlFixture(); let attempts=0, exports=0;
  const original=api.sch_Netlist.getNetlist;
  api.sch_Netlist.getNetlist=async(...args)=>{exports++;return original(...args);};
  api[apiName][method]=()=>{
   attempts++;
   return Promise.reject(Object.assign(new Error('Private database path'),{code:sqlite?'SQLITE_CANTOPEN':'other'}));
  };
  // Like the command bridge, execute the functions reconstructed from their emitted source.
  const portableRead=Function('return ('+readOwnedPage.toString()+');')();
  await assert.rejects(observeOwnedEnetContextSequence(api,[a,b],portableRead),{
   message:`ENET context sample A-first: Scoped page ${stage} rejected${sqlite?' (SQLITE_CANTOPEN)':''}`,
  });
  assert.equal(attempts,1); assert.equal(exports,0);
  assert.deepEqual(calls,opened?[a.page_uuid]:[]);
 }
});
