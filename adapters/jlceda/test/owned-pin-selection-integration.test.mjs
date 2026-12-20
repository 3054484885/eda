import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const {invokeReadOnlyHandshake, onOwnedCdpConsoleMarker, observeOwnedPcbTransport, openAndCaptureOwnedPcbPins, validateOwnedPinSelectionRequest, validateOwnedPinSelectionResult} = require('../build/owned-editor-probe.cjs');
const {captureScopedPinSelection} = require('../build/scoped-pin-selection.cjs');
const project_uuid = 'a'.repeat(64), board_uuid = 'b'.repeat(16), board_title = 'Board A';
const cases = [{case_id:'positive',designator:'U1',pin_number:'1'}, {case_id:'negative',designator:'U1',pin_number:'9999'}];
const request = {project_uuid,board_uuid,board_title,cases};
function mockHost() {
  const tabId = 'pcb-tab', calls = [];
  let selected = [];
  const pcb = {uuid:board_uuid,parentProjectUuid:project_uuid,itemType:'PCB'};
  const project = {uuid:project_uuid,itemType:'Project',data:[{itemType:'Board',name:board_title,parentProjectUuid:project_uuid,pcb}]};
  const info = {uuid:board_uuid,parentProjectUuid:project_uuid,documentType:3,tabId};
  return {calls,project,info,api:{
    dmt_Project:{getReadyState:async()=> 'ready',waitForReady:async (id,timeout)=>{calls.push(['tree-ready',id,timeout]);return true;},getCurrentProjectInfo:async()=>project},
    dmt_EditorControl:{openDocument:async id=>{calls.push(['open',id]);return tabId;},getDocumentReadyState:async tab=>{calls.push(['ready',tab]);return 'ready';}},
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>info},dmt_Pcb:{getCurrentPcbInfo:async()=>pcb},
    pcb_PrimitiveComponent:{
      getAll:async()=>[{getState_Designator:()=> 'U1',getState_PrimitiveId:()=> 'host-component'}],
      getAllPinsByPrimitiveId:async id=>{
        assert.equal(id,'host-component');
        return ['opaque-pad','other-pad'].map(n=>({getState_PrimitiveId:()=>n,
          getState_ParentComponentPrimitiveId:()=>id,getState_PadNumber:()=> '1'}));
      },
    },
    pcb_SelectControl:{clearSelected:async()=>{selected=[];},getAllSelectedPrimitives_PrimitiveId:async()=>selected,
      doCrossProbeSelect:async (...args)=>{calls.push(['probe',...args]);selected=args[1][0]==='U1_1'?['opaque-pad']:[];return true;}}
  }};
}
function framedRenderer(ipc, mock, alter) {
  let launch;
  return {build:input=>(launch=input,'fixed-test-expression'),contents:{id:42,executeJavaScript:async expression=>{
    assert.equal(expression,'fixed-test-expression');
    const {code,args,sessionId,invocationId} = launch;
    const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
    const run=new AsyncFunction('eda','__CLI__','console',code);
    const result=await run(mock.api,{args},{info:()=>{}});
    alter?.(result);
    ipc.emit('cliResult',{sender:{id:42}},JSON.stringify({sessionId,invocationId,reply:{ok:true,json:JSON.stringify(result)}}));
    return {ok:true,accepted:true,invocationId};
  }}};
}

test('fixed PCB handshake opens exact PCB and reads one selector at a time without a net name',async()=>{
  const ipc=new EventEmitter(), mock=mockHost(), renderer=framedRenderer(ipc,mock);
  const result=await invokeReadOnlyHandshake(ipc,renderer.contents,renderer.build,'session',1000,undefined,undefined,undefined,request);
  assert.deepEqual(mock.calls,[['tree-ready',project_uuid,4000],['open',board_uuid],['ready','pcb-tab'],['probe',undefined,['U1_1'],undefined,false,true],['probe',undefined,['U1_9999'],undefined,false,true]]);
  assert.deepEqual(result.payload.observations.map(row=>row.selected_primitive_ids),[['opaque-pad'],[]]);
  assert.deepEqual(result.payload.component_pads,[{designator:'U1',component_primitive_id:'host-component',pads:[
    {primitive_id:'opaque-pad',parent_component_primitive_id:'host-component',pad_number:'1'},
    {primitive_id:'other-pad',parent_component_primitive_id:'host-component',pad_number:'1'},
  ]}]);
  assert.equal(result.payload.engineering_verified,false);
  assert.equal(result.design_write,'not-run');
  assert.deepEqual(result.renderer_diagnostics,{stage:'complete',last_completed:'final-project-membership'});
  assert.equal(ipc.listenerCount('cliResult'),0);
});

