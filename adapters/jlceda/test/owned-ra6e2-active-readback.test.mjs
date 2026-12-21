import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {
  activeReadbackLimit, buildRa6e2ActiveReadbackScript, buildRa6e2H2OpenReadbackScript, invokeRa6e2ActiveReadback,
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
  assert.equal(result.call_source_sha256,createHash('sha256').update('fixed-script','utf8').digest('hex'));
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

test('fixed H2 diagnostic confirms SDK pair and emits no original bytes or authority',async()=>{
  const run=new AsyncFunction('eda',await buildRa6e2ActiveReadbackScript(project,'pcb',false,true));
  const f=fixture('pcb');
  const model='3a23733f0ee3481e9756e4311e8a6823', library='0819f05c4eef4c71ace90d822a990e87';
  f.api.pcb_PrimitiveComponent.get=async id=>({getState_PrimitiveId:()=>id,getState_Designator:()=> 'H2',
    getState_Model3D:()=>({uuid:model,libraryUuid:library})});
  f.api.lib_3DModel={get:async (...args)=>{
    assert.deepEqual(args,[model,library]);
    return {uuid:model,libraryUuid:library,name:'H2 fixture',file:'must not surface'};
  }};
  const result=await run(f.api);
  assert.equal(result.scope,'pcb-h2-model-observation');
  assert.equal(result.value.state,'library-metadata-matched');
  assert.equal(result.value.model_bytes,'unknown');
  assert.equal(result.value.migration_authorized,false);
  assert.equal(Object.hasOwn(result.value.library_item,'file'),false);
  f.api.lib_3DModel.get=async()=>({uuid:model,libraryUuid:'a'.repeat(32)});
  assert.equal((await run(f.api)).value.state,'library-item-mismatch');
  f.api.lib_3DModel.get=async()=>undefined;
  assert.equal((await run(f.api)).value.state,'library-item-not-returned');
  f.api.lib_3DModel.get=async()=>{f.doc.tabId='changed';return undefined;};
  await assert.rejects(run(f.api),/tab identity mismatch/);
});

test('H2 diagnostic refuses wrong PCB or source pair before library query',async()=>{
  await assert.rejects(buildRa6e2ActiveReadbackScript(project,'schematic',false,true),/requires PCB2/);
  await assert.rejects(buildRa6e2ActiveReadbackScript(project,'pcb',true,true),/requires PCB2/);
  const run=new AsyncFunction('eda',await buildRa6e2ActiveReadbackScript(project,'pcb',false,true));
  const f=fixture('pcb');
  f.api.pcb_PrimitiveComponent.get=async id=>({getState_PrimitiveId:()=>id,getState_Designator:()=> 'H2',
    getState_Model3D:()=>({uuid:'c'.repeat(32),libraryUuid:'d'.repeat(32)})});
  let libraryReads=0;
  f.api.lib_3DModel={get:async()=>{libraryReads++;}};
  assert.equal((await run(f.api)).value.state,'binding-reference-mismatch');
  f.api.pcb_PrimitiveComponent.get=async id=>({getState_PrimitiveId:()=>id,getState_Designator:()=> 'H2',
    getState_Model3D:()=>({uuid:'0819f05c4eef4c71ace90d822a990e87',libraryUuid:'3a23733f0ee3481e9756e4311e8a6823'})});
  assert.equal((await run(f.api)).value.state,'binding-reference-mismatch');
  f.api.pcb_PrimitiveComponent.get=async()=>undefined;
  assert.equal((await run(f.api)).value.state,'instance-not-confirmed');
  assert.equal(libraryReads,0);
});

test('native H2 readback opens the fixed PCB and reports an incomplete binding without returning unvalidated values',async()=>{
  const run=new AsyncFunction('eda',await buildRa6e2H2OpenReadbackScript(project));
  const f=fixture('pcb');
  f.doc.uuid='inactive';
  f.api.dmt_Project.getReadyState=async()=> 'ready';
  f.api.dmt_EditorControl={openDocument:async uuid=>{
    assert.equal(uuid,COLD_RA6E2.pcb); f.doc.uuid=uuid; return f.doc.tabId;
  },getDocumentReadyState:async()=> 'ready'};
  f.api.pcb_PrimitiveComponent.get=async id=>({getState_PrimitiveId:()=>id,getState_Designator:()=> 'H2',
    getState_Model3D:()=>({uuid:'3a23733f0ee3481e9756e4311e8a6823',libraryUuid:'unvalidated private string'})});
  f.api.lib_3DModel={get:async()=>assert.fail('must not query incomplete binding')};
  const result=await run(f.api);
  assert.equal(result.before.tab,f.doc.tabId);
  assert.equal(result.value.state,'binding-invalid');
  assert.deepEqual(result.value.binding_shape,{returned_type:'object',model_uuid:{form:'uuid',source_candidate:'model'},
    library_uuid:{form:'other-string',source_candidate:null}});
  assert.equal(JSON.stringify(result).includes('unvalidated private string'),false);
  const model='3a23733f0ee3481e9756e4311e8a6823', library='0819f05c4eef4c71ace90d822a990e87';
  const component=(libraryUuid)=>async id=>({getState_PrimitiveId:()=>id,getState_Designator:()=> 'H2',
    getState_Model3D:()=>({uuid:`${model}|${library}`,libraryUuid})});
  f.api.pcb_PrimitiveComponent.get=component(library);
  const calls=[];
  f.api.lib_3DModel.get=async (...args)=>{ calls.push(args); return undefined; };
  const composite=await run(f.api);
  assert.equal(composite.value.state,'library-item-not-returned');
  assert.equal(composite.value.binding.encoding,'exact-source-pair');
  f.api.pcb_PrimitiveComponent.get=component('d'.repeat(32));
  assert.equal((await run(f.api)).value.state,'binding-invalid');
  assert.deepEqual(calls,[[model,library]]);
  f.api.dmt_EditorControl.openDocument=async()=>undefined;
  await assert.rejects(run(f.api),/no usable tab/);
});

test('tab drift after open readiness stops before the H2 instance or library is read',async()=>{
  const run=new AsyncFunction('eda',await buildRa6e2H2OpenReadbackScript(project));
  const f=fixture('pcb');
  f.api.dmt_Project.getReadyState=async()=> 'ready';
  f.api.dmt_EditorControl={openDocument:async()=>f.doc.tabId,getDocumentReadyState:async()=> 'ready'};
  const read=f.api.dmt_SelectControl.getCurrentDocumentInfo;
  let reads=0;
  f.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>{
    const doc=await read();
    return ++reads===1 ? doc : {...doc,tabId:'different-tab'};
  };
  f.api.pcb_PrimitiveComponent.get=async()=>assert.fail('must not read H2 on a different tab');
  f.api.lib_3DModel={get:async()=>assert.fail('must not query the library on a different tab')};
  await assert.rejects(run(f.api),/tab identity mismatch/);
  assert.equal(reads,2);
});
