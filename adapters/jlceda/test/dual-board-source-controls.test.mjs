import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {existsSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {prepareDualBoardSourceControls} from '../build/dual-board-source-controls.js';
import {captureSourceBoundEnetScopes} from '../build/source-bound-enet-scope-capture.js';

const head = (type, uuid) => row('DOCHEAD', null, {docType:type,uuid,client:'test-fixture'});
const row = (type, id, data) => JSON.stringify({type,...(id === null ? {} : {id,ticket:1})}) + '||' + JSON.stringify(data) + '|\n';
const attr = (id, parentId, key, value) => row('ATTR',id,{parentId,key,value});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const manifestName = 'Control.eprj3';
const kernel = fileURLToPath(new URL('../../../.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe',import.meta.url));
function evaluate(request) {
  const response = spawnSync(kernel,[],{input:JSON.stringify(request),encoding:'utf8',timeout:15_000,maxBuffer:16*1024*1024,windowsHide:true});
  assert.equal(response.error,undefined);
  assert.equal(response.status,0,response.stderr);
  assert.equal(response.stderr,'');
  return JSON.parse(response.stdout);
}

// Independent hand-authored atom fixture: each of two resistor symbols has
// pin 01 at y=0 and pin 2 at y=20. The two named lines join like-numbered
// pins; the PCB declares the very same nets on its four template pads.
// The records exercise the folder parser, not importability in the EDA host.
function fixture({sharedDesignators=false,wrongPadNet=false,omittedPad=false,missingPinNumber=false,diagonal=false}={}) {
  const profile={boards:{},schematics:{},sheets:{},pcbs:{},panels:{}};
  const files=new Map();
  const boards=[];
  for (const [i,prefix] of ['Alpha','Beta'].entries()) {
    const [board,schematic,page,pcb,symbol,footprint,device]=Array.from({length:7},(_,j)=>
      (i*16+j+1).toString(16).padStart(j===3 ? 16 : 32,'0'));
    boards.push({board,page,pcb});
    const title=`${prefix}Board`, name=`${prefix}Schematic`;
    profile.boards[board]={uuid:board,title};
    profile.schematics[schematic]={uuid:schematic,name,board};
    profile.sheets[page]={uuid:page,title:'Page',schematic_uuid:schematic};
    profile.pcbs[pcb]={uuid:pcb,title,board,parent_uuid:''};
    const numbers=['01','2'];
    let sch=head('SYMBOL',symbol)+row('PART','part',{});
    const deviceBytes=head('DEVICE',device)+row('META','META',{attributes:{Footprint:footprint,Symbol:symbol}});
    let layout=head('FOOTPRINT',footprint);
    for (const [j,number] of numbers.entries()) {
      sch+=row('PIN',`pin${j}`,{partId:'part',x:0,y:j*20});
      if (!(missingPinNumber&&i===1&&j===1)) sch+=attr(`pn${j}`,`pin${j}`,'Pin Number',number);
      sch+=attr(`pname${j}`,`pin${j}`,'Pin Name',number);
      layout+=row('PAD',`pad${j}`,{num:number,centerX:0,centerY:j*20});
    }
    sch+=deviceBytes+head('SCH_PAGE',page)+row('META','META',{title:'Page',schematic});
    layout+=deviceBytes+head('PCB',pcb)+row('META','META',{title,board,parent:''});
    for (const j of [0,1]) {
      const id=`inst${j}`,uid=`${prefix}-${j}`,ref=`R${(sharedDesignators ? 0 : i*2)+j+1}`;
      const identity=attr(`uid${j}`,id,'Unique ID',uid)+attr(`des${j}`,id,'Designator',ref)+
        attr(`dev${j}`,id,'Device',device)+attr(`fp${j}`,id,'Footprint',footprint);
      sch+=row('COMPONENT',id,{partId:'part',x:j*100,y:0,rotation:0,isMirror:false})+identity+attr(`sym${j}`,id,'Symbol',symbol);
      layout+=row('COMPONENT',id,{x:j*100,y:0,rotation:0})+identity;
      for (const [k,number] of numbers.entries()) {
        if (i===1&&j===1&&k===1&&omittedPad) continue;
        const net=i===1&&j===1&&k===1&&wrongPadNet ? 'MISMATCH' : `${prefix}_${k}`;
        layout+=row('PAD_NET',JSON.stringify(['PAD_NET',id,number,`pad${k}`]),{padNet:net});
      }
    }
    for (const j of [0,1]) {
      const wire=`wire${j}`, y=j*20;
      sch+=row('WIRE',wire,{})+attr(`net${j}`,wire,'NET',`${prefix}_${j}`)+row('LINE',`line${j}`,{
        lineGroup:wire,startX:0,startY:y,endX:100,endY:diagonal&&i===1&&j===1 ? y+1 : y,
      });
    }
    files.set(`sch/${name}/${name}.ecfg`,Buffer.from(head('SCH',schematic)+row('META','META',{title:name,board})));
    files.set(`sch/${name}/Page.esch2`,Buffer.from(sch));
    files.set(`pcb/${title}.epcb2`,Buffer.from(layout));
  }
  files.set(manifestName,Buffer.from(JSON.stringify({format:'folder',profile})));
  const inventory=[...files].map(([path,bytes])=>({path,bytes:bytes.length,sha256:sha(bytes)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  const request={inventory_sha256:sha(JSON.stringify(inventory)),board_uuids:boards.map(({board})=>board)};
  return {files,boards,request};
}

const ordered = endpoints => [...endpoints].sort(({ref:a,pin:c},{ref:b,pin:d})=>a.localeCompare(b)||c.localeCompare(d));
const expected = [
  [{ref:'R1',pin:'01',net:'Alpha_0'},{ref:'R1',pin:'2',net:'Alpha_1'},
   {ref:'R2',pin:'01',net:'Alpha_0'},{ref:'R2',pin:'2',net:'Alpha_1'}],
  [{ref:'R3',pin:'01',net:'Beta_0'},{ref:'R3',pin:'2',net:'Beta_1'},
   {ref:'R4',pin:'01',net:'Beta_0'},{ref:'R4',pin:'2',net:'Beta_1'}],
];
function checkSide(actual, boards, field, endpoints) {
  assert.deepEqual(actual.map(x=>x.document_uuid),boards.map(x=>x[field]));
  assert.deepEqual(actual.map(x=>ordered(x.endpoints)),endpoints);
}

test('independent source and actual geometry kernel yield complete controls for both boards and both document sides',()=>{
  const {files,boards,request}=fixture();
  const before=[...files].map(([path,bytes])=>[path,sha(bytes)]);
  const result=prepareDualBoardSourceControls(manifestName,files,request,evaluate);
  checkSide(result.schematic,boards,'page',expected);
  checkSide(result.pcb,boards,'pcb',expected);
  assert.deepEqual([...files].map(([path,bytes])=>[path,sha(bytes)]),before);
});

test('board order remains attached to its matching source page, PCB and endpoints',()=>{
  const {files,boards,request}=fixture();
  const result=prepareDualBoardSourceControls(manifestName,files,{...request,board_uuids:request.board_uuids.toReversed()},evaluate);
  checkSide(result.schematic,boards.toReversed(),'page',expected.toReversed());
  checkSide(result.pcb,boards.toReversed(),'pcb',expected.toReversed());
});

test('wrong inventory digest and repeated board UUID stop before geometry',()=>{
  const {files,request}=fixture();
  let calls=0;
  const untouched=()=>{calls++;throw Error('unexpected geometry');};
  for (const invalid of [{...request,inventory_sha256:'f'.repeat(64)},
                         {...request,board_uuids:[request.board_uuids[0],request.board_uuids[0]]}]) {
    assert.throws(()=>prepareDualBoardSourceControls(manifestName,files,invalid,untouched));
  }
  assert.equal(calls,0);
});

for (const [label,options] of [
  ['overlapping designators across boards',{sharedDesignators:true}],
  ['named pad-net disagreement',{wrongPadNet:true}],
  ['missing PCB pad-net declaration',{omittedPad:true}],
  ['missing schematic pin number',{missingPinNumber:true}],
  ['unsupported diagonal source geometry',{diagonal:true}],
]) test(`rejects ${label} rather than returning a misleading control pair`,()=>{
  const {files,request}=fixture(options);
  assert.throws(()=>prepareDualBoardSourceControls(manifestName,files,request,evaluate),
    error=>error instanceof Error&&error.name!=='AssertionError');
});

test('rejects a structurally valid endpoint result with a point off the source segment',()=>{
  const {files,request}=fixture();
  assert.throws(()=>prepareDualBoardSourceControls(manifestName,files,request,geometry=>{
    const result=evaluate(geometry);
    result.rows[0].point[0]+=1;
    return result;
  }),/differs from its source endpoint/);
});

const runtimeProject = 'a'.repeat(64);
const run = {project_uuid:runtimeProject,run_id:'dual-source-run',host_session_id:'dual-source-session'};
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function outputDirectory(t) {
  const base=realpathSync.native(tmpdir());
  if(process.platform==='win32') assert.match(base,/^D:\\/iu);
  const root=mkdtempSync(join(base,'m41-source-bound-scope-'));
  t.after(()=>{
    for(const side of ['schematic','pcb']) {
      const sidePath=join(root,side);
      if(!existsSync(sidePath)) continue;
      for(const slot of ['first','second']) {
        const directory=join(sidePath,slot);
        if(!existsSync(directory)) continue;
        const file=join(directory,`${side}.enet`);
        if(existsSync(file)) unlinkSync(file);
        rmdirSync(directory);
      }
      rmdirSync(sidePath);
    }
    rmdirSync(root);
  });
  return root;
}

function enet(rows,projectId=runtimeProject) {
  const components={};
  for(const {ref,pin,net} of rows) {
    components[ref]??={props:{Designator:ref},pinInfoMap:{}};
    components[ref].pinInfoMap[pin]={number:pin,name:pin,net};
  }
  return Buffer.from(JSON.stringify({version:'2.0.0',projectId,components,
    designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}}));
}

function pairedHost(boards,{failAt,repeatAt,before,wrongRawProject=false}={}) {
  const documents=new Map(boards.flatMap(({page,pcb},index)=>[[page,{index,type:1}],[pcb,{index,type:3}]]));
  const calls=[],actions=[];
  const schematicBytes=expected.map(rows=>enet(rows)),pcbBytes=enet(expected.flat(),wrongRawProject?'e'.repeat(64):runtimeProject);
  let current;
  const exporter=side=>({async getNetlistFile(name,format){
    assert.equal(name,`m41-${side}`);
    assert.equal(format,'JLCEDA');
    assert.equal(current.documentType,side==='schematic'?1:3);
    actions.push(['export',side,current.uuid]);
    const bytes=side==='schematic'?schematicBytes[documents.get(current.uuid).index]:pcbBytes;
    return {size:bytes.length,async arrayBuffer(){return Uint8Array.from(bytes).buffer;}};
  }});
  const eda={
    dmt_Project:{async getCurrentProjectInfo(){return {uuid:runtimeProject};},async getReadyState(){return 'ready';}},
    dmt_EditorControl:{async openDocument(uuid){
      const doc=documents.get(uuid);
      assert.ok(doc);
      current={uuid,parentProjectUuid:runtimeProject,documentType:doc.type,tabId:`tab-${uuid}`};
      actions.push(['open',uuid]);
      return current.tabId;
    },async getDocumentReadyState(){return 'ready';}},
    dmt_SelectControl:{async getCurrentDocumentInfo(){return {...current};}},
    dmt_Pcb:{async getCurrentPcbInfo(){return {...current,itemType:'PCB'};}},
    sch_ManufactureData:exporter('schematic'),pcb_ManufactureData:exporter('pcb'),
  };
  async function invoke(script,limits) {
    const i=calls.length;
    calls.push(limits);
    if(i===failAt) throw Error('synthetic transport outcome unknown');
    before?.(i);
    const response=await new AsyncFunction('eda',script)(eda);
    return {invocation_id:i===repeatAt?'Paired-0':`paired-${i}`,response};
  }
  return {invoke,calls,actions,schematicBytes,pcbBytes};
}

const controlInput=({files,request})=>({manifest:manifestName,files,request,evaluate});

function sideActions(boards,field,side) {
  return boards.flatMap(board=>[['open',board[field]],['export',side,board[field]]]);
}

test('source-bound capture independently distinguishes the two sides and preserves all four raw exports',async t=>{
  const source=fixture(), root=outputDirectory(t), host=pairedHost(source.boards);
  const result=await captureSourceBoundEnetScopes(root,run,controlInput(source),host.invoke);
  assert.deepEqual(host.actions,[...sideActions(source.boards,'page','schematic'),...sideActions(source.boards,'pcb','pcb')]);
  assert.equal(host.calls.length,8);
  assert.equal(result.inventory_sha256,source.request.inventory_sha256);
  assert.equal(result.schematic.diagnostic.state,'selected-documents-only');
  assert.equal(result.pcb.diagnostic.state,'project-endpoints-in-both');
  assert.deepEqual(result.schematic.diagnostic.samples.map(sample=>sample.endpoint_count),[4,4]);
  assert.deepEqual(result.pcb.diagnostic.samples.map(sample=>sample.endpoint_count),[8,8]);
  assert.equal(result.common_saved_revision_verified,false);
  assert.equal(result.host_scope_verified,false);
  assert.equal(result.source_authenticated,false);
  assert.equal(result.engineering_verified,false);
  for(const side of ['schematic','pcb']) for(const [i,slot] of ['first','second'].entries()) {
    assert.equal(result[side].capture_root,side);
    assert.equal(result[side].captures[i].relative_path,`${slot}/${side}.enet`);
    const bytes=readFileSync(join(root,result[side].capture_root,result[side].captures[i].relative_path));
    assert.deepEqual(bytes,side==='schematic'?host.schematicBytes[i]:host.pcbBytes);
    assert.equal(result[side].captures[i].sha256,sha(bytes));
  }
});

test('source-bound capture refuses a mismatched inventory before host calls or output reservation',async t=>{
  const source=fixture(), root=outputDirectory(t), host=pairedHost(source.boards);
  const input=controlInput(source);
  input.request={...input.request,inventory_sha256:'f'.repeat(64)};
  await assert.rejects(captureSourceBoundEnetScopes(root,run,input,host.invoke),/inventory digest mismatch/iu);
  assert.deepEqual(host.calls,[]);
  assert.deepEqual(readdirSync(root),[]);
});

test('source-bound capture rejects case-insensitive invocation reuse across sides',async t=>{
  const source=fixture(), root=outputDirectory(t), host=pairedHost(source.boards,{repeatAt:4});
  await assert.rejects(captureSourceBoundEnetScopes(root,run,controlInput(source),host.invoke),/repeated.*invocation/iu);
  assert.equal(host.calls.length,5);
  assert.deepEqual(host.actions,[...sideActions(source.boards,'page','schematic'),['open',source.boards[0].pcb]]);
  assert.deepEqual(readdirSync(join(root,'pcb','first')),[]);
  assert.deepEqual(readFileSync(join(root,'schematic','second','schematic.enet')),host.schematicBytes[1]);
});

test('source-bound capture keeps earlier evidence and never retries an unknown second-side export outcome',async t=>{
  const source=fixture(), root=outputDirectory(t), host=pairedHost(source.boards,{failAt:5});
  await assert.rejects(captureSourceBoundEnetScopes(root,run,controlInput(source),host.invoke),/outcome unknown/u);
  assert.equal(host.calls.length,6);
  assert.deepEqual(host.actions,[...sideActions(source.boards,'page','schematic'),['open',source.boards[0].pcb]]);
  assert.deepEqual(readdirSync(join(root,'pcb','first')),[]);
  assert.deepEqual(readFileSync(join(root,'schematic','first','schematic.enet')),host.schematicBytes[0]);
});

test('source-bound capture rechecks sealed schematic bytes after the PCB invocations',async t=>{
  const source=fixture(), root=outputDirectory(t);
  const host=pairedHost(source.boards,{before(i){
    if(i===7) writeFileSync(join(root,'schematic','first','schematic.enet'),enet(expected[0]).fill(0x20,0,1));
  }});
  await assert.rejects(captureSourceBoundEnetScopes(root,run,controlInput(source),host.invoke),/Sealed ENET no longer matches its capture/u);
  assert.equal(host.calls.length,8);
});

test('source-bound capture rejects a different raw ENET project despite matching SDK response identity',async t=>{
  const source=fixture(), root=outputDirectory(t), host=pairedHost(source.boards,{wrongRawProject:true});
  await assert.rejects(captureSourceBoundEnetScopes(root,run,controlInput(source),host.invoke),/lacks a matching project/u);
  assert.equal(host.calls.length,6);
  assert.deepEqual(readdirSync(join(root,'pcb','first')),[]);
});
