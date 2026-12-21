import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';
import {
  activeReadbackLimit, buildRa6e2ActiveReadbackScript, invokeRa6e2ActiveReadback,
} from '../build/owned-ra6e2-active-readback.cjs';
import {COLD_RA6E2} from '../build/owned-ra6e2-cold-open.cjs';
import {assertVisibleEditorUrl} from '../build/owned-ra6e2-visible-tree.cjs';

const project = 'a'.repeat(64);
const title = '地奇星RA6E2';
const schematicParent = 'cb80613e63c347e58ccbc447b4a65b2a';
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const compile = async side => new AsyncFunction('eda', await buildRa6e2ActiveReadbackScript(project,side));

function fixture(side) {
  const calls = [];
  const pcb = {uuid:COLD_RA6E2.pcb,itemType:'PCB',name:'PCB2',parentProjectUuid:project,parentBoardName:title};
  const board = {uuid:COLD_RA6E2.board,itemType:'Board',name:title,parentProjectUuid:project,pcb,schematic:{
    itemType:'Schematic',uuid:schematicParent,parentProjectUuid:project,parentBoardName:title,
    page:[{itemType:'Schematic Page',uuid:COLD_RA6E2.schematic,parentSchematicUuid:schematicParent}],
  }};
  const tree = {uuid:project,itemType:'Project',data:[board]};
  const doc = {documentType:side==='pcb'?3:1,uuid:COLD_RA6E2[side],parentProjectUuid:project,tabId:'active-tab'};
  const forbidden = new Proxy({}, {get(_target, key) { assert.fail(`Unexpected operation: ${String(key)}`); }});
  const api = {
    dmt_Project:{getCurrentProjectInfo:async()=>tree},
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>({...doc})},
    dmt_Pcb:{getCurrentPcbInfo:async()=>({...pcb})},
    dmt_EditorControl:forbidden,
    sch_Netlist:{getNetlist:async type=>{calls.push(['netlist',type]);return ' {"U1": {"x": 1}}\n';}},
    pcb_PrimitiveComponent:{
      getAll:async()=>{calls.push(['inventory']);return ['U1','H2','R7'].map(tag=>({
        getState_PrimitiveId:()=>`ID-${tag}`,getState_Designator:()=>tag,
      }));},
      getAllPinsByPrimitiveId:async id=>{calls.push(['pins',id]);return [{
        getState_PrimitiveId:()=>`pad-${id}`,getState_ParentComponentPrimitiveId:()=>id,
        getState_PadNumber:()=>id==='ID-U1'?'1':undefined,getState_Net:()=>id==='ID-U1'?'VCC':'',
        getState_X:()=>1,getState_Y:()=>2,getState_Layer:()=>12,
      }];},
    },
  };
  return {api,board,calls,doc,tree};
}

test('schematic preserves original project-level JLCEDA text and distinguishes missing board UUID', async()=>{
  const run=await compile('schematic');
  const f=fixture('schematic');
  delete f.board.uuid;
  const result=await run(f.api);
  assert.equal(result.scope,'project-level-jlceda-text');
  assert.equal(result.value,' {"U1": {"x": 1}}\n');
  assert.equal(result.before.board_identity,'manifest-bound-host-board-uuid-unavailable');
  assert.equal(result.before.board_uuid,COLD_RA6E2.board);
  assert.deepEqual(result.before,result.after);
  assert.deepEqual(f.calls,[['netlist','JLCEDA']]);
});

test('rejects wrong project, wrong active document, or PCB moved to a different board before data reads', async()=>{
  const run=await compile('schematic');
  const wrongProject=fixture('schematic');
  wrongProject.tree.uuid='b'.repeat(64);
  await assert.rejects(run(wrongProject.api),/project identity mismatch/);
  const wrongDocument=fixture('schematic');
  wrongDocument.doc.uuid=COLD_RA6E2.pcb;
  await assert.rejects(run(wrongDocument.api),/tab identity mismatch/);
  const wrongBoard=fixture('schematic');
  wrongBoard.tree.data.push({uuid:'c'.repeat(16),itemType:'Board',name:'Board1',pcb:wrongBoard.board.pcb});
  delete wrongBoard.board.pcb;
  await assert.rejects(run(wrongBoard.api),/board membership mismatch/);
  assert.deepEqual([wrongProject.calls,wrongDocument.calls,wrongBoard.calls],[[],[],[]]);
});

