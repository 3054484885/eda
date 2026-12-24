import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {runOwnedE5SaveClose,observeE5TabAbsence,buildOwnedE5SaveCloseCode}=createRequire(import.meta.url)('../build/owned-e5-save-close.cjs');

function fixture(){
 const calls=[],identity={projectId:'project',pageUuid:'page',tabId:'tab'};
 const api={dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:'page',parentProjectUuid:'project',tabId:'tab',documentType:1})},
  sch_Document:{save:async()=>{calls.push('save');return true;}},
  sch_SourceDocument:{waitForPersistReady:async()=>{calls.push('persist');return {ok:true,value:{pendingDocs:[]}};}},
  dmt_EditorControl:{closeDocument:async()=>{calls.push('close');return true;},getSplitScreenTree:async()=>{calls.push('census');return {id:'root',tabs:calls.includes('close')?[]:[{tabId:'tab'}]};}}};
 return {api,identity,calls};
}

test('E5-T1 records the host tab transition and awaits independent evidence',async()=>{
 const f=fixture(),r=await runOwnedE5SaveClose(f.api,f.identity);
 assert.equal(r.state,'blocked');assert.equal(r.tab_after_close.state,'absent');assert.equal(r.process_tree_exit,'not-observed');assert.equal(r.snapshot_seal,'not-run');
 assert.deepEqual(f.calls,['save','persist','census','close','census']);
});

test('save or persistence failure blocks before close without replay',async()=>{
 for(const alter of [f=>f.api.sch_Document.save=async()=>{f.calls.push('save');return false;},
  f=>f.api.sch_SourceDocument.waitForPersistReady=async()=>({ok:false}),
  f=>f.api.sch_SourceDocument.waitForPersistReady=async()=>({ok:true,value:{pendingDocs:['page']}}),
  f=>delete f.api.sch_SourceDocument]){
  const f=fixture();alter(f);const r=await runOwnedE5SaveClose(f.api,f.identity);
  assert.equal(r.state,'blocked');assert.equal(f.calls.includes('close'),false);assert.equal(f.calls.includes('tab-absence'),false);
 }
});

test('a missing baseline or a still-open target blocks the tab transition',async()=>{
 const f=fixture();
 f.api.dmt_EditorControl.getSplitScreenTree=async()=>({id:'root',tabs:[{tabId:'tab'}]});
 const stillOpen=await runOwnedE5SaveClose(f.api,f.identity);
 assert.equal(stillOpen.state,'blocked');
 assert.equal(stillOpen.tab_after_close.state,'present');
 const g=fixture();
 g.api.dmt_EditorControl.getSplitScreenTree=async()=>({id:'root',tabs:[]});
 const missing=await runOwnedE5SaveClose(g.api,g.identity);
 assert.equal(missing.state,'blocked');
 assert.equal(g.calls.includes('close'),false);
 assert.equal(missing.tab_before_close.state,'absent');
});
test('official split-screen tree observation requires complete leaves and exact tab IDs',()=>{
 const nested={id:'root',children:[{id:'left',tabs:[{tabId:'other',title:'Other'}]},{id:'right',tabs:[]}]};
 const absent=observeE5TabAbsence(nested,'target');
 assert.equal(absent.state,'absent');assert.equal(absent.evidence_trust,'host-sample-candidate');
 assert.equal(observeE5TabAbsence({...nested,children:[...nested.children,{id:'third',tabs:[{tabId:'target',title:'Target'}]}]},'target').state,'present');
 for(const tree of [undefined,{id:'root'},{id:'root',tabs:[],children:[]},
  {id:'root',children:[{id:'a',tabs:[]},{id:'a',tabs:[]}]},
  {id:'root',tabs:[{tabId:'same',title:'A'},{tabId:'same',title:'B'}]}])
  assert.throws(()=>observeE5TabAbsence(tree,'target'));
});

test('save and persistence timeouts preserve unknown state and do not replay',async()=>{
 for(const [target,label] of [['save','save'],['persist','persist-barrier']]){
  const f=fixture(),operation=()=>new Promise(()=>{});
  if(target==='save')f.api.sch_Document.save=operation;else f.api.sch_SourceDocument.waitForPersistReady=operation;
  const r=await runOwnedE5SaveClose(f.api,f.identity,20);
  assert.equal(r.state,'blocked');assert.match(r.error,new RegExp(label+' timed out'));
  assert.equal(f.calls.filter(x=>x===target).length,0);
 }
});

test('document identity drift blocks before save and no E5 process/seal claim is made',async()=>{
 const f=fixture();f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:'other',parentProjectUuid:'project',tabId:'tab',documentType:1});
 const r=await runOwnedE5SaveClose(f.api,f.identity);
 assert.equal(r.state,'blocked');assert.deepEqual(f.calls,[]);assert.equal(r.fresh_process_verified,false);
 assert.equal(r.process_tree_exit,'not-observed');assert.equal(r.snapshot_seal,'not-run');
});

test('invalid deadlines block before any save or close',async()=>{
 for(const timeout of [0,-1,1.5,180001,Number.NaN]){
  const f=fixture(),r=await runOwnedE5SaveClose(f.api,f.identity,timeout);
  assert.equal(r.state,'blocked');assert.deepEqual(f.calls,[]);
 }
});

test('the save and persistence calls share the writer deadline', async () => {
 const f = fixture();
 f.api.sch_Document.save = async () => {
  f.calls.push('save');
  await new Promise(resolve => setTimeout(resolve, 65));
  return true;
 };
 f.api.sch_SourceDocument.waitForPersistReady = async () => {
  f.calls.push('persist');
  await new Promise(resolve => setTimeout(resolve, 65));
  return {ok: true, value: {pendingDocs: []}};
 };
 const result = await runOwnedE5SaveClose(f.api, f.identity, 100);
 assert.equal(result.state, 'blocked');
 assert.match(result.error, /timed out|deadline exhausted/);
 assert.equal(f.calls.includes('close'), false);
 assert.equal(f.calls.includes('tab-absence'), false);
});

test('fixed renderer writer executes in a JavaScript context without Node globals', async () => {
 const {runInNewContext}=await import('node:vm');
 const f=fixture();
 const identity={projectId:'a'.repeat(64),pageUuid:'b'.repeat(32),tabId:'tab'};
 f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({
  uuid:identity.pageUuid,parentProjectUuid:identity.projectId,tabId:identity.tabId,documentType:1
 });
 const code=buildOwnedE5SaveCloseCode(identity,1000);
 const output=await runInNewContext('(async()=>{'+code+'})()',{
  eda:f.api,performance,setTimeout,clearTimeout
 });
 assert.equal(output.state,'blocked');
 assert.equal(output.mutation_state,'save-close-host-candidate',output.error);
 assert.equal(output.tab_after_close.state,'absent');
 assert.deepEqual(f.calls,['save','persist','census','close','census']);
 assert.throws(()=>buildOwnedE5SaveCloseCode({...identity,tabId:'tab\n'},1000),/scope/);
});