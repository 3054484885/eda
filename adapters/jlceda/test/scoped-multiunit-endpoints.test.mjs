import test from 'node:test';
import assert from 'node:assert/strict';
import {observeProjectReadOnly} from '../build/source-project.js';
import {projectScopedMultiunitEndpoints} from '../build/scoped-multiunit-endpoints.js';
import {observeEnetPages} from '../build/enet-page-census.js';

const [board,schematic,page,project,device,symbol,singleDev,singleSym,footprint]=['a','b','c','d','e','f','1','2','3'].map(s=>s.repeat(16));
const head=(docType,uuid)=>[{type:'DOCHEAD'},{docType,uuid,client:'test'}];
const atom=(type,id,data)=>[{type,id,ticket:1},data];
const attr=(parentId,key,value,partId)=>atom('ATTR',`${parentId}-${key}`,{parentId,key,value,...(partId===undefined?{}:{partId})});
const pin=(pinId,partId,number,name,type)=>[atom('PIN',pinId,{partId}),attr(pinId,'Pin Number',number,partId),attr(pinId,'Pin Name',name,partId),...(type?[attr(pinId,'Pin Type',type,partId)]:[])];
const component=(primitive,partId,uid,designator,dev,foot)=>[atom('COMPONENT',primitive,{partId}),attr(primitive,'Unique ID',uid),
  attr(primitive,'Designator',designator),attr(primitive,'Device',dev),...(foot?[attr(primitive,'Footprint',foot)]:[])];
const bytes=rows=>Buffer.from(rows.map(([h,b])=>`${JSON.stringify(h)}||${JSON.stringify(b)}|\n`).join(''));
function binding(edit=()=>{},raw) {
  const rows=[head('DEVICE',device),atom('META','META',{attributes:{Symbol:symbol,Footprint:footprint}}),
    head('SYMBOL',symbol),atom('PART','A',{}),atom('PART','B',{}),...pin('p-a','A','01','INPUT'),...pin('p-b','B','1','NC','NC'),
    head('DEVICE',singleDev),atom('META','META',{attributes:{Symbol:singleSym}}),head('SYMBOL',singleSym),atom('PART','single',{}),
    ...pin('p-x','single','1','P'),...pin('p-y','single','2','Q'),...pin('p-z','single','3','R'),...pin('p-q','single','4','T'),
    head('SCH_PAGE',page),...component('a1','A','multi','U1',device,footprint),...component('a2','B','multi','U1',device,footprint),
    ...component('b1','single','single','R1',singleDev),atom('COMPONENT','diagram-only',{partId:'label'})];
  edit(rows);
  const manifest='fixture.eprj3';
  const files=new Map([[manifest,Buffer.from(JSON.stringify({format:'folder',profile:{boards:{[board]:{uuid:board,title:'Board'}},schematics:{[schematic]:{uuid:schematic,name:'S',board}},sheets:{[page]:{uuid:page,schematic_uuid:schematic,title:'P'}},pcbs:{},panels:{}}}))],
    ['sch/S/S.ecfg',bytes([head('SCH',schematic),atom('META','META',{board})])],['sch/S/P.esch2',bytes(rows)]]);
  if(raw)return observeProjectReadOnly(manifest,files,{project_uuid:project,enet:{bytes:raw}});
  return observeProjectReadOnly(manifest,files).bindings.find(b=>b.uuid===page);
}
const enetPin=(number,name,net)=>({number,name,net});
function exportObject(){return {version:'2.0.0',projectId:project,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},
  components:{multi:{props:{'Unique ID':'multi',Designator:'U1',Device:device,Symbol:symbol,Footprint:footprint},pinInfoMap:{
    '01':enetPin('01','INPUT','rail'), '1':enetPin('1','NC','')}},single:{props:{'Unique ID':'single',Designator:'R1',Device:singleDev,Symbol:singleSym},pinInfoMap:{
    '1':enetPin('1','P','rail'),'2':enetPin('2','Q',' OUT '),'3':enetPin('3','R','lonely'),'4':enetPin('4','T','')}},
  external:{props:{'Unique ID':'external',Designator:'U2',Device:device},pinInfoMap:{'42':enetPin('42','EXTERNAL',' OUT ')}}}};}
const selected=['a1','a2','b1'];
test('same-page units partition the logical component and a conflict blocks the entire group',()=>{
  for(const conflict of [false,true]){
    const input=exportObject();
    if(conflict)input.components.multi.pinInfoMap['1'].name='other';
    const raw=Buffer.from(JSON.stringify(input));
    const census=observeEnetPages(binding(undefined,raw),raw,project,page);
    assert.equal(census.pages[0].without_key,1);
    assert.equal(census.summary.exact_pins,conflict?4:6);
    const multi=census.pins.filter(p=>p.uid==='multi');
    assert.equal(multi.length,2);
    if(conflict)assert.ok(multi.every(p=>p.page===null&&p.source===null&&p.state==='unresolved'));
    else assert.deepEqual(multi.map(p=>[p.number,p.source.component.atom_id,p.source.pin.atom_id]).sort(),
      [['01','a1','p-a'],['1','a2','p-b']]);
  }
});
const run=(exportValue=exportObject(),ids=selected,b=binding())=>projectScopedMultiunitEndpoints(b,Buffer.from(JSON.stringify(exportValue)),project,ids);

