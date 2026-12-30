import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {closeSync,mkdirSync,mkdtempSync,openSync,readFileSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,parse,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import test, {before} from 'node:test';

const dir = new URL('../eext-online-probe/', import.meta.url);
const root = fileURLToPath(new URL('../../../', dir));
const pkg = new URL('../../../.runtime/eext-online-probe/eda-online-context-probe.eext', dir);
let manifest, code;
before(() => {
  execFileSync(process.execPath, [fileURLToPath(new URL('build.mjs', dir))], {cwd: root, windowsHide:true});
  ({manifest, code} = JSON.parse(execFileSync('python', ['-c',
    "import json,sys,zipfile; z,p=map(zipfile.ZipFile,sys.argv[1:]); assert z.namelist()==p.namelist()==['extension.json','dist/index.js'] and all(z.read(n)==p.read(n) for n in z.namelist()); print(json.dumps(dict(manifest=json.loads(z.read('extension.json')),code=z.read('dist/index.js').decode())))",
    fileURLToPath(pkg), 'distributions/eda-online-context-probe.eext'], {cwd:root,encoding:'utf8',windowsHide:true})));
});
function fixture({client=false, moved=false, wrongParent=false, projectError=false, projectDelay=false, absent=false,blob=Blob,clock=performance}={}) {
  let reads=0, samples=0;
  const messages=[];
  const host={sys_Environment:{isClient:()=>client},
    dmt_Project:{getCurrentProjectInfo:()=>{reads++; if(projectError) throw Error('private detail'); return projectDelay ? new Promise(resolve=>setTimeout(()=>resolve({uuid:'cloud-1'}),35)) : {uuid:'cloud-1',account:'private detail'};}},
    dmt_SelectControl:absent ? undefined : {getCurrentDocumentInfo:()=>({uuid:moved&&++samples===2?'page-2':'page-1',tabId:'tab-1',parentProjectUuid:wrongParent?'other':'cloud-1',documentType:1})},
    sys_FileManager:{getProjectFile:async()=>({name:'candidate.epro2'})},
    sys_FileSystem:{saveFile:async()=>{}},
    sys_Dialog:{showInformationMessage:message=>messages.push(message)}};
  const globals={eda:host,setTimeout:clock.setTimeout??setTimeout,clearTimeout:clock.clearTimeout??clearTimeout,
    performance:clock,crypto:webcrypto,Blob:blob,File,ArrayBuffer,TextDecoder,TextEncoder,btoa};
  runInNewContext(code,globals);
  return {api:globals.edaEsbuildExportName,host,messages,globals,reads:()=>reads};
}
test('packaged schematic menu is explicit, samples stable identity and excludes account data', async()=>{
  assert.deepEqual(Object.keys(manifest.headerMenus).sort(),['pcb','schematic']);
  assert.equal(manifest.version,'0.26.0');
  assert.equal(manifest.headerMenus.schematic[0].menuItems.length,14);
  assert.equal(manifest.headerMenus.pcb[0].menuItems.length,8);
  assert.deepEqual(manifest.activationEvents,{});
  const {api,messages,reads}=fixture();
  assert.equal(reads(),0);
  const result=await api[manifest.headerMenus.schematic[0].menuItems[0].registerFn]();
  assert.equal(reads(),2);
  assert.equal(result.state,'context-candidate');
  assert.equal(result.context.page_id,'page-1');
  assert.equal(result.revision_authority,'unknown');
  assert.equal(result.fresh_readback,'not-run');
  assert.equal(result.project_export,'candidate');
  assert.equal(result.engineering_verified,false);
  assert.equal(messages.length,1);
  assert.doesNotMatch(messages[0],/private detail|account/);
});
test('missing export APIs remain unsupported without invoking either API',async()=>{
  const {api,host}=fixture();
  let called=0;
  host.sys_FileManager={getProjectFile:async()=>{called++;return undefined;}};
  host.sys_FileSystem=undefined;
  const result=await api.observeBrowserContext(host);
  assert.equal(result.project_export,'unsupported');
  assert.equal(called,0);
});
for (const [input,reason] of [[{client:true},'browser-required'],[{client:0},'browser-required'],
  [{absent:true},'api-unavailable'],[{moved:true},'identity-changed'],[{wrongParent:true},'identity-unavailable'],[{projectError:true},'host-error']]) {
  test(reason+JSON.stringify(input),async()=>{
    const {api,host,reads}=fixture(input), result=await api.observeBrowserContext(host);
    assert.equal(result.reason,reason);
    assert.equal(result.context,null);
    assert.doesNotMatch(JSON.stringify(result),/private detail/);
    if (['browser-required','api-unavailable'].includes(reason)) assert.equal(reads(),0);
  });
}
test('timeout ignores late host return and never reads the document or starts a second sample',async()=>{
  const {api,host,reads}=fixture({projectDelay:true});
  let documents=0;
  host.dmt_SelectControl.getCurrentDocumentInfo=()=>{documents++;};
  assert.equal((await api.observeBrowserContext(host,10)).reason,'timeout');
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(reads(),1);
  assert.equal(documents,0);
});
test('concurrent menu click does not dispatch another observation',async()=>{
  const {api,reads}=fixture({projectDelay:true});
  const first=api.probeOnlineContext();
  assert.equal((await api.probeOnlineContext()).reason,'busy');
  assert.equal((await first).state,'context-candidate');
  assert.equal(reads(),2);
});
test('digest menu reads once without saveFile and keeps project bytes private',async()=>{
  const {api,host,messages}=fixture();
  host.sys_FileSystem=undefined;
  let calls=0;
  host.sys_FileManager.getProjectFile=async(...args)=>{
    assert.deepEqual(args,[undefined,undefined,'epro2']);calls++;return new Blob(['private detail']);
  };
  const view=await api.probeOnlineContext();
  assert.equal(calls,0);
  assert.equal(view.capabilities.read_project,true);
  assert.equal(view.capabilities.save_file,false);
  const result=await api[manifest.headerMenus.schematic[0].menuItems[1].registerFn]();
  assert.equal(result.state,'digest-candidate');
  assert.equal(result.artifact.sha256,createHash('sha256').update('private detail').digest('hex'));
  assert.equal(result.artifact.persisted,false);
  assert.equal(result.revision_authority,'unknown');
  assert.equal(result.engineering_verified,false);
  assert.equal(calls,1);
  assert.doesNotMatch(messages.join(''),/private detail/);
});
test('digest rejects missing, empty, excessive and denied exports without downloading',async()=>{
  const {api,host,messages}=fixture();
  let saves=0,reads=0;
  host.sys_FileSystem.saveFile=()=>saves++;
  const large=new Blob(['x']);
  Object.defineProperty(large,'size',{value:16*1024*1024+1});
  large.arrayBuffer=()=>reads++;
  for(const file of [undefined,{},new Blob(),large]){
    host.sys_FileManager.getProjectFile=async()=>file;
    assert.equal((await api.probeOnlineDigest()).reason,'invalid-export');
  }
  host.sys_FileManager.getProjectFile=async()=>{throw Error('private detail')};
  assert.equal((await api.probeOnlineDigest()).reason,'host-error');
  delete host.sys_FileManager;
  assert.equal((await api.probeOnlineDigest()).reason,'api-unavailable');
  assert.equal(saves+reads,0);
  assert.doesNotMatch(messages.join(''),/private detail/);
});
test('changed page discards digest and both commands share the busy guard',async()=>{
  const {api,host}=fixture({moved:true});
  host.sys_FileManager.getProjectFile=async()=>new Blob(['x']);
  const reading=api.probeOnlineDigest();
  assert.equal((await api.probeOnlineContext()).reason,'busy');
  const result=await reading;
  assert.equal(result.reason,'identity-changed');
  assert.equal(result.artifact,undefined);
  assert.equal(result.context,null);
});

function pin(id='pin-1',number='01',name='时钟',nc=undefined){
  return {getState_PrimitiveId:()=>id,getState_PinNumber:()=>number,getState_PinName:()=>name,
    getState_NoConnected:()=>nc,extra:'private detail'};
}
function part(pins=[pin()]){
  return {getState_ComponentType:()=>'part',getState_PrimitiveId:()=>'part-1',getState_UniqueId:()=>'uid-1',
    getState_Designator:()=>'U6',getState_SubPartName:()=>undefined,getAllPins:async()=>pins,extra:'private detail'};
}
function selected(sample,options){
  const fx=fixture(options);
  let selections=0;
  fx.host.sch_SelectControl={getAllSelectedPrimitives:async()=>sample(++selections)};
  return {...fx,selections:()=>selections};
}
async function rejectPins({api,messages}){
  const result=await api.probeOnlinePins();
  assert.equal(result.state,'incomplete');
  assert.equal(result.context,null);
  assert.equal(result.component,undefined);
  assert.doesNotMatch(JSON.stringify([result,messages]),/private detail|cloud-1|uid-1|pin-1|时钟/);
}
test('third menu samples one instance twice, keeps distinct primitives and three NC states',async()=>{
  const pins=[pin(),pin('pin-2','01','',false),pin('pin-3','1','<NC>&',true)];
  const {api,host,messages,reads,selections}=selected(i=>[part(i===1?[...pins].reverse():pins)]);
  let exports=0;
  host.sys_FileManager.getProjectFile=host.sys_FileSystem.saveFile=()=>exports++;
  const entry=manifest.headerMenus.schematic[0].menuItems[2].registerFn;
  assert.equal(entry,'probeOnlinePins');
  assert.equal(selections(),0);
  const result=await api[entry]();
  assert.equal(result.state,'pins-candidate');
  assert.equal(result.extension_version,manifest.version);
  assert.equal(result.context.page_id,'page-1');
  assert.equal(result.project_export,'not-checked');
  assert.equal(result.design_write,'not-run');
  assert.equal(result.engineering_verified,false);
  assert.equal(result.revision_authority,'unknown');
  assert.equal(exports,0);
  assert.equal(reads(),3);
  assert.equal(selections(),2);
  assert.equal(messages.length,1);
  assert.doesNotMatch(messages[0],/private detail|account|[<>&]/);
  assert.deepEqual(JSON.parse(messages[0]),JSON.parse(JSON.stringify(result)));
  assert.deepEqual(JSON.parse(messages[0]).component,{
    primitive_id:'part-1',unique_id:'uid-1',designator:'U6',subpart_name:null,pins:[
      {primitive_id:'pin-1',number:'01',name:'时钟',no_connected:null},
      {primitive_id:'pin-2',number:'01',name:'',no_connected:false},
      {primitive_id:'pin-3',number:'1',name:'<NC>&',no_connected:true}]});
});
test('expired first pin read discards the response without requesting a second sample',async()=>{
  let now=0;
  const fx=selected(()=>[{...part(),getAllPins:async()=>{now=5001;return [pin()];}}],{clock:{now:()=>now}});
  await rejectPins(fx);
  assert.equal(JSON.parse(fx.messages[0]).reason,'timeout');
  assert.equal(fx.selections(),1);
  assert.equal(fx.reads(),1);
});
test('missing APIs, unsupported selections and host errors leave no partial pins',async()=>{
  await rejectPins(fixture());
  for(const row of [[],[part(),part()],[null],[{...part(),getState_ComponentType:()=>'netflag'}],
    [{...part(),getState_UniqueId:()=>''}],[{...part(),getAllPins:async()=>undefined}],
    [{...part(),getAllPins:async()=>{throw Error('private detail')}}]]){
    await rejectPins(selected(()=>row));
  }
});
test('pin count is bounded and malformed input is never silently omitted',async()=>{
  const rows=Array.from({length:256},(_,i)=>pin('p'+i,String(i)));
  const result=await selected(()=>[part(rows)]).api.probeOnlinePins();
  assert.equal(result.component.pins.length,256);
  for(const invalid of [[],[...rows,pin()],[pin(),pin('pin-1','02')],[pin('p',1)],[pin('p','')],
    [pin('p','1','x\n')],[pin('p','1','NC',null)],[pin('p','1','NC','false')],Array(2)]){
    await rejectPins(selected(()=>[part(invalid)]));
  }
});
test('changing selection, subpart, pin number, name or NC discards both samples',async()=>{
  for(const changed of [[],[{...part(),getState_PrimitiveId:()=>'part-2'}],[{...part(),getState_SubPartName:()=>'B'}],
    [part([pin('pin-1','1')])],[part([pin('pin-1','01','CLK')])],[part([pin('pin-1','01','时钟',false)])]]){
    await rejectPins(selected(i=>i===1?[part()]:changed));
  }
});
test('page change between samples stops pin reads and final page change discards the result',async()=>{
  const mid=selected(()=>[part()],{moved:true});
  await rejectPins(mid);
  assert.equal(mid.selections(),1);
  const end=selected(()=>[part()]);
  const doc=end.host.dmt_SelectControl.getCurrentDocumentInfo;
  end.host.dmt_SelectControl.getCurrentDocumentInfo=()=>({...doc(),tabId:end.selections()===2?'tab-2':'tab-1'});
  await rejectPins(end);
  assert.equal(end.selections(),2);
});
test('pins share the menu lock and never read a desktop selection',async()=>{
  const desktop=selected(()=>[part()],{client:true});
  await rejectPins(desktop);
  assert.equal(desktop.selections(),0);
  const {api,selections}=selected(()=>[part()]);
  const pending=api.probeOnlinePins();
  assert.equal((await api.probeOnlinePads()).reason,'busy');
  assert.equal((await api.probeOnlineBindings()).reason,'busy');
  assert.equal((await api.probeOnlineDigest()).reason,'busy');
  assert.equal((await api.probeOnlineContext()).reason,'busy');
  assert.equal((await pending).state,'pins-candidate');
  assert.equal(selections(),2);
});

function checkReceipt(input,...args) {
  return spawnSync(process.execPath,[fileURLToPath(new URL('../build/browser-pins-cli.js',dir)),...args],
    {input,encoding:'utf8',windowsHide:true,timeout:5000});
}
function linkedPart(){
  return {...part(),getState_Component:()=>({libraryUuid:'lib-1',uuid:'dev-1',name:'D<&>',extra:'private detail'}),
    getState_Symbol:()=>undefined,getState_Footprint:()=>({libraryUuid:'lib-2',uuid:'fp-1'})};
}
test('fourth menu reports scoped library references and exact UUID differences without raw objects',async()=>{
  const entry=manifest.headerMenus.schematic[0].menuItems[3].registerFn;
  assert.equal(entry,'probeOnlineBindings');
  const fx=selected(()=>[linkedPart()]);
  let writes=0;
  fx.host.sys_FileManager.getProjectFile=fx.host.sys_FileSystem.saveFile=()=>writes++;
  const receipt=await fx.api[entry]();
  assert.equal(writes,0);
  assert.equal(fx.selections(),2);
  assert.equal(fx.reads(),3);
  assert.equal(receipt.state,'bindings-candidate');
  assert.equal(receipt.extension_version,manifest.version);
  assert.equal(receipt.engineering_verified,false);
  assert.doesNotMatch(fx.messages[0],/private detail|account|[<>&]/);
  assert.deepEqual(JSON.parse(fx.messages[0]).bindings,{
    device:{library_uuid:'lib-1',uuid:'dev-1',name:'D<&>'},symbol:null,
    footprint:{library_uuid:'lib-2',uuid:'fp-1',name:null}});
  const enet=JSON.stringify({version:'2.0.0',components:{'uid-1':{props:{
    'Unique ID':'uid-1',Designator:'U6',Device:'dev-1',Symbol:'sym-1',Footprint:'FP-1'},
    pinInfoMap:{'01':{name:'时钟',number:'01',net:''}}}},
    designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}});
  const result=checkReceipt(JSON.stringify({receipt,enet}),'--compare-enet');
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).comparison.bindings,
    {device:'equal-uuid',symbol:'unknown',footprint:'different-uuid'});
  assert.doesNotMatch(result.stdout,/lib-1|dev-1|fp-1|uid-1|时钟/);
  assert.equal(checkReceipt(fx.messages[0]).status,0);
  assert.equal(checkReceipt(JSON.stringify({...receipt,extension_version:'0.4.0'})).status,0);
  for(const bad of [{extension_version:'0.3.0'},{bindings:undefined},{state:'pins-candidate'},
    {bindings:{...receipt.bindings,extra:true}},{bindings:{...receipt.bindings,device:{uuid:'dev-1'}}}]){
    assert.equal(checkReceipt(JSON.stringify({...receipt,...bad})).status,1);
  }
});
test('contradictory ENET pin name declarations cannot count as an exact match',async()=>{
  const fx=selected(()=>[{...linkedPart(),getAllPins:async()=>[pin('a','01','CLK')]}]);
  for(const receipt of [await fx.api.probeOnlinePins(),await fx.api.probeOnlineBindings()]){
    for(const name of ['CLK','other',null]){
      const enet=JSON.stringify({version:'2.0.0',components:{'uid-1':{props:{'Unique ID':'uid-1',Designator:'U6'},
        pinInfoMap:{'01':{name:'CLK',number:'01',net:'',props:{'Pin Name':name}}}}},
        designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}});
      const result=checkReceipt(JSON.stringify({receipt,enet}),'--compare-enet');
      assert.equal(result.status,name==='CLK'?0:1);
      if(name!=='CLK') assert.equal(result.stdout,'');
    }
  }
});
test('missing APIs, invalid references and second-sample changes discard all binding and pin data',async()=>{
  const invalid=[{getState_Component:undefined},{getState_Footprint:()=>null},
    {getState_Symbol:()=>({uuid:'sym-1'})},{getState_Component:()=>{throw Error('private detail')}}];
  for(const change of [...invalid,
    {getState_Component:()=>({...linkedPart().getState_Component(),libraryUuid:'lib-3'})},
    {getState_Footprint:()=>({libraryUuid:'lib-2',uuid:'fp-2'})},
    {getState_Symbol:()=>({libraryUuid:'lib-1',uuid:'sym-1'})},{getState_UniqueId:()=>'uid-2'}]){
    const fx=selected(i=>[i===1 && !invalid.includes(change)?linkedPart():{...linkedPart(),...change}]);
    const result=await fx.api.probeOnlineBindings();
    assert.equal(result.state,'incomplete');
    assert.equal(result.bindings,undefined);
    assert.equal(result.component,undefined);
    assert.doesNotMatch(JSON.stringify([result,fx.messages]),/private detail|lib-1|fp-1|uid-1|cloud-1|时钟/);
  }
});
test('package dialog roundtrips exact pin text through the offline checker without leaking values',async()=>{
  const fx=selected(()=>[part([pin('a','01','<&>时钟'),pin('b','01','',false),pin('c','1','NC',true)])]);
  const receipt=await fx.api.probeOnlinePins();
  for(const extension_version of ['0.3.0','0.4.0']){
    const legacy=JSON.stringify({...receipt,extension_version});
    const old=checkReceipt(legacy);
    assert.equal(old.status,0,old.stderr);
    assert.equal(JSON.parse(old.stdout).canonical_sha256,createHash('sha256').update(legacy).digest('hex'));
  }
  assert.doesNotMatch(fx.messages[0],/[<>&]/);
  const run=checkReceipt(fx.messages[0]);
  assert.equal(run.status,0,run.stderr);
  const summary=JSON.parse(run.stdout);
  assert.equal(summary.canonical_sha256,createHash('sha256').update(JSON.stringify(receipt)).digest('hex'));
  assert.equal(summary.host_authenticated,false);
  assert.equal(summary.engineering_verified,false);
  assert.equal(summary.pin_instances,3);
  assert.equal(summary.distinct_numbers,2);
  assert.deepEqual(summary.no_connected,{marked:1,unmarked:1,unknown:1});
  assert.doesNotMatch(run.stdout,/cloud-1|uid-1|时钟|U6/);
  const enet=JSON.stringify({version:'2.0.0',components:{'uid-1':{props:{'Unique ID':'uid-1',Designator:'U6'},
    pinInfoMap:{'1':{name:'NC',number:'1',net:'private detail'},'01':{name:'',number:'01',net:''},
      '2':{name:'',number:'2',net:''}}}},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}});
  const paired=checkReceipt(JSON.stringify({receipt,enet}),'--compare-enet');
  assert.equal(paired.status,0,paired.stderr);
  assert.doesNotMatch(paired.stdout,/private detail|uid-1|U6/);
  assert.deepEqual(JSON.parse(paired.stdout).comparison,{scope:'uid-designator-candidate',
    source_sha256:createHash('sha256').update(enet).digest('hex'),enet_numbers:3,
    instances_missing_in_enet:0,enet_numbers_missing_in_selection:1,matching_names:2,different_names:1,
    marked_with_named_net:1,common_revision:'unknown',same_project:'unknown',physical_mapping:'not-run'});
  for(const bad of [enet.replace('U6','U7'),enet.replaceAll('uid-1','uid-2'),enet.replace('2.0.0','1.0.0'),
    enet.replace('private detail','   '),enet.replace('private detail','\\n')]){
    assert.equal(checkReceipt(JSON.stringify({receipt,enet:bad}),'--compare-enet').status,1);
  }
});
test('offline checker rejects ambiguous, oversized, reordered and upgraded receipts',async()=>{
  const receipt=await selected(()=>[part([pin('a'),pin('b')])]).api.probeOnlinePins();
  const text=JSON.stringify(receipt);
  for(const input of [text.replace('"state":','"\\u0073tate":"private detail","state":'),
    text.replace('"no_connected":null','"no_connected":"false"'),text.replace('"no_connected":null','"extra":null'),
    text.replace('"b"','"a"'),text.replace('"a"','"c"'),text.replace('"tab-1"','"bad@tab"'),
    JSON.stringify({...receipt,engineering_verified:true}),JSON.stringify({...receipt,extra:'private detail'}),
    text+' '.repeat(1024*1024),Buffer.from([0xff])]){
    const run=checkReceipt(input);
    assert.equal(run.status,1);
    assert.equal(run.stdout,'');
    assert.deepEqual(JSON.parse(run.stderr),{state:'rejected',engineering_verified:false});
  }
});
test('offline checker accepts the largest escaped dialog',async()=>{
  const rows=Array.from({length:256},(_,i)=>pin(String(i).padStart(128,'<'),'&'.repeat(128),'>'.repeat(128)));
  const fx=selected(()=>[part(rows)]);
  await fx.api.probeOnlinePins();
  assert.ok(Buffer.byteLength(fx.messages[0])>512*1024);
  assert.equal(checkReceipt(fx.messages[0]).status,0);
});

