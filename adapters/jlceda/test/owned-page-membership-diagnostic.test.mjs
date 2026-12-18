import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {readOwnedPage,observeOwnedEnetContextSequence}=createRequire(import.meta.url)('../build/owned-page-read.cjs');
const request={project_uuid:'a'.repeat(64),board_uuid:'b'.repeat(16),schematic_uuid:'c'.repeat(16),page_uuid:'d'.repeat(16),board_title:'private-board-title'};
const page={itemType:'Schematic Page',uuid:request.page_uuid};
const board=(schematic)=>({itemType:'Board',uuid:request.board_uuid,name:request.board_title,schematic});
const fixture=(data)=>({dmt_Project:{getCurrentProjectInfo:async()=>({uuid:request.project_uuid,itemType:'Project',data}),
 getReadyState:async()=>assert.fail('must reject membership before ready/open')},
 dmt_EditorControl:{openDocument:async()=>assert.fail('must not open'),waitForDocumentReady:async()=>assert.fail('must not wait')},
 sch_Netlist:{getNetlist:async()=>assert.fail('must not export')}});
const parse=(error)=>{
 assert.match(error.message,/Page membership missing or ambiguous; tree_diagnostic=/);
 assert.ok(!error.message.includes(request.board_title));
 for(const key of ['project_uuid','board_uuid','schematic_uuid','page_uuid']) assert.ok(!error.message.includes(request[key]));
 return JSON.parse(error.message.split('tree_diagnostic=')[1]);
};
test('renderer sequence surfaces absent typed membership without disclosing tree text',async(t)=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let reads=0;
 const api=fixture([board({uuid:request.schematic_uuid,page:[{...page,itemType:'wrong-private-type'}]}),
  board({uuid:request.page_uuid,pages:[page]}),board({page:{arbitrary:'private-object'}}),board([])]);
 const read=api.dmt_Project.getCurrentProjectInfo;
 api.dmt_Project.getCurrentProjectInfo=async()=>{reads++;return read();};
 const run=Function('api','pages',`return (${observeOwnedEnetContextSequence.toString()})(api,pages,(${readOwnedPage.toString()}))`);
 const check=assert.rejects(run(api,[request,{...request,page_uuid:'e'.repeat(16)}]),err=>{
  assert.match(err.message,/^ENET context sample A-first:/);
  const x=parse(err);
  assert.equal(x.match_state,'none');assert.equal(x.reads,10);assert.equal(x.phase,'readiness');assert.equal(x.truncated,false);
  assert.equal(x.counts.schematic_array,1);assert.equal(x.counts.schematic_uuid_matches,1);
  assert.equal(x.counts.page_uuid_on_schematic,1);assert.equal(x.counts.page_object,1);
  assert.equal(x.counts.page_uuid_on_untyped_page,1);assert.equal(x.counts.page_uuid_on_alias_page,1);
  assert.equal(x.counts.page_uuid_on_page,0);
  assert.doesNotMatch(err.message,/wrong-private-type|private-object/);
  return true;
 });
 for(let n=0;n<12;n++) {await new Promise(setImmediate); t.mock.timers.tick(200);}
 await check; assert.equal(reads,10);
});
test('exact duplicate failure remains authoritative when diagnostic sampling truncates',async()=>{
 const data=[board({uuid:request.schematic_uuid,page:[page,...Array(256).fill(null),page]})];
 await assert.rejects(readOwnedPage(fixture(data),request,{scopeControl:true}),err=>{
  const x=parse(err);
  assert.equal(x.match_state,'multiple'); assert.equal(x.reads,1); assert.equal(x.truncated,true);
  assert.equal(x.counts.array_entries,256); assert.equal(x.counts.page_uuid_on_page,1);
  return true;
 });
});
test('ordinary page read retains its exact historical error',async()=>{
 await assert.rejects(readOwnedPage(fixture([board({page:[page,page]})]),request),
  err=>err.message==='Page membership missing or ambiguous');
});