test('retains source and export locators with exact bytes, nets and endpoint membership',()=>{
  const out=run();
  assert.equal(out.engineering_verified,false);
  assert.equal(out.coverage.matched_selected_logical_count,2);
  assert.equal(out.coverage.selected_primitive_count,3);
  assert.deepEqual(Object.fromEntries(out.nets.map(n=>[n.raw_name,n.state])),{' OUT ':'external-endpoints',lonely:'single-endpoint',rail:'internal-interconnect'});
  const external=out.nets.find(n=>n.raw_name===' OUT ').endpoints.find(p=>p.component_id==='external');
  assert.equal(external.source_mapping,null);
  assert.equal(external.source_pointer,'/components/external/pinInfoMap/42');
  const first=out.components.find(c=>c.primitive_id==='a1');
  assert.equal(first.footprint_state,'matching-declaration-only');
  assert.equal(first.pins[0].number.value,'01');
  assert.equal(first.pins[0].enet_pin.net,'rail');
  assert.equal(first.pins[0].source.atom_id,'p-a');
  const second=out.components.find(c=>c.primitive_id==='a2');
  assert.equal(second.pins[0].network_state,'source-nc-claim-and-unconnected-export');
  assert.equal(second.pins[0].intentional_nc,'not-verified');
  const ordinary=out.components.find(c=>c.primitive_id==='b1');
  assert.equal(ordinary.footprint_state,'unknown');
  assert.equal(ordinary.pins[3].network_state,'unconnected-reported');
});

test('census preserves diagram-only primitives as unknown and does not infer closure',()=>{
 const out=projectScopedMultiunitEndpoints(binding(),Buffer.from(JSON.stringify(exportObject())),project);
 assert.equal(out.coverage.selected_primitive_count,4);
 assert.equal(out.components.find(c=>c.primitive_id==='diagram-only').identity_state,'unidentified-source-primitive');
 assert.ok(out.nets.every(n=>n.state==='unknown-membership'));
});

test('wrong names, uncovered pin sets and conflicting footprints are separate observations',()=>{
  const enet=exportObject();
  enet.components.multi.pinInfoMap['01'].name='not INPUT';
  enet.components.multi.props.Footprint='4'.repeat(16);
  enet.components.single.pinInfoMap['5']={...enet.components.single.pinInfoMap['4'],number:'5'};
  delete enet.components.single.pinInfoMap['4'];
  const out=run(enet);
  assert.equal(out.components[0].pins[0].state,'pin-name-conflict');
  assert.equal(out.components[0].footprint_state,'conflict');
  assert.equal(out.components.find(c=>c.primitive_id==='b1').pins[0].state,'unmapped-pin-set');
  assert.ok(out.nets.every(n=>n.state==='unknown-membership'));
});

test('known membership of a nonselected page peer comes from the complete export',()=>{
  const out=run(exportObject(),['a1','a2']);
  assert.equal(out.nets[0].state,'external-endpoints');
  assert.ok(out.nets[0].endpoints.some(p=>p.membership==='external-mapped-page-pin'));
});

test('rejects partial multiunit selection, wrong project, duplicate JSON keys and malformed ENET',()=>{
  assert.throws(()=>run(exportObject(),['a1','b1']),/Partial multiunit/);
  assert.throws(()=>run(exportObject(),['a1','a1']),/distinct/);
  assert.throws(()=>run({...exportObject(),projectId:'5'.repeat(16)}),/project identity/);
  const repeated=JSON.stringify(exportObject()).replace('"projectId":','"projectId":"bad","projectId":');
  assert.throws(()=>projectScopedMultiunitEndpoints(binding(),Buffer.from(repeated),project),/Invalid host ENET/);
  const malformed=exportObject(); delete malformed.components.single.pinInfoMap['4'].net;
  assert.throws(()=>run(malformed),/Invalid host ENET/);
});

test('rejects ambiguous designator ownership and refuses contradictory source pin part metadata',()=>{
  const enet=exportObject();
  enet.components.external.props.Designator='R1';
  const out=run(enet);
  assert.deepEqual(out.components.find(c=>c.primitive_id==='b1').identity_issues,['ambiguous-or-missing-designator-owner']);
  assert.ok(out.nets.every(n=>n.state==='unknown-membership'));
  const badPin=binding(rows=>{rows.find(([h])=>h.id==='p-x-Pin Number')[1].partId='different-part';});
  assert.equal(run(exportObject(),selected,badPin).components.find(c=>c.primitive_id==='b1').pin_coverage,'unknown-or-conflicting');
});