function pad(id='pad-1',number='01',net=undefined){
  return {getState_PrimitiveType:()=>'ComponentPad',getState_ParentComponentPrimitiveId:()=>'part-1',
    getState_PrimitiveId:()=>id,getState_PadNumber:()=>number,getState_Net:()=>net,extra:'private detail'};
}
function pcbPart(pads=[pad()]){
  const {getState_PrimitiveId,getState_UniqueId,getState_Designator,getState_Component,getState_Footprint}=linkedPart();
  return {getState_PrimitiveId,getState_UniqueId,getState_Designator,getState_Component,getState_Footprint,
    getState_PrimitiveType:()=>'Component',getAllPins:async()=>pads,extra:'private detail'};
}
function pcbSelected(sample=()=>[pcbPart()],options){
  const fx=fixture(options), doc=fx.host.dmt_SelectControl.getCurrentDocumentInfo;
  let selections=0,boards=0;
  fx.host.dmt_SelectControl.getCurrentDocumentInfo=()=>({...doc(),documentType:3});
  fx.host.dmt_Pcb={getCurrentPcbInfo:async()=>{boards++;return {uuid:'page-1',itemType:'PCB',parentProjectUuid:'cloud-1'};}};
  let current;
  fx.host.pcb_SelectControl={getAllSelectedPrimitives:async()=>{
    const selected=sample(++selections);
    current=selected[0];
    return selected.map(({getState_PrimitiveType,getState_PrimitiveId})=>({getState_PrimitiveType,getState_PrimitiveId}));
  }};
  fx.host.pcb_PrimitiveComponent={get:async id=>id===current.getState_PrimitiveId()?current:undefined};
  return {...fx,selections:()=>selections,boards:()=>boards};
}
async function rejectPads({api,messages}){
  const result=await api.probeOnlinePads();
  assert.equal(result.state,'incomplete');
  assert.equal(result.context,null);
  assert.equal(result.component,undefined);
  assert.equal(result.bindings,undefined);
  assert.doesNotMatch(JSON.stringify([result,messages]),/private detail|cloud-1|uid-1|pad-1|lib-1|fp-1/);
}
test('PCB menu checks the board three times and preserves pad identity, repeated numbers and exact net states',async()=>{
  const entry=manifest.headerMenus.pcb[0].menuItems[0].registerFn;
  assert.equal(entry,'probeOnlinePads');
  const pads=[pad(),pad('pad-2','01',''),pad('pad-3','1','时钟<&>')];
  const fx=pcbSelected(i=>[pcbPart(i===1?[...pads].reverse():pads)]);
  let writes=0;
  fx.host.sys_FileManager.getProjectFile=fx.host.sys_FileSystem.saveFile=()=>writes++;
  assert.equal(fx.selections(),0);
  const result=await fx.api[entry]();
  assert.equal(writes,0);
  assert.equal(fx.reads(),3);
  assert.equal(fx.boards(),3);
  assert.equal(fx.selections(),2);
  assert.equal(result.state,'pads-candidate');
  assert.equal(result.extension_version,manifest.version);
  assert.equal(result.context.pcb_id,'page-1');
  assert.equal(result.context.document_type,3);
  assert.equal(result.design_write,'not-run');
  assert.equal(result.project_export,'not-checked');
  assert.equal(result.engineering_verified,false);
  assert.equal(result.revision_authority,'unknown');
  assert.equal(fx.messages.length,1);
  assert.doesNotMatch(fx.messages[0],/private detail|account|[<>&]/);
  const receipt=JSON.parse(fx.messages[0]);
  assert.deepEqual(receipt,JSON.parse(JSON.stringify(result)));
  assert.deepEqual(receipt.bindings,{device:{library_uuid:'lib-1',uuid:'dev-1',name:'D<&>'},
    footprint:{library_uuid:'lib-2',uuid:'fp-1',name:null}});
  assert.deepEqual(receipt.component,{primitive_id:'part-1',unique_id:'uid-1',designator:'U6',pads:[
    {primitive_id:'pad-1',parent_id:'part-1',number:'01',net:null},
    {primitive_id:'pad-2',parent_id:'part-1',number:'01',net:''},
    {primitive_id:'pad-3',parent_id:'part-1',number:'1',net:'时钟<&>'}]});
});

const modelBinding={libraryUuid:'model-library',uuid:'model-object|model-library',name:'Private model title'};

test('explicit PCB model menu preserves the compound reference and validates its library suffix on both CLIs',async()=>{
  const entries=manifest.headerMenus.pcb[0].menuItems.filter(item=>item.registerFn==='probeOnlineModelPads');
  assert.equal(entries.length,1);
  let reads=0;
  const part={...pcbPart(),getState_Model3D(){
    assert.equal(this,part);
    reads++;
    return {...modelBinding,ignored:'private host field'};
  }};
  const fx=pcbSelected(()=>[part]);
  const result=await fx.api[entries[0].registerFn]();
  assert.deepEqual([reads,fx.selections(),fx.boards()],[2,2,3]);
  assert.deepEqual([result.state,result.schema_version,result.extension_version,result.design_write,
    result.physical_mapping,result.revision_authority,result.engineering_verified],
    ['pads-candidate',1,'0.26.0','not-run','not-run','unknown',false]);
  assert.equal(fx.messages.length,1);
  assert.doesNotMatch(fx.messages[0],/private host field/);
  const receipt=JSON.parse(fx.messages[0]);
  assert.deepEqual(receipt,JSON.parse(JSON.stringify(result)));
  assert.deepEqual(receipt.model_3d,{library_uuid:modelBinding.libraryUuid,uuid:modelBinding.uuid,name:modelBinding.name});
  for(const cli of ['adapters/jlceda/build/browser-pins-cli.js','distributions/eda-online-check.mjs']){
    const check=value=>spawnSync(process.execPath,[cli],{cwd:root,input:JSON.stringify(value),encoding:'utf8',windowsHide:true,timeout:5000});
    for(const model_3d of [receipt.model_3d,null]){
      const accepted=check({...receipt,model_3d});
      assert.ifError(accepted.error);
      assert.equal(accepted.status,0,accepted.stderr);
      assert.equal(accepted.stderr,'');
      assert.equal(JSON.parse(accepted.stdout).engineering_verified,false);
      assert.doesNotMatch(accepted.stdout,/Private model title|model-object|model-library/);
    }
    for(const bad of [{...receipt,extension_version:'0.25.0'},
      {...receipt,model_3d:{...receipt.model_3d,uuid:'model-object|other-library'}},
      {...receipt,model_3d:{...receipt.model_3d,uuid:'model-object|model-library|extra'}},
      {...receipt,model_3d:{...receipt.model_3d,extra:'private host field'}}]){
      const rejected=check(bad);
      assert.ifError(rejected.error);
      assert.deepEqual([rejected.status,rejected.stdout,JSON.parse(rejected.stderr)],
        [1,'',{state:'rejected',engineering_verified:false}]);
    }
  }
});

test('PCB model comparison preserves raw ID differences and distinguishes ENET field states',async()=>{
  const fx=pcbSelected(()=>[{...pcbPart(),getState_Model3D:()=>modelBinding}]);
  const receipt=await fx.api.probeOnlineModelPads();
  assert.equal(receipt.state,'pads-candidate');
  const noModel={...receipt,model_3d:null};
  const {model_3d,...legacy}=receipt;
  for(const cli of ['adapters/jlceda/build/browser-pins-cli.js','distributions/eda-online-check.mjs']){
    const check=(readback,enet)=>spawnSync(process.execPath,[cli,'--compare-enet'],{cwd:root,
      input:JSON.stringify({receipt:readback,enet:JSON.stringify(enet)}),encoding:'utf8',windowsHide:true,timeout:5000});
    const modelEnet=(field,project=receipt.context.project_id)=>{
      const enet=JSON.parse(pcbText.slice(1));
      enet.projectId=project;
      const props=enet.components[receipt.component.unique_id].props;
      props.Designator=receipt.component.designator;
      if(field!==undefined)props['3D Model']=field;
      return enet;
    };
    for(const [value,expectedField,expectedComparison,readback=receipt] of [
      [model_3d.uuid,'reported','equal-raw-id'],
      ['model-object','reported','different-raw-id'],
      ['','empty','unknown'],
      [undefined,'missing','unknown'],
      [model_3d.uuid,'reported','unknown',noModel],
      [model_3d.uuid,undefined,undefined,legacy],
    ]){
      const checked=check(readback,modelEnet(value));
      assert.ifError(checked.error);
      assert.equal(checked.status,0,checked.stderr);
      assert.doesNotMatch(checked.stdout,/Private model title|model-object|model-library/);
      const result=JSON.parse(checked.stdout);
      assert.equal(result.engineering_verified,false);
      assert.deepEqual(result.comparison.model_3d,expectedField===undefined?undefined:{
        enet_field:expectedField,comparison:expectedComparison,library_authority:'unknown'});
    }
    const otherProject=modelEnet(model_3d.uuid,'other-project');
    const rejected=check(receipt,otherProject);
    assert.ifError(rejected.error);
    assert.deepEqual([rejected.status,rejected.stdout,JSON.parse(rejected.stderr)],
      [1,'',{state:'rejected',engineering_verified:false}]);
    const accepted=check(legacy,otherProject);
    assert.ifError(accepted.error);
    assert.equal(accepted.status,0,accepted.stderr);
    assert.equal(JSON.parse(accepted.stdout).comparison.model_3d,undefined);
  }
});

test('explicit PCB model menu distinguishes a missing getter from an unreported model',async()=>{
  const unavailable=pcbSelected();
  const blocked=await unavailable.api.probeOnlineModelPads();
  assert.deepEqual([blocked.state,blocked.reason,blocked.context],['incomplete','api-unavailable',null]);
  assert.equal(blocked.component,undefined);
  assert.equal(blocked.bindings,undefined);
  assert.equal(Object.hasOwn(blocked,'model_3d'),false);
  assert.equal(unavailable.messages.length,1);
  assert.deepEqual(JSON.parse(unavailable.messages[0]),JSON.parse(JSON.stringify(blocked)));
  assert.doesNotMatch(unavailable.messages[0],/part-1|uid-1|pad-1/);

  let modelReads=0;
  const available=pcbSelected(()=>[{...pcbPart(),getState_Model3D:()=>{modelReads++;return undefined;}}]);
  const absent=await available.api.probeOnlineModelPads();
  assert.deepEqual([modelReads,absent.state,absent.model_3d],[2,'pads-candidate',null]);
  assert.equal(JSON.parse(available.messages[0]).model_3d,null);
});

test('explicit PCB model menu rejects drift and malformed compound references without partial results',async()=>{
  for(const [reason,model] of [
    ['selection-changed',i=>i===1?modelBinding:{...modelBinding,uuid:'other-model|model-library'}],
    ['selection-changed',i=>i===1?modelBinding:undefined],
    ['host-error',()=>({...modelBinding,uuid:'model-object|other-library'})],
  ]){
    const fx=pcbSelected(i=>[{...pcbPart(),getState_Model3D:()=>model(i)}]);
    const result=await fx.api.probeOnlineModelPads();
    assert.deepEqual([result.state,result.reason,result.context],['incomplete',reason,null]);
    assert.equal(result.component,undefined);
    assert.equal(result.bindings,undefined);
    assert.equal(Object.hasOwn(result,'model_3d'),false);
    assert.equal(fx.messages.length,1);
    assert.deepEqual(JSON.parse(fx.messages[0]),JSON.parse(JSON.stringify(result)));
    assert.doesNotMatch(fx.messages[0],/Private model title|model-object|model-library|part-1|pad-1/);
  }
});

test('original PCB pad menu never accesses the model getter or adds the model field',async()=>{
  const part=pcbPart();
  Object.defineProperty(part,'getState_Model3D',{get(){assert.fail('legacy pad menu accessed model getter');}});
  const fx=pcbSelected(()=>[part]);
  const result=await fx.api.probeOnlinePads();
  assert.equal(result.state,'pads-candidate');
  assert.equal(Object.hasOwn(result,'model_3d'),false);
  assert.equal(Object.hasOwn(JSON.parse(fx.messages[0]),'model_3d'),false);
});

const nestedDevice=()=>({libraryUuid:'lib-1',uuid:{uuid:'dev-1',name:'private detail'},name:'outer'});
test('only PCB device receipts retain nested UUID provenance across selection, board and CLI',async()=>{
  const fx=pcbSelected(()=>[{...pcbPart(),getState_Component:nestedDevice}]);
  assert.equal((await fx.api.probeOnlinePads()).state,'pads-candidate');
  const receipt=JSON.parse(fx.messages[0]);
  assert.deepEqual(receipt.bindings.device,{library_uuid:'lib-1',uuid:'dev-1',name:'outer',uuid_path:'uuid.uuid'});
  assert.doesNotMatch(fx.messages[0],/private detail/);
  const check=r=>checkReceipt(JSON.stringify(r)).status;
  assert.equal(check(receipt),0);
  const observed=JSON.parse(checkReceipt(JSON.stringify(receipt)).stdout).pcb_binding_observations;
  assert.equal(observed.nested_device_uuid,1);
  assert.equal(observed.device_unreported,0);
  const legacy=checkReceipt(JSON.stringify({...receipt,extension_version:'0.10.0'}));
  assert.deepEqual(JSON.parse(legacy.stdout).pcb_binding_observations,observed);
  assert.equal(check({...receipt,extension_version:'0.9.0'}),1);
  const flat=await pcbSelected().api.probeOnlinePads();
  assert.equal(check({...flat,extension_version:'0.9.0'}),0);
  for(const bindings of [{...receipt.bindings,device:{...receipt.bindings.device,uuid_path:'other'}},
    {...receipt.bindings,footprint:{...receipt.bindings.footprint,uuid_path:'uuid.uuid'}}])
    assert.equal(check({...receipt,bindings}),1);
  const batch=boardFixture(()=>[{...boardPart(1),getState_Component:nestedDevice}]);
  const board=await batch.api.probeOnlineBoard();
  assert.equal(board.items[0].bindings.device.uuid_path,'uuid.uuid');
  assert.equal(check(board),0);
  assert.equal(check({...board,extension_version:'0.10.0'}),0);
  assert.equal(check({...board,extension_version:'0.9.0'}),1);
});
test('PCB UUID path drift, malformed nesting and non-device paths discard the observation',async()=>{
  await rejectPads(pcbSelected(i=>[{...pcbPart(),getState_Component:()=>({...nestedDevice(),
    uuid:i===1?'dev-1':nestedDevice().uuid})}]));
  for(const uuid of [{},Object.create({uuid:'dev-1'}),{uuid:''},{uuid:' dev-1'},{uuid:{uuid:'dev-1'}},[{uuid:'dev-1'}]])
    await rejectPads(pcbSelected(()=>[{...pcbPart(),getState_Component:()=>({...nestedDevice(),uuid})}]));
  await rejectPads(pcbSelected(()=>[{...pcbPart(),getState_Footprint:nestedDevice}]));
  const sch=selected(()=>[{...linkedPart(),getState_Component:nestedDevice}]);
  assert.equal((await sch.api.probeOnlineBindings()).state,'incomplete');
});
test('PCB menu rejects invalid pad count, owner, primitive type, ID and fields without partial data',async()=>{
  const rows=Array.from({length:256},(_,i)=>pad('p'+i));
  assert.equal((await pcbSelected(()=>[pcbPart(rows)]).api.probeOnlinePads()).component.pads.length,256);
  for(const pads of [[],[...rows,pad()],[pad(),pad('pad-1','02')],[pad('p','')],[pad('p','1',false)],
    [{...pad(),getState_ParentComponentPrimitiveId:()=>'part-2'}],[{...pad(),getState_PrimitiveType:()=>'Pad'}]]){
    await rejectPads(pcbSelected(()=>[pcbPart(pads)]));
  }
});
test('PCB menu requires one component and stops on unavailable, failed or expired host reads',async()=>{
  for(const row of [[],[pcbPart(),pcbPart()],[{...pcbPart(),getState_PrimitiveType:()=>'Pad'}],
    [{...pcbPart(),getAllPins:async()=>{throw Error('private detail')}}]]){
    await rejectPads(pcbSelected(()=>row));
  }
  for(const key of ['dmt_Pcb','pcb_SelectControl','pcb_PrimitiveComponent']){
    const fx=pcbSelected();
    delete fx.host[key];
    await rejectPads(fx);
    assert.equal(fx.selections(),0);
  }
  let now=0;
  const late=pcbSelected(()=>[{...pcbPart(),getAllPins:async()=>{now=5001;return [pad()];}}],{clock:{now:()=>now}});
  await rejectPads(late);
  assert.equal(JSON.parse(late.messages[0]).reason,'timeout');
  assert.equal(late.selections(),1);
});
test('PCB menu discards changed selections, pad numbers, net states and footprint references',async()=>{
  for(const row of [[],[pcbPart([pad('pad-1','01','')])],[pcbPart([pad('pad-1','1')])],
    [{...pcbPart(),getState_Footprint:()=>({libraryUuid:'lib-2',uuid:'fp-2'})}]]){
    await rejectPads(pcbSelected(i=>i===1?[pcbPart()]:row));
  }
});
test('PCB selection requires a matching project and board through the final sample',async()=>{
  for(const change of [{uuid:'page-2'},{parentProjectUuid:'other'},{itemType:'SCH'}]){
    const fx=pcbSelected(), info=fx.host.dmt_Pcb.getCurrentPcbInfo;
    fx.host.dmt_Pcb.getCurrentPcbInfo=async()=>({...await info(),...change});
    await rejectPads(fx);
    assert.equal(fx.selections(),0);
  }
  const mid=pcbSelected(undefined,{moved:true});
  await rejectPads(mid);
  assert.equal(mid.selections(),1);
  const end=pcbSelected(), doc=end.host.dmt_SelectControl.getCurrentDocumentInfo;
  end.host.dmt_SelectControl.getCurrentDocumentInfo=()=>({...doc(),tabId:end.selections()===2?'tab-2':'tab-1'});
  await rejectPads(end);
  assert.equal(end.selections(),2);
});

test('PCB component lookup requires the exact selected primitive and type on both reads',async()=>{
  for(const result of [undefined,{...pcbPart(),getState_PrimitiveId:()=>'wrong'},
    {...pcbPart(),getState_PrimitiveType:()=>'Pad'}]){
    const fx=pcbSelected();
    fx.host.pcb_PrimitiveComponent.get=async()=>fx.selections()===1?pcbPart():result;
    await rejectPads(fx);
    assert.equal(fx.selections(),2);
  }
});
test('schematic commands do not touch unavailable PCB namespaces',async()=>{
  const fx=selected(()=>[linkedPart()]);
  for(const key of ['dmt_Pcb','pcb_SelectControl','pcb_PrimitiveComponent'])
    Object.defineProperty(fx.host,key,{get(){throw Error('PCB unavailable');}});
  assert.equal((await fx.api.probeOnlineBindings()).state,'bindings-candidate');
  assert.equal((await fx.api.probeOnlineContext()).state,'context-candidate');
});