for (const [label, implementation] of [
  ['unavailable', undefined],
  ['false', async()=>false],
  ['unexpected', async()=>({value:'private-value'})],
  ['rejected', async()=>{throw Error('private-value');}],
]) {
  test(`empty scoped project tree fails closed when readiness is ${label}`,async()=>{
    const api=fixture([]);
    let calls=0;
    if (implementation) api.dmt_Project.waitForReady=async function(id, ms){
      calls++;
      assert.equal(this,api.dmt_Project);assert.equal(id,request.project_uuid);assert.equal(ms,4000);
      return implementation();
    };
    await assert.rejects(readOwnedPage(api,request,{scopeControl:true}),error=>{
      assert.doesNotMatch(error.message,/private-value/);
      assert.deepEqual(JSON.parse(error.message.split('; empty_tree_wait=')[1]),
        {state:label,before_nodes:0,after_nodes:null,after_truncated:false});
      return true;
    });
    assert.equal(calls,implementation ? 1 : 0);
  });
}

test('a pending readiness API stops at the local watchdog and cannot open a page later',async(t)=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const api=fixture([]);
  let settle;
  api.dmt_Project.waitForReady=()=>new Promise(resolve=>{settle=resolve;});
  const read=readOwnedPage(api,request,{scopeControl:true});
  const check=assert.rejects(read,/Scope control empty project tree wait timed-out/);
  await new Promise(setImmediate);
  t.mock.timers.tick(4000);
  await check;
  settle(true);
  await new Promise(setImmediate);
});

test('readiness success with an empty immediate reread fails membership and does not poll again',async()=>{
  const api=fixture([]);
  let reads=0;
  const original=api.dmt_Project.getCurrentProjectInfo;
  api.dmt_Project.getCurrentProjectInfo=()=>{reads++;return original();};
  api.dmt_Project.waitForReady=async()=>true;
  await assert.rejects(readOwnedPage(api,request,{scopeControl:true}),error=>{
    const x=parse(error);
    assert.equal(x.match_state,'none');assert.equal(x.reads,2);
    assert.deepEqual(x.empty_tree_wait,{state:'ready',before_nodes:0,after_nodes:0,after_truncated:false});
    return true;
  });
  assert.equal(reads,2);
});

test('readiness success cannot authorize a different project identity',async()=>{
  const api=fixture([]);
  api.dmt_Project.waitForReady=async()=>{
    api.dmt_Project.getCurrentProjectInfo=async()=>({uuid:'f'.repeat(64),itemType:'Project',data:[board({page:[page]})]});
    return true;
  };
  await assert.rejects(readOwnedPage(api,request,{scopeControl:true}),/project identity mismatch after wait/);
});

for (const empty of [true,false]) {
  test(`successful renderer page read preserves membership checks (initial empty: ${empty})`,async()=>{
    const data=[{...board({uuid:request.schematic_uuid,itemType:'Schematic',parentBoardName:request.board_title,
      parentProjectUuid:request.project_uuid,page:[{...page,parentSchematicUuid:request.schematic_uuid}]}),parentProjectUuid:request.project_uuid}];
    const api=fixture(data);
    const project=api.dmt_Project.getCurrentProjectInfo;
    let first=true;
    let waits=0;
    api.dmt_Project.getCurrentProjectInfo=async()=>{
      const x=await project();
      if (first) {first=false;return empty ? {...x,data:[]} : x;}
      return x;
    };
    api.dmt_Project.waitForReady=async()=>{waits++;return true;};
    api.dmt_Project.getReadyState=async()=> 'ready';
    api.dmt_EditorControl.openDocument=async(id)=>{assert.equal(id,request.page_uuid);return 'fixture-tab';};
    api.dmt_EditorControl.waitForDocumentReady=async(id,ms)=>{assert.equal(id,'fixture-tab');assert.equal(ms,5000);return true;};
    api.dmt_SelectControl={getCurrentDocumentInfo:async()=>({uuid:request.page_uuid,parentProjectUuid:request.project_uuid,tabId:'fixture-tab',documentType:1})};
    api.sch_Document={waitForAllDocsConsistent:async()=>({ok:true,timeout:false})};
    api.sch_PrimitiveComponent={getAll:async()=>[]};
    api.sch_Netlist.getNetlist=async()=>JSON.stringify({projectId:request.project_uuid,components:{}});
    const run=Function('api','request',`return (${readOwnedPage.toString()})(api,request,{scopeControl:true})`);
    const result=await run(api,request);
    assert.equal(waits,empty ? 1 : 0);
    assert.equal(result.board_identity,'host-board-uuid');
    assert.deepEqual(result.empty_tree_wait,empty ? {state:'ready',before_nodes:0,after_nodes:1,after_truncated:false} : undefined);
  });
}