test('waits for the asynchronous project tree before validating PCB membership',async()=>{
  const mock=mockHost();
  mock.project.data=[];
  mock.api.dmt_Project.waitForReady=async (id,timeout)=>{
    mock.calls.push(['tree-ready',id,timeout]);
    mock.project.data.push({itemType:'Board',name:board_title,parentProjectUuid:project_uuid,pcb:{uuid:board_uuid,itemType:'PCB',parentProjectUuid:project_uuid}});
    return true;
  };
  const sample=await openAndCaptureOwnedPcbPins(mock.api,request,captureScopedPinSelection);
  assert.equal(sample.board_uuid,board_uuid);
  assert.deepEqual(mock.calls.slice(0,2),[['tree-ready',project_uuid,4000],['open',board_uuid]]);
});

test('successful pin probe reports every renderer phase in order',async()=>{
  const mock=mockHost(), phases=[];
  const sample=await openAndCaptureOwnedPcbPins(mock.api,request,captureScopedPinSelection,stage=>phases.push(stage));
  assert.equal(sample.board_uuid,board_uuid);
  assert.deepEqual(phases,['project-readiness','project-tree-readiness','project-tree-membership','document-open','document-readiness',
    'active-document-identity','active-pcb-identity','pin-selection','final-active-identity',
    'final-project-membership','complete']);
});
test('project-tree readiness timeout fails closed before opening the PCB',async()=>{
  const mock=mockHost();
  mock.api.dmt_Project.waitForReady=async (id,timeout)=>{mock.calls.push(['tree-ready',id,timeout]);return false;};
  await assert.rejects(openAndCaptureOwnedPcbPins(mock.api,request,captureScopedPinSelection),/project tree not ready/);
  assert.deepEqual(mock.calls,[['tree-ready',project_uuid,4000]]);
});

test('missing project-tree readiness API fails closed before opening the PCB',async()=>{
  const mock=mockHost();
  delete mock.api.dmt_Project.waitForReady;
  await assert.rejects(openAndCaptureOwnedPcbPins(mock.api,request,captureScopedPinSelection),/project-tree readiness API unavailable/);
  assert.deepEqual(mock.calls,[]);
});

test('board-membership failure exposes bounded identity diagnostics and remains fail-closed',async()=>{
  const mock=mockHost();
  mock.project.data[0].pcb.parentProjectUuid='wrong-project';
  mock.project.data[0].privatePayload='must not leak';
  await assert.rejects(openAndCaptureOwnedPcbPins(mock.api,request,captureScopedPinSelection),error=>{
    assert.match(error.message,/PCB pin host board membership mismatch/);
    assert.match(error.message,/"item_type":"Board"/);
    assert.match(error.message,/"parent_project_uuid":"wrong-project"/);
    assert.doesNotMatch(error.message,/must not leak/);
    return true;
  });
  assert.deepEqual(mock.calls,[['tree-ready',project_uuid,4000]]);
});
test('board drift rejects before opening; wrong tab rejects before touching the selection',async()=>{
  const first=mockHost(); first.project.data[0].name='other board';
  await assert.rejects(openAndCaptureOwnedPcbPins(first.api,request,captureScopedPinSelection),/membership mismatch/);
  assert.deepEqual(first.calls,[['tree-ready',project_uuid,4000]]);
  const second=mockHost(); second.info.tabId='other-tab';
  await assert.rejects(openAndCaptureOwnedPcbPins(second.api,request,captureScopedPinSelection),/tab is not active/);
  assert.deepEqual(second.calls,[['tree-ready',project_uuid,4000],['open',board_uuid],['ready','pcb-tab']]);
});

