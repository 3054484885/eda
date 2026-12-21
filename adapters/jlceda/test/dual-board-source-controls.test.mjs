import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {prepareDualBoardSourceControls} from '../build/dual-board-source-controls.js';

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
