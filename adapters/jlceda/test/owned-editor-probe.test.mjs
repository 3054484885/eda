import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
const require=createRequire(import.meta.url);
const {invokeReadOnlyHandshake,validateReadOnlyFrame,READ_ONLY_CODE,boundedEditorCall,probeOwnedEditor}=require('../build/owned-editor-probe.cjs');

test('journal reservation failure allocates no window; page-load failure destroys and records partial state',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'eda-editor-failure-'));
 const ipc=new EventEmitter(); let created=0,destroyed=0;
 const host={startURL:()=> 'https://client/editor',editorWebPreferences:()=>({}),buildProbeExpression:()=>'',buildRunExpression:()=>'',
   createWindowProfileItem:()=>({}),globalRuntimeProfile:{globalWindowsMap:{},globalActiveWindowId:null}};
 class FakeWindow {
   id=4; closed=false; webContents={id:9,on:()=>{}};
   constructor(){created++;}
   async loadURL(){throw new Error('load rejected');}
   destroy(){this.closed=true;destroyed++;} isDestroyed(){return this.closed;}
 }
 try {
   fs.writeFileSync(path.join(root,'editor-progress.jsonl'),'original');
   await assert.rejects(probeOwnedEditor(root,host,{BrowserWindow:FakeWindow,ipcMain:ipc}),/EEXIST/);
   assert.equal(created,0);assert.equal(ipc.listenerCount('getSessionId'),0);
   fs.unlinkSync(path.join(root,'editor-progress.jsonl'));
   await assert.rejects(probeOwnedEditor(root,host,{BrowserWindow:FakeWindow,ipcMain:ipc}),/load rejected/);
   assert.equal(created,1);assert.equal(destroyed,1);
   assert.equal(ipc.listenerCount('getSessionId'),0);assert.equal(ipc.listenerCount('getWinId'),0);
   assert.deepEqual(host.globalRuntimeProfile.globalWindowsMap,{});
   assert.equal(host.globalRuntimeProfile.globalActiveWindowId,null);
   const report=JSON.parse(fs.readFileSync(path.join(root,'editor-observation.json'),'utf8'));
   assert.equal(report.error.message,'load rejected');assert.equal(report.window_destroyed,true);
   assert.equal(report.handshake,undefined);assert.equal(report.design_write,'not-run');
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});

function setup(action, timeout=100) {
  const ipc=new EventEmitter();let input,executions=0;
  const contents={id:17,executeJavaScript:async()=>{
    executions++;
    return action({ipc,input,emit:(frame,sender=17)=>ipc.emit('cliResult',{sender:{id:sender}},typeof frame==='string'?frame:JSON.stringify(frame))});
  }};
  const run=()=>invokeReadOnlyHandshake(ipc,contents,value=>{input=value;return 'factory-expression';},'owned-session',timeout);
  return {ipc,run,get executions(){return executions;}};
}
const good=input=>({sessionId:input.sessionId,invocationId:input.invocationId,reply:{ok:true,json:JSON.stringify({probe:1,sessionId:input.sessionId,edaType:'object',editorControl:'object'})}});
const ack=input=>({ok:true,accepted:true,invocationId:input.invocationId});

test('netlist file mode preserves matching failed invocation instead of losing the renderer diagnostic',async()=>{
 const ipc=new EventEmitter();
 let input;
 const contents={id:17,executeJavaScript:async()=>{
   const frame={...good(input),reply:{ok:false,message:'ENET file not returned'}};
   ipc.emit('cliResult',{sender:{id:17}},JSON.stringify(frame));
   return ack(input);
 }};
 const padScope={netlistFile:true,pairedPage:{}};
 await assert.rejects(invokeReadOnlyHandshake(ipc,contents,v=>{input=v;return 'file';},'session',1000,
   undefined,undefined,undefined,undefined,undefined,undefined,undefined,false,undefined,padScope),
   e=>e.observation?.kind==='netlist-file-frame-failure'&&e.observation.frame.reply.message==='ENET file not returned'
      &&e.observation.ack.invocationId===input.invocationId);
 assert.equal(ipc.listenerCount('cliResult'),0);
});