test('drops otherwise usable netlist when the active tab or observed board identity changes',async()=>{
  const run=await compile('schematic');
  const tab=fixture('schematic');
  tab.api.sch_Netlist.getNetlist=async()=>{tab.doc.tabId='same-document-another-tab';return '{"U1":{}}';};
  await assert.rejects(run(tab.api),/tab identity mismatch/);
  const mode=fixture('schematic');
  mode.api.sch_Netlist.getNetlist=async()=>{delete mode.board.uuid;return '{"U1":{}}';};
  await assert.rejects(run(mode.api),/board identity mode changed/);
});

test('rejects unavailable, oversized and invalid netlist payloads rather than emitting scope evidence',async()=>{
  const run=await compile('schematic');
  for(const payload of [null,7,' ','[]','{}','null','x'.repeat(350_001),'{"unfinished":']) {
    const f=fixture('schematic');
    f.api.sch_Netlist.getNetlist=async()=>payload;
    await assert.rejects(run(f.api),/Invalid project-level JLCEDA|JSON/);
  }
});

test('PCB requests U1 and H2 only and preserves blank net versus missing pad number',async()=>{
  const run=await compile('pcb');
  const f=fixture('pcb');
  const result=await run(f.api);
  assert.equal(result.scope,'pcb-u1-h2-pad-observations');
  assert.equal(result.before.board_identity,'host-board-uuid');
  assert.deepEqual(result.before,result.after);
  assert.equal(result.value.engineering_verified,false);
  assert.deepEqual(result.value.components.map(c=>c.designator),['U1','H2']);
  assert.equal(result.value.components[1].pads[0].pad_number,null);
  assert.equal(result.value.components[1].pads[0].net,'');
  assert.deepEqual(f.calls,[['inventory'],['pins','ID-U1'],['pins','ID-H2']]);
});

test('rejects a conflicting active PCB and a document focus switch inside the existing pad helper',async()=>{
  const run=await compile('pcb');
  const wrong=fixture('pcb');
  wrong.api.dmt_Pcb.getCurrentPcbInfo=async()=>({...wrong.board.pcb,name:'PCB3'});
  await assert.rejects(run(wrong.api),/PCB identity mismatch/);
  assert.deepEqual(wrong.calls,[]);
  const changed=fixture('pcb');
  const read=changed.api.pcb_PrimitiveComponent.getAllPinsByPrimitiveId;
  changed.api.pcb_PrimitiveComponent.getAllPinsByPrimitiveId=async id=>{changed.doc.tabId='another-tab';return await read(id);};
  await assert.rejects(run(changed.api),/Active PCB tab identity mismatch/);
  assert.deepEqual(changed.calls,[['inventory'],['pins','ID-U1']]);
});

function wire(behavior) {
  const ipc=new EventEmitter();
  const wc=new EventEmitter();
  wc.id=123;
  wc.isDestroyed=()=>false;
  wc.getURL=()=> 'https://client/editor';
  wc.executeJavaScript=async args=>behavior({args,ipc,wc});
  const host={buildRunExpression:args=>args};
  const run=()=>invokeRa6e2ActiveReadback(ipc,wc,host,'valid-session','fixed-script',assertVisibleEditorUrl);
  return {ipc,wc,run};
}
const ack=args=>({ok:true,accepted:true,invocationId:args.invocationId});
const packet=(args,reply,patch={})=>JSON.stringify({sessionId:args.sessionId,invocationId:args.invocationId,reply,...patch});
const respond=({ipc,wc,args},reply,patch)=>ipc.emit('cliResult',{sender:wc},packet(args,reply,patch));
function noListeners(f) {
  assert.equal(f.ipc.listenerCount('cliResult'),0);
  assert.equal(f.wc.listenerCount('destroyed'),0);
}

