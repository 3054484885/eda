import test from 'node:test';
import assert from 'node:assert/strict';
import {observeProjectReadOnly} from '../build/source-project.js';
import {observeSourceCoverage} from '../build/source-coverage.js';
import {observeNativeE5Coverage} from '../build/native-e5-endpoint-readback.js';

const [board,page,pcb,sch,device,symbol,footprint,projectId]='12345678'.split('').map(s=>s.repeat(32));
const head=(docType,uuid)=>[{type:'DOCHEAD'},{docType,uuid,client:'test'}];
const row=(type,id,data)=>[{type,id,ticket:1},data];
const attr=(id,key,value)=>row('ATTR',id+key,{parentId:id,key,value});
const bytes=rows=>Buffer.from(rows.map(([a,b])=>JSON.stringify(a)+'||'+JSON.stringify(b)+'|\n').join(''));
function fixture({net='rail',pcbNet=net,extra=false,duplicate=false,wrongSymbol=false,other='',designator='R1',orphan=false}={}) {
  const profile={boards:{[board]:{uuid:board}},schematics:{[sch]:{uuid:sch,name:'S',board}},
    sheets:{[page]:{uuid:page,schematic_uuid:sch,title:'P'}},pcbs:{[pcb]:{uuid:pcb,title:'Board',board,parent_uuid:''}},panels:{}};
  const props={'Unique ID':'link',Device:device,Symbol:symbol,Footprint:footprint,Designator:'R1'};
  const pin={number:'01',name:'P',net};
  const components={link:{props,pinInfoMap:{'01':pin}}};
  if(other)components[other]={props:{'Unique ID':other,Designator:'R2'},pinInfoMap:{'01':pin}};
  const enet=Buffer.from(JSON.stringify({version:'2.0.0',projectId,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},components}));
  const instance=(id,uid)=>[row('COMPONENT',id,{attrs:{...props,'Unique ID':uid,Designator:designator}}),
    row('PAD_NET',JSON.stringify(['PAD_NET',id,'01','pad']),{padNet:pcbNet})];
  const files=new Map([['f.eprj3',Buffer.from(JSON.stringify({format:'folder',profile}))],
    ['sch/S/S.ecfg',bytes([head('SCH',sch),row('META','META',{board})])],
    ['sch/S/P.esch2',bytes([head('DEVICE',device),row('META','META',{attributes:{Symbol:wrongSymbol?device:symbol,Footprint:footprint}}),
      head('SYMBOL',symbol),row('PART','R',{}),row('PIN','pin',{partId:'R'}),attr('pin','Pin Number','01'),attr('pin','Pin Name','P'),
      head('SCH_PAGE',page),row('COMPONENT','r',{partId:'R'}),...Object.entries(props).map(([key,v])=>attr('r',key,v)),
      row('COMPONENT','unknown',{partId:'label'})])],
    ['pcb/Board.epcb2',bytes([head('FOOTPRINT',footprint),row('PAD','pad',{num:'01'}),
      ...(duplicate?[row('PAD','pad2',{num:'01'})]:[]),head('PCB',pcb),...instance('r','link'),
      ...(extra?instance('r2','pcb-only'):[]),...(orphan?instance('r3','orphan').slice(1):[])])]]);
  const project=observeProjectReadOnly('f.eprj3',files,{project_uuid:projectId,enet:{path:'reader/project-netlist.enet',bytes:enet}});
  return [project,board,page,enet,projectId];
}
const run=options=>observeSourceCoverage(...fixture(options));

test('full census retains unidentified primitives, exact locators and unknown revision',()=>{
  const r=run();
  assert.equal(r.summary.page_primitives,2);
  assert.equal(r.summary.unidentified_page_primitives,1);
  assert.equal(r.summary.comparison.equal,1);
  assert.equal(r.exported[0].pins[0].pcb.source.document_uuid,pcb);
  assert.equal(r.revision_witness.enet_binding.state,'unbound');
  assert.equal(r.engineering_gate,'blocked');
  assert.equal(r.engineering_verified,false);
});
test('an empty net cannot establish equality or intentional NC',()=>{
  for(const net of ['',' ']){
    const r=run({net});
    assert.equal(r.summary.comparison['empty-or-blank-net'],1);
    assert.equal(r.exported[0].pins[0].intentional_nc,'unknown');
    assert.equal(r.summary.same_set_name_pairs,0);
  }
});
test('reverse-only keys and declarations invalidate equal-set observations on either side',()=>{
  const options={pcbNet:'renamed'};
  const r=run(options);
  assert.equal(r.summary.comparison.conflict,1);
  assert.equal(r.summary.same_set_name_pairs,1);
  const x=run({...options,other:'extra/~'});
  assert.equal(x.summary.export_without_page_key,1);
  assert.equal(x.exported[0].pins[0].pointer,'/components/extra~1~0/pinInfoMap/01');
  assert.equal(x.summary.same_set_name_pairs,0);
  const y=run({...options,extra:true});
  assert.equal(y.summary.pcb_only_uid_groups,1);
  assert.equal(y.unpaired_pcb_declarations.length,1);
  assert.equal(y.summary.same_set_name_pairs,0);
});
test('conflicting symbol, different designator or duplicate number never consumes a pad',()=>{
  for(const [opts,state] of [[{wrongSymbol:true},'unresolved-page-pin'],[{designator:'R2'},'board-identity-conflict-or-unknown'],
    [{duplicate:true},'missing-or-ambiguous-number']]){
    const r=run(opts);
    assert.equal(r.summary.comparison[state],1);
    assert.equal(r.summary.unpaired_pcb_declarations,1);
  }
});
test('mismatched board, changed ENET bytes, orphan PAD_NET and missing native evidence fail closed',async()=>{
  const args=fixture();
  assert.throws(()=>observeSourceCoverage(args[0],sch,...args.slice(2)),/board and page/);
  args[3]=Buffer.concat([args[3],Buffer.from(' ')]);
  assert.throws(()=>observeSourceCoverage(...args),/digest/);
  assert.throws(()=>run({orphan:true}),/PAD_NET|declaration inventory/);
  await assert.rejects(observeNativeE5Coverage('D:\\absent-e5-source-coverage-run'));
});