test('editor operations have a bounded wait and preserve failures without retry',async()=>{
 assert.equal(await boundedEditorCall(Promise.resolve(7),20,'test'),7);
 await assert.rejects(boundedEditorCall(Promise.reject(new Error('load failed')),20,'test'),/load failed/);
 await assert.rejects(boundedEditorCall(new Promise(()=>{}),20,'load'),/cleanup required, no retry/);
 await assert.rejects(boundedEditorCall(Promise.resolve(1),0,'test'),/budget/);
});

test('owned result frame requires strict envelope and payload identities and success',()=>{
 const input={sessionId:'s',invocationId:'i'},frame=good(input);
 assert.equal(validateReadOnlyFrame(frame,'s','i').probe,1);
 for(const value of [null,[],{...frame,sessionId:'other'},{...frame,invocationId:'old'},
   {...frame,reply:{ok:'true',json:frame.reply.json}}, {...frame,reply:{ok:true,json:'{'}},
   {...frame,reply:{ok:true,json:'{}'}}]) assert.throws(()=>validateReadOnlyFrame(value,'s','i'));
});

test('early result is correlated but acceptance acknowledgement is also required',async()=>{
 const h=setup(({input,emit})=>{assert.equal(input.code,READ_ONLY_CODE);emit(good(input));return ack(input);});
 const result=await h.run();assert.equal(result.scope,'read-only-handshake');assert.equal(result.design_write,'not-run');
 assert.equal(h.executions,1);assert.equal(h.ipc.listenerCount('cliResult'),0);
 const bad=setup(({input,emit})=>{emit(good(input));return {ok:true,accepted:true,invocationId:'wrong'};});
 await assert.rejects(bad.run(),/acknowledgement mismatch/);assert.equal(bad.ipc.listenerCount('cliResult'),0);
});

test('validated acknowledgement without an identity-matching frame times out awaiting the frame',async()=>{
 const h=setup(({input,emit})=>{emit(good(input),18);emit({...good(input),sessionId:'other'});emit({...good(input),invocationId:'stale'});return ack(input);},20);
 await assert.rejects(h.run(),error=>{
  assert.match(error.message,/timed out.*not retried/);
  assert.deepEqual(error.observation,{kind:'renderer-handshake-timeout',awaiting:'result-frame',acknowledgement_validated:true,matching_frame_received:false});
  return true;
 });
 assert.equal(h.executions,1);assert.equal(h.ipc.listenerCount('cliResult'),0);
});

test('early matching frame with stalled acknowledgement still times out awaiting the acknowledgement',async()=>{
 const h=setup(({input,emit})=>{emit(good(input));return new Promise(()=>{});},20);
 await assert.rejects(h.run(),error=>{
  assert.match(error.message,/timed out.*not retried/);
  assert.deepEqual(error.observation,{kind:'renderer-handshake-timeout',awaiting:'acknowledgement',acknowledgement_validated:false,matching_frame_received:true});
  return true;
 });
 assert.equal(h.executions,1);assert.equal(h.ipc.listenerCount('cliResult'),0);
});

test('execution failures, malformed frames and result limits fail without retry or leaked listener',async()=>{
 for(const action of [()=>{throw new Error('execute failed');},({input,emit})=>{emit('{');return ack(input);},
   ({input,emit})=>{emit('x'.repeat(65537));return ack(input);},
   ({input,emit})=>{emit({...good(input),reply:{ok:false,code:'EXECUTION_ERROR'}});return ack(input);},
   ({input,emit})=>{emit({...good(input),reply:{ok:true,json:JSON.stringify({probe:1,sessionId:'forged',edaType:'object',editorControl:'object'})}});return ack(input);}
 ]) {
  const h=setup(action);await assert.rejects(h.run());assert.equal(h.executions,1);assert.equal(h.ipc.listenerCount('cliResult'),0);
 }
});

