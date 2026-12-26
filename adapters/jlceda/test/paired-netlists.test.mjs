import assert from 'node:assert/strict';
import test from 'node:test';
import {captureNetlistPair} from '../build/pcb-pad-nets.cjs';
import {compareNetlistPair} from '../build/paired-netlists.js';

const project_uuid='a'.repeat(64),pcb='b'.repeat(32),tab_id='pcb-tab';
const page={project_uuid,board_title:'Hub',board_uuid:'c'.repeat(16),page_uuid:'d'.repeat(32),schematic_uuid:'e'.repeat(32)};
const doc={documentType:3,uuid:pcb,tabId:tab_id,parentProjectUuid:project_uuid};
const info={itemType:'PCB',uuid:pcb,parentProjectUuid:project_uuid};
const pads={project_uuid,board_uuid:pcb,tab_id,components:[{id:'e1',designator:'U1',pads:[
  {id:'e1p1',number:'01',net:'A'},{id:'e1p2',number:'2',net:''},{id:'e1p3',number:'3',net:'B'}]}]};
function capture(raw,change={},scope=page){
  const calls=[];
  const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>calls.length?{...doc,...change}:doc},
    dmt_Pcb:{getCurrentPcbInfo:async()=>info},pcb_Net:{getNetlist:async type=>{
      calls.push(type);if(raw instanceof Error)throw raw;return raw;}}};
  return {calls,result:captureNetlistPair(eda,pads,scope,async(api,p,o)=>{
    assert.equal(api,eda);assert.equal(p,page);assert.deepEqual(o,{scopeControl:true});calls.push('SCH');return 'observed';})};
}
test('sequential capture reads PCB before page and preserves raw response',async()=>{
  const {calls,result}=capture('  {}');assert.deepEqual(await result,{pcb_raw:'  {}',schematic:'observed'});
  assert.deepEqual(calls,['JLCEDA','SCH']);
});
test('paired capture rejects unrelated page project before PCB read',async()=>{
  const {calls,result}=capture('{}',{},{...page,project_uuid:'other'});await assert.rejects(result);assert.deepEqual(calls,[]);
});
test('context drift and bad PCB responses stop before SCH, never retry',async()=>{
  for(const [raw,change] of [[null],[' '],[{}],['中'.repeat(350000)],[Error('timeout')],['{}',{tabId:'other'}],
    ['{}',{uuid:'other'}],['{}',{parentProjectUuid:'other'}],['{}',{documentType:1}]]){
    const {calls,result}=capture(raw,change);await assert.rejects(result);assert.deepEqual(calls,['JLCEDA']);
  }
});

const field=value=>({state:'explicit',value});
const source=[{source:{document_type:'PCB',document_uuid:pcb,atom_id:'e1'},identifiers:{
  unique_id:field('id'),designator:field('U1'),device:field('device'),footprint:field('foot')}}];
function netlist(nets){
  return {projectId:project_uuid,version:'2.0.0',designRule:{},netClass:{},differentialPair:{},equalLengthNetGroup:{},
    components:{id:{props:{'Unique ID':'id',Designator:'U1',Device:'device',Footprint:'foot'},
      pinInfoMap:Object.fromEntries(Object.entries(nets).map(([number,net])=>[number,{number,net,name:''}]))}}};
}
function compare(change=()=>{}){
  const sample=structuredClone({pads,source,board:netlist({'01':'A',2:'',3:'B'}),sch:netlist({'01':'X',2:'GND',3:'B'}),
    observation:{...page,scope:'enet-context-control-only',board_identity:'host-board-uuid',tab_id:'sch-tab',canvas_consistency:'settled',
      design_write:'not-run',engineering_verified:false,revision_authority:'unknown',enet_page_scope:'unknown',enet_component_count:1}});
  change(sample);
  return compareNetlistPair({pcb_raw:sample.raw??JSON.stringify(sample.board),
    schematic:{...sample.observation,raw_enet:JSON.stringify(sample.sch)}},sample.pads,page,sample.source);
}
test('endpoint sets are separate from net spelling, explicit blank and physical repeats',()=>{
  const a=compare();assert.equal(a.counts.same_name,1);assert.equal(a.counts.different_name_same_endpoints,1);
  assert.equal(a.counts.blank,1);assert.equal(a.engineering_verified,false);assert.equal(a.atomic_snapshot,false);
  assert.equal(a.differences.find(d=>d.reason==='blank').pcb_net,'');
  assert.equal(compare(x=>{x.sch.components.id.pinInfoMap['3'].net='X';}).counts.different_endpoints,2);
  assert.equal(compare(x=>x.pads.components[0].pads.push({id:'e1p4',number:'01',net:'A'})).counts.repeated_pad,1);
  assert.equal(compare(x=>{x.sch.components.id.props.Designator='U2';}).counts.identity_conflict,3);
});
test('same spelling cannot hide a different endpoint set or PCB-only number on a shared UID',()=>{
  const a=compare(x=>{
    x.board.components.id.pinInfoMap['4']={name:'',number:'4',net:'B'};
    x.pads.components[0].pads.push({id:'e1p4',number:'4',net:'B'});
  });
  assert.equal(a.counts.same_name,1);
  assert.deepEqual(a.same_name_different_endpoints.map(p=>p.number),['3']);
  assert.deepEqual(a.pcb_only_pins.map(p=>[p.number,p.reason]),[['4','missing_number']]);
  assert.deepEqual(a.pcb_only_uids,[]);
});
test('reject ambiguous JSON, unbound owner, pin errors and authority drift',()=>{
  for(const change of [
    x=>{x.raw=JSON.stringify(x.board).replace('"id":{','"id":{},"id":{');},
    x=>{x.board.projectId='wrong';},x=>{x.sch.projectId='wrong';},x=>{x.observation.schematic_uuid='wrong';},
    x=>{x.observation.tab_id=tab_id;},x=>{x.observation.enet_page_scope='page';},x=>{x.observation.engineering_verified=true;},
    x=>{x.observation.enet_component_count=2;},x=>{x.source[0].identifiers.unique_id.state='ambiguous';},
    x=>{x.source[0].identifiers.footprint.value='alt';},x=>{x.source=[];},x=>x.source.push(x.source[0]),
    x=>{delete x.sch.components.id.props['Unique ID'];},x=>{delete x.sch.components.id.pinInfoMap['2'].net;},
    x=>{x.board.components.id.pinInfoMap['01'].number='1';},x=>{x.pads.components[0].pads.pop();},
    x=>{x.pads.components[0].pads[1].net='GND';},x=>{x.pads.components[0].pads[0].number='1';},
  ]) assert.throws(()=>compare(change),change.toString());
});