test('empty project tree reports the failing renderer stage and preserves matching acknowledgement and frame',async()=>{
  const ipc=new EventEmitter(), mock=mockHost(), renderer=framedRenderer(ipc,mock);
  mock.project.data=[];
  await assert.rejects(invokeReadOnlyHandshake(ipc,renderer.contents,renderer.build,'session',1000,undefined,undefined,undefined,request),error=>{
    assert.equal(error.observation.kind,'pcb-pin-probe-failure');
    assert.equal(error.observation.diagnostics.stage,'project-tree-membership');
    assert.equal(error.observation.diagnostics.last_completed,'project-tree-readiness');
    assert.equal(error.observation.ack.ok,true);
    assert.equal(error.observation.ack.invocationId,error.observation.frame.invocationId);
    assert.equal(error.observation.frame.reply.ok,true);
    const body=JSON.parse(error.observation.frame.reply.json);
    assert.deepEqual(body,{__ownedPinProbe:1,diagnostics:{stage:'project-tree-membership',last_completed:'project-tree-readiness'},failed:true});
    return true;
  });
  assert.deepEqual(mock.calls,[['tree-ready',project_uuid,4000]]);
  assert.equal(ipc.listenerCount('cliResult'),0);
});

test('pin handshake rejects mixed operations before dispatch and preserves a mismatched case frame',async()=>{
  const ipc=new EventEmitter(), mock=mockHost(), renderer=framedRenderer(ipc,mock,result=>{result.result.observations.reverse();});
  await assert.rejects(invokeReadOnlyHandshake(ipc,renderer.contents,renderer.build,'session',1000,{page_uuid:'x'},undefined,undefined,request),/dedicated handshake/);
  assert.deepEqual(mock.calls,[]);
  await assert.rejects(invokeReadOnlyHandshake(ipc,renderer.contents,renderer.build,'session',1000,undefined,undefined,undefined,request),error=>{
    assert.match(error.message,/case mismatch/);
    assert.equal(error.observation.kind,'pcb-pin-result-validation-failed');
    assert.equal(error.observation.ack.ok,true);
    assert.equal(error.observation.frame.reply.ok,true);
    assert.equal(error.observation.diagnostics.stage,'complete');
    return true;
  });
  assert.equal(ipc.listenerCount('cliResult'),0);
});

test('disk request cannot supply board title, design commands, or ambiguous case selectors',()=>{
  assert.deepEqual(validateOwnedPinSelectionRequest({project_uuid,board_uuid,cases}),{project_uuid,board_uuid,cases});
  assert.throws(()=>validateOwnedPinSelectionRequest(request),/Invalid owned PCB pin request/);
  assert.throws(()=>validateOwnedPinSelectionRequest({project_uuid,board_uuid,cases:[{...cases[0],designator:'U_1'}]}),/Invalid or duplicate/);
});

test('a second tab with the same PCB UUID cannot become the initial selection context',async()=>{
  const mock=mockHost(); let reads=0;
  mock.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({...mock.info,tabId:++reads===1?'pcb-tab':'duplicate-tab'});
  mock.api.pcb_SelectControl.clearSelected=async()=>assert.fail('selection must stay untouched');
  await assert.rejects(openAndCaptureOwnedPcbPins(mock.api,request,captureScopedPinSelection),/tab changed during selection/);
  assert.deepEqual(mock.calls,[['tree-ready',project_uuid,4000],['open',board_uuid],['ready','pcb-tab']]);
});

test('pin frame rejects partial, stale, or cross-component pad inventory',async()=>{
  const mock=mockHost();
  const sample=await openAndCaptureOwnedPcbPins(mock.api,request,captureScopedPinSelection);
  for (const [change,error] of [
    [v=>{v.schema_version=1;delete v.component_pads;},/observation identity/],
    [v=>{v.component_pads=[];},/inventory coverage/],
    [v=>{v.component_pads[0].designator='U2';},/inventory row/],
    [v=>{v.component_pads[0].pads[0].parent_component_primitive_id='other';},/identity or ownership/],
    [v=>{v.component_pads[0].pads[1].primitive_id='opaque-pad';},/identity or ownership/],
    [v=>{v.component_pads[0].pads[0].primitive_id='host-component';},/identity or ownership/],
  ]) {
    const copy=structuredClone(sample);
    change(copy);
    assert.throws(()=>validateOwnedPinSelectionResult(copy,request),error);
  }
});