test('page invocation preserves failed actual frame and requires stable target identities',async()=>{
 const ipc=new EventEmitter(),page={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16)};
 let input;
 const contents={id:17,executeJavaScript:async()=>{
   assert.deepEqual(input.args,page);assert.match(input.code,/readOwnedPage/);
   ipc.emit('cliResult',{sender:{id:17}},JSON.stringify({sessionId:'s',invocationId:input.invocationId,reply:{ok:false,code:'EXECUTION_ERROR',message:'wrong page'}}));
   return ack(input);
 }};
 await assert.rejects(invokeReadOnlyHandshake(ipc,contents,v=>{input=v;return 'fixed-page';},'s',100,page),e=>{
   assert.equal(e.observation.frame.reply.message,'wrong page');return true;
 });
 assert.equal(ipc.listenerCount('cliResult'),0);
});
test('page malformed JSON and wrong target retain acknowledged raw frames',async()=>{
 for(const json of ['{',JSON.stringify({project:{uuid:'wrong'}})]){
  const ipc=new EventEmitter();let input;
  const contents={id:17,executeJavaScript:async()=>{
   ipc.emit('cliResult',{sender:{id:17}},JSON.stringify({sessionId:'s',invocationId:input.invocationId,reply:{ok:true,json}}));return ack(input);
  }};
  await assert.rejects(invokeReadOnlyHandshake(ipc,contents,v=>{input=v;return 'fixed';},'s',100,{project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16)}),e=>{
   assert.equal(e.observation.frame.reply.json,json);assert.equal(e.observation.ack.accepted,true);return true;
  });
  assert.equal(ipc.listenerCount('cliResult'),0);
 }
});

test('library export IPC retains unverified archive state and rejects forged migration readiness',async()=>{
 const page={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16)};
 const request={schema_version:1,kind:'owned-device-library-export-request',page,libraryUuid:'project',
  devices:[{uuid:'c'.repeat(16),libraryUuid:'d'.repeat(32),name:'Exact'}],maxBytes:100};
 for(const ready of [false,true]){
  const ipc=new EventEmitter();let input;
  const contents={id:17,executeJavaScript:async()=>{
   assert.match(input.code,/exportOwnedDeviceLibrary/);assert.equal(input.maxResultBytes,8*1048576);
   const payload={project:{uuid:page.project_uuid},after:{uuid:page.page_uuid,parentProjectUuid:page.project_uuid},
    stability:'two-consecutive-samples-equal',design_write:'not-run',engineering_verified:false,samples:[{},{}],
    library_export:{schema_version:1,kind:'owned-device-library-export',status:'device-library-exported-unverified',request,
     design_write:'not-run',engineering_verified:false,archive_identity_verified:false,migration_ready:ready,
     before:request.devices,after:request.devices,library_info:{devices:[]},file:{name:'x.elibz2',size:1,base64:'AQ=='}}};
   ipc.emit('cliResult',{sender:{id:17}},JSON.stringify({sessionId:'s',invocationId:input.invocationId,reply:{ok:true,json:JSON.stringify(payload)}}));
   return ack(input);
  }};
  const run=()=>invokeReadOnlyHandshake(ipc,contents,v=>{input=v;return 'fixed-export';},'s',100,page,request);
  if(ready)await assert.rejects(run(),e=>{assert.ok(e.observation.frame);return true;});
  else assert.equal((await run()).payload.library_export.migration_ready,false);
  assert.equal(ipc.listenerCount('cliResult'),0);
 }
});

