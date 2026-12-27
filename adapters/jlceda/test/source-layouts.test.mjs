import test from 'node:test';
import assert from 'node:assert/strict';
import {observeProjectReadOnly} from '../build/source-project.js';
import {observeLayouts,observeLayoutChannels} from '../build/source-layouts.js';

const [board,assigned,loose,device,base,context]='abcdef'.split('').map(c=>c.repeat(32));
const path='pcb/Loose.epcb2';
const row=(type,id,data)=>JSON.stringify({type,id,ticket:1})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',undefined,{docType,uuid,client:'fixture'});
function fixture({direct=false,source=base+'|'+context,duplicate=false,missingNet=false,
  missingPad=false,number='01',secondNet='',uid='u1',channel,duplicateChannel=false,sharedChannel=false}={}){
  const pcbs={[assigned]:{uuid:assigned,title:'Main',parent_uuid:'',board},
    [loose]:{uuid:loose,title:'Loose',parent_uuid:'',board:''}};
  const profile={boards:{[board]:{uuid:board}},pcbs,schematics:{},sheets:{},panels:{}};
  const files=new Map([['design.eprj3',Buffer.from(JSON.stringify({format:'folder',profile}))]]);
  for(const {title,uuid,board} of Object.values(pcbs)){
    const other=uuid===loose,footprint=other&&!direct?loose+'_e1':base;
    const component=(id,uniqueId=other?uid:'u1')=>row('COMPONENT',id,{attrs:{'Unique ID':uniqueId,'Channel ID':channel}})+
      (duplicateChannel?row('ATTR',id+'channel',{parentId:id,key:'Channel ID',value:channel}):'')+
      ['Designator','Device','Footprint'].map((key,i)=>row('ATTR',id+i,{parentId:id,key,value:['H2',device,footprint][i]})).join('');
    const pad=(id,x)=>row('PAD',id,{num:'01',centerX:x,centerY:0});
    const net=(id,padNet)=>row('PAD_NET',JSON.stringify(['PAD_NET','e1',other?number:'01',id]),{padNet});
    files.set('pcb/'+title+'.epcb2',Buffer.from(
      head('DEVICE',device)+row('META','META',{attributes:{Footprint:base}})+
      head('FOOTPRINT',footprint)+row('META','META',other?{source}:{})+
      (other&&missingPad?'':pad('a',other?12:10))+pad('b',20)+
      head('PCB',uuid)+row('META','META',{title,board,parent:''})+component('e1')+
      (other&&duplicate?component('e2'):'')+(sharedChannel?component('e3','u2'):'')+net('a',other?'VCC':'GND')+
      (other&&missingNet?'':net('b',other?secondNet:''))));
  }
  return {files,project:observeProjectReadOnly('design.eprj3',files)};
}
function compare(options){
  const {project,files}=fixture(options);
  const report=observeLayouts(project,files,board);
  assert.equal(report.engineering_gate,'blocked');
  assert.equal(report.engineering_verified,false);
  assert.equal(report.assignment,'not-applied');
  assert.equal(report.connectivity,'not-inferred');
  assert.equal(report.revision_authority,'unknown');
  assert.equal(report.layouts.length,2);
  const layout=report.layouts.find(l=>l.path===path);
  assert.equal(layout.board,null);
  assert.equal(project.bindings.some(b=>b.path===path),false);
  return layout.components;
}

test('a unique identity with a derived footprint compares same-number pads by local ID',()=>{
  const [component]=compare();
  assert.equal(component.state,'identity-candidate');
  assert.equal(component.relation,'derived');
  const first=component.pads.find(p=>p.id==='a');
  assert.equal(first.reference.source.document_uuid,base);
  assert.equal(first.observed.source.document_uuid,loose+'_e1');
  assert.equal(first.observed.source.line,5);
  assert.equal(first.observed.claims[0].source.path,path);
  assert.equal(first.observed.claims[0].source.field,'/padNet');
  assert.deepEqual(first.delta,{reference:{centerX:10},observed:{centerX:12}});
  assert.deepEqual(component.pads.map(({id,fields,net})=>({id,fields,net})).sort((a,b)=>a.id.localeCompare(b.id)),[
    {id:'a',fields:['centerX'],net:'different'},
    {id:'b',fields:[],net:'blank'}
  ]);
});
test('direct footprint identity still exposes changed template fields',()=>{
  const [component]=compare({direct:true});
  assert.equal(component.state,'identity-candidate');
  assert.equal(component.relation,'direct');
  assert.deepEqual(component.pads.find(p=>p.id==='a').fields,['centerX']);
});
test('missing lineage, a prefix collision or an empty context cannot establish derivation',()=>{
  for(const source of [null,base+'a|'+context,base+'|',base+'|  ',base+'|'+context+'|extra']){
    assert.equal(compare({source})[0].relation,'unknown',String(source));
  }
});
test('duplicate component identities cannot be resolved by record order',()=>{
  const components=compare({duplicate:true});
  assert.deepEqual(components.map(c=>c.state),['unresolved','unresolved']);
});
test('a missing net claim differs from an explicitly blank net on the same pad',()=>{
  for(const [options,state] of [[{missingNet:true},'unknown'],[{},'blank'],[{secondNet:'GND'},'one-blank']]){
    const p=compare(options)[0].pads.find(p=>p.id==='b');
    assert.equal(p.net,state);
    assert.equal(p.declaration_net,state);
  }
});
test('declarations can be compared independently of missing template pads but require exact numbers',()=>{
  const p=compare({missingPad:true})[0].pads.find(p=>p.id==='a');
  assert.equal(p.declaration_net,'different');
  assert.equal(p.net,'unknown');
  assert.equal(p.fields,null);
  for(const pad of compare({number:'1'})[0].pads){
    assert.equal(pad.declaration_net,'unknown');
    assert.equal(pad.net,'unknown');
  }
});
test('both sides of a failed identity match remain visible without inferring a pad pair',()=>{
  const {files,project}=fixture({uid:'different'});
  const layout=observeLayouts(project,files,board).layouts.find(l=>l.path===path);
  assert.equal(layout.unmatched_reference.length,1);
  assert.equal(layout.unmatched_reference[0].document_uuid,assigned);
  assert.equal(layout.components[0].state,'unresolved');
  assert.ok(layout.components[0].pads.every(p=>!p.reference&&p.declaration_net==='unknown'));
});
test('valid but changed unassigned PCB bytes invalidate the original observation',()=>{
  const {files,project}=fixture();
  files.set(path,Buffer.from(files.get(path).toString().replace('"VCC"','"VDD"')));
  assert.throws(()=>observeLayouts(project,files,board),/digest mismatch/i);
});

