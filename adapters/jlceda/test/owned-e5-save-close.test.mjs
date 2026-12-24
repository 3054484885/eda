import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {runOwnedE5SaveClose}=createRequire(import.meta.url)('../build/owned-e5-save-close.cjs');

function fixture(){
 const calls=[],identity={projectId:'project',pageUuid:'page',tabId:'tab'};
 const api={dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:'page',parentProjectUuid:'project',tabId:'tab',documentType:1})},
  sch_Document:{save:async()=>{calls.push('save');return true;}},
  sch_SourceDocument:{waitForPersistReady:async()=>{calls.push('persist');return {ok:true,value:{pendingDocs:[]}};}},
  dmt_EditorControl:{closeDocument:async()=>{calls.push('close');return true;}}};
 const observer=async tabId=>{calls.push('tab-absence');return {authority:'independent-observer',observer_id:'synthetic-os-ui-census',observed_at:'2026-12-23T00:00:00Z',state:'absent',tab_id:tabId,evidence_id:'synthetic-tab-observation'};};
 return {api,identity,observer,calls};
}

test('E5-T1 orders identity, save, persistence barrier, close and independent tab absence',async()=>{
 const f=fixture(),r=await runOwnedE5SaveClose(f.api,f.identity,f.observer);
 assert.equal(r.state,'tab-closed-process-exit-pending');assert.equal(r.process_tree_exit,'not-observed');assert.equal(r.snapshot_seal,'not-run');
 assert.deepEqual(f.calls,['save','persist','close','tab-absence']);
});

test('save or persistence failure blocks before close without replay',async()=>{
 for(const alter of [f=>f.api.sch_Document.save=async()=>{f.calls.push('save');return false;},
  f=>f.api.sch_SourceDocument.waitForPersistReady=async()=>({ok:false}),
  f=>f.api.sch_SourceDocument.waitForPersistReady=async()=>({ok:true,value:{pendingDocs:['page']}}),
  f=>delete f.api.sch_SourceDocument]){
  const f=fixture();alter(f);const r=await runOwnedE5SaveClose(f.api,f.identity,f.observer);
  assert.equal(r.state,'blocked');assert.equal(f.calls.includes('close'),false);assert.equal(f.calls.includes('tab-absence'),false);
 }
});

test('missing or positive tab observation blocks after close',async()=>{
 for(const observer of [async tabId=>({authority:'independent-observer',observer_id:'synthetic',observed_at:'2026-12-23T00:00:00Z',state:'present',tab_id:tabId,evidence_id:'synthetic'}),
  async()=>({authority:'independent-observer',observer_id:'synthetic',observed_at:'2026-12-23T00:00:00Z',state:'absent',tab_id:'wrong',evidence_id:'synthetic'}),
  async tabId=>({authority:'independent-observer',observer_id:'synthetic',observed_at:'2026-12-23T00:00:00Z',state:'absent',tab_id:tabId}),
  async tabId=>({authority:'host-self-report',observer_id:'synthetic',observed_at:'2026-12-23T00:00:00Z',state:'absent',tab_id:tabId,evidence_id:'synthetic'})]){
  const f=fixture();const r=await runOwnedE5SaveClose(f.api,f.identity,observer);
  assert.equal(r.state,'blocked');assert.equal(f.calls.includes('close'),true);
 }
 const f=fixture(),missing=await runOwnedE5SaveClose(f.api,f.identity,undefined);
 assert.equal(missing.state,'blocked');assert.deepEqual(f.calls,[]);
});

test('save and persistence timeouts preserve unknown state and do not replay',async()=>{
 for(const [target,label] of [['save','save'],['persist','persist-barrier']]){
  const f=fixture(),operation=()=>new Promise(()=>{});
  if(target==='save')f.api.sch_Document.save=operation;else f.api.sch_SourceDocument.waitForPersistReady=operation;
  const r=await runOwnedE5SaveClose(f.api,f.identity,f.observer,20);
  assert.equal(r.state,'blocked');assert.match(r.error,new RegExp(label+' timed out'));
  assert.equal(f.calls.filter(x=>x===target).length,0);
 }
});

test('document identity drift blocks before save and no E5 process/seal claim is made',async()=>{
 const f=fixture();f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:'other',parentProjectUuid:'project',tabId:'tab',documentType:1});
 const r=await runOwnedE5SaveClose(f.api,f.identity,f.observer);
 assert.equal(r.state,'blocked');assert.deepEqual(f.calls,[]);assert.equal(r.fresh_process_verified,false);
 assert.equal(r.process_tree_exit,'not-observed');assert.equal(r.snapshot_seal,'not-run');
});

test('invalid deadlines block before any save or close',async()=>{
 for(const timeout of [0,-1,1.5,180001,Number.NaN]){
  const f=fixture(),r=await runOwnedE5SaveClose(f.api,f.identity,f.observer,timeout);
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
 const result = await runOwnedE5SaveClose(f.api, f.identity, f.observer, 100);
 assert.equal(result.state, 'blocked');
 assert.match(result.error, /timed out|deadline exhausted/);
 assert.equal(f.calls.includes('close'), false);
 assert.equal(f.calls.includes('tab-absence'), false);
});