test('owned renderer CDP observation is bounded, redacted, and detached on failure',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'eda-editor-network-'));
 const ipc=new EventEmitter();
 class FakeDebugger extends EventEmitter {
  attached=false;
  attach(version){assert.equal(version,'1.3');this.attached=true;}
  isAttached(){return this.attached;}
  detach(){this.attached=false;this.detached=true;}
  async sendCommand(method){assert.equal(method,'Network.enable');return {};}
 }
 const debuggerApi=new FakeDebugger();
 const host={startURL:()=> 'https://client/editor',editorWebPreferences:()=>({}),buildProbeExpression:()=>'',buildRunExpression:()=>'',
  createWindowProfileItem:()=>({}),globalRuntimeProfile:{globalWindowsMap:{},globalActiveWindowId:null}};
 class FakeWindow {
  id=5; closed=false; webContents={id:10,debugger:debuggerApi,executeJavaScript:async()=>{throw new Error('renderer probe failed');},getURL:()=> 'https://client/editor',getTitle:()=> 'test',capturePage:async()=>({toPNG:()=>Buffer.from('')}),on:()=>{}};
  async loadURL(){
   debuggerApi.emit('message',{},'Network.requestWillBeSent',{requestId:'img',type:'Image',request:{url:'data:image/svg+xml;base64,PHN2Zz4=',method:'GET'}});
   debuggerApi.emit('message',{},'Network.requestWillBeSent',{requestId:'r1',type:'XHR',request:{url:'https://client/api/categories?token=secret',method:'GET'}});
   debuggerApi.emit('message',{},'Network.responseReceived',{requestId:'img',type:'Image',response:{url:'data:image/svg+xml;base64,PHN2Zz4=',status:200}});
   debuggerApi.emit('message',{},'Network.responseReceived',{requestId:'r1',type:'XHR',response:{url:'https://client/api/categories?token=secret',status:503}});
  }
  destroy(){this.closed=true;} isDestroyed(){return this.closed;}
 }
 try {
  await assert.rejects(probeOwnedEditor(root,host,{BrowserWindow:FakeWindow,ipcMain:ipc}),/renderer probe failed/);
  assert.equal(debuggerApi.attached,false);assert.equal(debuggerApi.detached,true);assert.equal(debuggerApi.listenerCount('message'),0);
  const report=JSON.parse(fs.readFileSync(path.join(root,'editor-observation.json'),'utf8'));
  assert.equal(report.network_observation,'owned-renderer-cdp-metadata');
  assert.deepEqual(report.network.map(({event,url,method,resourceType,statusCode})=>({event,url,method,resourceType,statusCode})),[
   {event:'before',url:'https://client/api/categories',method:'GET',resourceType:'XHR',statusCode:undefined},
   {event:'response',url:'https://client/api/categories',method:'GET',resourceType:'XHR',statusCode:503}
  ]);
  assert.equal(JSON.stringify(report.network).includes('secret'),false);
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});

function scopeSequenceFixture(){
 const a={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16),board_uuid:'c'.repeat(16),board_title:'A',schematic_uuid:'d'.repeat(16)};
 const b={...a,page_uuid:'e'.repeat(16),board_uuid:'f'.repeat(16),board_title:'B',schematic_uuid:'9'.repeat(16)};
 const diagnostic={design_write:'not-run',engineering_verified:false,enet_page_scope:'unknown',revision_authority:'unknown'};
 const sample=(p,count)=>({...diagnostic,scope:'enet-context-control-only',project_uuid:p.project_uuid,board_uuid:p.board_uuid,
  schematic_uuid:p.schematic_uuid,page_uuid:p.page_uuid,tab_id:p.board_title,board_identity:'host-board-uuid',canvas_consistency:'settled',
  page_component_count:count,enet_component_count:count,raw_enet:JSON.stringify({projectId:p.project_uuid,components:count ? {c:{}} : {}})});
 const payload={...diagnostic,schema_version:1,scope:'enet-context-sequence-only',project_uuid:a.project_uuid,board_changed:true,
  first_page_exact_enet_repeat:true,first_page_count_repeat:true,observations:[sample(a,1),sample(b,0),sample(a,1)]};
 let input, executions=0;
 const ipc=new EventEmitter();
 const contents={id:17,executeJavaScript:async()=>{
  executions++;
  ipc.emit('cliResult',{sender:{id:17}},JSON.stringify({...good(input),reply:{ok:true,json:JSON.stringify(payload)}}));
  return ack(input);
 }};
 const run=(pages=[a,b],libraryRequest)=>invokeReadOnlyHandshake(ipc,contents,v=>{input=v;return 'fixed-enet-context-sequence';},'owned-session',100,
   a,libraryRequest,undefined,undefined,undefined,undefined,pages);
 return {a,b,ipc,payload,run,get input(){return input;},get executions(){return executions;}};
}

test('ENET context transport records one bounded diagnostic handshake for the fixed page sequence',async()=>{
 const f=scopeSequenceFixture();
 const result=await f.run();
 assert.equal(f.executions,1);
 assert.deepEqual(f.input.args,[f.a,f.b]);
 assert.match(f.input.code,/observeOwnedEnetContextSequence/);
 assert.equal(f.input.maxResultBytes,8*1048576);
 assert.deepEqual(result.payload,f.payload);
 assert.equal(f.ipc.listenerCount('cliResult'),0);
});

test('ENET context transport rejects wrong scope requests before invoking the renderer',async()=>{
 const f=scopeSequenceFixture();
 await assert.rejects(f.run([f.b,f.a]),/pinned pages/);
 await assert.rejects(f.run([f.a,f.a]),/pinned pages/);
 await assert.rejects(f.run([f.a,{...f.b,project_uuid:'1'.repeat(64)}]),/pinned pages/);
 await assert.rejects(f.run([f.a,f.b],{}),/dedicated read-only handshake/);
 assert.equal(f.executions,0);
});