function boardPart(i,n=1,net='X<&>'){
  const id='part-'+i;
  return {...pcbPart(),getState_PrimitiveId:()=>id,getState_UniqueId:()=>'uid-'+i,getState_Designator:()=>'U'+i,
    getAllPins:async()=>Array.from({length:n},(_,j)=>({...pad('pad-'+j,'01',net),getState_ParentComponentPrimitiveId:()=>id}))};
}
function boardFixture(rows=()=>[boardPart(1)],options){
  const fx=pcbSelected(undefined,options);
  let calls=0;
  fx.host.pcb_PrimitiveComponent={getAll:()=>rows(++calls)};
  for(const k of ['pcb_SelectControl','sys_FileManager','sys_FileSystem'])
    Object.defineProperty(fx.host,k,{get(){throw Error('unnecessary host access')}});
  return {...fx,calls:()=>calls};
}
async function rejectBoard(fx){
  const result=await fx.api.probeOnlineBoard();
  assert.equal(result.state,'incomplete');
  assert.equal(result.context,null);
  assert.equal(result.items,undefined);
  assert.doesNotMatch(JSON.stringify([result,fx.messages]),/private detail|cloud-1|uid-1|pad-1|lib-1|fp-1/);
  return result.reason;
}
test('batch PCB reads are serial, accept order changes and require no selection or file access',async()=>{
  let active=0,reads=0;
  const parts=[2,1].map(i=>{
    const part=boardPart(i,2);
    return {...part,getAllPins:async()=>{
      assert.equal(++active,1); reads++;
      const rows=await part.getAllPins();
      --active;return rows;
    }};
  });
  const fx=boardFixture(i=>i===1?parts:[...parts].reverse());
  const entry=manifest.headerMenus.pcb[0].menuItems.find(item=>item.registerFn==='probeOnlineBoard')?.registerFn;
  assert.equal(entry,'probeOnlineBoard');
  const result=await fx.api[entry]();
  assert.equal(result.state,'board-candidate');
  assert.equal(result.project_modified_at,null);
  assert.equal(result.physical_mapping,'not-run');
  assert.deepEqual([fx.calls(),fx.reads(),fx.boards(),reads],[2,3,3,4]);
  assert.doesNotMatch(fx.messages[0],/private detail|account|[<>&]/);
  const parsed=JSON.parse(fx.messages[0]);
  assert.deepEqual(parsed,JSON.parse(JSON.stringify(result)));
  assert.deepEqual(parsed.items.map(x=>x.component.primitive_id),['part-1','part-2']);
  assert.equal(checkReceipt(fx.messages[0]).status,0);
});
test('batch PCB drops changed project stamps, context, items and expired or unsupported reads',async()=>{
  for(const stamp of ['later',null,' ',undefined,'now']){
    const fx=boardFixture();
    fx.host.dmt_Project.getCurrentProjectInfo=()=>({uuid:'cloud-1',lastModifiedAt:fx.calls()===2?stamp:'now'});
    if(stamp==='now')assert.equal((await fx.api.probeOnlineBoard()).project_modified_at,stamp);
    else await rejectBoard(fx);
  }
  await rejectBoard(boardFixture(undefined,{moved:true}));
  await rejectBoard(boardFixture(i=>[boardPart(1,1,String(i))]));
  await rejectBoard(boardFixture(i=>i===1?[boardPart(1)]:[]));
  await rejectBoard(boardFixture(undefined,{blob:null}));
  await rejectBoard(boardFixture(undefined,{blob:class {constructor(){throw Error('private detail');}}}));
  let now=0;
  const late=boardFixture(i=>{now=i*15001;return [boardPart(1)]},{clock:{now:()=>now}});
  assert.equal(await rejectBoard(late),'timeout');
  const missing=boardFixture();
  delete missing.host.pcb_PrimitiveComponent.getAll;
  assert.equal(await rejectBoard(missing),'api-unavailable');
});
test('batch PCB refuses duplicate identities, invalid counts, failed reads and oversized escaped messages',async()=>{
  const parts=(n,m,net)=>Array.from({length:n},(_,i)=>boardPart(i,m,net));
  for(const key of ['PrimitiveId','UniqueId','Designator']){
    const a=boardPart(1);
    await rejectBoard(boardFixture(()=>[a,{...boardPart(2),['getState_'+key]:a['getState_'+key]}]));
  }
  for(const rows of [[],parts(257,1),parts(17,256),parts(1,257),parts(1,0),parts(16,256,'&'.repeat(128)),
    [boardPart(1),{...boardPart(2),getAllPins:async()=>{throw Error('private detail');}}]]){
    await rejectBoard(boardFixture(()=>rows));
  }
  const max=await boardFixture(()=>parts(256,16)).api.probeOnlineBoard();
  assert.equal(max.items.length,256);
});

const pcbText='\uFEFF'+JSON.stringify({version:'2.0.0',projectId:'cloud-1',components:{
  'uid-1':{props:{'Unique ID':'uid-1',Designator:'U1'},pinInfoMap:{'01':{number:'01',net:'X<&>',name:'私有'}}}},
  designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}});
test('paired PCB menu brackets both enumerations and sends only the original UTF-8 digest to the CLI',async()=>{
  const calls=[];
  const fx=boardFixture(()=>{calls.push('parts');return [boardPart(1)];});
  fx.host.pcb_Net={getNetlist:async format=>{calls.push(format);return pcbText;}};
  const entry=manifest.headerMenus.pcb[0].menuItems.find(item=>item.registerFn==='probeOnlinePairedBoard')?.registerFn;
  assert.equal(entry,'probeOnlinePairedBoard');
  const receipt=await fx.api[entry]();
  assert.equal(receipt.state,'board-candidate');
  assert.deepEqual(calls,['JLCEDA','parts','parts','JLCEDA']);
  assert.equal(fx.boards(),5);
  assert.doesNotMatch(fx.messages[0],/私有|pinInfoMap/);
  assert.deepEqual(JSON.parse(fx.messages[0]).pcb_netlist,{api:'pcb_Net.getNetlist',format:'JLCEDA',bytes:Buffer.byteLength(pcbText),
    sha256:createHash('sha256').update(pcbText).digest('hex'),samples:2});
  const check=enet=>checkReceipt(JSON.stringify({receipt,enet}),'--require-pcb-enet');
  const result=check(pcbText);
  assert.equal(result.status,0,result.stderr);
  const data=JSON.parse(result.stdout);
  assert.equal(data.comparison.pcb_netlist_match,true);
  assert.equal(data.host_authenticated,false);
  assert.equal(data.comparison.common_revision,'unknown');
  assert.equal(check(pcbText+' ').status,1);
  assert.equal(check(pcbText.slice(1)).status,1);
  assert.equal((await fx.api.probeOnlineBoard()).pcb_netlist,null);
  assert.equal(calls.filter(x=>x==='JLCEDA').length,2);
});
test('paired reads discard changed text, context drift, invalid UTF-8 input and missing capabilities',async()=>{
  for(const bad of [null,undefined,' ','{',pcbText.replace('cloud-1','other'),pcbText+'\ud800',
    pcbText+'界'.repeat(350000),'changed','moved','absent','error']){
    const fx=boardFixture();
    let n=0;
    if(bad!=='absent')fx.host.pcb_Net={getNetlist:async()=>{
      if(bad==='error')throw Error('private detail');
      if(bad==='changed')return ++n===1?pcbText:pcbText+' ';
      if(bad==='moved'){
        if(++n===2)fx.host.dmt_Pcb.getCurrentPcbInfo=()=>null;
        return pcbText;
      }
      return bad;
    }};
    const result=await fx.api.probeOnlinePairedBoard();
    assert.equal(result.state,'incomplete');
    assert.equal(result.context,null);
    assert.doesNotMatch(JSON.stringify([result,fx.messages]),/cloud-1|uid-1|private detail|pcb_netlist|pinInfoMap/);
  }
});

function ipcArtifact(comment){
  const location='317'+'Net_01'.padEnd(14)+'   '+'U1'.padEnd(6)+'-'+'01'.padEnd(4)+
    ' '.repeat(7)+'A01X+000100Y-000200';
  return Buffer.from(['C  '+comment,'P  UNITS CUST 0',location,'999',''].join('\r\n'));
}
const ipcBefore=ipcArtifact('PrivateIpc-First');
const ipcAfter=ipcArtifact('PrivateIpc-Second');
const positions=[
  {component_id:'part-1',primitive_id:'pad-1',designator:'U1',number:'01',net:'Net_01',x:10,y:-20},
  {component_id:'part-1',primitive_id:'pad-2',designator:'U1',number:'01',net:'',x:1.125,y:-9.375},
  {component_id:'part-2',primitive_id:'pad-1',designator:'U2',number:'02',net:null,x:-7,y:5},
];
function positionedPart(i,rows,reverse){
  return {...boardPart(i),getAllPins:async()=>{
    const pads=rows.map(row=>({...pad(row.primitive_id,row.number,row.net),
      getState_ParentComponentPrimitiveId:()=>row.component_id,getState_X:()=>row.x,getState_Y:()=>row.y}));
    return reverse?pads.reverse():pads;
  }};
}
function ipcFixture({rows=()=>positions,files=i=>new File([i===1?ipcBefore:ipcAfter],'PrivateIpc.356')}={}){
  const trace=[];
  const fx=boardFixture(sample=>{
    trace.push('pad-'+sample);
    const observed=rows(sample);
    const parts=[1,2].map(i=>positionedPart(i,observed.filter(row=>row.component_id==='part-'+i),sample===1));
    return sample===1?parts.reverse():parts;
  });
  const {host}=fx;
  for(const [api,method,label] of [
    [host.dmt_Project,'getCurrentProjectInfo','project'],[host.dmt_SelectControl,'getCurrentDocumentInfo','document'],
    [host.dmt_Pcb,'getCurrentPcbInfo','pcb'],[host.sys_Environment,'isClient','browser'],
  ]){
    const read=api[method];
    api[method]=function(){trace.push(label);return read.call(this);};
  }
  let ipcReads=0;
  const manufacture={async getIpcD356AFile(...args){
    assert.equal(this,manufacture);
    assert.deepEqual(args,[]);
    trace.push('ipc-'+(++ipcReads));
    return files(ipcReads,fx);
  }};
  host.pcb_ManufactureData=manufacture;
  host.pcb_Document={save:()=>assert.fail('IPC unexpectedly saved the document')};
  return {...fx,trace};
}
test('packaged IPC menu brackets both PCB pad observations and exposes original bytes only in the private dialog',async()=>{
  const entry=manifest.headerMenus.pcb[0].menuItems.find(item=>item.registerFn==='probeOnlinePrivateIpcPads')?.registerFn;
  assert.equal(entry,'probeOnlinePrivateIpcPads');
  const fx=ipcFixture();
  const pending=fx.api[entry]();
  assert.equal((await fx.api.probeOnlineBoard()).reason,'busy');
  const receipt=await pending;
  const samples=['ipc-1','pad-1','pad-2','ipc-2'];
  assert.deepEqual(fx.trace.filter(step=>samples.includes(step)),samples);
  const boundaries=[-1,...samples.map(step=>fx.trace.indexOf(step)),fx.trace.length];
  for(let i=1;i<boundaries.length;i++){
    const checks=fx.trace.slice(boundaries[i-1]+1,boundaries[i]);
    for(const key of ['project','document','pcb','browser'])assert.ok(checks.includes(key),key+' missing between observations');
  }
  const raw=JSON.stringify(positions);
  assert.equal(receipt.extension_version,manifest.version);
  assert.equal(receipt.state,'ipc-pad-candidate');
  assert.deepEqual({...receipt.context},{project_id:'cloud-1',pcb_id:'page-1',tab_id:'tab-1',document_type:3});
  assert.equal(receipt.project_modified_at,null);
  assert.equal(receipt.ipc_api,'PCB_ManufactureData.getIpcD356AFile');
  assert.equal(receipt.ipc_byte_state,'different-bytes');
  assert.deepEqual({...receipt.ipc_before},archiveDigest(ipcBefore));
  assert.deepEqual({...receipt.ipc_after},archiveDigest(ipcAfter));
  assert.deepEqual({...receipt.pad_observation},{...archiveDigest(Buffer.from(raw)),count:3,position_unit:'mil'});
  assert.equal(receipt.physical_mapping,'not-run');
  assert.equal(receipt.design_wide_coverage,'unverified');
  assert.equal(receipt.revision_authority,'unknown');
  assert.equal(receipt.engineering_verified,false);
  assert.doesNotMatch(JSON.stringify(receipt),/PrivateIpc|Net_01|pad-1|X\+000100|pads_json/);
  assert.equal(fx.messages.length,1);
  const capture=JSON.parse(fx.messages[0]);
  assert.deepEqual(capture,{kind:'eda-browser-ipc-pad-capture',schema_version:1,
    receipt:JSON.parse(JSON.stringify(receipt)),ipc_before:ipcBefore.toString('base64'),ipc_after:ipcAfter.toString('base64'),pads_json:raw});
  for(const encoded of [capture.ipc_before,capture.ipc_after])assert.ok(!JSON.stringify(receipt).includes(encoded));
});
test('IPC capture rejects coordinate drift, PCB switching, invalid coordinates and an oversized sample',async()=>{
  const oversized=new Blob(['too large']);
  Object.defineProperty(oversized,'size',{value:512*1024+1});
  oversized.arrayBuffer=()=>assert.fail('oversized IPC was read');
  const switched=(_sample,fx)=>{
    fx.host.dmt_Pcb.getCurrentPcbInfo=()=>({uuid:'other-pcb',itemType:'PCB',parentProjectUuid:'cloud-1'});
    return new Blob([ipcBefore]);
  };
  for(const [options,reason] of [
    [{rows:i=>positions.map((r,j)=>i===2&&j===0?{...r,x:r.x+0.125}:r)},'selection-changed'],
    [{files:switched},'identity-changed'],
    [{rows:()=>positions.map((r,j)=>j===0?{...r,y:Infinity}:r)},'host-error'],
    [{files:()=>oversized},'invalid-export'],
  ]){
    const fx=ipcFixture(options);
    const result=await fx.api.probeOnlinePrivateIpcPads();
    assert.deepEqual([result.state,result.reason,result.context],['incomplete',reason,null]);
    assert.equal(result.ipc_before,undefined);
    assert.equal(result.pad_observation,undefined);
    assert.ok(!fx.trace.includes('ipc-2'));
    assert.doesNotMatch(JSON.stringify([result,fx.messages]),/PrivateIpc|Net_01|pad-1|pads_json|cloud-1/);
    assert.ok(!JSON.stringify(fx.messages).includes(ipcBefore.toString('base64')));
  }
});
test('existing PCB observations never access IPC manufacture data or pad positions',async()=>{
  const rows=[{...pad('pad-0','01','X<&>'),
    getState_X:()=>assert.fail('old menu read pad X'),getState_Y:()=>assert.fail('old menu read pad Y')}];
  const part=pcbPart(rows);
  const fx=boardFixture(()=>[part]);
  const selected=pcbSelected(()=>[part]);
  for(const target of [fx,selected]){
    Object.defineProperty(target.host,'pcb_ManufactureData',{get(){assert.fail('old menu accessed IPC API');}});
  }
  fx.host.pcb_Net={getNetlist:async()=>pcbText};
  assert.equal((await fx.api.probeOnlineBoard()).state,'board-candidate');
  assert.equal((await fx.api.probeOnlinePairedBoard()).state,'board-candidate');
  assert.equal((await selected.api.probeOnlinePads()).state,'pads-candidate');
});

function pageUnit(i,n=1,name='pin'){
  return {...linkedPart(),getState_PrimitiveId:()=>'part-'+i,getState_UniqueId:()=>'uid-'+i,
    getState_Designator:()=>'U'+i,getState_SubPartName:()=>'unit-'+i,
    getAllPins:async()=>Array.from({length:n},(_,j)=>pin('pin-'+j,String(j+1),name))};
}
function pageFixture(rows=()=>[pageUnit(1)],options){
  const fx=fixture(options);
  const calls=[];
  fx.host.sch_PrimitiveComponent={getAll:(...args)=>{calls.push(args);return rows(calls.length);}};
  fx.host.sch_Netlist={getNetlist:()=>pcbText};
  return {...fx,calls};
}
async function rejectPage(fx){
  const result=await fx.api.probeOnlinePairedPage();
  assert.equal(result.state,'incomplete');
  assert.equal(result.context,null);
  assert.equal(result.items,undefined);
  assert.equal(fx.messages.length,1);
  assert.deepEqual(JSON.parse(fx.messages[0]),JSON.parse(JSON.stringify(result)));
  assert.doesNotMatch(fx.messages[0],/private detail|cloud-1|uid-1|pin-0|fp-1|lib-1|schematic_netlist|pinInfoMap/);
  return result.reason;
}
test('paired page samples require stable context, full API support and unchanged raw input',async()=>{
  const entry=manifest.headerMenus.schematic[0].menuItems[4].registerFn;
  assert.equal(entry,'probeOnlinePairedPage');
  for(const key of ['sch_PrimitiveComponent','sch_Netlist']){
    const fx=pageFixture();
    delete fx.host[key];
    assert.equal(await rejectPage(fx),'api-unavailable');
  }
  for(const text of [' ',pcbText.replace('cloud-1','other'),pcbText+'\ud800',' '.repeat(1024*1024)+pcbText]){
    const fx=pageFixture();
    fx.host.sch_Netlist.getNetlist=()=>text;
    await rejectPage(fx);
  }
  const changed=pageFixture();
  const formats=[];
  changed.host.sch_Netlist.getNetlist=format=>{formats.push(format);return formats.length===1?pcbText:pcbText+' ';};
  await rejectPage(changed);
  assert.deepEqual(changed.calls,[['part',false],['part',false]]);
  assert.deepEqual(formats,['JLCEDA','JLCEDA']);
  await rejectPage(pageFixture(undefined,{moved:true}));
  const moved=pageFixture();
  moved.host.dmt_Project.getCurrentProjectInfo=()=>({uuid:'cloud-1',lastModifiedAt:moved.calls.length===2?'after':'before'});
  await rejectPage(moved);
  await rejectPage(pageFixture(i=>[pageUnit(1,1,String(i))]));
  await rejectPage(pageFixture(i=>i===1?[pageUnit(1)]:[]));
});

function manufactureNetlist(fx, readFile) {
  const calls=[];
  const manufacturer={async getNetlistFile(...args) {
    assert.equal(this,manufacturer);
    calls.push(args);
    return readFile(calls.length);
  }};
  fx.host.sch_ManufactureData=manufacturer;
  return calls;
}

for(const [encoding,enet,legacyMount] of [['plain UTF-8',pcbText.slice(1),undefined],['BOM-prefixed UTF-8',pcbText,{}]]) {
  test(`paired page digests the original ${encoding} netlist from the file API`,async()=>{
    const fx=pageFixture();
    fx.host.sch_Netlist=legacyMount;
    const calls=manufactureNetlist(fx,()=>new File([enet],'page.enet'));
    const result=await fx.api.probeOnlinePairedPage();
    assert.equal(result.state,'page-candidate');
    assert.equal(result.schematic_netlist.api,'sch_ManufactureData.getNetlistFile');
    assert.equal(result.schematic_netlist.bytes,Buffer.byteLength(enet,'utf8'));
    assert.equal(result.schematic_netlist.sha256,createHash('sha256').update(enet).digest('hex'));
    assert.deepEqual(calls,[[undefined,'JLCEDA'],[undefined,'JLCEDA']]);
    assert.deepEqual(fx.calls,[['part',false],['part',false]]);
    assert.doesNotMatch(fx.messages[0],/pinInfoMap|私有/);
    const checked=checkReceipt(JSON.stringify({receipt:result,enet}),'--require-sch-enet');
    assert.equal(checked.status,0,checked.stderr);
    assert.equal(JSON.parse(checked.stdout).comparison.schematic_netlist_match,true);
  });
}

test('netlist file API receipts require 0.19.0 while 0.18.0 still accepts the legacy API',async()=>{
  const fx=pageFixture();
  const legacy=await fx.api.probeOnlinePairedPage();
  delete fx.host.sch_Netlist;
  manufactureNetlist(fx,()=>new File([pcbText],'page.enet'));
  const current=await fx.api.probeOnlinePairedPage();
  assert.equal(current.schematic_netlist.api,'sch_ManufactureData.getNetlistFile');
  const check=receipt=>checkReceipt(JSON.stringify({receipt,enet:pcbText}),'--require-sch-enet');
  const accepted=check({...legacy,extension_version:'0.18.0'});
  assert.equal(accepted.status,0,accepted.stderr);
  const historicalFile=check({...current,extension_version:'0.19.0'});
  assert.equal(historicalFile.status,0,historicalFile.stderr);
  assert.equal(check({...current,extension_version:'0.18.0'}).status,1);
});