test('invocation ignores foreign senders, sessions and invocation IDs and keeps the raw JSON string',async()=>{
  const f=wire(ctx=>{
    const {ipc,args}=ctx;
    const wrong={ok:true,json:'{"wrong":true}'};
    ipc.emit('cliResult',{sender:{id:123}},packet(args,wrong));
    respond(ctx,wrong,{sessionId:'unrelated-session'});
    respond(ctx,wrong,{invocationId:'unrelated-call'});
    respond(ctx,{ok:true,json:' {"right":true} '});
    return ack(args);
  });
  const result=await f.run();
  assert.deepEqual(result.response,{right:true});
  assert.equal(result.response_json,' {"right":true} ');
  noListeners(f);
});

test('invocation refuses an oversized reply and does not report renderer contents from a failed reply',async()=>{
  for(const reply of [{ok:true,json:'x'.repeat(activeReadbackLimit+1)},{ok:false,message:'private design payload'}]) {
    const f=wire(ctx=>{respond(ctx,reply);return ack(ctx.args);});
    await assert.rejects(f.run(),error=>error.message==='Active RA6E2 readback result unavailable');
    noListeners(f);
  }
});

test('invocation drops already framed evidence if the acknowledgement is wrong or editor origin changes',async()=>{
  const wrongAck=wire(ctx=>{respond(ctx,{ok:true,json:'{}'});return {...ack(ctx.args),invocationId:'wrong'};});
  await assert.rejects(wrongAck.run(),/acknowledgement mismatch/);
  noListeners(wrongAck);
  const origin=wire(ctx=>{
    respond(ctx,{ok:true,json:'{}'});
    ctx.wc.getURL=()=> 'https://client/library';
    return ack(ctx.args);
  });
  await assert.rejects(origin.run(),/Unexpected owned editor URL/);
  noListeners(origin);
});

test('ENET diagnostic checks both contexts even when the SDK returns no file or throws',async()=>{
  const run = new AsyncFunction('eda',await buildRa6e2ActiveReadbackScript(project,'schematic',true));
  const f = fixture('schematic');
  f.api.sch_ManufactureData = {getNetlistFile:async()=>{throw Error('private payload');}};
  const result = await run(f.api);
  assert.deepEqual(result.value,{status:'host-error',phase:'export'});
  assert.deepEqual(result.before,result.after);
  f.api.sch_ManufactureData.getNetlistFile=async()=>{f.doc.tabId='different';return undefined;};
  await assert.rejects(run(f.api),/tab identity mismatch/);
  assert.deepEqual(f.calls,[]);
});

test('ENET diagnostic distinguishes file failures and preserves exact File bytes',async()=>{
  const run = new AsyncFunction('eda',await buildRa6e2ActiveReadbackScript(project,'pcb',true));
  const f = fixture('pcb');
  assert.equal((await run(f.api)).value.status,'api-unavailable');
  for (const [file,status] of [[undefined,'no-result'],[{},'invalid-size'],[{size:0},'empty-file'],
    [{size:4194305},'oversize-file'],[{size:1},'byte-reader-unavailable'],
    [{size:1,arrayBuffer:()=>[1]},'invalid-buffer'],[{size:2,arrayBuffer:()=>new ArrayBuffer(1)},'length-mismatch']]) {
    f.api.pcb_ManufactureData = {getNetlistFile:async(...args)=>{assert.deepEqual(args,['m41-pcb','JLCEDA']);return file;}};
    assert.equal((await run(f.api)).value.status,status);
  }
  f.api.pcb_ManufactureData.getNetlistFile=async()=>new File([new Uint8Array([0,128,255])],'pcb.enet');
  const {value} = await run(f.api);
  assert.equal(value.status,'file-read');
  assert.equal(value.file.base64,'AID/');
  assert.equal(value.file.tab_id,'active-tab');
  assert.deepEqual(f.calls,[]);
});