test('ENET context transport rejects an incorrect middle identity, raw envelope, summary, or claimed scope',async()=>{
 for(const mutate of [p=>p.observations[1].page_uuid=p.observations[0].page_uuid,
   p=>p.observations[1].raw_enet=p.observations[1].raw_enet.replaceAll('a'.repeat(64),'1'.repeat(64)),
   p=>p.first_page_exact_enet_repeat=false,p=>p.observations[2].canvas_consistency='unknown',p=>p.revision_authority='host-readback']){
  const f=scopeSequenceFixture();mutate(f.payload);
  await assert.rejects(f.run(),e=>{assert.ok(e.observation?.frame);assert.ok(e.observation.ack?.accepted);return true;});
  assert.equal(f.executions,1);
  assert.equal(f.ipc.listenerCount('cliResult'),0);
 }
});

const {observeOwnedEnetProjectApis}=require('../build/owned-editor-probe.cjs');
for (const scenario of ['ready','wait-false','wrong-parent','corrupt-frame','timeout','paired-ready','paired-wrong-board','same-board-cross-board-reject']) {
 test(`split ENET readiness: ${scenario}`, async()=>{
  const ipc=new EventEmitter(), calls=[], frames=[], journal=[];
  const a={project_uuid:'1'.repeat(64),board_uuid:'2'.repeat(16),schematic_uuid:'3'.repeat(16),page_uuid:'4'.repeat(16),board_title:'Power'};
  const paired=scenario.startsWith('paired-');
  const crossed=paired||scenario==='same-board-cross-board-reject';
  const b={...a,page_uuid:'5'.repeat(16),...(crossed?{board_uuid:'6'.repeat(16),schematic_uuid:'7'.repeat(16),board_title:'IO'}:{})};
  const hostPage=(r,parentSchematicUuid=r.schematic_uuid)=>({itemType:'Schematic Page',uuid:r.page_uuid,parentSchematicUuid});
  const hostBoard=(r,pages)=>({itemType:'Board',uuid:r.board_uuid,name:r.board_title,parentProjectUuid:r.project_uuid,schematic:{
   itemType:'Schematic',uuid:r.schematic_uuid,parentProjectUuid:r.project_uuid,parentBoardName:r.board_title,page:pages}});
  const tree={itemType:'Project',uuid:a.project_uuid,data:[]};
  const api={dmt_EditorControl:{},dmt_Project:{
    getCurrentProjectInfo:async()=>{calls.push('tree'); return tree;},
    getReadyState:async id=>{assert.equal(id,a.project_uuid);calls.push('state');return 'ready';},
    waitForReady:async (id,budget)=>{
     assert.equal(id,a.project_uuid); assert.equal(budget,4000); calls.push('wait');
     const pageB=hostPage(b,scenario==='wrong-parent'?'other':b.schematic_uuid);
     tree.data=crossed ? [hostBoard(a,[hostPage(a)]),hostBoard(scenario==='paired-wrong-board'?{...b,board_uuid:'8'.repeat(16)}:b,[pageB])]
       : [hostBoard(a,[hostPage(a),pageB])];
     return scenario!=='wait-false';
    },
  }};
  let launch;
  const renderer={id:12,executeJavaScript:async expression=>{
   assert.equal(expression,'test-only');
   const {code,args,sessionId,invocationId}=launch;
   frames.push({sessionId,invocationId});
   const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
   const result=await new AsyncFunction('eda','__CLI__',code)(api,{args,sessionId});
   if (scenario==='corrupt-frame') result.project_probe.nodes='malformed';
   if (scenario!=='timeout')
    ipc.emit('cliResult',{sender:{id:12}},JSON.stringify({sessionId,invocationId,reply:{ok:true,json:JSON.stringify(result)}}));
   return {ok:true,accepted:true,invocationId};
  }};
  const run=observeOwnedEnetProjectApis(ipc,renderer,input=>(launch=input,'test-only'),'enet-owned-session',[a,b],
   Date.now()+(scenario==='timeout'?120:1500),(step,detail)=>journal.push({step,detail}),paired?'paired':undefined);
  if (scenario==='same-board-cross-board-reject') {
   await assert.rejects(run,/one pinned board/);
   assert.deepEqual([calls,frames,journal],[[],[],[]]);
   return;
  }
  if (scenario==='ready'||scenario==='paired-ready') await run;
  else await assert.rejects(run,scenario==='timeout'?/frame-timeout/:scenario==='corrupt-frame'?/tree-before failed/:/readiness or membership/);
  const stoppedEarly=scenario==='timeout'||scenario==='corrupt-frame';
  assert.deepEqual(calls,stoppedEarly?['tree']:['tree','state','wait','tree']);
  assert.equal(new Set(frames.map(f=>f.invocationId)).size,calls.length);
  assert.ok(frames.every(f=>f.sessionId==='enet-owned-session'));
  assert.equal(ipc.listenerCount('cliResult'),0);
  const results=journal.filter(r=>r.step==='enet-project-api-returned');
  if (stoppedEarly) assert.equal(journal.at(-1).step,'enet-project-api-failed');
  else {
   assert.deepEqual(results[0].detail.payload,{identity:true,nodes:0,a_matches:0,b_matches:0,a_member:false,b_member:false});
   assert.deepEqual(results[2].detail.payload,{state:scenario==='wait-false'?'false':'true'});
   assert.deepEqual(results[3].detail.payload,{identity:true,nodes:crossed?2:1,a_matches:1,b_matches:1,a_member:true,b_member:!['wrong-parent','paired-wrong-board'].includes(scenario)});
  }
 });
}