test('final identity drift preserves the final phase and matching renderer receipts',async()=>{
  const ipc=new EventEmitter(), mock=mockHost(), renderer=framedRenderer(ipc,mock);
  const readPcb=mock.api.dmt_Pcb.getCurrentPcbInfo;
  let reads=0;
  mock.api.dmt_Pcb.getCurrentPcbInfo=async()=>{
    const pcb=await readPcb();
    return ++reads===2?{...pcb,uuid:'different-pcb'}:pcb;
  };
  await assert.rejects(invokeReadOnlyHandshake(ipc,renderer.contents,renderer.build,'session',1000,undefined,undefined,undefined,request),error=>{
    assert.equal(error.observation.kind,'pcb-pin-probe-failure');
    assert.deepEqual(error.observation.diagnostics,{stage:'final-active-identity',last_completed:'pin-selection'});
    assert.equal(error.observation.ack.invocationId,error.observation.frame.invocationId);
    return true;
  });
});

test('renderer stage events survive missing result; unrelated, duplicate and child-frame messages do not advance evidence',async()=>{
  const ipc=new EventEmitter(), events=new EventEmitter(), mock=mockHost(), stages=[];
  let calls=0;
  mock.api.dmt_Project.waitForReady=()=>new Promise(()=>{});
  let input;
  const contents={id:42,on:events.on.bind(events),removeListener:events.removeListener.bind(events),executeJavaScript:async()=>{
    calls++;
    const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
    const run=new AsyncFunction('eda','__CLI__','console',input.code);
    void run(mock.api,{args:input.args},{info(message){
      const marker='[owned-pcb-pin-stage] '+input.invocationId+' ';
      events.emit('console-message',{message:'[owned-pcb-pin-stage] unrelated project-tree-membership'});
      events.emit('console-message',{message:marker+'project-tree-membership'});
      events.emit('console-message',{message,frame:{parent:{}}});
      events.emit('console-message',{message,frame:{parent:null}});
      events.emit('console-message',{},1,message);
    }});
    return {ok:true,accepted:true,invocationId:input.invocationId};
  }};
  await assert.rejects(invokeReadOnlyHandshake(ipc,contents,v=>(input=v,'test-expression'),'session',35,
    undefined,undefined,undefined,request,stage=>stages.push(stage)),e=>{
    assert.equal(e.observation.awaiting,'result-frame');
    assert.equal(e.observation.acknowledgement_validated,true);
    assert.equal(e.observation.matching_frame_received,false);
    assert.deepEqual(e.observation.renderer_stage_observation,{available:true,last_entered:'project-tree-readiness',stage_count:3,journal_failed:false});
    return true;
  });
  assert.deepEqual(stages,['renderer-start','project-readiness','project-tree-readiness']);
  assert.equal(calls,1);
  assert.equal(events.listenerCount('console-message'),0);
  assert.equal(ipc.listenerCount('cliResult'),0);
});

for (const returnsFrame of [true, false]) {
  test(`transport controls distinguish a host body marker from result delivery (${returnsFrame})`, async () => {
    const ipc = new EventEmitter(), contents = new EventEmitter(), events = [];
    contents.id = 42;
    let launch;
    const build = input => (launch = input, 'built-control');
    const emit = message => contents.emit('console-message', {message});
    contents.executeJavaScript = async expression => {
      if (expression !== 'built-control') return Function('console', 'return ' + expression)({info:emit});
      const {code, sessionId, invocationId} = launch;
      const result = Function('console', '__CLI__', 'eda', code)({info:emit},{sessionId},{dmt_EditorControl:{}});
      if (returnsFrame) ipc.emit('cliResult',{sender:{id:42}},JSON.stringify({sessionId,invocationId,reply:{ok:true,json:JSON.stringify(result)}}));
      return {ok:true,accepted:true,invocationId};
    };
    const work = observeOwnedPcbTransport(ipc, contents, build, 'session', Date.now()+120, (step, detail) => events.push({step,detail}));
    if (returnsFrame) await work;
    else await assert.rejects(work, /pin probe not dispatched/);
    assert.equal(events.length,1);
    assert.equal(events[0].step,'pcb-pin-transport-controls');
    const detail = events[0].detail;
    assert.equal(detail.ordinary_returned,true);
    assert.equal(detail.ordinary_marker_observed,true);
    assert.equal(detail.command_marker_observed,true);
    assert.equal(detail.command_result_validated,returnsFrame);
    assert.equal(detail.command_failure?.awaiting,returnsFrame ? undefined : 'result-frame');
    assert.equal(contents.listenerCount('console-message'),0);
    assert.equal(ipc.listenerCount('cliResult'),0);
  });
}

