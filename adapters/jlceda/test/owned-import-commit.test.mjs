import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const {commitOwnedRemappedImport}=createRequire(import.meta.url)('../build/owned-import-commit.cjs');
function fixture(exportText){
 const epru=exportText||'{"type":"DOCHEAD","ticket":1}||{"docType":"SCH","uuid":"sch","version":"1","updateTime":10}|\n{"type":"META","ticket":1}||{"title":"Schematic"}|\n';
 const zip=(text)=>{const name=Buffer.from('GeneratedSchematic.epru'),body=Buffer.from(text),local=Buffer.alloc(30+name.length),central=Buffer.alloc(46+name.length),eocd=Buffer.alloc(22);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0,6);local.writeUInt16LE(0,8);local.writeUInt32LE(body.length,18);local.writeUInt32LE(body.length,22);local.writeUInt16LE(name.length,26);name.copy(local,30);central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(0,8);central.writeUInt16LE(0,10);central.writeUInt32LE(body.length,20);central.writeUInt32LE(body.length,24);central.writeUInt16LE(name.length,28);central.writeUInt32LE(0,42);name.copy(central,46);eocd.writeUInt32LE(0x06054b50,0);eocd.writeUInt16LE(1,8);eocd.writeUInt16LE(1,10);eocd.writeUInt32LE(central.length,12);eocd.writeUInt32LE(local.length+body.length,16);return Buffer.concat([local,body,central,eocd]);};
 const archive=zip(epru),archiveBase64=archive.toString('base64');
 const page={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16)},doc={uuid:page.page_uuid,parentProjectUuid:page.project_uuid,tabId:'tab',documentType:1};
 const request={page,context:{schematicName:'S',pageName:'P'}};
 const source={properties:{Value:'10k'}},prior={before:{},immediate:{after:doc},old_wires:[],
  add:{value:{designator:'R1'}},verification_observations:[{source,wires:[]}],target_archive_observation:{size:archive.length,base64:archiveBase64}};
 let saves=0,closes=0;
 const api={sch_PrimitiveWire:{getAll:async()=>[]},sch_SourcePrimitiveComponent:{get:async()=>({ok:true,value:source})},
  dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},sch_Document:{save:async()=>{saves++;return true;}},
  dmt_EditorControl:{closeDocument:async()=>{closes++;return true;}},
  sys_FileManager:{getProjectFileByProjectUuid:async(...args)=>{
   assert.deepEqual(args,[page.project_uuid,'import-evidence',undefined,'epro2']);
   return {name:'target.epro2',size:archive.length,arrayBuffer:async()=>archive.buffer.slice(archive.byteOffset,archive.byteOffset+archive.byteLength)};}},
  sch_Drc:{check:async(_a,_b,details)=>details?[{severity:'warning'}]:false}};
 const verify=(_request,_before,_after,wires,_added,s)=>{
  assert.deepEqual(wires,{before:[],current:[]});if(s.properties.Value!=='10k')throw Error('changed source');
  return structuredClone(s);
 };
 return {api,request,prior,read:async()=>({after:doc}),verify,counts:()=>({saves,closes}),zip};
}
test('commit uses fresh read, strict save and close, reopen, bounded project export and DRC findings',async()=>{
 const f=fixture(),r=await commitOwnedRemappedImport(f.api,f.request,{},f.prior,f.read,f.verify);
 assert.equal(r.status,'library-import-persisted-drc-findings',r.error);assert.deepEqual(f.counts(),{saves:1,closes:1});
 assert.equal(r.fresh_process_verified,false);assert.equal(r.target_archive_observation.base64,f.prior.target_archive_observation.base64);
});
test('presave allows only verified SCH DOCHEAD container revision',async()=>{
 const revision='{"type":"DOCHEAD","ticket":1}||{"docType":"SCH","uuid":"sch","version":"2","updateTime":20}|\n{"type":"META","ticket":1}||{"title":"Schematic"}|\n';
 const f=fixture();const changed=f.zip(revision);f.api.sys_FileManager.getProjectFileByProjectUuid=async()=>({name:'target.epro2',size:changed.length,arrayBuffer:async()=>changed.buffer.slice(changed.byteOffset,changed.byteOffset+changed.byteLength)});
 const r=await commitOwnedRemappedImport(f.api,f.request,{},f.prior,f.read,f.verify);
 assert.equal(r.status,'library-import-persisted-drc-findings',r.error);assert.equal(r.presave_archive_unchanged,true);assert.equal(f.counts().saves,1);
});
test('presave rejects non-EPRU design-member changes even when source reads match',async()=>{
 const f=fixture();const changed=Buffer.from(f.prior.target_archive_observation.base64,'base64');changed[0]=0;
 f.api.sys_FileManager.getProjectFileByProjectUuid=async()=>({name:'target.epro2',size:changed.length,arrayBuffer:async()=>changed.buffer.slice(changed.byteOffset,changed.byteOffset+changed.byteLength)});
 const r=await commitOwnedRemappedImport(f.api,f.request,{},f.prior,f.read,f.verify);
 assert.equal(r.status,'incomplete');assert.equal(f.counts().saves,0);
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
