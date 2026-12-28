import test from 'node:test';
import assert from 'node:assert/strict';
import { observeProject } from '../build/source-project.js';
import { observeCorrespondence } from '../build/source-correspondence.js';
// Deliberately partial parser fixtures, not deliverable EDA designs.
const row=(type,id,data)=>JSON.stringify({type,...(id?{id,ticket:1}:{})})+'||'+JSON.stringify(data)+'|\n';
const head=(type,id)=>row('DOCHEAD',null,{docType:type,uuid:id,client:'client'});
const attr=(id,parent,key,value)=>row('ATTR',id,{parentId:parent,key,value});
function fixture({schUid='link',pcbUid='link',extraSch='',extraPcb='',part='part',pinNumber='01',padNumber='01',netNumber='01',localPad='pad',net='',schFootprint=null,pinAttrs='',pcbAttrs={},schLibrary='',pcbLibrary=''}={}) {
  const manifest={format:'folder',profile:{boards:{b:{uuid:'b'}},schematics:{s:{uuid:'s',name:'Main',board:'b'}},
    sheets:{p:{uuid:'p',title:'Page',schematic_uuid:'s'}},pcbs:{c:{uuid:'c',title:'Board',board:'b',parent_uuid:''}},panels:{}}};
  const library=head('SYMBOL','symbol')+row('PART','part',{})+row('PART','other',{})+
    row('PIN','pin',{partId:'part'})+attr('num','pin','Pin Number',pinNumber)+attr('name','pin','Pin Name','EP')+pinAttrs+
    row('PIN','other-pin',{partId:'other'})+attr('other-num','other-pin','Pin Number','99')+
    row('PIN','orphan-pin',{partId:'absent'})+
    head('DEVICE','device')+row('META','META',{attributes:{Footprint:'footprint',Symbol:'symbol'}});
  const sch=library+schLibrary+head('SCH_PAGE','p')+row('COMPONENT','sch',{partId:part})+
    attr('uid','sch','Unique ID',schUid)+attr('symbol-ref','sch','Symbol','symbol')+
    attr('device-ref','sch','Device','device')+attr('fp-ref','sch','Footprint',schFootprint)+attr('des','sch','Designator','U1')+extraSch;
  const pcb=head('FOOTPRINT','footprint')+row('PAD','pad',{num:padNumber,centerX:1,centerY:2})+pcbLibrary+
    head('PCB','c')+row('COMPONENT','pcb',{attrs:{'Unique ID':pcbUid,...pcbAttrs},pinSwap:true})+
    attr('fp-ref','pcb','Footprint','footprint')+attr('dev','pcb','Device','device')+attr('des','pcb','Designator','U2')+
    row('PAD_NET',JSON.stringify(['PAD_NET','pcb',netNumber,localPad]),{padNet:net})+
    row('PRIMITIVE',JSON.stringify(['PRIMITIVE','ALL']),{display:false})+extraPcb;
  return new Map([['design.eprj3',Buffer.from(JSON.stringify(manifest))],['sch/Main/Main.ecfg',Buffer.from(head('SCH','s')+row('META','META',{board:'b'}))],
    ['sch/Main/Page.esch2',Buffer.from(sch)],['pcb/Board.epcb2',Buffer.from(pcb)]]);
}
const run=options=>observeCorrespondence(observeProject('design.eprj3',fixture(options)));
test('explicit identity and exact number are candidates only; source pins and pads remain distinct',()=>{
  const r=run();assert.equal(r.summary.identity_candidates,1);
  const pair=r.correspondences[0];assert.equal(pair.state,'identity-candidate');
  assert.equal(pair.comparisons.designator,'different-source-claims');assert.equal(pair.comparisons.device,'equal-source-claims');
  assert.equal(pair.comparisons.footprint,'unknown');assert.equal(pair.number_candidates[0].number,'01');
  assert.equal(pair.number_candidates[0].state,'number-equality-candidate');assert.equal(pair.number_candidates[0].mapping_verification,'not-run');
  const sch=r.components.find(c=>c.source.document_type==='SCH_PAGE'),pcb=r.components.find(c=>c.source.document_type==='PCB');
  assert.equal(sch.pins.pins.length,1);assert.equal(sch.pins.other_part_pins.length,1);assert.equal(sch.pins.orphan_pins.length,1);
  assert.equal(sch.footprint.state,'unknown');assert.equal(sch.device.metadata[0].atom.data.attributes.Footprint,'footprint');
  assert.equal(pcb.pad_net_declarations[0].assignment,'empty-declaration');assert.equal(pcb.pad_net_declarations[0].state,'exact-template-reference');
  assert.equal(pcb.component.data.pinSwap,true);assert.equal(r.pcb_primitive_records[0].application,'not-applied');
  assert.match(sch.pins.pins[0].source.sha256,/^[a-f0-9]{64}$/);assert.ok(sch.pins.pins[0].number.claims[0].source.line>0);
  assert.equal(r.summary.connectivity,'not-inferred');
});
test('different/missing/null/empty/invalid unique identities never fall back to designator',()=>{
  for(const value of [null,'',42]) {const r=run({schUid:value});assert.equal(r.summary.identity_candidates,0);assert.equal(r.unresolved_components.length,1);}
  const r=run({pcbUid:'else'});assert.equal(r.summary.identity_candidates,0);assert.deepEqual(r.correspondences.map(c=>c.state),['schematic-only','pcb-only']);
});
test('duplicate claims, including identical values from two representations, are ambiguous',()=>{
  const r=run({extraPcb:attr('uid-2','pcb','Unique ID','link')});assert.equal(r.summary.identity_candidates,0);
  assert.equal(r.components[1].identifiers.unique_id.state,'ambiguous');
  const pins=run({pinAttrs:attr('num-2','pin','Pin Number','01')});assert.equal(pins.components[0].pins.pins[0].number.state,'ambiguous');
  assert.equal(pins.correspondences[0].number_candidates[0].state,'pad-only');
});
test('multiple instances with same board UID remain ambiguous instead of winner or multipart merge',()=>{
  const r=run({extraSch:row('COMPONENT','sch2',{partId:'other'})+attr('uid2','sch2','Unique ID','link')});
  assert.equal(r.summary.ambiguous_identities,1);assert.equal(r.summary.identity_candidates,0);
  assert.equal(r.correspondences[0].number_candidates.length,0);assert.equal(r.correspondences[0].schematic.length,2);
});
test('unknown part or wrong/missing library does not borrow pins or defaults',()=>{
  const r=run({part:'absent'});assert.equal(r.components[0].pins.state,'unknown-part');assert.equal(r.components[0].pins.pins.length,0);
  const wrong=run({extraSch:attr('symbol2','sch','Symbol','device')});assert.equal(wrong.components[0].symbol.state,'ambiguous');
  const files=fixture();files.set('sch/Main/Page.esch2',Buffer.from(files.get('sch/Main/Page.esch2').toString().replace('"value":"symbol"','"value":"device"')));
  assert.equal(observeCorrespondence(observeProject('design.eprj3',files)).components[0].symbol.state,'wrong-type');
});
test('number identity preserves leading zero and repeated physical pads are ambiguous',()=>{
  const r=run({padNumber:'1',netNumber:'1'});assert.deepEqual(r.correspondences[0].number_candidates.map(c=>c.state),['pin-only','pad-only']);
  const duplicate=run({pcbLibrary:row('PAD','pad2',{num:'01'})});assert.equal(duplicate.correspondences[0].number_candidates[0].state,'ambiguous');
});
test('PAD_NET checks exact local ID plus number and preserves explicit names',()=>{
  assert.equal(run({localPad:'absent'}).components[1].pad_net_declarations[0].state,'local-pad-not-found');
  assert.equal(run({netNumber:'1'}).components[1].pad_net_declarations[0].state,'pad-number-conflict');
  const n=run({net:'GND'}).components[1].pad_net_declarations[0];assert.equal(n.net_name,'GND');assert.equal(n.assignment,'named-declaration');
});
test('interleaved PAD_NET rows retain source order and resolve local IDs within each footprint',()=>{
  const padNet=(owner,number,pad,name)=>row('PAD_NET',JSON.stringify(['PAD_NET',owner,number,pad]),{padNet:name});
  const supplemental=Array.from({length:6},(_,index)=>({id:`extra-${index}`,num:String(index+10)}));
  const extraPads=supplemental.map(({id,num})=>row('PAD',id,{num})).join('');
  const extraNets=owner=>supplemental.map(({id,num})=>padNet(owner,num,id,num)).join('');
  const pcbLibrary=row('PAD','secondary',{num:'02'})+extraPads+head('FOOTPRINT','other-footprint')+
    row('PAD','pad',{num:'07'})+row('PAD','other-only',{num:'01'})+extraPads;
  const extraPcb=row('COMPONENT','other-pcb',{attrs:{'Unique ID':'other'}})+
    attr('other-footprint-ref','other-pcb','Footprint','other-footprint')+
    padNet('other-pcb','07','pad','OTHER_SHARED')+
    padNet('pcb','02','secondary','SECOND')+
    padNet('other-pcb','01','other-only','OTHER_ONLY')+
    padNet('pcb','01','other-only','FOREIGN')+extraNets('pcb')+extraNets('other-pcb');
  const report=run({net:'FIRST',pcbLibrary,extraPcb});
  const primary=report.components.find(c=>c.source.atom_id==='pcb').pad_net_declarations;
  const other=report.components.find(c=>c.source.atom_id==='other-pcb').pad_net_declarations;
  const evidence=declarations=>declarations.map(d=>[d.net_name,d.state,d.template_pad?.document_uuid??null]);
  assert.deepEqual(evidence(primary.slice(0,3)),[
    ['FIRST','exact-template-reference','footprint'],
    ['SECOND','exact-template-reference','footprint'],
    ['FOREIGN','local-pad-not-found',null],
  ]);
  assert.deepEqual(evidence(other.slice(0,2)),[
    ['OTHER_SHARED','exact-template-reference','other-footprint'],
    ['OTHER_ONLY','exact-template-reference','other-footprint'],
  ]);
  assert.deepEqual(evidence(primary.slice(3)),supplemental.map(({num})=>[num,'exact-template-reference','footprint']));
  assert.deepEqual(evidence(other.slice(2)),supplemental.map(({num})=>[num,'exact-template-reference','other-footprint']));
  assert.ok(primary[0].source.line<other[0].source.line&&other[0].source.line<primary[1].source.line);
  assert.ok(primary[1].source.line<other[1].source.line&&other[1].source.line<primary[2].source.line);
  const candidate=report.correspondences[0].number_candidates.find(c=>c.number==='01');
  assert.deepEqual(candidate.net_declarations.map(d=>d.net_name),['FIRST','FOREIGN']);
});
test('board membership prevents matching identical unique IDs across boards',()=>{
  const files=fixture();const manifest=JSON.parse(files.get('design.eprj3'));manifest.profile.boards.b2={uuid:'b2'};manifest.profile.pcbs.c.board='b2';
  files.set('design.eprj3',Buffer.from(JSON.stringify(manifest)));const r=observeCorrespondence(observeProject('design.eprj3',files));
  assert.equal(r.summary.identity_candidates,0);assert.deepEqual(r.correspondences.map(c=>c.state),['schematic-only','pcb-only']);
});
test('observing candidates never mutates source buffers or project observation',()=>{
  const files=fixture(),before=[...files].map(([p,b])=>[p,b.toString('base64')]);const project=observeProject('design.eprj3',files),frozen=JSON.stringify(project);
  observeCorrespondence(project);assert.equal(JSON.stringify(project),frozen);assert.deepEqual([...files].map(([p,b])=>[p,b.toString('base64')]),before);
});
test('excessive instance expansion rejects before producing partial output',()=>{
  const files=fixture();let extra='';for(let i=0;i<2048;i++)extra+=row('COMPONENT','more'+i,{});
  files.set('sch/Main/Page.esch2',Buffer.concat([files.get('sch/Main/Page.esch2'),Buffer.from(extra)]));
  assert.throws(()=>observeCorrespondence(observeProject('design.eprj3',files)),/component limit/);
});
test('shared-library expansion limit rejects without silently truncating pins',()=>{
  let library='';for(let i=0;i<150;i++)library+=row('PAD','extra'+i,{num:'x'+i});
  let instances='';for(let i=0;i<1400;i++)instances+=row('COMPONENT','extra'+i,{})+attr('f'+i,'extra'+i,'Footprint','footprint');
  const files=fixture({pcbLibrary:library,extraPcb:instances});
  assert.throws(()=>observeCorrespondence(observeProject('design.eprj3',files)),/library expansion limit/);
});