test('paired export accepts only a matching renderer frame, then binds ENET bytes',async()=>{
 const page={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16),board_uuid:'c'.repeat(16)};
 const request={schema_version:1,kind:'owned-project-export-request',page:{project_uuid:page.project_uuid,page_uuid:page.page_uuid},archiveOnly:true,captureEnet:true,maxBytes:786432};
 const raw=Buffer.from(`{"projectId":"${page.project_uuid}","components":{}}\r\n`);
 for(const contextTab of ['observed-tab','other-tab']){
  const ipc=new EventEmitter();let input;
  const contents={id:17,executeJavaScript:async()=>{
   const after={uuid:page.page_uuid,parentProjectUuid:page.project_uuid,tabId:'observed-tab',documentType:1};
   const payload={schema_version:1,scope:'archive-context-only',design_write:'not-run',engineering_verified:false,
    netlist_scope:'not-run',project:{uuid:page.project_uuid},after,board_uuid:page.board_uuid,board_identity:'host-board-uuid',
    project_export:{schema_version:1,kind:'owned-project-export',status:'project-archive-exported-unverified',design_write:'not-run',
     engineering_verified:false,request,before:after,after,file:{name:'sample.epro2',size:1,base64:'AQ==',sha256:null},
     enet:{size:raw.length,base64:raw.toString('base64'),sha256:null,project_uuid:page.project_uuid,context_page_uuid:page.page_uuid,
      context_tab_id:contextTab,page_scope:'unknown',revision_authority:'unknown',component_count:0}}};
   const frame={sessionId:'s',invocationId:input.invocationId,reply:{ok:true,json:JSON.stringify(payload)}};
   ipc.emit('cliResult',{sender:{id:18}},JSON.stringify({...frame,reply:{ok:false}}));
   ipc.emit('cliResult',{sender:{id:17}},JSON.stringify({...frame,invocationId:'stale',reply:{ok:false}}));
   ipc.emit('cliResult',{sender:{id:17}},JSON.stringify(frame));return ack(input);
  }};
  const run=()=>invokeReadOnlyHandshake(ipc,contents,v=>{input=v;return 'paired-export';},'s',15000,page,undefined,request);
  if(contextTab==='other-tab') await assert.rejects(run(),/scoped ENET receipt/);
  else {
   const result=await run();
   assert.deepEqual(Buffer.from(result.payload.project_export.enet.base64,'base64'),raw);
   assert.match(result.payload.project_export.enet.sha256,/^[a-f0-9]{64}$/);
  }
  assert.equal(ipc.listenerCount('cliResult'),0);
 }
});