function channels({channel='$1e7',duplicateChannel,sharedChannel,anotherPage=false,wrongParent=false,attrs={}}={}){
  const {files}=fixture({channel,duplicateChannel,sharedChannel});
  const manifest=JSON.parse(files.get('design.eprj3')),p=manifest.profile;
  p.boards.other={uuid:'other'};
  const unit=(id,claims={})=>row('COMPONENT',id,{attrs:{'Unique ID':'u1',Designator:'H2',Device:device,...claims}});
  for(const [s,b] of [['A',board],['B','other']]){
    p.schematics[s]={uuid:s,name:s,board:b};
    files.set('sch/'+s+'/'+s+'.ecfg',Buffer.from(head('SCH',s)+row('META','META',{board:b,title:s})));
  }
  function page(s,title,body){
    const uuid=s+title;
    p.sheets[uuid]={uuid,title,schematic_uuid:s};
    files.set('sch/'+s+'/'+title+'.esch2',Buffer.from(head('SCH_PAGE',uuid)+
      row('META','META',{title,schematic:wrongParent?'B':s})+body));
  }
  page('A','P1',unit('e7',attrs)+unit('e70'));
  page('B','P1',unit('e7')+unit('e8'));
  if(anotherPage)page('A','P2',unit('e7'));
  files.set('design.eprj3',Buffer.from(JSON.stringify(manifest)));
  const project=observeProjectReadOnly('design.eprj3',files);
  return {files,read:()=>observeLayoutChannels(project,files,board)};
}
const mainChannel=options=>channels(options).read().layouts.find(l=>l.uuid===assigned).components[0];

test('channel lookup keeps literal matches on both boards and distinguishes units sharing a UID',()=>{
  const report=channels().read();
  assert.equal(report.kind,'source-layout-channels');
  assert.equal(report.engineering_verified,false);
  assert.equal(report.assignment,'not-applied');
  const main=report.layouts.find(l=>l.uuid===assigned).components[0];
  assert.equal(main.state,'same-board');
  assert.equal(main.same_board_uid_units,2);
  assert.equal(main.channel.value,'$1e7');
  assert.equal(main.channel.claims[0].source.field,'/attrs/Channel ID');
  assert.deepEqual(main.matches.map(m=>m.source.path).sort(),['sch/A/P1.esch2','sch/B/P1.esch2']);
  assert.ok(main.matches.every(m=>m.source.atom_id==='e7'&&m.uid_equal&&m.designator_equal&&m.device_equal));
  const free=report.layouts.find(l=>l.uuid===loose).components[0];
  assert.equal(free.state,'unassigned');
  assert.equal(free.same_board_uid_units,null);
  assert.equal(mainChannel({channel:'$1e8'}).state,'other-board-only');
  assert.equal(mainChannel({anotherPage:true}).state,'ambiguous');
});
test('prefixes, bare IDs and identical duplicate channel claims cannot select a unit',()=>{
  for(const channel of ['$1e','$1e700','e7','$2e7']){
    const c=mainChannel({channel});
    assert.equal(c.state,'unmatched',channel);
    assert.deepEqual(c.matches,[]);
  }
  assert.equal(mainChannel({sharedChannel:true}).state,'ambiguous');
  assert.equal(mainChannel({channel:''}).state,'unknown');
  const c=mainChannel({duplicateChannel:true});
  assert.equal(c.state,'unknown');
  assert.equal(c.channel.state,'ambiguous');
  assert.equal(c.channel.claims.length,2);
});
test('a complete other-board match cannot resolve missing or conflicting same-board claims',()=>{
  const missing=mainChannel({attrs:{Device:undefined}});
  assert.equal(missing.state,'incomplete');
  assert.equal(missing.matches.find(m=>m.board===board).device_equal,null);
  const conflict=mainChannel({attrs:{Designator:'H3',Device:undefined}});
  assert.equal(conflict.state,'conflict');
  assert.equal(conflict.matches.find(m=>m.board===board).designator_equal,false);
});
test('channel lookup rejects changed page bytes or a different parent in page META',()=>{
  const {files,read}=channels(),page='sch/A/P1.esch2';
  files.set(page,Buffer.from(files.get(page).toString().replace('"e7"','"e9"')));
  assert.throws(read);
  assert.throws(channels({wrongParent:true}).read);
});
