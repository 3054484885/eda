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
