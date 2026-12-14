import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {buildOwnedAssemblyCommand,validateAssemblyRequest} from '../build/owned-assembly-command.js';
const {invokeOwnedAssembly}=createRequire(import.meta.url)('../build/owned-assembly-invoke.cjs');
const page={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16)};
function request(){return {schema_version:1,kind:'owned-source-module-assembly-request',page:{...page},module:{
 context:{projectId:page.project_uuid,pageId:page.page_uuid,schematicName:'S',pageName:'P'},placements:[{}],routes:[{}],
 candidate:{connectivity:{projectId:page.project_uuid,documentId:page.page_uuid}}}};}
test('factory emits only fixed compiled helpers and safely embeds JSON strings',()=>{
 const r=request();r.module.context.schematicName='x"; throw new Error("INJECT"); //';
 r.module.boundaryBindings=[{mode:'existing-pin',netId:'source',targetNet:'DEST',anchor:{}}];
 const code=buildOwnedAssemblyCommand(r,page);assert.ok(code.includes('runOwnedSourceAssembly'));
 assert.ok(code.startsWith('const request='+JSON.stringify(r)+';'));
 new Function('eda', 'return (async()=>{'+code+'})();');
 for(const alter of [r=>r.code='arbitrary',r=>r.page.project_uuid='other',r=>r.module.context.projectId='other',r=>r.module.execute='code',r=>r.module.routes=[],r=>r.module.boundaryBindings={},r=>r.module.boundaryBindings=Array(129).fill({})]){
  const bad=request();alter(bad);assert.throws(()=>validateAssemblyRequest(bad,page));
 }
});
const payload=()=>({schema_version:1,kind:'owned-source-module-assembly',engineering_verified:false,
 status:'assembly-persisted-drc-findings',mutation_state:'saved-closed-reopened-whole-assembly-matched',
 original:{after:{uuid:page.page_uuid,parentProjectUuid:page.project_uuid}},connection:{saved:true,closed:true,drc_passed:false,drc:[{}],
 reopened:{after:{uuid:page.page_uuid,parentProjectUuid:page.project_uuid}},reopened_check:{status:'module-pin-nets-and-all-wires-matched'}}});
function setup(action,budget=50){const ipc=new EventEmitter();let input,calls=0;
 const contents={id:7,executeJavaScript:async()=>{calls++;return action(input,(p=payload(),sender=7)=>ipc.emit('cliResult',{sender:{id:sender}},JSON.stringify({
  sessionId:input.sessionId,invocationId:input.invocationId,reply:{ok:true,json:JSON.stringify(p)}})));}};
 return {ipc,run:()=>invokeOwnedAssembly(ipc,contents,x=>{input=x;return 'fixed';},'session',request(),page,budget),calls:()=>calls};}
const ack=input=>({ok:true,accepted:true,invocationId:input.invocationId});
test('correlated early frame still requires ack and preserves DRC findings',async()=>{
 const f=setup((input,emit)=>{emit();return ack(input);}),r=await f.run();
 assert.equal(r.status,'assembly-persisted-drc-findings');assert.equal(f.calls(),1);assert.equal(f.ipc.listenerCount('cliResult'),0);
});
test('ack alone, wrong renderer, stalled ack and malformed persistence stay incomplete with no replay',async()=>{
 for(const action of [(input)=>ack(input),(input,emit)=>{emit(payload(),8);return ack(input);},(input,emit)=>{emit();return new Promise(()=>{});},
  (input,emit)=>{const p=payload();p.connection.saved='true';emit(p);return ack(input);},
  (input,emit)=>{const p=payload();p.connection.reopened.after.uuid='other';emit(p);return ack(input);},
  (input,emit)=>{emit();return {...ack(input),invocationId:'other'};},
  (input,emit)=>{const p=payload();p.status='assembly-persisted-drc-clean';emit(p);return ack(input);},
  (input,emit)=>{const p=payload();p.status='incomplete';p.mutation_state='not-started';emit(p);return ack(input);}
  ,(input,emit)=>{emit({kind:'owned-library-file-placement',status:'library-import-persisted-drc-clean'});return ack(input);}
 ]){const f=setup(action,20),r=await f.run();assert.equal(r.status,'incomplete');assert.ok(r.error);assert.equal(f.calls(),1);assert.equal(f.ipc.listenerCount('cliResult'),0);}
});