function archiveBytes(marker) {
  const comment=Buffer.concat([Buffer.from('SecretArchive-'+marker),Buffer.from([0,255])]);
  const archive=Buffer.alloc(22+comment.length);
  archive.writeUInt32LE(0x06054b50);
  archive.writeUInt16LE(comment.length,20);
  comment.copy(archive,22);
  return archive;
}
const archiveBefore=archiveBytes('before');
const archiveDigest=bytes=>({bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
const archiveSecrets=/SecretArchive|private detail|pinInfoMap|私有|downloaded-file/;
function archiveFixture({file=false,withNetlist=()=>pcbText,onRead=()=>{},archives}={}) {
  const fx=fixture(),trace=[],writes=[];
  const getDocument=fx.host.dmt_SelectControl.getCurrentDocumentInfo;
  fx.host.dmt_SelectControl.getCurrentDocumentInfo=()=>{
    trace.push('context');
    return getDocument();
  };
  fx.host.dmt_Project.getCurrentProjectInfo=()=>({uuid:'cloud-1',lastModifiedAt:'initial',unneeded:'private detail'});
  const manager=fx.host.sys_FileManager;
  let archiveReads=0,netlistReads=0;
  function read(kind,sample) {
    trace.push(kind+'-'+sample);
    onRead(fx,kind,sample);
  }
  manager.getProjectFile=async function(...args){
    assert.equal(this,manager);
    assert.deepEqual(args,[undefined,undefined,'epro2']);
    const sample=++archiveReads;
    read('archive',sample);
    return archives?archives(sample):new File([archiveBefore],'downloaded-file.epro2');
  };
  const readNetlist=()=>{
    const sample=++netlistReads;
    read('enet',sample);
    return withNetlist(sample);
  };
  if(file) manufactureNetlist(fx,()=>new File([readNetlist()],'downloaded-file.enet'));
  else {
    const netlist={async getNetlist(...args){
      assert.equal(this,netlist);
      assert.deepEqual(args,['JLCEDA']);
      return readNetlist();
    }};
    fx.host.sch_Netlist=netlist;
  }
  fx.host.sys_FileSystem={saveFile:()=>writes.push('saveFile'),saveFileToFileSystem:()=>writes.push('saveFileToFileSystem')};
  fx.host.sch_Document={save:()=>writes.push('save')};
  return {...fx,trace,writes};
}
function assertArchiveSampling(trace) {
  const reads=trace.filter(step=>step!=='context');
  assert.deepEqual(reads,['archive-1','enet-1','enet-2','archive-2']);
  const positions=[-1,...reads.map(step=>trace.indexOf(step)),trace.length];
  for(let i=1;i<positions.length;i++)assert.ok(trace.slice(positions[i-1]+1,positions[i]).includes('context'));
}
for (const file of [false,true]) {
  test(`packaged archive menu hashes stable original bytes with the ${file?'file':'legacy'} ENET API`,async()=>{
    assert.equal(manifest.headerMenus.schematic[0].menuItems[11].registerFn,'probeOnlineArchiveNetlist');
    const fx=archiveFixture({file});
    if(!file)manufactureNetlist(fx,()=>{assert.fail('Legacy netlist read unexpectedly fell back');});
    const result=await fx.api.probeOnlineArchiveNetlist();
    assert.equal(result.state,'archive-netlist-candidate');
    assert.equal(result.extension_version,manifest.version);
    assert.equal(result.context.page_id,'page-1');
    assert.equal(result.revision_authority,'unknown');
    assert.equal(result.design_wide_coverage,'unverified');
    assert.equal(result.engineering_verified,false);
    assert.equal(result.archive_byte_state,'same-bytes');
    assert.deepEqual({...result.archive_before},archiveDigest(archiveBefore));
    assert.deepEqual({...result.archive_after},archiveDigest(archiveBefore));
    assert.deepEqual({...result.schematic_netlist},{
      api:file?'sch_ManufactureData.getNetlistFile':'sch_Netlist.getNetlist',
      format:'JLCEDA',samples:2,...archiveDigest(Buffer.from(pcbText)),
    });
    assertArchiveSampling(fx.trace);
    assert.deepEqual(fx.writes,[]);
    assert.doesNotMatch(JSON.stringify(result),archiveSecrets);
    assert.equal(fx.messages.length,1);
    assert.doesNotMatch(fx.messages[0],archiveSecrets);
    assert.ok(!fx.messages[0].includes(archiveBefore.toString('base64')));
  });
}
test('changed archive bytes remain an observation and raw captures are available only in the private dialog',async()=>{
  assert.equal(manifest.headerMenus.schematic[0].menuItems[12].registerFn,'probeOnlinePrivateArchiveNetlist');
  const archivePair=JSON.parse(execFileSync('python',['-c',[
    'import base64,io,json,zipfile',
    'def archive(comment):',
    '    stream = io.BytesIO()',
    '    with zipfile.ZipFile(stream, "w") as z:',
    '        z.writestr(zipfile.ZipInfo("project2.json"), b\'{"title":"SecretArchive"}\')',
    '        z.writestr(zipfile.ZipInfo("design.epru"), b\'{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"page-1"}|\\n\')',
    '        z.comment = comment',
    '    return base64.b64encode(stream.getvalue()).decode()',
    'print(json.dumps([archive(b"before"), archive(b"after")]))',
  ].join('\n')],{cwd:root,encoding:'utf8',windowsHide:true})).map(text=>Buffer.from(text,'base64'));
  const [before,after]=archivePair;
  const fx=archiveFixture({file:true,archives:i=>new File([archivePair[(i-1)%2]],'downloaded-file.epro2')});
  const summary=await fx.api.probeOnlineArchiveNetlist();
  const privateSummary=await fx.api.probeOnlinePrivateArchiveNetlist();
  assert.equal(summary.state,'archive-netlist-candidate');
  assert.equal(summary.archive_byte_state,'different-bytes');
  assert.equal(summary.revision_authority,'unknown');
  assert.deepEqual({...summary.archive_after},archiveDigest(after));
  assert.deepEqual(JSON.parse(JSON.stringify(privateSummary)),JSON.parse(JSON.stringify(summary)));
  assert.equal(fx.messages.length,2);
  const payload=JSON.parse(fx.messages[1]);
  assert.deepEqual(Object.keys(payload).sort(),['archive_after','archive_before','enet','kind','receipt','schema_version']);
  assert.equal(payload.kind,'eda-browser-archive-netlist-capture');
  assert.equal(payload.schema_version,1);
  assert.equal(payload.enet,pcbText);
  assert.deepEqual(payload.receipt,JSON.parse(JSON.stringify(privateSummary)));
  for(const [key,expected] of [['archive_before',before],['archive_after',after]]){
    assert.equal(payload[key],expected.toString('base64'));
    assert.ok(!JSON.stringify([summary,privateSummary,fx.messages[0]]).includes(payload[key]));
  }
  assert.doesNotMatch(JSON.stringify([summary,privateSummary,fx.messages[0]]),archiveSecrets);
  assert.deepEqual(fx.writes,[]);
  const inspectCapture=input=>execFileSync('python',['-c',[
    'import json,sys',
    'sys.path.insert(0, "scripts")',
    'from epro2_source import inspect_browser_capture',
    'print(json.dumps(inspect_browser_capture(sys.stdin.buffer.read())))',
  ].join('\n')],{cwd:root,input,encoding:'utf8',windowsHide:true});
  const checked=inspectCapture(fx.messages[1]);
  const verification=JSON.parse(checked);
  assert.deepEqual(verification.archive_member_deltas,{missing_after:0,added_after:0,changed:0});
  assert.deepEqual(verification.active_page_occurrences,[1,1]);
  assert.equal(verification.archive_byte_state,'different-bytes');
  assert.equal(verification.capture_sha256,archiveDigest(Buffer.from(fx.messages[1])).sha256);
  assert.equal(verification.state,'candidate-checked');
  assert.equal(verification.common_revision,'unknown');
  assert.equal(verification.design_wide_coverage,'unverified');
  assert.doesNotMatch(checked,archiveSecrets);
  for(const version of ['0.20.0','0.21.0']){
    const historical=JSON.stringify({...payload,receipt:{...payload.receipt,extension_version:version}});
    assert.deepEqual(JSON.parse(inspectCapture(historical)),{...verification,
      capture_sha256:archiveDigest(Buffer.from(historical)).sha256});
  }
});
test('private archive capture accepts files above 512 KiB through 768 KiB',async()=>{
  const before=Buffer.alloc(512*1024+1,0x80);
  const after=Buffer.alloc(768*1024,0xfe);
  const fx=archiveFixture({file:true,archives:i=>new File([i===1?before:after],'downloaded-file.epro2')});
  const receipt=await fx.api.probeOnlinePrivateArchiveNetlist();
  assert.equal(receipt.state,'archive-netlist-candidate');
  assert.equal(receipt.archive_byte_state,'different-bytes');
  assert.deepEqual({...receipt.archive_before},archiveDigest(before));
  assert.deepEqual({...receipt.archive_after},archiveDigest(after));
  assertArchiveSampling(fx.trace);
  assert.deepEqual(fx.writes,[]);
  assert.equal(fx.messages.length,1);
  const payload=JSON.parse(fx.messages[0]);
  assert.equal(payload.archive_before,before.toString('base64'));
  assert.equal(payload.archive_after,after.toString('base64'));
  assert.equal(payload.enet,pcbText);
  assert.ok(!JSON.stringify(receipt).includes(payload.archive_before));
  assert.ok(!JSON.stringify(receipt).includes(payload.archive_after));
});
test('archive capture rejects changed ENET bytes, moving page or timestamp and an oversized private archive',async()=>{
  const oversized=new Blob(['does not fit']);
  Object.defineProperty(oversized,'size',{value:768*1024+1});
  let oversizedReads=0;
  oversized.arrayBuffer=()=>{oversizedReads++;return new ArrayBuffer(1);};
  for (const [options,reason] of [
    [{file:true,withNetlist:i=>i===1?pcbText:pcbText.slice(1)},'invalid-export'],
    [{withNetlist:()=>JSON.stringify({projectId:'cloud-1',components:[]})},'invalid-export'],
    [{onRead:(fx,kind)=>{if(kind==='enet')fx.host.dmt_SelectControl.getCurrentDocumentInfo=()=>
      ({uuid:'page-2',tabId:'tab-1',parentProjectUuid:'cloud-1',documentType:1});}},'identity-changed'],
    [{onRead:(fx,kind)=>{if(kind==='archive')fx.host.dmt_Project.getCurrentProjectInfo=()=>
      ({uuid:'cloud-1',lastModifiedAt:'changed'});}},'identity-changed'],
    [{archives:()=>oversized},'invalid-export'],
  ]) {
    const fx=archiveFixture(options);
    const result=await fx.api.probeOnlinePrivateArchiveNetlist();
    assert.deepEqual([result.state,result.reason,result.context],['incomplete',reason,null]);
    assert.equal(result.archive_before,undefined);
    assert.equal(result.schematic_netlist,undefined);
    assert.doesNotMatch(JSON.stringify([result,fx.messages]),archiveSecrets);
    assert.ok(!JSON.stringify(fx.messages).includes(archiveBefore.toString('base64')));
    assert.deepEqual(fx.writes,[]);
    assert.ok(!fx.trace.includes('archive-2'));
  }
  assert.equal(oversizedReads,0);
});

test('paired page rejects a file whose BOM changes between reads',async()=>{
  const fx=pageFixture();
  delete fx.host.sch_Netlist;
  const calls=manufactureNetlist(fx,sample=>new File([sample===1?pcbText:pcbText.slice(1)],'page.enet'));
  await rejectPage(fx);
  assert.equal(calls.length,2);
});

test('paired page rejects invalid UTF-8 and oversized netlist files',async()=>{
  const [beforeName,afterName]=pcbText.split('私有');
  const invalid=new File([beforeName,new Uint8Array([0xff]),afterName],'page.enet');
  const oversized=new File([pcbText],'large.enet');
  Object.defineProperty(oversized,'size',{value:1024*1024+1});
  let oversizedReads=0;
  oversized.arrayBuffer=async()=>{oversizedReads++;return new ArrayBuffer(0);};
  for(const file of [invalid,oversized]) {
    const fx=pageFixture();
    delete fx.host.sch_Netlist;
    const calls=manufactureNetlist(fx,()=>file);
    await rejectPage(fx);
    assert.equal(calls.length,1);
  }
  assert.equal(oversizedReads,0);
});

test('paired page keeps a working legacy netlist API and never retries exceptions or undefined via file',async()=>{
  const fx=pageFixture();
  const calls=manufactureNetlist(fx,()=>new File([pcbText],'page.enet'));
  const legacyFormats=[];
  const legacy=fx.host.sch_Netlist;
  legacy.getNetlist=async function(format) {
    assert.equal(this,legacy);
    legacyFormats.push(format);
    return pcbText;
  };
  const result=await fx.api.probeOnlinePairedPage();
  assert.equal(result.state,'page-candidate');
  assert.equal(result.schematic_netlist.api,'sch_Netlist.getNetlist');
  assert.deepEqual(legacyFormats,['JLCEDA','JLCEDA']);
  assert.deepEqual(calls,[]);

  for(const getNetlist of [()=>{throw Error('private detail');},()=>undefined]) {
    const broken=pageFixture();
    const fileCalls=manufactureNetlist(broken,()=>new File([pcbText],'page.enet'));
    broken.host.sch_Netlist.getNetlist=getNetlist;
    await rejectPage(broken);
    assert.deepEqual(fileCalls,[]);
  }
});

for(const [menu,setup,state] of [
  ['probeOnlinePairedPage',pageFixture,'page-candidate'],
  ['probeOnlineArchiveNetlist',archiveFixture,'archive-netlist-candidate'],
]) {
  test(`${menu} selects the file API only after a stable, empty first legacy return`,async()=>{
    const fx=setup(), trace=[];
    const doc=fx.host.dmt_SelectControl;
    const readContext=doc.getCurrentDocumentInfo;
    doc.getCurrentDocumentInfo=()=>{trace.push('context');return readContext();};
    fx.host.sch_Netlist.getNetlist=()=>{trace.push('legacy');return '';};
    const alternate=manufactureNetlist(fx,i=>{trace.push('file-'+i);return new File([pcbText],'page.enet');});
    const receipt=await fx.api[menu]();
    assert.equal(receipt.state,state);
    assert.deepEqual({...receipt.schematic_netlist},{api:'sch_ManufactureData.getNetlistFile',format:'JLCEDA',
      samples:2,...archiveDigest(Buffer.from(pcbText))});
    assert.deepEqual(alternate,[[undefined,'JLCEDA'],[undefined,'JLCEDA']]);
    assert.deepEqual(trace.filter(step=>step!=='context'),['legacy','file-1','file-2']);
    for(const [a,b] of [['legacy','file-1'],['file-1','file-2']]){
      assert.ok(trace.slice(trace.indexOf(a)+1,trace.indexOf(b)).includes('context'));
    }

    const moved=setup(), selection=moved.host.dmt_SelectControl;
    const original=selection.getCurrentDocumentInfo;
    moved.host.sch_Netlist.getNetlist=()=>{
      selection.getCurrentDocumentInfo=()=>({...original(),uuid:'other-page'});
      return '';
    };
    const refused=manufactureNetlist(moved,()=>new File([pcbText],'page.enet'));
    assert.equal((await moved.api[menu]()).reason,'identity-changed');
    assert.deepEqual(refused,[]);
  });

  test(`${menu} does not switch readers on invalid values or the second sample`,async()=>{
    for(const read of [
      ()=>{throw Error('private detail');}, ()=>undefined, ()=>' ', ()=>'not JSON',
      i=>i===1?pcbText:'',
    ]){
      const fx=setup();
      let reads=0;
      fx.host.sch_Netlist.getNetlist=()=>read(++reads);
      const alternate=manufactureNetlist(fx,()=>new File([pcbText],'page.enet'));
      assert.equal((await fx.api[menu]()).state,'incomplete');
      assert.deepEqual(alternate,[]);
    }
    const fx=setup();
    let legacyReads=0;
    fx.host.sch_Netlist.getNetlist=()=>++legacyReads===1?'':pcbText;
    const alternate=manufactureNetlist(fx,i=>new File([i===1?pcbText:''],'page.enet'));
    assert.equal((await fx.api[menu]()).reason,'invalid-export');
    assert.equal(legacyReads,1);
    assert.equal(alternate.length,2);
  });
}

test('paired page rejects duplicate primitives, conflicting logical IDs, duplicate units and shared numbers',async()=>{
  const a=pageUnit(1), b={...pageUnit(2),getAllPins:async()=>[pin('pin-1','02')]};
  const unit={...b,getState_UniqueId:a.getState_UniqueId,getState_Designator:a.getState_Designator};
  const same={...unit,getAllPins:async()=>[pin('pin-1','1')]};
  for(const other of [{...b,getState_PrimitiveId:a.getState_PrimitiveId},{...b,getState_Designator:a.getState_Designator},
    {...b,getState_UniqueId:a.getState_UniqueId},{...unit,getState_SubPartName:a.getState_SubPartName},
    {...unit,getState_SubPartName:()=>undefined},{...unit,getState_SubPartName:()=>' '},same]){
    await rejectPage(pageFixture(()=>[a,other]));
  }
});
test('paired page drops partial batches, empty results and oversized counts or escaped payloads',async()=>{
  const parts=(n,m,name)=>Array.from({length:n},(_,i)=>pageUnit(i,m,name));
  for(const rows of [[],parts(257,1),parts(17,256),parts(1,257),parts(1,0),parts(16,256,'&'.repeat(128)),
    [pageUnit(1),{...pageUnit(2),getAllPins:async()=>{throw Error('private detail');}}]]){
    await rejectPage(pageFixture(()=>rows));
  }
  const max=await pageFixture(()=>parts(256,16)).api.probeOnlinePairedPage();
  assert.equal(max.items.length,256);
});

test('page digest pairs logical components once, keeping each unit and unresolved ENET differences',async()=>{
  const doc=JSON.parse(pcbText.slice(1)), item=doc.components['uid-1'];
  Object.assign(item.props,{Device:'dev-1',Footprint:'other'});
  item.pinInfoMap['1']={number:'1',net:'',name:'pin'};
  item.pinInfoMap['2']={number:'2',net:'',name:'extra'};
  doc.components.other={props:{'Unique ID':'other',Designator:'R3'},pinInfoMap:item.pinInfoMap};
  const enet='\uFEFF'+JSON.stringify(doc);
  const a=pageUnit(1), b={...pageUnit(2),getState_UniqueId:a.getState_UniqueId,getState_Designator:a.getState_Designator,
    getState_Footprint:()=>undefined,getAllPins:()=>[pin('a','01','different',true),pin('b','3','missing')]};
  const fx=pageFixture(n=>n===1?[pageUnit(3),b,a]:[a,b,pageUnit(3)]);
  fx.host.sch_Netlist.getNetlist=()=>enet;
  const receipt=await fx.api.probeOnlinePairedPage();
  assert.equal(receipt.state,'page-candidate');
  assert.equal(fx.reads(),5);
  assert.doesNotMatch(fx.messages[0],/pinInfoMap|private detail/);
  const check=(r=receipt,source=enet,mode='--require-sch-enet')=>checkReceipt(JSON.stringify({receipt:r,enet:source}),mode);
  const good=check();
  assert.equal(good.status,0,good.stderr);
  assert.doesNotMatch(good.stdout,/uid-1|cloud-1|dev-1|X<&>|pinInfoMap/);
  const data=JSON.parse(good.stdout), c=data.comparison;
  assert.deepEqual([data.unit_count,data.logical_component_count,data.pin_instances],[3,2,4]);
  assert.equal(data.unit_coverage,'unverified');
  assert.equal(data.design_wide_coverage,'unverified');
  assert.equal(c.schematic_netlist_match,true);
  assert.deepEqual([c.missing_in_enet,c.enet_not_observed_on_page],[1,1]);
  assert.deepEqual(c.logical[1],{indices:[2],comparison:null});
  const group=c.logical[0].comparison;
  assert.equal(group.enet_numbers_missing_on_page,1);
  assert.deepEqual(group.units[0].bindings,{device:'equal-uuid',symbol:'unknown',footprint:'different-uuid'});
  assert.equal(group.units[1].bindings.footprint,'unknown');
  assert.deepEqual(group.units[1].pin_indices,{missing:[1],different_names:[0],marked_with_named_net:[0]});
  assert.equal(JSON.parse(checkReceipt(fx.messages[0]).stdout).canonical_sha256,data.canonical_sha256);
  const stamp=receipt.schematic_netlist;
  for(const patch of [{extension_version:'0.7.0'},{unit_coverage:'verified'},{items:[...receipt.items].reverse()},
    {schematic_netlist:null},{schematic_netlist:{...stamp,api:'pcb_Net.getNetlist'}},
    {schematic_netlist:{...stamp,bytes:stamp.bytes+1}},{context:{...receipt.context,project_id:'other'}}]){
    assert.equal(check({...receipt,...patch}).status,1);
  }
  for(const mode of ['--compare-enet','--require-sch-enet']){
    assert.equal(check(receipt,enet.slice(1),mode).status,1);
    assert.equal(check(receipt,enet+' ',mode).status,1);
  }
  assert.equal(check(receipt,enet,'--require-pcb-enet').status,1);
  const board=boardFixture();
  board.host.pcb_Net={getNetlist:()=>pcbText};
  const {board_link,...prior}=await board.api.probeOnlinePairedBoard();
  const legacy={...prior,extension_version:'0.7.0'};
  assert.equal(check(legacy,pcbText).status,1);
  assert.equal(check(legacy,pcbText,'--require-pcb-enet').status,0);
});

function boardTree(){
  const parentProjectUuid='cloud-1';
  function board(name,uuid,ids,pcb){
    return {itemType:'Board',name,parentProjectUuid,
      schematic:{itemType:'Schematic',uuid,parentProjectUuid,parentBoardName:name,
        page:ids.map(id=>({itemType:'Schematic Page',uuid:id,parentSchematicUuid:uuid,titleBlockData:'private detail'}))},
      pcb:{itemType:'PCB',uuid:pcb,parentProjectUuid,parentBoardName:name}};
  }
  return {itemType:'Project',uuid:parentProjectUuid,data:[
    board('BoardMain','sch',['page-2','page-1'],'pcb'),
    {...board('BoardOther','other',['extra'],'other-pcb'),uuid:'board-id'},
    {itemType:'Panel',uuid:'panel',parentProjectUuid},
    {itemType:'PCB',uuid:'loose',parentProjectUuid,parentBoardName:''}]};
}
function boardlessTree(){
  const tree=boardTree();
  delete tree.data[3].parentBoardName;
  tree.data.push({itemType:'Schematic',uuid:'loose-sch',parentProjectUuid:'cloud-1',
    page:[{itemType:'Schematic Page',uuid:'loose-page',parentSchematicUuid:'loose-sch'}]});
  return tree;
}
function withTree(pcb,read){
  const fx=pcb?boardFixture():pageFixture();
  let count=0;
  fx.host.dmt_Project.getCurrentProjectInfo=()=>read(++count);
  if(pcb){
    fx.host.dmt_SelectControl.getCurrentDocumentInfo=()=>({parentProjectUuid:'cloud-1',documentType:3,uuid:pcb,tabId:'tab'});
    fx.host.dmt_Pcb.getCurrentPcbInfo=()=>({itemType:'PCB',parentProjectUuid:'cloud-1',uuid:pcb});
    fx.host.pcb_Net={getNetlist:()=>pcbText};
  }
  return {...fx,run:pcb?fx.api.probeOnlinePairedBoard:fx.api.probeOnlinePairedPage,count:()=>count};
}
const privateFields=/私有|private detail|cloud-1|page-1|BoardMain|uid-\d|part-\d|pad-\d|lib-1|dev-1|fp-1|U1|X<&>|pinInfoMap|Secret|"receipt"|"enet"/;
const pageSource='\uFEFF'+[
  ['DOCHEAD',undefined,{docType:'DEVICE',uuid:'dev-1'}],
  ['META','META',{Footprint:'fp-1'}],
  ['DOCHEAD',undefined,{docType:'SCH_PAGE',uuid:'page-1'}],
  ['META','META',{schematic:'sch'}],
  ['COMPONENT','part-1',{partId:'unit-1',attrs:{FootprintName:'fp-1'}}],
  ...['Designator','Unique ID','Device','Symbol'].map((key,i)=>
    ['ATTR','attr'+i,{parentId:'part-1',key,value:['U1','uid-1','dev-1','Secret'][i]}])
].map(([type,id,b])=>JSON.stringify({type,id})+'||'+JSON.stringify(b)+'|').join('\r\n')+'\r\n';
test('page source is opt-in, brackets both netlists and reproduces on both offline CLIs',async()=>{
  const fx=withTree(null,boardTree), calls=[];
  fx.host.sys_FileManager.getDocumentSource=()=>{calls.push('source');return pageSource;};
  fx.host.sch_Netlist.getNetlist=()=>{calls.push('net');return pcbText;};
  await fx.api.probeOnlinePrivatePage();
  const line=fx.messages.pop();
  assert.deepEqual(calls.splice(0),['net','net']);
  const entry=manifest.headerMenus.schematic[0].menuItems[8].registerFn;
  assert.equal(entry,'probeOnlineSource');
  const pending=fx.api[entry]();
  assert.equal((await fx.api[entry]()).reason,'busy');
  const result=await pending;
  assert.deepEqual(calls,['source','net','net','source']);
  assert.equal(result.kind,'page-source-summary');
  assert.equal(result.engineering_gate,'blocked');
  assert.equal(result.host_authenticated,false);
  assert.equal(result.source_bytes,Buffer.byteLength(pageSource));
  const digest=s=>createHash('sha256').update(s).digest('hex');
  assert.equal(result.source_sha256,digest(pageSource));
  assert.equal(result.enet_sha256,digest(pcbText));
  assert.equal(result.fields.footprint.absent,1);
  assert.equal(result.fields.symbol.host_unknown,1);
  assert.equal(result.issues[0].component_line,5);
  assert.deepEqual(fx.messages,[JSON.stringify(result)]);
  assert.doesNotMatch(fx.messages[0],privateFields);
  for(const cli of ['adapters/jlceda/build/browser-pins-cli.js','distributions/eda-online-check.mjs']){
    const check=(row,raw,sha=digest(raw),...args)=>execFileSync(process.execPath,[cli,'--require-page-source',sha,...args],
      {cwd:root,input:row+'\r\n'+raw,encoding:'utf8',windowsHide:true,stdio:'pipe'});
    assert.equal(check(line,pageSource),fx.messages[0]+'\n');
    const legacy=JSON.parse(line);
    legacy.receipt.extension_version='0.16.0';
    assert.deepEqual(JSON.parse(check(JSON.stringify(legacy),pageSource)),
      {...JSON.parse(fx.messages[0]),extension_version:'0.16.0'});
    assert.equal(result.locators,undefined);
    const raw=pageSource.replace('{"Footprint":"fp-1"}','{"attributes":{"Footprint":"fp-1"}}')
      .replace('{"type":"DOCHEAD"}||{"docType":"SCH_PAGE"','{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-1"}|\r\n{"type":"DOCHEAD"}||{"docType":"SCH_PAGE"');
    const output=check(line,raw,digest(raw),'--trace');
    assert.doesNotMatch(output,privateFields);
    const trace=JSON.parse(output);
    assert.equal(trace.kind,'page-source-trace');
    assert.equal(trace.inheritance,'unknown');
    assert.equal(trace.engineering_gate,'blocked');
    assert.equal(trace.canonical_receipt_sha256,digest(JSON.stringify(JSON.parse(line).receipt)));
    assert.equal(trace.declarations.footprint.missing_direct_match,1);
    assert.equal(trace.page_line,4);
    const [row]=trace.locators;
    assert.deepEqual([row.component_line,row.designator_line,row.unique_id_line,row.device.attr_line,
      row.device.document_line,row.device.meta_line,row.footprint.attr_line,row.footprint.declared_document_line],
      [6,7,8,9,1,2,null,3]);
    assert.equal(row.host_vs_enet.footprint,'unknown');
    assert.equal(row.footprint.state,'absent');
    assert.equal(row.footprint.declaration,'declared_match');
    const host=JSON.parse(line);
    host.receipt.items[0].component.pins[0].primitive_id='part-1-e7';
    const pinInput=JSON.stringify(host);
    const record=(type,id,data)=>JSON.stringify({type,id})+'||'+JSON.stringify(data)+'|\r\n';
    const symbol=uuid=>record('DOCHEAD',undefined,{docType:'SYMBOL',uuid})+record('PART','unit-1',{});
    const pinRow=record('PIN','e7',{partId:'unit-1'});
    const number=(id='n',partId='unit-1',value='1')=>record('ATTR',id,{parentId:'e7',partId,key:'Pin Number',value});
    const name=record('ATTR','label',{parentId:'e7',partId:'unit-1',key:'Pin Name',value:'pin'});
    const withPins=body=>'\uFEFF'+symbol('Secret')+body+raw.slice(1);
    const inspect=(body,source=withPins(body),input=pinInput,...extra)=>{
      const text=check(input,source,digest(source),'--trace-pins',...extra);
      assert.doesNotMatch(text,privateFields);
      return JSON.parse(text);
    };
    const observed=inspect(pinRow+name+number());
    assert.deepEqual([observed.kind,observed.engineering_gate,observed.physical_mapping,observed.engineering_verified],
      ['page-source-pin-trace','blocked','not-run',false]);
    assert.equal(observed.canonical_receipt_sha256,digest(JSON.stringify(host.receipt)));
    assert.deepEqual(observed.pin_trace,[{unit_index:1,source:'direct',part_line:2,extra_pins:0,
      pins:[{pin_index:1,pin_line:3,name_line:4,number_line:5,name:'match',number:'match'}]}]);
    // The same PIN ID in another symbol cannot satisfy a missing number or hide an exact-text difference.
    const foreign=symbol('Other')+pinRow+name+number();
    const missing=inspect(pinRow+name+foreign).pin_trace[0].pins[0];
    assert.deepEqual([missing.name,missing.number,missing.number_line],['match','unknown',null]);
    assert.equal(inspect(pinRow+name+number('n','unit-1','01')+foreign).pin_trace[0].pins[0].number,'mismatch');
    const empty=inspect(pinRow+number('n','unit-1','')).pin_trace[0].pins[0];
    assert.deepEqual([empty.number_line,empty.number,empty.name_line,empty.name],[4,'unknown',null,'unknown']);
    const source=withPins(pinRow+name+number()).replace('"attributes":{','"attributes":{"Symbol":"Secret",');
    const absent=source.slice(0,source.lastIndexOf('{"type":"ATTR"'));
    assert.equal(inspect('',absent).pin_trace[0].source,'declared');
    for(const [variant,state] of [[source.replace('"value":"Secret"','"value":""'),'unresolved'],
      [source.replace('"Symbol":"Secret"','"Symbol":"Other"'),'conflict']]){
      const unit=inspect('',variant).pin_trace[0];
      assert.deepEqual([unit.source,unit.part_line,unit.pins[0].pin_line,unit.extra_pins],[state,null,null,null]);
    }
    const wrong=inspect('',source,line).pin_trace[0];
    assert.deepEqual([wrong.pins[0].number,wrong.pins[0].pin_line,wrong.extra_pins],['unknown',null,1]);
    assert.throws(()=>inspect('',source,pinInput.replace('part-1-e7','part-1')),e=>e.status===1);
    assert.throws(()=>inspect('',source,pinInput,'--trace'),e=>e.status===1);
    for(const bad of [pinRow+name+number()+number('other'),pinRow+name+number('n','unit-2'),pinRow+name+number()+pinRow])
      assert.throws(()=>inspect(bad),e=>e.status===1&&e.stdout===''&&
        e.stderr==='{"state":"rejected","engineering_verified":false}\n');
    for(const args of [[line,pageSource+' ',digest(pageSource)],[line,pageSource.replace('page-1','other')],
      [line,pageSource.replace('"sch"','"other"')],[line.replace('X<&>','other').replace('私有','other'),pageSource],
      [line+'\n'+line,pageSource],[line,pageSource,'0'.repeat(64)+'\n'],
      [line,raw,digest(pageSource),'--trace'],[line,raw,digest(raw),'--trace','--trace'],[line,raw,digest(raw),'--bad']]){
      assert.throws(()=>check(...args),e=>e.status===1&&e.stdout===''&&
        e.stderr==='{"state":"rejected","engineering_verified":false}\n');
    }
  }
});
test('missing, unstable, malformed and oversized source reads never fall back to a private receipt',async()=>{
  let changes=0;
  for(const read of [undefined,()=>undefined,()=>{throw Error('private detail');},()=>pageSource+'\ud800',
    ()=>pageSource+'界'.repeat(700000),()=>pageSource.replace('part-1','part-2'),
    ()=>pageSource.replace('"sch"','"other"'),()=>pageSource+(changes++?'\n':'')]){
    const fx=withTree(null,boardTree);
    fx.host.sys_FileManager.getDocumentSource=read;
    const r=await fx.api.probeOnlineSource();
    assert.equal(r.state,'incomplete');
    assert.deepEqual(fx.messages,[JSON.stringify(r)]);
    assert.doesNotMatch(fx.messages[0],privateFields);
  }
  const fx=pageFixture();
  let reads=0;
  fx.host.sys_FileManager.getDocumentSource=()=>{
    if(++reads===2)fx.host.dmt_SelectControl.getCurrentDocumentInfo=()=>undefined;
    return pageSource;
  };
  assert.equal((await fx.api.probeOnlineSource()).reason,'identity-changed');
  assert.doesNotMatch(fx.messages[0],privateFields);
});
function attribute(id,key,value,parent='part-1'){
  return {getState_PrimitiveId:()=>id,getState_ParentPrimitiveId:()=>parent,
    getState_Key:()=>key,getState_Value:()=>value};
}
function attributeFixture(){
  const fx=withTree(null,boardTree), calls=[];
  const rows=[attribute('attr0','Designator','U1'),attribute('attr1','Unique ID','uid-1'),
    attribute('attr2','Device','dev-1'),attribute('attr3','Symbol','Secret')];
  fx.host.sys_FileManager.getDocumentSource=()=>{calls.push('source');return pageSource;};
  fx.host.sch_Netlist.getNetlist=()=>{calls.push('net');return pcbText;};
  fx.host.sch_PrimitiveComponent.getAll=()=>{calls.push('parts');return [pageUnit(1)];};
  fx.host.sch_PrimitiveAttribute={getAll:async(...args)=>{
    assert.deepEqual(args,[]);
    calls.push('attrs');
    return calls.filter(k=>k==='attrs').length===1?rows:[...rows].reverse();
  }};
  return {...fx,rows,calls};
}
async function attributeCheck(fx,expected='candidate-checked'){
  const report=await fx.api.probeOnlineAttributes();
  assert.equal(report.state,expected);
  assert.equal(report.engineering_verified,false);
  assert.deepEqual(fx.messages,[JSON.stringify(report)]);
  assert.doesNotMatch(fx.messages[0],privateFields);
  assert.doesNotMatch(fx.messages[0],/attr\d|DOCHEAD|Designator|Unique ID/);
  if(expected==='incomplete'){
    assert.equal(report.attributes,undefined);
    assert.equal(report.summary,undefined);
    return;
  }
  assert.equal(report.kind,'page-source-summary');
  assert.equal(report.engineering_gate,'blocked');
  assert.equal(report.common_revision,'unknown');
  return JSON.parse(fx.messages[0]).attributes;
}
test('attribute summary reads twice around the parts, ignoring array order, without changing older menus',async()=>{
  assert.equal(manifest.headerMenus.schematic[0].menuItems[9].registerFn,'probeOnlineAttributes');
  const fx=attributeFixture();
  for(const {registerFn} of manifest.headerMenus.schematic[0].menuItems.slice(0,9))
    await fx.api[registerFn]();
  assert.ok(!fx.calls.includes('attrs'));
  fx.calls.length=fx.messages.length=0;
  const pending=attributeCheck(fx);
  assert.equal((await fx.api.probeOnlineSource()).reason,'busy');
  const a=await pending;
  assert.deepEqual(fx.calls,['source','net','attrs','parts','parts','attrs','net','source']);
  assert.equal(JSON.parse(fx.messages[0]).fields.footprint.absent,1);
  assert.deepEqual([a.source_count,a.host_count,a.match,a.mismatch,a.source_only,a.host_only,a.sample],[4,4,4,0,0,0,[]]);
});
test('attribute comparison binds ID, parent, key and value without disclosing either side',async()=>{
  const fx=attributeFixture();
  fx.rows.splice(0,4,attribute('attr0','Designator','U1','part-2'),attribute('attr1','SecretKey','uid-1'),
    attribute('attr2','Device','SecretChanged'),attribute('attr4','Symbol','Secret'));
  const a=await attributeCheck(fx);
  assert.deepEqual([a.source_count,a.host_count,a.match,a.mismatch,a.source_only,a.host_only],[4,4,0,3,1,1]);
  assert.equal(a.sample.length,5);
  assert.deepEqual(a.sample.filter(r=>r.source_line).map(r=>r.source_line).sort(),[6,7,8,9]);
  assert.deepEqual(a.sample.map(r=>[r.same_parent,r.same_key,r.same_value]),
    [[false,true,true],[true,false,true],[true,true,false],[null,null,null],[null,null,null]]);
  assert.equal(a.sample.find(r=>r.source_line===9).host_value,'absent');
  assert.equal(a.sample.find(r=>r.source_value==='absent').host_value,'text');
});
test('attribute samples preserve empty string versus null and cap details without clipping totals',async()=>{
  const fx=attributeFixture();
  let text=pageSource;
  for(let i=0;i<14;i++){
    const id='attr'+(i+4), key=i===1?'Footprint':'SecretKey'+i;
    text+=JSON.stringify({type:'ATTR',id})+'||'+JSON.stringify({parentId:'part-1',key,value:i%2?null:''})+'|\r\n';
    fx.rows.push(attribute(id,key,i%2?'':null));
  }
  fx.host.sys_FileManager.getDocumentSource=()=>text;
  const a=await attributeCheck(fx);
  assert.deepEqual([a.source_count,a.host_count,a.match,a.mismatch,a.sample.length],[18,18,4,14,12]);
  const field=JSON.parse(fx.messages[0]).fields.footprint;
  assert.deepEqual([field.absent,field.empty,field.null_value],[0,0,1]);
  assert.equal(a.truncated,true);
  assert.equal(new Set(a.sample.map(r=>r.source_line)).size,12);
  for(const r of a.sample)assert.deepEqual([r.source_value,r.host_value],
    r.source_line%2?['null_value','empty']:['empty','null_value']);
});
test('a complete single page ending in ATTR replays only with the bound sample and original receipt',async()=>{
  const fx=attributeFixture();
  const source=pageSource.slice(pageSource.indexOf('{"type":"DOCHEAD"}||{"docType":"SCH_PAGE"'),-3);
  fx.host.sys_FileManager.getDocumentSource=()=>source;
  await fx.api.probeOnlinePrivatePage();
  const line=fx.messages.pop();
  await attributeCheck(fx);
  const {source_sha256,attribute_binding_sha256}=JSON.parse(fx.messages[0]);
  const data=JSON.stringify(fx.rows.map(a=>({id:a.getState_PrimitiveId(),parentId:a.getState_ParentPrimitiveId(),
    key:a.getState_Key(),value:a.getState_Value()})).reverse());
  for(const cli of ['adapters/jlceda/build/browser-pins-cli.js','distributions/eda-online-check.mjs']){
    const check=(receipt=line,sample=data,hash=attribute_binding_sha256,doc=source)=>spawnSync(process.execPath,
      [cli,'--require-page-source',source_sha256,'--attributes',hash],
      {cwd:root,input:receipt+'\n'+sample+'\n'+doc,encoding:'utf8',windowsHide:true});
    const ok=check();
    assert.deepEqual([ok.status,ok.stdout,ok.stderr],[0,fx.messages[0]+'\n','']);
    const changed=JSON.parse(line);
    changed.receipt.context.tab_id='changed';
    for(const bad of [check(JSON.stringify(changed)),check(line,data.replace('Secret','other')),check(line,data,'0'.repeat(64)),
      check(line,data.replace('"key":','"extra":0,"key":')),check(line,data.replace('"key":','"key":"dup","key":')),
      check(line,data,attribute_binding_sha256,source+' '),check(line.replace(manifest.version,'0.16.0'))]){
      assert.deepEqual([bad.status,bad.stdout,JSON.parse(bad.stderr)],[1,'',{state:'rejected',engineering_verified:false}]);
    }
  }
  for(const raw of [source.slice(0,-1),source.replace('|\r\n','\r\n'),pageSource.slice(0,-3)]){
    const bad=attributeFixture();
    bad.host.sys_FileManager.getDocumentSource=()=>raw;
    await attributeCheck(bad,'incomplete');
  }
});

function singlePageSource({head={},shell={type:'DOCHEAD'},ending}={}){
  const header={docType:'SCH_PAGE',client:'0123456789abcdef',uuid:'page-1',updateTime:1760000000000,
    version:'1760000000000',editVersion:'4.1.148',...head};
  const tail=pageSource.split('\r\n').slice(3,-1);
  const nullFootprint=JSON.stringify({type:'ATTR',id:'attr4'})+'||'+
    JSON.stringify({parentId:'part-1',key:'Footprint',value:null})+'|';
  const polygon=JSON.stringify({type:'POLY',id:'poly1'})+'||'+JSON.stringify({points:[[0,0],[1,1]]});
  return [JSON.stringify(shell)+'||'+JSON.stringify(header)+'|',...tail,nullFootprint,ending??polygon].join('\r\n');
}

function sourceReadbackFixture(first,second){
  const fx=attributeFixture();
  let reads=0;
  fx.rows.push(attribute('attr4','Footprint',null));
  fx.host.sys_FileManager.getDocumentSource=()=>++reads%2?first:second;
  return {...fx,sourceReads:()=>reads};
}

test('live single-page readback accepts only volatile DOCHEAD changes and binds both raw digests',async()=>{
  const first=singlePageSource();
  const second=singlePageSource({head:{client:'fedcba9876543210',updateTime:1760000000123,version:'1760000000123'}});
  const digest=value=>createHash('sha256').update(value).digest('hex');
  const readback={state:'same-page-records',repeat_sha256:digest(second)};
  const fx=sourceReadbackFixture(first,second),titles=[];
  fx.host.sys_Dialog.showInformationMessage=(message,title)=>{fx.messages.push(message);titles.push(title);};
  const publicReport=await fx.api.probeOnlineSource();
  assert.equal(publicReport.state,'candidate-checked');
  assert.equal(publicReport.source_sha256,digest(first));
  assert.deepEqual({...publicReport.source_readback},readback);
  assert.deepEqual([publicReport.fields.footprint.null_value,publicReport.fields.footprint.empty,
    publicReport.fields.footprint.absent],[1,0,0]);
  assert.doesNotMatch(fx.messages.pop(),privateFields);
  const counts=await attributeCheck(fx);
  assert.deepEqual([counts.source_count,counts.host_count,counts.match],[5,5,5]);
  const summary=fx.messages.pop();
  const report=await fx.api.probeOnlinePrivateAttributes();
  assert.equal(fx.sourceReads(),6);
  assert.equal(JSON.stringify(report),summary);
  const raw=fx.messages.pop(),capture=JSON.parse(raw),hash=report.attribute_binding_sha256;
  assert.equal(capture.schema_version,2);
  assert.deepEqual(capture.source_readback,readback);
  assert.equal(capture.source,first);
  assert.equal(capture.attribute_binding_sha256,hash);
  assert.equal(hash,digest([JSON.stringify(capture.receipt),digest(first),JSON.stringify(capture.attributes),
    JSON.stringify(readback)].join('\n')));
  assert.ok(titles.at(-1).includes(hash));
  const stable=sourceReadbackFixture(first,first);
  const legacyReport=await stable.api.probeOnlinePrivateAttributes();
  const legacy=JSON.parse(stable.messages[0]);
  assert.equal(legacy.schema_version,1);
  assert.equal(legacy.source_readback,undefined);
  assert.equal(legacyReport.source_readback,undefined);
  assert.notEqual(legacyReport.attribute_binding_sha256,hash);
  const oldReceipt={...capture.receipt,extension_version:'0.24.0'};
  const oldHash=digest([JSON.stringify(oldReceipt),digest(first),JSON.stringify(capture.attributes),
    JSON.stringify(readback)].join('\n'));
  const v25Receipt={...capture.receipt,extension_version:'0.25.0'};
  const v25Hash=digest([JSON.stringify(v25Receipt),digest(first),JSON.stringify(capture.attributes),
    JSON.stringify(readback)].join('\n'));
  for(const cli of ['adapters/jlceda/build/browser-pins-cli.js','distributions/eda-online-check.mjs']){
    const check=(input,expected=hash,...args)=>spawnSync(process.execPath,[cli,'--require-attribute-capture',expected,...args],
      {cwd:root,input,encoding:'utf8',windowsHide:true,timeout:5000});
    const ok=check(raw);
    assert.deepEqual([ok.status,ok.stdout,ok.stderr],[0,summary+'\n','']);
    const trace=check(raw,hash,'--trace-pins');
    assert.equal(trace.status,0,trace.stderr);
    assert.deepEqual(JSON.parse(trace.stdout).source_readback,readback);
    const v25=check(JSON.stringify({...capture,receipt:v25Receipt,attribute_binding_sha256:v25Hash}),v25Hash,'--trace-pins');
    assert.equal(v25.status,0,v25.stderr);
    assert.deepEqual(JSON.parse(v25.stdout),{...JSON.parse(trace.stdout),extension_version:'0.25.0',
      attribute_binding_sha256:v25Hash,canonical_receipt_sha256:digest(JSON.stringify(v25Receipt))});
    for(const [changed,expected] of [[{...capture,source_readback:{...readback,repeat_sha256:'0'.repeat(64)}},hash],
      [{...capture,receipt:oldReceipt,attribute_binding_sha256:oldHash},oldHash]]){
      const tampered=check(JSON.stringify(changed),expected);
      assert.deepEqual([tampered.status,tampered.stdout,JSON.parse(tampered.stderr)],
        [1,'',{state:'rejected',engineering_verified:false}]);
    }
  }
});

test('live single-page readback rejects body changes and any unsupported DOCHEAD variation',async()=>{
  const first=singlePageSource();
  const variants={body:first.replace('[[0,0],[1,1]]','[[0,0],[2,2]]'),
    uuid:singlePageSource({head:{uuid:'wrong-page'}}),
    editorVersion:singlePageSource({head:{editVersion:'4.1.149'}}),
    client:singlePageSource({head:{client:'FEDCBA9876543210'}}),
    version:singlePageSource({head:{updateTime:1760000000123}}),
    extraKey:singlePageSource({head:{extra:'Secret'}}),
    shell:singlePageSource({shell:{type:'DOCHEAD',id:'header'}})};
  for(const [label,second] of Object.entries(variants)){
    assert.notEqual(second,first,label);
    const fx=sourceReadbackFixture(first,second);
    const result=await fx.api.probeOnlinePrivateAttributes();
    assert.equal(fx.sourceReads(),2,label);
    assert.equal(result.state,'incomplete',label);
    assert.equal(result.source_readback,undefined,label);
    assert.doesNotMatch(JSON.stringify([result,fx.messages]),privateFields,label);
  }
});

test('live single-page parsing rejects duplicate primitives, incomplete geometry and unsupported record metadata',async()=>{
  const first=singlePageSource();
  for(const [label,raw] of [['duplicate',first.replace('"id":"poly1"','"id":"part-1"')],
    ['truncated',first.slice(0,-1)],['trailing',first+'junk'],['nonfinal',first+'\r\n'+
      JSON.stringify({type:'POLY',id:'poly2'})+'||{}|'],
    ['revoked',first.replace('"id":"poly1"','"id":"poly1","revoke":true')],
    ['unknown-shell-field',first.replace('"id":"attr4"','"id":"attr4","unknown":"Secret"')]]){
    const fx=sourceReadbackFixture(raw,raw);
    const result=await fx.api.probeOnlineSource();
    assert.equal(result.state,'incomplete',label);
    assert.equal(result.source_readback,undefined,label);
    assert.doesNotMatch(JSON.stringify([result,fx.messages]),privateFields,label);
  }
});

test('only the private menu displays the bound capture, and both CLIs reproduce the summary and traces',async()=>{
  const entry=manifest.headerMenus.schematic[0].menuItems[10].registerFn;
  assert.equal(entry,'probeOnlinePrivateAttributes');
  const fx=attributeFixture(),titles=[];
  let saves=0;
  fx.host.sys_FileSystem.saveFile=()=>saves++;
  fx.host.sys_Dialog.showInformationMessage=(message,title)=>{fx.messages.push(message);titles.push(title);};
  const special='Secret<&>\u2028\u2029';
  fx.rows.push(attribute('attr4','SecretKey',special));
  await attributeCheck(fx);
  const summary=fx.messages.pop(),order=fx.calls.splice(0);
  const report=await fx.api[entry]();
  assert.equal(JSON.stringify(report),summary);
  assert.deepEqual(fx.calls,order);
  assert.equal(saves,0);
  assert.equal(fx.messages.length,1);
  const raw=fx.messages[0], capture=JSON.parse(raw), hash=report.attribute_binding_sha256;
  assert.doesNotMatch(raw,/[<>&\r\n\u2028\u2029]/u);
  assert.match(hash,/^[0-9a-f]{64}$/);
  assert.ok(titles.at(-1).includes(hash));
  assert.deepEqual(Object.keys(capture).sort(),
    ['attribute_binding_sha256','attributes','enet','kind','receipt','schema_version','source']);
  assert.deepEqual([capture.schema_version,capture.kind,capture.receipt.extension_version,capture.enet,
    capture.source,capture.attributes.at(-1).value,capture.attribute_binding_sha256],
    [1,'page-attribute-capture',manifest.version,pcbText,pageSource,special,hash]);
  const legacy={...capture.receipt,extension_version:'0.17.0'}, rows=JSON.stringify(capture.attributes);
  const oldHash=createHash('sha256').update([JSON.stringify(legacy),report.source_sha256,rows].join('\n')).digest('hex');
  for(const cli of ['adapters/jlceda/build/browser-pins-cli.js','distributions/eda-online-check.mjs']){
    const run=(input,...args)=>spawnSync(process.execPath,[cli,...args],{cwd:root,input,encoding:'utf8',windowsHide:true});
    const mode='--require-attribute-capture';
    const ok=run(raw,mode,hash);
    assert.deepEqual([ok.status,ok.stdout,ok.stderr],[0,summary+'\n','']);
    assert.equal(run(raw+'\r\n',mode,hash).stdout,ok.stdout);
    for(const [flag,kind] of [['--trace','page-source-trace'],['--trace-pins','page-source-pin-trace']]){
      const out=run(raw,mode,hash,flag);
      assert.equal(out.status,0,out.stderr);
      assert.doesNotMatch(out.stdout,privateFields);
      const trace=JSON.parse(out.stdout);
      assert.deepEqual([trace.kind,trace.engineering_gate,trace.attributes.host_only],[kind,'blocked',1]);
      assert.equal((flag==='--trace'?trace.locators:trace.pin_trace).length,1);
    }
    const old=run([JSON.stringify({receipt:legacy,enet:pcbText}),rows,pageSource].join('\n'),
      '--require-page-source',report.source_sha256,'--attributes',oldHash);
    assert.equal(old.status,0,old.stderr);
    assert.deepEqual(JSON.parse(old.stdout),{...JSON.parse(summary),extension_version:'0.17.0',attribute_binding_sha256:oldHash});
    for(const bad of [run(raw,mode),run(raw,mode,'0'.repeat(64)),run(raw.replace('{','{"kind":"page-attribute-capture",'),mode,hash),
      run(JSON.stringify({...capture,receipt:legacy,attribute_binding_sha256:oldHash}),mode,oldHash),
      run(raw,mode,hash,'--bad'),run(raw+'\n'+raw,mode,hash),run(raw.slice(0,-1),mode,hash),
      run(JSON.stringify({...capture,engineering_verified:true}),mode,hash),
      run(JSON.stringify({...capture,attributes:[...capture.attributes,capture.attributes[0]]}),mode,hash),
      run(JSON.stringify({...capture,attribute_binding_sha256:'0'.repeat(64)}),mode,hash),
      run(JSON.stringify({...capture,enet:pcbText+' '}),mode,hash),
      run(JSON.stringify({...capture,source:pageSource.replace('Secret','Other')}),mode,hash),
      run(raw.replace('"value":"Secret"','"value":"Other"'),mode,hash,'--trace-pins')])
      assert.deepEqual([bad.status,bad.stdout,JSON.parse(bad.stderr)],[1,'',{state:'rejected',engineering_verified:false}]);
  }
});
test('failed reads and over-budget escaped private captures never expose source or attributes',async()=>{
  for(const fault of ['read','escaped']){
    const fx=attributeFixture();
    if(fault==='read')fx.host.sch_PrimitiveAttribute.getAll=()=>{throw Error('private detail');};
    else{
      // The raw rows fit the attribute budget. Escaping '<' multiplies the payload by six.
      for(let i=0;i<7;i++)fx.rows.push(attribute('extra'+i,'Secret'+i,'<'.repeat(100000)));
      await attributeCheck(fx);
      const {attribute_binding_sha256}=JSON.parse(fx.messages.pop());
      await fx.api.probeOnlinePrivatePage();
      const attributes=fx.rows.map(a=>({id:a.getState_PrimitiveId(),key:a.getState_Key(),
        parentId:a.getState_ParentPrimitiveId(),value:a.getState_Value()}));
      const compact=JSON.stringify({...JSON.parse(fx.messages.pop()),schema_version:1,kind:'page-attribute-capture',
        attributes,source:pageSource,attribute_binding_sha256});
      assert.ok(Buffer.byteLength(compact)<4*1024*1024);
      for(const cli of ['adapters/jlceda/build/browser-pins-cli.js','distributions/eda-online-check.mjs']){
        const bad=spawnSync(process.execPath,[cli,'--require-attribute-capture',attribute_binding_sha256],
          {cwd:root,input:compact,encoding:'utf8',windowsHide:true});
        assert.deepEqual([bad.status,bad.stdout,JSON.parse(bad.stderr)],[1,'',{state:'rejected',engineering_verified:false}]);
      }
    }
    const failure=await fx.api.probeOnlinePrivateAttributes();
    assert.equal(failure.state,'incomplete');
    assert.deepEqual(fx.messages,[JSON.stringify(failure)]);
    assert.doesNotMatch(fx.messages[0],privateFields);
  }
});
test('a changed tab during the private binding or a failed dialog cannot return a capture',async()=>{
  const fx=attributeFixture();
  let count=0;
  fx.globals.crypto={subtle:{digest:async(...args)=>{
    if(++count===3)fx.host.dmt_SelectControl.getCurrentDocumentInfo=()=>undefined;
    return webcrypto.subtle.digest(...args);
  }}};
  const stopped=await fx.api.probeOnlinePrivateAttributes();
  assert.equal(stopped.reason,'identity-changed');
  assert.deepEqual(fx.messages,[JSON.stringify(stopped)]);
  assert.doesNotMatch(fx.messages[0],privateFields);
  const denied=attributeFixture();
  let attempts=0;
  denied.host.sys_Dialog.showInformationMessage=()=>{attempts++;throw Error('private detail');};
  const result=await denied.api.probeOnlinePrivateAttributes();
  assert.equal(attempts,1);
  assert.equal(result.reason,'host-error');
  assert.doesNotMatch(JSON.stringify(result),privateFields);
});
test('missing, unstable or invalid attribute batches never return a partial comparison',async()=>{
  for(const change of [
    f=>delete f.host.sch_PrimitiveAttribute,
    f=>f.host.sch_PrimitiveAttribute.getAll=()=>[],
    f=>f.host.sch_PrimitiveAttribute.getAll=()=>{throw Error('private detail');},
    f=>f.rows.push(attribute('attr1','SecretKey','Secret')),
    f=>delete f.rows[0].getState_Key,
    f=>f.rows[0].getState_Value=()=>undefined,
    f=>f.rows[0].getState_Value=()=>'x'.repeat(131073),
    f=>f.rows[0].getState_Value=()=>{throw Error('private detail');},
    f=>{let n=0;f.rows[0].getState_Value=()=>++n===1?'U1':'SecretChanged';},
    f=>{let n=0;f.host.sch_PrimitiveAttribute.getAll=()=>++n===1?f.rows:f.rows.slice(1);},
    f=>{f.host.sch_PrimitiveAttribute.getAll=()=>{
      f.host.dmt_SelectControl.getCurrentDocumentInfo=()=>undefined;
      return f.rows;
    };}
  ]){
    const fx=attributeFixture();
    change(fx);
    await attributeCheck(fx,'incomplete');
  }
});
test('changing pages during the final attribute digest suppresses the old result',async()=>{
  const fx=attributeFixture();
  let calls=0;
  fx.globals.crypto={subtle:{digest:async(...args)=>{
    if(++calls===3)fx.host.dmt_SelectControl.getCurrentDocumentInfo=()=>undefined;
    return webcrypto.subtle.digest(...args);
  }}};
  await attributeCheck(fx,'incomplete');
  assert.equal(calls,3);
  assert.equal(JSON.parse(fx.messages[0]).reason,'identity-changed');
});
test('attribute count and deadline guards stop before another host read',async()=>{
  let getters=0;
  const large=attributeFixture();
  large.host.sch_PrimitiveAttribute.getAll=()=>Array(32769).fill({getState_PrimitiveId:()=>++getters});
  await attributeCheck(large,'incomplete');
  assert.equal(getters,0);
  let now=0,reads=0;
  const late=pageFixture(undefined,{clock:{now:()=>now}});
  late.host.sys_FileManager.getDocumentSource=()=>pageSource;
  late.host.sch_PrimitiveAttribute={getAll:()=>{reads++;now=30001;return [attribute('attr0','Designator','U1')];}};
  await attributeCheck(late,'incomplete');
  assert.equal(JSON.parse(late.messages[0]).reason,'timeout');
  assert.equal(reads,1);
  assert.equal(late.calls.length,0);
});
async function localCheck(fx,pcb,expected='candidate-checked'){
  const name=pcb?'probeOnlineCheckBoard':'probeOnlineCheckPage';
  const entry=manifest.headerMenus[pcb?'pcb':'schematic'][0].menuItems.find(item=>item.registerFn===name);
  assert.ok(entry);
  const result=await fx.api[entry.registerFn]();
  assert.equal(result.state,expected);
  assert.equal(result.engineering_verified,false);
  assert.equal(fx.messages.length,1);
  assert.deepEqual(JSON.parse(fx.messages[0]),JSON.parse(JSON.stringify(result)));
  assert.doesNotMatch(JSON.stringify([result,fx.messages]),privateFields);
  if(expected==='incomplete'){
    assert.equal(result.summary,undefined);
    return;
  }
  assert.equal(result.side,pcb?'pcb':'page');
  assert.equal(result.common_revision,'unknown');
  assert.equal(result.design_wide_coverage,'unverified');
  assert.equal(result.physical_mapping,'not-run');
  assert.equal(result.source_sha256,result.summary.sha256);
  return JSON.parse(fx.messages[0]).summary;
}
test('local menus disclose only scoped counts and agree with strict two-line CLI on the same host observations',async()=>{
  const lines=[],summaries=[];
  for(const pcb of [null,'pcb']){
    const fx=withTree(pcb,boardTree);
    const summary=await localCheck(fx,pcb);
    assert.equal(summary.sha256,createHash('sha256').update(pcbText).digest('hex'));
    assert.equal(fx.count(),5);
    summaries.push(summary);
    const copy=withTree(pcb,boardTree);
    await (pcb?copy.api.probeOnlinePrivateBoard():copy.api.probeOnlinePrivatePage());
    lines.push(copy.messages[0]);
  }
  const run=checkReceipt(lines.join('\n'),'--require-page-board-lines','--summary');
  assert.equal(run.status,0,run.stderr);
  const out=JSON.parse(run.stdout);
  for(const [index,expected] of [out.schematic,out.pcb].entries())
    for(const [key,value] of Object.entries(expected))assert.deepEqual(summaries[index][key],value,key);
});
test('portable CLI file input preserves strict stdin results and rejects invalid sources',async()=>{
  const lines=[];
  for(const pcb of [null,'pcb']){
    const fx=withTree(pcb,boardTree);
    await (pcb?fx.api.probeOnlinePrivateBoard():fx.api.probeOnlinePrivatePage());
    lines.push(fx.messages[0]);
  }
  const envelope=JSON.parse(lines[1]);
  envelope.enet+=' ';
  const sample=Buffer.from(lines.join('\r\n')+'\r\n');
  const wrongDigest=Buffer.from([lines[0],JSON.stringify(envelope)].join('\n'));
  const invalidUtf8=Buffer.from(sample);
  invalidUtf8[3]=255;
  const oversized=Buffer.alloc(3*1024*1024,32);
  const cli=fileURLToPath(new URL('../../../distributions/eda-online-check.mjs',dir));
  const run=(stdin,args=[])=>{
    const {status,stdout,stderr,error}=spawnSync(process.execPath,
      [cli,...args,'--require-page-board-lines','--summary'],
      {stdio:[stdin??'ignore','pipe','pipe'],windowsHide:true,timeout:5000});
    assert.ifError(error);
    return {status,stdout,stderr};
  };
  const parent=resolve(tmpdir());
  if(process.platform==='win32')assert.equal(parse(parent).root.toLowerCase(),'d:\\','project-env must keep test artifacts on D:');
  const folder=mkdtempSync(join(parent,'online check input '));
  const file=join(folder,'board pair.jsonl');
  const directoryInput=join(folder,'directory.jsonl');
  try {
    mkdirSync(directoryInput);
    for(const [label,raw,status] of [['valid',sample,0],['digest',wrongDigest,1],['utf8',invalidUtf8,1],['limit',oversized,1]]){
      writeFileSync(file,raw);
      const input=openSync(file,'r');
      let viaStdin;
      try{viaStdin=run(input);}finally{closeSync(input);}
      assert.equal(viaStdin.status,status,label);
      const viaFile=run(undefined,['--input-file',file]);
      assert.deepEqual(viaFile,viaStdin,label);
      assert.deepEqual(readFileSync(file),raw,label);
      assert.doesNotMatch(viaFile.stdout.toString()+viaFile.stderr.toString(),privateFields);
    }
    for(const bad of [directoryInput,join(folder,'missing file.jsonl')]){
      const result=run(undefined,['--input-file',bad]);
      assert.equal(result.status,1);
      assert.equal(result.stdout.length,0);
      assert.deepEqual(JSON.parse(result.stderr),{state:'rejected',engineering_verified:false});
      assert.doesNotMatch(result.stderr.toString(),/board pair|directory\.jsonl|missing file|online check input/);
    }
  } finally {
    for(const [remove,path] of [[unlinkSync,file],[rmdirSync,directoryInput]]){
      try{remove(path);}catch(error){if(error.code!=='ENOENT')throw error;}
    }
    rmdirSync(folder);
  }
});

const templateDigest=value=>createHash('sha256').update(value).digest('hex');
const templateLine=(type,id,body,ticket)=>JSON.stringify({type,ticket,id})+'||'+JSON.stringify(body)+'|';

function templateSource(docType,uuid,records,meta={}){
  const head=ticket=>templateLine('DOCHEAD',undefined,{docType,uuid},ticket);
  return [head(1),templateLine('META','META',meta,2),head(3),
    ...records.map(([type,id,body],i)=>templateLine(type,id,body,i+4))].join('\n');
}

function templateStamp(uuid,docType,source,schematic){
  const sizes={uuid,docType,bytes:Buffer.byteLength(source),lines:source.split('\n').length};
  return schematic?{state:'returned',ms:1,type:'string',...sizes}:sizes;
}

async function projectTemplatesFixture(){
  const system='system-library', project='cloud-1';
  const parts=[{i:1,name:'U1',number:'01'},{i:2,name:'H2',number:'1'}].map(part=>({...part,
    uid:'uid-'+part.i,instance:'part-'+part.i,pcbInstance:'pcb-part-'+part.i,subpart:'unit-'+part.i,
    pinName:'SecretPin'+part.i,device:'dev-'+part.i,symbol:'sym-'+part.i,footprint:'template-footprint-'+part.i,
    pcbFootprint:part.i===1?'template-footprint-1':'board-template-footprint-2'}));
  const enet='\uFEFF'+JSON.stringify({...JSON.parse(pcbText.slice(1)),components:Object.fromEntries(parts.map(p=>[p.uid,{
    props:{'Unique ID':p.uid,Designator:p.name,Device:p.device,Symbol:p.symbol,Footprint:p.footprint},
    pinInfoMap:{[p.number]:{number:p.number,net:'SecretNet',name:p.pinName}},
  }]))});
  const page=withTree(null,boardTree), board=withTree('pcb',boardTree);
  page.host.sch_Netlist.getNetlist=board.host.pcb_Net.getNetlist=()=>enet;
  page.host.sch_PrimitiveComponent.getAll=()=>parts.map(p=>({...pageUnit(p.i),getState_Designator:()=>p.name,
    getState_Component:()=>({libraryUuid:system,uuid:p.device}),
    getState_Symbol:()=>({libraryUuid:system,uuid:p.symbol}),
    getState_Footprint:()=>({libraryUuid:system,uuid:p.footprint}),
    getAllPins:()=>[pin(p.instance+'-pin-1',p.number,p.pinName)]}));
  board.host.pcb_PrimitiveComponent.getAll=()=>parts.map(p=>({...boardPart(p.i),
    getState_Designator:()=>p.name,getState_PrimitiveId:()=>p.pcbInstance,
    getState_Component:()=>({libraryUuid:project,uuid:p.device}),
    getState_Footprint:()=>({libraryUuid:project,uuid:p.pcbFootprint}),
    getAllPins:()=>[{...pad(p.pcbInstance+'pad-1',p.number,'SecretNet'),
      getState_ParentComponentPrimitiveId:()=>p.pcbInstance}]}));
  const sourceRows=[['DOCHEAD',undefined,{docType:'SCH_PAGE',uuid:'page-1'}],['META','META',{schematic:'sch'}]];
  const attributes=[];
  for(const p of parts){
    sourceRows.push(['COMPONENT',p.instance,{partId:p.subpart}]);
    for(const [key,value] of Object.entries({Designator:p.name,'Unique ID':p.uid,Device:p.device,Symbol:p.symbol,Footprint:p.footprint})){
      const id='attr-'+attributes.length;
      attributes.push(attribute(id,key,value,p.instance));
      sourceRows.push(['ATTR',id,{parentId:p.instance,key,value}]);
    }
  }
  page.host.sys_FileManager.getDocumentSource=()=>sourceRows.map(([type,id,body])=>templateLine(type,id,body)).join('\n');
  page.host.sch_PrimitiveAttribute={getAll:()=>attributes};
  assert.equal((await page.api.probeOnlinePrivateAttributes()).state,'candidate-checked');
  const capture=page.messages[0], {receipt:pageReceipt,attribute_binding_sha256:binding}=JSON.parse(capture);
  assert.equal((await board.api.probeOnlinePrivateBoard()).state,'board-candidate');
  const archivedBoard=JSON.parse(board.messages[0]);
  const boardReceipt=archivedBoard.receipt;
  // The two strict pair rows belong to the same earlier extension version.
  const pairRows=[{receipt:{...pageReceipt,extension_version:'0.23.0'},enet},
    {...archivedBoard,receipt:{...boardReceipt,extension_version:'0.23.0'}}];
  const observations=parts.flatMap(p=>{
    const symbol=templateSource('SYMBOL',p.symbol,[['PART',p.subpart,{}],['PIN','pin-1',{partId:p.subpart}],
      ['ATTR','name-1',{partId:p.subpart,parentId:'pin-1',key:'Pin Name',value:p.pinName}],
      ['ATTR','number-1',{partId:p.subpart,parentId:'pin-1',key:'Pin Number',value:p.number}]]);
    const footprint=templateSource('FOOTPRINT',p.footprint,[['PAD','pad-1',{num:p.number}]]);
    return [['SYMBOL',p.symbol,symbol],['FOOTPRINT',p.footprint,footprint]].map(([kind,uuid,source])=>{
      const first=templateStamp(uuid,kind,source,true);
      return {designator:p.name,kind,uuid,libraryUuid:'project',first,repeat:{...first},exact:true,source};
    });
  });
  const boardObservations=parts.map((p,i)=>{
    const referenced=i===0;
    const own=referenced?observations[1].source:templateSource('FOOTPRINT',p.pcbFootprint,
      [['PAD','pad-1',{num:p.number}]],{source:p.footprint+'|derived'});
    const first=templateStamp(p.pcbFootprint,'FOOTPRINT',own,false);
    return {requested_uuid:p.pcbFootprint,first,repeat:{...first},exact:true,
      ...(referenced?{source_ref:'/schematic/observations/1/source'}:{source:own})};
  });
  const templates={schema_version:1,kind:'m41-source-project-template-candidates',schematic:{
    kind:'m41-p1-project-library-observation',initial:[project,'page-1',pageReceipt.context.tab_id,1,null],
    before:parts.map(p=>({name:p.name,found:true,symbol:p.symbol,symbolLibrary:system,footprint:p.footprint,
      footprintLibrary:system,expected:true})),
    capabilities:{docFootprints:'function',docSymbols:'undefined',symbolSource:'function',footprintSource:'function'},
    observations,libraries:{system,project:'project'},embedded:{state:'returned',count:0,matched:[]},
    sameContext:true,sameAssociations:true},board:{context:[project,'pcb',boardReceipt.context.tab_id,3,null],
    instances:parts.map(p=>({designator:p.name,found:true,uuid:p.pcbFootprint,libraryUuid:project,matched:true})),
    same_context:true,same_associations:true,returned_records:[2,2],sampling_ms:[1,2],
    api:'LIB_Footprint.getDocumentSource',library_uuid:'project',observations:boardObservations}};
  return {capture,binding,pairRows,templates};
}

test('project template CLI binds two receipts and validates the selected pin and pad locators',async()=>{
  const {capture,binding,pairRows,templates}=await projectTemplatesFixture();
  const parent=resolve(tmpdir());
  if(process.platform==='win32')assert.equal(parse(parent).root.toLowerCase(),'d:\\','project-env must keep test artifacts on D:');
  const folder=mkdtempSync(join(parent,'online templates input '));
  const capturePath=join(folder,'private capture.json'),pairPath=join(folder,'page and board.jsonl');
  const templatePath=join(folder,'project library.json');
  const pairText=rows=>rows.map(row=>JSON.stringify(row)).join('\r\n')+'\r\n';
  const retell=(payload,from,to)=>{
    assert.ok(payload.source.includes(from));
    payload.source=payload.source.replace(from,to);
    for(const observation of [payload.first,payload.repeat]){
      observation.bytes=Buffer.byteLength(payload.source);
      observation.lines=payload.source.split('\n').length;
    }
  };
  const selected=['U1','H2'];
  const mismatch='0'.repeat(64);
  try {
    writeFileSync(capturePath,capture);
    const run=(cli,{pair=pairText(pairRows),template=JSON.stringify(templates),labels=selected,
      expectedBinding=binding,pairSha=templateDigest(pair),templateSha=templateDigest(template),file=false,input=capture}={})=>{
      writeFileSync(pairPath,pair);
      writeFileSync(templatePath,template);
      const args=file?['--input-file',capturePath]:[];
      const result=spawnSync(process.execPath,[cli,...args,'--require-project-templates',expectedBinding,
        pairPath,pairSha,templatePath,templateSha,...labels],{cwd:root,input:file?undefined:input,
        encoding:'utf8',windowsHide:true,timeout:5000});
      assert.ifError(result.error);
      return {status:result.status,stdout:result.stdout,stderr:result.stderr};
    };
    let developerOutput;
    for(const cli of ['adapters/jlceda/build/browser-pins-cli.js','distributions/eda-online-check.mjs']){
      const accepted=run(cli,{file:true});
      assert.equal(accepted.status,0,accepted.stderr);
      assert.equal(accepted.stderr,'');
      assert.deepEqual(run(cli),accepted);
      if(developerOutput===undefined)developerOutput=accepted.stdout;
      else assert.equal(accepted.stdout,developerOutput);
      const result=JSON.parse(accepted.stdout);
      assert.deepEqual([result.kind,result.engineering_gate,result.common_revision,result.physical_mapping,result.engineering_verified],
        ['page-board-template-trace','blocked','unknown','not-run',false]);
      assert.notEqual(result.capture_extension_version,result.paired_extension_version);
      assert.deepEqual(result.templates.summary,{matched_pins:2,matched_pads:2});
      for(const component of result.templates.components){
        assert.deepEqual(component.pads,[{line:4}]);
        assert.deepEqual(component.units.map(unit=>[unit.part_line,unit.pins]),
          [[4,[{line:5,number_line:7,name_line:6}]]]);
      }
      assert.doesNotMatch(accepted.stdout,privateFields);
      assert.doesNotMatch(accepted.stdout,/H2/);
      const rejects=(label,options)=>{
        const bad=run(cli,options);
        assert.deepEqual([bad.status,bad.stdout,JSON.parse(bad.stderr)],
          [1,'',{state:'rejected',engineering_verified:false}],label);
      };
      rejects('title binding',{expectedBinding:mismatch});
      rejects('strict pair digest',{pairSha:mismatch});
      rejects('template digest',{templateSha:mismatch});
      rejects('single designator',{labels:['U1']});
      rejects('duplicate designator',{labels:['U1','U1']});
      rejects('unknown designator',{labels:['U1','H3']});
      rejects('truncated capture',{input:capture.slice(0,-1)});
      rejects('truncated strict pair',{pair:pairText(pairRows.slice(0,1))});
      rejects('truncated template envelope',{template:JSON.stringify(templates).slice(0,-1)});
      const otherPage=structuredClone(pairRows);
      otherPage[0].receipt.context.tab_id='different-tab';
      rejects('different archived page observation',{pair:pairText(otherPage)});
      const otherEnet=structuredClone(pairRows);
      otherEnet[0].enet+='\n';
      Object.assign(otherEnet[0].receipt.schematic_netlist,{bytes:Buffer.byteLength(otherEnet[0].enet),
        sha256:templateDigest(otherEnet[0].enet)});
      rejects('different archived page ENET bytes',{pair:pairText(otherEnet)});
      for(const [label,change] of [
        ['wrong template node',t=>{t.board.context[1]='another-pcb';}],
        ['wrong template designator',t=>{t.schematic.observations[0].designator='H2';}],
        ['wrong pin owner',t=>retell(t.schematic.observations[0],'"parentId":"pin-1"','"parentId":"another-pin"')],
        ['wrong part owner',t=>retell(t.schematic.observations[0],'"partId":"unit-1"','"partId":"unit-2"')],
        ['wrong pin name',t=>retell(t.schematic.observations[0],'"value":"SecretPin1"','"value":"SecretPin2"')],
        ['wrong pad owner',t=>retell(t.board.observations[1],'"id":"pad-1"','"id":"pad-2"')],
        ['wrong pad number',t=>retell(t.board.observations[1],'"num":"1"','"num":"01"')],
        ['wrong pointer target',t=>{t.board.observations[0].source_ref='/schematic/observations/3/source';}],
        ['arbitrary pointer',t=>{t.board.observations[0].source_ref='/board/observations/1/source';}],
        ['same footprint UUID with conflicting META',t=>{
          const observation=t.board.observations[0];
          delete observation.source_ref;
          observation.source=t.schematic.observations[1].source;
          retell(observation,'"id":"META"}||{}|','"id":"META"}||{"title":"conflicting"}|');
        }],
        ['changed second DOCHEAD',t=>retell(t.schematic.observations[0],
          '"ticket":3}||{"docType":"SYMBOL","uuid":"sym-1"}',
          '"ticket":3}||{"docType":"SYMBOL","uuid":"sym-2"}')],
        ['truncated template row',t=>retell(t.schematic.observations[0],'"value":"01"}|','"value":"01"')],
      ]){
        const template=structuredClone(templates);
        change(template);
        rejects(label,{template:JSON.stringify(template)});
      }
    }
    assert.equal(readFileSync(capturePath,'utf8'),capture);
  } finally {
    for(const path of [capturePath,pairPath,templatePath]){
      try{unlinkSync(path);}catch(error){if(error.code!=='ENOENT')throw error;}
    }
    rmdirSync(folder);
  }
});

test('local page summary distinguishes missing components, multi-unit numbers, pin names and marked connections',async()=>{
  const doc=JSON.parse(pcbText.slice(1)), item=doc.components['uid-1'];
  Object.assign(item.props,{Device:'dev-1',Footprint:'other'});
  item.pinInfoMap['1']={number:'1',net:'',name:'SecretPin'};
  item.pinInfoMap['2']={number:'2',net:'',name:'SecretExtra'};
  doc.components.other={props:{'Unique ID':'other',Designator:'R3'},pinInfoMap:item.pinInfoMap};
  const a=pageUnit(1,1,'SecretPin');
  const b={...pageUnit(2),getState_UniqueId:a.getState_UniqueId,getState_Designator:a.getState_Designator,
    getState_Footprint:()=>undefined,getAllPins:()=>[pin('a','01','SecretDifferent',true),pin('b','3','SecretMissing')]};
  const fx=pageFixture(()=>[a,b,pageUnit(3)]);
  fx.host.sch_Netlist.getNetlist=()=>JSON.stringify(doc);
  const c=await localCheck(fx,false);
  assert.deepEqual([c.missing_in_enet,c.enet_only,c.enet_numbers_missing_on_page,c.pins_missing_in_enet,
    c.matching_names,c.different_names,c.marked_with_named_net],[1,1,1,1,1,1,1]);
  assert.deepEqual(c.device,{'equal-uuid':2});
  assert.deepEqual(c.footprint,{'different-uuid':1,unknown:1});
  assert.deepEqual(c.symbol,{unknown:2});
  const {positions,提示}=JSON.parse(fx.messages[0]);
  assert.match(提示,/脚名不同 1/);
  assert.deepEqual(positions.sample[0],{instance:1,terminal:1,reason:'网表缺脚'});
  assert.equal(positions.truncated,false);
});
test('local PCB summary distinguishes repeated same-number pads, empty sides, unreported and missing',async()=>{
  const doc=JSON.parse(pcbText.slice(1));
  doc.components['uid-1'].pinInfoMap['1']={number:'1',net:'',name:'SecretPin'};
  const fx=boardFixture(()=>[{...boardPart(1),getAllPins:()=>[pad('a','01','X<&>'),pad('b','01','SecretNet'),
    pad('c','01',''),pad('d','01'),pad('e','1','SecretOther'),pad('f','1',''),pad('g','2','')]},boardPart(2)]);
  fx.host.pcb_Net={getNetlist:()=>JSON.stringify(doc)};
  const c=await localCheck(fx,true);
  assert.deepEqual([c.missing_in_enet,c.enet_only,c.enet_numbers_missing_on_board],[1,0,0]);
  assert.deepEqual(c.pads,{same_named:1,different_named:1,empty_pad:1,unreported:1,empty_enet:1,both_empty:1,missing:1});
  const {positions,提示}=JSON.parse(fx.messages[0]);
  assert.match(提示,/焊盘异网 1，网名未报告 1/);
  assert.deepEqual(positions.sample[0],{instance:0,terminal:1,reason:'网名不同'});
});
test('local check bounds the position sample without clipping counts and requires a dialog',async()=>{
  const fx=boardFixture(()=>[{...boardPart(1),getAllPins:()=>Array.from({length:15},(_,i)=>pad('x'+i,'01','Secret'))}]);
  fx.host.pcb_Net={getNetlist:()=>pcbText};
  assert.equal((await localCheck(fx,true)).pads.different_named,15);
  const {positions}=JSON.parse(fx.messages[0]);
  assert.equal(positions.total,17);
  assert.equal(positions.truncated,true);
  assert.equal(positions.sample.length,12);
  for(const pcb of [null,'pcb'])for(const dialog of [undefined,{showInformationMessage:()=>{throw Error('Secret');}}]){
    const input=withTree(pcb,boardTree);
    input.host.sys_Dialog=dialog;
    const result=await (pcb?input.api.probeOnlineCheckBoard():input.api.probeOnlineCheckPage());
    if(!dialog)assert.equal(input.count(),0);
    assert.equal(result.state,'incomplete');
    assert.doesNotMatch(JSON.stringify(result),privateFields);
  }
});
for(const [pcb,net] of [[null,'sch_Netlist'],['pcb','pcb_Net']]){
  test(net+' local check rejects ambiguous, malformed or stale inputs without disclosing host data',async()=>{
    for(const text of [pcbText.replace('{','{"\\u0076ersion":"2.0.0",'),pcbText.replace('2.0.0','1.0.0'),
      pcbText.replace('cloud-1','other'),pcbText.replace('uid-1','SecretWrong'),pcbText.replace('U1','SecretU'),
      pcbText.replace('私有','\\ud800'),pcbText.slice(0,-1),pcbText.replace('{','{"unsafe":9007199254740993,'),
      pcbText.replace('{','{"deep":'+'['.repeat(49)+']'.repeat(49)+','),'identity','changed']){
      const fx=withTree(pcb,i=>text==='identity'&&i===5?{uuid:'other'}:boardTree());
      let n=0;
      fx.host[net].getNetlist=()=>text==='changed'?(++n===1?pcbText:pcbText+' '):text==='identity'?pcbText:text;
      await localCheck(fx,pcb,'incomplete');
    }
    const drift=pcb?boardFixture(i=>[boardPart(1,1,'Secret'+i)]):pageFixture(i=>[pageUnit(1,1,'Secret'+i)]);
    drift.host[net]={getNetlist:()=>pcbText};
    await localCheck(drift,pcb,'incomplete');
  });
}
for(const [pcb,fn,net,mode] of [
  [null,'probeOnlinePrivatePage','sch_Netlist','--require-sch-enet'],
  ['pcb','probeOnlinePrivateBoard','pcb_Net','--require-pcb-enet']
]){
  test(fn+' releases no private text on netlist drift, final identity drift or oversized escaped output',async()=>{
    for(const fail of ['netlist','identity','escape','utf8']){
      const fx=withTree(pcb,i=>i===5&&fail==='identity'?{uuid:'other'}:boardTree());
      const extra=fail==='escape'?'<'.repeat(180000):fail==='utf8'?'界'.repeat(349400):'';
      const text=pcbText.replace('私有','私有'+extra);
      assert.ok(Buffer.byteLength(text)<1024*1024);
      let reads=0;
      fx.host[net].getNetlist=()=>++reads===2&&fail==='netlist'?text+' ':text;
      const result=await fx.api[fn]();
      assert.equal(reads,2);
      assert.equal(result.state,'incomplete',fail);
      assert.equal(fx.messages.length,1);
      assert.deepEqual(JSON.parse(fx.messages[0]),JSON.parse(JSON.stringify(result)));
      assert.doesNotMatch(fx.messages[0],/私有|pinInfoMap|cloud-1|uid-1|BoardMain|"enet"|"receipt"/);
    }
  });
  test(fn+' fails closed if the private dialog is missing or throws',async()=>{
    for(const dialog of [undefined,{showInformationMessage:message=>{throw Error(message);}}]){
      const fx=withTree(pcb,boardTree);
      fx.host.sys_Dialog=dialog;
      const result=await fx.api[fn]();
      if(!dialog)assert.equal(fx.count(),0);
      assert.equal(result.state,'incomplete');
      assert.doesNotMatch(JSON.stringify(result),/私有|pinInfoMap|cloud-1|uid-1|BoardMain/);
    }
  });
  test(fn+' shows one direct strict CLI input, keeps the return and subsequent summary free of raw text',async()=>{
    const entry=manifest.headerMenus[pcb?'pcb':'schematic'][0].menuItems.find(item=>item.registerFn===fn);
    assert.ok(entry);
    assert.match(entry.title,/私有网表/);
    const fx=withTree(pcb,boardTree);
    const enet=pcbText.replace('{','{\r\n\t').replace('私有','私有\u2028行\u2029尾')+'\n';
    const formats=[];
    fx.host[net].getNetlist=format=>{formats.push(format);return enet;};
    const result=await fx.api[entry.registerFn]();
    assert.deepEqual(formats,['JLCEDA','JLCEDA']);
    assert.equal(fx.count(),5);
    assert.equal(fx.messages.length,1);
    const message=fx.messages[0];
    assert.doesNotMatch(message,/[<>&\r\n\u2028\u2029]|private detail|BoardOther/);
    assert.deepEqual(JSON.parse(message),{receipt:JSON.parse(JSON.stringify(result)),enet});
    assert.doesNotMatch(JSON.stringify(result),/私有|pinInfoMap|"enet"/);
    const checked=checkReceipt(message,mode);
    assert.equal(checked.status,0,checked.stderr);
    assert.equal(JSON.parse(checked.stdout).engineering_verified,false);
    assert.doesNotMatch(checked.stdout,/私有|pinInfoMap|cloud-1|uid-1|BoardMain/);
    await fx.run();
    assert.equal(fx.messages.length,2);
    assert.deepEqual(JSON.parse(fx.messages[1]),JSON.parse(message).receipt);
  });
}
test('paired menus sample only the active board link and produce a strict CLI pair',async()=>{
  const data={};
  for(const pcb of [null,'pcb']){
    const fx=withTree(pcb,i=>{
      const tree=boardTree();
      if(i%2){tree.data[0].schematic.page.reverse();tree.data.reverse();}
      return tree;
    });
    const result=await fx.run();
    assert.equal(fx.count(),5);
    const receipt=JSON.parse(fx.messages[0]);
    assert.deepEqual(receipt.board_link,{board_name:'BoardMain',board_id:null,schematic_id:'sch',
      pcb_id:'pcb',page_ids:['page-1','page-2']});
    assert.doesNotMatch(fx.messages[0],/BoardOther|loose|private detail|titleBlockData|other-pcb/);
    assert.equal(result.extension_version,manifest.version);
    data[pcb?'board':'page']=receipt;
  }
  const run=board=>checkReceipt(JSON.stringify({...data,board,schematic_enet:pcbText,pcb_enet:pcbText}),'--require-page-board-enets');
  const ok=run(data.board);
  assert.equal(ok.status,0,ok.stderr);
  assert.equal(JSON.parse(ok.stdout).board_link,'matching-observations');
  assert.doesNotMatch(ok.stdout,/BoardMain|page-2|cloud-1/);
  for(const value of [undefined,null]){
    const tree=boardTree();
    tree.data[1].pcb=value;
    assert.equal((await withTree(null,()=>tree).run()).board_link.pcb_id,'pcb');
    tree.data[0].pcb=value;
    assert.equal((await withTree(null,()=>tree).run()).board_link,null);
  }
  const other=await withTree('other-pcb',boardTree).run();
  assert.equal(other.board_link.board_id,'board-id');
  assert.equal(run(other).status,1);
  const loose=await withTree('loose',boardTree).run();
  assert.equal(loose.board_link,null);
  assert.equal(checkReceipt(JSON.stringify(loose)).status,0);
  assert.equal(run(loose).status,1);
});
test('boardless schematics and PCBs preserve the board link only for board documents',async()=>{
  for(const pcb of [null,'pcb','loose']){
    const fx=withTree(pcb,boardlessTree);
    const result=await fx.run();
    assert.equal(result.state,pcb?'board-candidate':'page-candidate');
    assert.equal(result.board_link?.pcb_id,pcb==='loose'?undefined:'pcb');
    assert.doesNotMatch(fx.messages[0],/loose-sch|loose-page/);
  }
  const loose=withTree(null,()=>{const tree=boardlessTree();tree.data[4].parentBoardName='';return tree;});
  const doc=loose.host.dmt_SelectControl;
  const read=doc.getCurrentDocumentInfo;
  doc.getCurrentDocumentInfo=()=>({...read(),uuid:'loose-page'});
  const result=await loose.run();
  assert.equal(result.state,'page-candidate');
  assert.equal(result.board_link,null);
});
test('malformed boardless documents and duplicate boardless IDs block netlist reads',async()=>{
  for(const pcb of [null,'pcb']){
    for(const change of [
      (_pcb,sch)=>{sch.parentProjectUuid='foreign';},
      (_pcb,sch)=>{sch.parentBoardName='BoardMain';},
      (_pcb,sch)=>{sch.page=[];},
      (_pcb,sch)=>{sch.page[0].parentSchematicUuid='sch';},
      (_pcb,sch)=>{sch.page[0].uuid='page-1';},
      (_pcb,sch)=>{sch.uuid='sch';},
      pcb=>{pcb.uuid='pcb';},
      pcb=>{pcb.parentBoardName='BoardMain';},
    ]){
      const fx=withTree(pcb,()=>{
        const tree=boardlessTree();
        change(...tree.data.slice(3));
        return tree;
      });
      let netReads=0;
      (pcb?fx.host.pcb_Net:fx.host.sch_Netlist).getNetlist=()=>{netReads++;return pcbText;};
      assert.equal((await fx.run()).reason,'host-error');
      assert.equal(netReads,0);
    }
  }
});
test('paired menus reject duplicate, invalid or changing tree observations without releasing a partial batch',async()=>{
  for(const pcb of [null,'pcb']){
    for(const mutate of [
      ([a,b])=>{b.name=a.name;b.schematic.parentBoardName=b.pcb.parentBoardName=a.name;},
      ([a,b])=>{b.pcb.uuid=a.pcb.uuid;},([a,b])=>{b.schematic.page[0].uuid='page-1';},
      ([a,b])=>{a.uuid=b.uuid;},([a])=>{a.parentProjectUuid='other';},
      ([a])=>{delete a.schematic.page[0].parentSchematicUuid;},([a])=>{a.pcb.parentBoardName='';},
      ([a])=>{a.schematic.parentBoardName='other';},([a])=>{a.schematic.page=[];},
      ([a])=>{a.schematic.page.length=4097;},([a])=>{a.uuid='added';},
      ([a])=>{a.schematic.page[0].uuid='changed';},rows=>{rows.length=0;}
    ]){
      const tree=boardTree();
      const fx=withTree(pcb,i=>{if(i===5)mutate(tree.data);return tree;});
      assert.equal((await fx.run()).state,'incomplete');
      assert.doesNotMatch(fx.messages[0],/BoardMain|page-1|cloud-1|board_link|items/);
    }
    for(const at of [1,2,3,4,5]){
      const fx=withTree(pcb,i=>i===at?{uuid:'cloud-1'}:boardTree());
      assert.equal((await fx.run()).state,'incomplete');
    }
  }
  const fx=withTree('pcb',boardTree);
  const get=fx.host.dmt_Pcb.getCurrentPcbInfo;
  fx.host.dmt_Pcb.getCurrentPcbInfo=()=>({...get(),parentBoardName:'BoardOther'});
  assert.equal((await fx.run()).state,'incomplete');
});

// Switch documents on a single host without replacing the extension's VM.
function stagedFixture(){
  let now=0,reads=0;
  // The last millisecond of a staged read must not depend on real digest latency.
  const pending=new Set();
  const clock={now:()=>now,setTimeout(callback,ms){
    const timer={at:now+ms,callback};
    pending.add(timer);
    return timer;
  },clearTimeout:timer=>pending.delete(timer)};
  function advance(ms){
    now+=ms;
    for(const timer of pending)if(timer.at<=now){
      pending.delete(timer);
      timer.callback();
    }
  }
  const fx=pageFixture(()=>[{...pageUnit(1),getAllPins:()=>[pin()]}],{clock});
  const {host}=fx,tree={...boardTree(),lastModifiedAt:'SecretTime'};
  host.dmt_Project.getCurrentProjectInfo=()=>tree;
  function board(project='cloud-1'){
    const parentProjectUuid=project;
    host.dmt_Project.getCurrentProjectInfo=()=>JSON.parse(JSON.stringify(tree).replaceAll('cloud-1',project));
    host.dmt_SelectControl.getCurrentDocumentInfo=()=>({parentProjectUuid,documentType:3,uuid:'pcb',tabId:'tab'});
    host.dmt_Pcb={getCurrentPcbInfo:()=>({parentProjectUuid,itemType:'PCB',uuid:'pcb'})};
    host.pcb_PrimitiveComponent={getAll:()=>[boardPart(1,2)]};
    host.pcb_Net={getNetlist:()=>{reads++;return pcbText.replace('cloud-1',project).replace('X<&>','SecretNet');}};
  }
  return {...fx,tree,board,advance,netReads:()=>reads};
}

function serialFixture({wrongBoard=false,wrongTab=false,activationFails=false,
  waitTimesOut=false,restoreFails=false,restoreLies=false}={}){
  const fx=stagedFixture(),{host}=fx;
  const calls=[];
  let focus='tab-1';
  host.dmt_SelectControl.getCurrentDocumentInfo=()=>{
    calls.push(['context',focus]);
    return focus==='tab-1'
      ? {parentProjectUuid:'cloud-1',documentType:1,uuid:'page-1',tabId:focus}
      : {parentProjectUuid:'cloud-1',documentType:3,uuid:wrongBoard?'other-pcb':'pcb',
          tabId:wrongTab?'wrong-tab':focus};
  };
  host.dmt_EditorControl={
    async openDocument(uuid){
      calls.push(['open',uuid]);
      focus='editor-pcb-tab';
      return focus;
    },
    async activateDocument(tab){
      calls.push(['activate',tab]);
      if(tab==='tab-1'&&(restoreFails||restoreLies))return !restoreFails;
      if(tab==='editor-pcb-tab'&&activationFails)return false;
      focus=tab;
      return true;
    },
    async waitForDocumentReady(tab,ms){
      calls.push(['wait',tab,ms]);
      if(tab==='editor-pcb-tab'&&waitTimesOut)fx.advance(120001);
      return true;
    },
  };
  host.dmt_Pcb={getCurrentPcbInfo:()=>({parentProjectUuid:'cloud-1',itemType:'PCB',uuid:wrongBoard?'other-pcb':'pcb'})};
  host.pcb_PrimitiveComponent={getAll(){
    calls.push(['parts',focus]);
    return [boardPart(1,2)];
  }};
  host.sch_Netlist.getNetlist=format=>{
    calls.push(['sch-enet',focus,format]);
    return pcbText;
  };
  host.pcb_Net={getNetlist(format){
    calls.push(['pcb-enet',focus,format]);
    return pcbText.replace('X<&>','SecretNet');
  }};
  host.sys_Dialog={showInformationMessage(message){
    calls.push(['dialog',focus]);
    fx.messages.push(message);
  }};
  return {...fx,trace:calls,focus:()=>focus};
}

test('serial schematic menu captures both sides in order, restores focus and returns the existing strict summary',async()=>{
  const menu=manifest.headerMenus.schematic[0].menuItems;
  assert.equal(menu.filter(item=>item.registerFn==='probeOnlineSerialBoard').length,1);
  for(const command of ['probeOnlineStagePage','probeOnlinePrivatePage','probeOnlinePairedPage'])
    assert.ok(menu.some(item=>item.registerFn===command));
  const fx=serialFixture();
  const pending=fx.api.probeOnlineSerialBoard();
  assert.equal((await fx.api.probeOnlineContext()).reason,'busy');
  const result=await pending;
  assert.equal(result.state,'candidate-checked');
  assert.equal(result.kind,'page-board-summary');
  assert.equal(result.focus_restored,true);
  assert.equal(result.enets_checked,true);
  assert.equal(result.common_revision,'unknown');
  assert.equal(result.physical_mapping,'not-run');
  assert.equal(result.engineering_verified,false);
  const important=new Set(['sch-enet','open','activate','pcb-enet','parts','dialog']);
  assert.deepEqual(fx.trace.filter(([step])=>important.has(step)),[
    ['sch-enet','tab-1','JLCEDA'],['sch-enet','tab-1','JLCEDA'],['open','pcb'],
    ['activate','editor-pcb-tab'],['pcb-enet','editor-pcb-tab','JLCEDA'],['parts','editor-pcb-tab'],
    ['parts','editor-pcb-tab'],['pcb-enet','editor-pcb-tab','JLCEDA'],['activate','tab-1'],['dialog','tab-1'],
  ]);
  const activation=fx.trace.findIndex(row=>row[0]==='activate');
  const firstRead=fx.trace.findIndex(row=>row[0]==='pcb-enet');
  assert.ok(fx.trace.slice(activation+1,firstRead).some(row=>row[0]==='wait'&&row[1]==='editor-pcb-tab'&&row[2]===6000));
  const restoration=fx.trace.findLastIndex(row=>row[0]==='activate');
  assert.ok(fx.trace.slice(restoration+1,-1).some(row=>row[0]==='context'&&row[1]==='tab-1'));
  assert.deepEqual(JSON.parse(fx.messages.at(-1)),JSON.parse(JSON.stringify(result)));
  assert.doesNotMatch(JSON.stringify([result,fx.messages.at(-1)]),privateFields);

  const copy=serialFixture();
  await copy.api.probeOnlinePrivatePage();
  await copy.host.dmt_EditorControl.openDocument('pcb');
  await copy.api.probeOnlinePrivateBoard();
  const cli=checkReceipt(copy.messages.join('\n'),'--require-page-board-lines','--summary');
  assert.equal(cli.status,0,cli.stderr);
  const {提示,focus_restored,...summary}=JSON.parse(JSON.stringify(result));
  assert.deepEqual(summary,JSON.parse(cli.stdout));
  const historical=copy.messages.map(message=>{
    const envelope=JSON.parse(message);
    assert.deepEqual(Object.keys(envelope).sort(),['enet','receipt']);
    assert.equal(envelope.receipt.focus_restored,undefined);
    envelope.receipt.extension_version='0.23.0';
    return JSON.stringify(envelope);
  });
  const legacy=checkReceipt(historical.join('\n'),'--require-page-board-lines','--summary');
  assert.equal(legacy.status,0,legacy.stderr);
  const omitReceiptDigests=({page_sha256,board_sha256,...rest})=>rest;
  assert.deepEqual(omitReceiptDigests(JSON.parse(legacy.stdout)),omitReceiptDigests(summary));
});

test('serial schematic menu rejects a wrong PCB or tab without sampling it or taking focus away',async()=>{
  for(const fault of ['wrongBoard','wrongTab']){
    const fx=serialFixture({[fault]:true});
    const result=await fx.api.probeOnlineSerialBoard();
    assert.equal(result.state,'incomplete',fault);
    assert.equal(result.reason,'identity-conflict',fault);
    assert.equal(result.focus_restored,false,fault);
    assert.equal(fx.trace.some(([step])=>step==='activate'||step==='pcb-enet'||step==='parts'),false,fault);
    assert.doesNotMatch(JSON.stringify([result,fx.messages]),privateFields);
  }
});

test('serial schematic menu restores focus after activation or readiness failure on the expected PCB',async()=>{
  for(const [fault,reason] of [['activationFails','host-error'],['waitTimesOut','timeout']]){
    const fx=serialFixture({[fault]:true});
    const result=await fx.api.probeOnlineSerialBoard();
    assert.equal(result.state,'incomplete',fault);
    assert.equal(result.reason,reason,fault);
    assert.equal(result.focus_restored,true,fault);
    assert.equal(fx.focus(),'tab-1',fault);
    assert.equal(fx.trace.some(([step])=>step==='pcb-enet'||step==='parts'),false,fault);
    assert.ok(fx.trace.some(([step,tab])=>step==='activate'&&tab==='tab-1'),fault);
    assert.doesNotMatch(JSON.stringify([result,fx.messages]),privateFields);
  }
});

test('serial schematic menu marks focus unknown after a timed-out activation still pending on the host',async()=>{
  const fx=serialFixture();
  const editor=fx.host.dmt_EditorControl;
  const activate=editor.activateDocument;
  let originalRestoreAttempts=0,releaseActivation;
  editor.activateDocument=tab=>{
    if(tab==='tab-1'){
      originalRestoreAttempts++;
      return activate(tab);
    }
    return new Promise(resolve=>{
      releaseActivation=resolve;
      queueMicrotask(()=>fx.advance(120001));
    });
  };
  const result=await fx.api.probeOnlineSerialBoard();
  assert.equal(result.state,'incomplete');
  assert.equal(result.reason,'timeout');
  assert.equal(result.focus_restored,null);
  assert.equal(originalRestoreAttempts,0);
  assert.equal(fx.trace.some(([step])=>step==='wait'||step==='pcb-enet'||step==='parts'),false);
  assert.equal((await fx.api.probeOnlineSerialBoard()).reason,'busy');
  assert.equal(fx.trace.filter(([step])=>step==='open').length,1);
  assert.doesNotMatch(JSON.stringify([result,fx.messages]),privateFields);
  releaseActivation(true);
  await new Promise(resolve=>setImmediate(resolve));
  await activate('tab-1');
  assert.equal((await fx.api.probeOnlineContext()).state,'context-candidate');
});

test('serial schematic menu suppresses a completed capture when restoration fails or its claimed focus does not read back',async()=>{
  for(const fault of ['restoreFails','restoreLies']){
    const fx=serialFixture({[fault]:true});
    const result=await fx.api.probeOnlineSerialBoard();
    assert.equal(fx.trace.filter(([step])=>step==='pcb-enet').length,2,fault);
    assert.equal(result.state,'incomplete',fault);
    assert.equal(result.reason,'focus-not-restored',fault);
    assert.equal(result.focus_restored,false,fault);
    assert.equal(result.matched_components,undefined,fault);
    assert.doesNotMatch(JSON.stringify([result,fx.messages]),privateFields);
  }
});

test('page staging and board comparison yield only the strict CLI summary and consume the page once',async()=>{
  const stage=manifest.headerMenus.schematic[0].menuItems[7].registerFn;
  const compare=manifest.headerMenus.pcb[0].menuItems.find(item=>item.id==='edaProbeOnlineCompareBoard')?.registerFn;
  assert.equal(stage,'probeOnlineStagePage');
  assert.equal(compare,'probeOnlineCompareBoard');
  const copy=stagedFixture();
  await copy.api.probeOnlinePrivatePage();
  copy.board();
  await copy.api.probeOnlinePrivateBoard();
  const cli=checkReceipt(copy.messages.join('\n'),'--require-page-board-lines','--summary');
  assert.equal(cli.status,0,cli.stderr);
  const fx=stagedFixture(),ready=await fx.api[stage]();
  assert.equal(ready.state,'page-staged');
  fx.advance(119999);
  fx.board();
  const result=await fx.api[compare]();
  assert.equal(result.state,'candidate-checked');
  assert.equal(result.kind,'page-board-summary');
  assert.equal(result.multiple_pads,1);
  assert.equal(result.enet_nets['different-named'],1);
  assert.equal(result.engineering_verified,false);
  assert.equal(fx.messages.length,2);
  assert.deepEqual(JSON.parse(fx.messages[1]),JSON.parse(JSON.stringify(result)));
  assert.doesNotMatch(JSON.stringify([ready,result,fx.messages]),privateFields);
  const {提示,...summary}=JSON.parse(fx.messages[1]);
  assert.match(提示,/[\u4e00-\u9fff]/u);
  assert.deepEqual(summary,JSON.parse(cli.stdout));
  assert.equal((await fx.api[compare]()).state,'incomplete');
  assert.equal(fx.netReads(),2);
});
test('staged page cannot cross an extension instance, expiry, an intervening menu or a failed restage',async()=>{
  for(const reason of ['fresh','expired','intervening','missing-link','bad-enet','dialog']){
    const fx=stagedFixture();
    assert.equal((await fx.api.probeOnlineStagePage()).state,'page-staged');
    if(reason==='expired')fx.advance(120000);
    if(reason==='intervening')await fx.api.probeOnlineContext();
    if(['missing-link','bad-enet','dialog'].includes(reason)){
      const dialog=fx.host.sys_Dialog;
      if(reason==='missing-link')delete fx.tree.data[0].pcb;
      if(reason==='bad-enet')fx.host.sch_Netlist.getNetlist=()=>pcbText.replace('2.0.0','1.0.0');
      if(reason==='dialog')fx.host.sys_Dialog={showInformationMessage(){throw Error('Secret');}};
      const failed=await fx.api.probeOnlineStagePage();
      assert.equal(failed.state,'incomplete',reason);
      assert.doesNotMatch(JSON.stringify([failed,fx.messages]),privateFields);
      fx.host.sys_Dialog=dialog;
      fx.tree.data[0].pcb=boardTree().data[0].pcb;
    }
    const current=reason==='fresh'?stagedFixture():fx;
    current.board();
    assert.equal((await current.api.probeOnlineCompareBoard()).state,'incomplete',reason);
    assert.equal(current.netReads(),0,reason);
    if(reason==='fresh')await fx.api.probeOnlineContext();
  }
});
test('the staged timer also interrupts a pending read that never resolves', {timeout:5000},async()=>{
  const fx=stagedFixture();
  assert.equal((await fx.api.probeOnlineStagePage()).state,'page-staged');
  fx.advance(119999);
  fx.board();
  fx.host.pcb_Net.getNetlist=()=>new Promise(()=>queueMicrotask(()=>fx.advance(1)));
  assert.equal((await fx.api.probeOnlineCompareBoard()).reason,'timeout');
  assert.equal((await fx.api.probeOnlineCompareBoard()).reason,'page-unavailable');
  assert.doesNotMatch(JSON.stringify(fx.messages),privateFields);
});
test('expiry during a PCB read consumes the page and suppresses the summary',async()=>{
  const fx=stagedFixture();
  assert.equal((await fx.api.probeOnlineStagePage()).state,'page-staged');
  fx.advance(119999);
  fx.board();
  const read=fx.host.pcb_Net.getNetlist;
  fx.host.pcb_Net.getNetlist=()=>{fx.advance(1);return read();};
  assert.equal((await fx.api.probeOnlineCompareBoard()).reason,'timeout');
  assert.equal((await fx.api.probeOnlineCompareBoard()).reason,'page-unavailable');
  assert.equal(fx.netReads(),1);
  assert.doesNotMatch(JSON.stringify(fx.messages),privateFields);
});
test('cross-project, changed tree, changed timestamp, conflicting identity and failed PCB reads consume the page',async()=>{
  for(const reason of ['project','tree','modified','conflict','host']){
    const fx=stagedFixture();
    assert.equal((await fx.api.probeOnlineStagePage()).state,'page-staged');
    fx.board(reason==='project'?'SecretOther':'cloud-1');
    if(reason==='tree')fx.tree.data[0].schematic.page.pop();
    if(reason==='modified')fx.tree.lastModifiedAt='SecretLater';
    if(reason==='conflict'){
      // Each side agrees with its own ENET, but one UID has two designators.
      fx.host.pcb_PrimitiveComponent.getAll=()=>[{...boardPart(1),getState_Designator:()=>'SecretU'}];
      fx.host.pcb_Net.getNetlist=()=>pcbText.replace('U1','SecretU');
    }
    if(reason==='host')fx.host.pcb_Net.getNetlist=()=>{throw Error('Secret');};
    const result=await fx.api.probeOnlineCompareBoard();
    assert.equal(result.state,'incomplete',reason);
    assert.doesNotMatch(JSON.stringify([result,fx.messages]),privateFields);
    Object.assign(fx.tree,boardTree(),{lastModifiedAt:'SecretTime'});
    fx.board();
    const before=fx.netReads();
    if(['project','tree','modified'].includes(reason))assert.equal(before,0,reason);
    assert.equal((await fx.api.probeOnlineCompareBoard()).state,'incomplete',reason);
    assert.equal(fx.netReads(),before,reason);
  }
});
