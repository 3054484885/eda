import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const {commitOwnedRemappedImport}=createRequire(import.meta.url)('../build/owned-import-commit.cjs');
function fixture(){
 const page={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16)},doc={uuid:page.page_uuid,parentProjectUuid:page.project_uuid,tabId:'tab',documentType:1};
 const request={page,context:{schematicName:'S',pageName:'P'}};
 const source={properties:{Value:'10k'}},prior={before:{},immediate:{after:doc},old_wires:[],
  add:{value:{designator:'R1'}},verification_observations:[{source,wires:[]}],target_archive_observation:{size:4,base64:'UEsDBA=='}};
 let saves=0,closes=0;
 const api={sch_PrimitiveWire:{getAll:async()=>[]},sch_SourcePrimitiveComponent:{get:async()=>({ok:true,value:source})},
  dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},sch_Document:{save:async()=>{saves++;return true;}},
  dmt_EditorControl:{closeDocument:async()=>{closes++;return true;}},
  sys_FileManager:{getProjectFileByProjectUuid:async(...args)=>{
   assert.deepEqual(args,[page.project_uuid,'import-evidence',undefined,'epro2']);
   return {name:'target.epro2',size:4,arrayBuffer:async()=>new Uint8Array([80,75,3,4]).buffer};}},
  sch_Drc:{check:async(_a,_b,details)=>details?[{severity:'warning'}]:false}};
 const verify=(_request,_before,_after,wires,_added,s)=>{
  assert.deepEqual(wires,{before:[],current:[]});if(s.properties.Value!=='10k')throw Error('changed source');
  return structuredClone(s);
 };
 return {api,request,prior,read:async()=>({after:doc}),verify,counts:()=>({saves,closes})};
}
test('commit uses fresh read, strict save and close, reopen, bounded project export and DRC findings',async()=>{
 const f=fixture(),r=await commitOwnedRemappedImport(f.api,f.request,{},f.prior,f.read,f.verify);
 assert.equal(r.status,'library-import-persisted-drc-findings',r.error);assert.deepEqual(f.counts(),{saves:1,closes:1});
 assert.equal(r.fresh_process_verified,false);assert.equal(r.target_archive_observation.base64,'UEsDBA==');
});
test('presave changes prevent save; save, close, reopened changes and archive failures remain incomplete',async()=>{
 for(const scenario of ['presave','save','close','reopen','archive','context','archive-changed']){
  const f=fixture();let reads=0;
  if(scenario==='presave'||scenario==='reopen')f.api.sch_SourcePrimitiveComponent.get=async()=>({ok:true,value:
   {properties:{Value:scenario==='presave'||reads++>0?'1k':'10k'}}});
  if(scenario==='save')f.api.sch_Document.save=async()=>false;
  if(scenario==='close')f.api.dmt_EditorControl.closeDocument=async()=>false;
  if(scenario==='archive')f.api.sys_FileManager.getProjectFileByProjectUuid=async()=>undefined;
  if(scenario==='archive-changed')f.prior.target_archive_observation.base64='other';
  if(scenario==='context')f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:'wrong'});
  const r=await commitOwnedRemappedImport(f.api,f.request,{},f.prior,f.read,f.verify);
  assert.equal(r.status,'incomplete',scenario);assert.ok(r.error);
  if(['presave','context','archive','archive-changed'].includes(scenario))assert.equal(f.counts().saves,0);
 }
});