const {parseUniqueJson,ScopedEnetParseError,exportOwnedProjectArchive}=require('../build/owned-project-export.cjs');
test('serialized renderer export receives parser dependencies and rejects duplicate ENET keys before archive export',async()=>{
 const project='a'.repeat(64),page='b'.repeat(16),tab='renderer-tab';let archiveCalls=0;
 const request={schema_version:1,kind:'owned-project-export-request',page:{project_uuid:project,page_uuid:page},archiveOnly:true,captureEnet:true,maxBytes:4096};
 const api={
  dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:page,parentProjectUuid:project,tabId:tab,documentType:1})},
  dmt_Project:{getCurrentProjectInfo:async()=>({uuid:project})},
  sch_Document:{waitForAllDocsConsistent:async()=>({ok:true,timeout:false})},
  sch_Netlist:{getNetlist:async()=>'{"projectId":"'+project+'","components":{"c":{}},"project\\u0049d":"other"}'},
  sys_FileManager:{getProjectFileByProjectUuid:async()=>{archiveCalls++;return {name:'sample.epro2',size:1,arrayBuffer:async()=>Uint8Array.of(1).buffer};}}
 };
 const injected=`(async()=>await (${exportOwnedProjectArchive.toString()})(api,request,(${parseUniqueJson.toString()}),(${ScopedEnetParseError.toString()})))()`;
 const report=await vm.runInNewContext(injected,{api,request,TextEncoder,TextDecoder,btoa,atob,setTimeout,clearTimeout});
 assert.equal(report.status,'incomplete');
 assert.equal(report.error_code,'scoped_enet_duplicate-key',JSON.stringify(report));
 assert.equal(report.error,'Scoped ENET rejected (duplicate-key)');
 assert.equal(Object.hasOwn(report,'enet'),false);
 assert.equal(archiveCalls,0);
});

test('strict ENET JSON parser accepts valid nested JSON and escaped key spellings',()=>{
 const parsed=parseUniqueJson('{"projectId":"p","components":{"c":{"pins":[{"number":"1"}] }},"label":"a\\\"b"}');
 assert.equal(parsed.projectId,'p');assert.equal(parsed.components.c.pins[0].number,'1');assert.equal(parsed.label,'a"b');
});

test('strict ENET JSON parser classifies duplicate, malformed, and over-nested input without source text',()=>{
 const cases=[
  ['{"projectId":"a","projectId":"b"}','duplicate-key'],
  ['{"projectId":"a","project\\u0049d":"b"}','duplicate-key'],
  ['{"a":}','malformed-json'],
  ['{"a":1} false','malformed-json'],
  ['{"a":1,}','malformed-json'],
  ['01','malformed-json'],
  ['['+'['.repeat(257)+'0'+']'.repeat(258),'nesting-limit']
 ];
 for(const [raw,code] of cases){
  assert.throws(()=>parseUniqueJson(raw),error=>error instanceof ScopedEnetParseError&&error.code===code&&!error.message.includes(raw));
 }
});

test('failed scoped ENET receipt exposes only a safe parser category and stops before EPRO2 export',async()=>{
 const project='a'.repeat(64),page='b'.repeat(16),tab='test-tab';
 const request={schema_version:1,kind:'owned-project-export-request',page:{project_uuid:project,page_uuid:page},archiveOnly:true,captureEnet:true,maxBytes:4096};
 for(const [source,code] of [['{"projectId":"a","projectId":"b"}','duplicate-key'],['{"projectId":}','malformed-json']]){
  let epro2Calls=0;
  const api={
   dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:page,parentProjectUuid:project,tabId:tab,documentType:1})},
   dmt_Project:{getCurrentProjectInfo:async()=>({uuid:project})},
   sch_Document:{waitForAllDocsConsistent:async()=>({ok:true,timeout:false})},
   sch_Netlist:{getNetlist:async()=>source},
   sys_FileManager:{getProjectFileByProjectUuid:async()=>{epro2Calls++;return null;}}
  };
  const report=await exportOwnedProjectArchive(api,request);
  assert.equal(report.status,'incomplete');
  assert.equal(report.design_write,'not-run');
  assert.equal(report.error_code,`scoped_enet_${code}`);
  assert.equal(report.error,`Scoped ENET rejected (${code})`);
  assert.equal(Object.hasOwn(report,'enet'),false);
  assert.equal(epro2Calls,0);
 }
});