test('CDP marker subscription ignores unrelated and child session events and detaches', () => {
  const debuggerApi = new EventEmitter(), seen = [];
  const stop = onOwnedCdpConsoleMarker(debuggerApi, text => seen.push(text));
  const tag = '[owned-pcb-pin-stage] test renderer-start';
  const params = {type:'info',args:[{type:'string',value:tag}]};
  debuggerApi.emit('message', {}, 'Runtime.consoleAPICalled', params, 'child-session');
  debuggerApi.emit('message', {}, 'Network.requestWillBeSent', params);
  debuggerApi.emit('message', {}, 'Runtime.consoleAPICalled', {...params,args:[...params.args,...params.args]});
  debuggerApi.emit('message', {}, 'Runtime.consoleAPICalled', {...params,args:[{type:'string',value:'unrelated'}]});
  debuggerApi.emit('message', {}, 'Runtime.consoleAPICalled', params);
  stop();
  debuggerApi.emit('message', {}, 'Runtime.consoleAPICalled', params);
  assert.deepEqual(seen,[tag]);
  assert.equal(debuggerApi.listenerCount('message'),0);
});

test('inventory-only host frame validates scoped pads without accessing the selection API', async () => {
  const ipc = new EventEmitter();
  const mock = mockHost();
  Object.defineProperty(mock.api, 'pcb_SelectControl', {get(){throw Error('selection service must not be used');}});
  const input = {board_uuid,project_uuid,cases,inventory_only:true};
  const validated = validateOwnedPinSelectionRequest(input);
  const renderer = framedRenderer(ipc,mock);
  const captured = await invokeReadOnlyHandshake(ipc,renderer.contents,renderer.build,'session',1000,undefined,undefined,undefined,{...validated,board_title});
  assert.equal(captured.payload.kind,'scoped-pcb-pad-inventory-observation');
  assert.deepEqual(captured.payload.observations,[]);
  assert.equal(captured.payload.component_pads[0].pads.length,2);
  assert.throws(()=>validateOwnedPinSelectionResult(captured.payload,request),/identity mismatch/);
  assert.throws(()=>validateOwnedPinSelectionRequest({...input,inventory_only:false}),/Invalid/);
});

test('inventory reports a stalled renderer stage over the result channel without console markers', async () => {
  const ipc = new EventEmitter(), mock = mockHost();
  let finishOpen;
  mock.api.dmt_EditorControl.openDocument = () => new Promise(resolve => {finishOpen = resolve;});
  const renderer = framedRenderer(ipc,mock);
  await assert.rejects(invokeReadOnlyHandshake(ipc,renderer.contents,renderer.build,'session',500,
    undefined,undefined,undefined,{...request,inventory_only:true}), error => {
    assert.match(error.message,/timed out at document-open/);
    assert.equal(error.observation.reason,'inventory-renderer-deadline');
    assert.deepEqual(error.observation.diagnostics,{stage:'document-open',last_completed:'project-tree-membership'});
    return true;
  });
  finishOpen('pcb-tab');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(mock.calls,[['tree-ready',project_uuid,4000]]);
  assert.equal(ipc.listenerCount('cliResult'),0);
});

test('selection probe cannot report an inventory deadline as an authenticated renderer failure', async () => {
  const ipc = new EventEmitter(), mock = mockHost();
  const renderer = framedRenderer(ipc,mock,result=>{
    delete result.result;
    result.failed = true;
    result.inventory_timed_out = true;
    result.diagnostics = {stage:'document-open',last_completed:'project-tree-membership'};
  });
  await assert.rejects(invokeReadOnlyHandshake(ipc,renderer.contents,renderer.build,'session',1000,
    undefined,undefined,undefined,request), error => error.observation?.kind === 'pcb-pin-result-validation-failed');
});
