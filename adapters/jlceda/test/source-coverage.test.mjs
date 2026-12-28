import test from 'node:test';
import assert from 'node:assert/strict';
import {observeProjectReadOnly} from '../build/source-project.js';
import {observeSourceCoverage,focusSourceConflicts} from '../build/source-coverage.js';
import {observeBoundaryClaims,observeFootprintClaims,observeSelectedClaims} from '../build/source-footprint-claims.js';
import {observeNativeE5Coverage,observeNativeE5WireTrace} from '../build/native-e5-endpoint-readback.js';
import {prepareScopedPageContacts,prepareSourceEndpoints} from '../build/source-endpoints.js';
import {observeSourceContacts} from '../build/source-contacts.js';
import {joinWireTrace} from '../build/source-wire-trace.js';

const [board,page,pcb,sch,device,symbol,footprint,projectId]='12345678'.split('').map(s=>s.repeat(32));
const alternate='a'.repeat(32);
const head=(docType,uuid)=>[{type:'DOCHEAD'},{docType,uuid,client:'test'}];
const row=(type,id,data)=>[{type,id,ticket:1},data];
const attr=(id,key,value)=>row('ATTR',id+key,{parentId:id,key,value});
const bytes=rows=>Buffer.from(rows.map(([a,b])=>JSON.stringify(a)+'||'+JSON.stringify(b)+'|\n').join(''));
function fixture({net='rail',pcbNet=net,extra=false,duplicate=false,wrongSymbol=false,other='',designator='R1',orphan=false,
  otherNets=[],secondBoard=false,peer=false,noSymbol=false,schMeta=footprint,pcbMeta,enetFootprint=footprint,
  pcbFootprint=footprint,padNumber='01',duplicateUid=false,noDeclaration=false,noSchFootprint=false,
  multi=false,localPad='pad',pcbDevice=device,alternateId='pad',alternatePad={num:'01'},conflictingPad=false}={}) {
  const profile={boards:{[board]:{uuid:board}},schematics:{[sch]:{uuid:sch,name:'S',board}},
    sheets:{[page]:{uuid:page,schematic_uuid:sch,title:'P'}},pcbs:{[pcb]:{uuid:pcb,title:'Board',board,parent_uuid:''}},panels:{}};
  const props={'Unique ID':'link',Device:device,Symbol:symbol,Footprint:footprint,Designator:'R1'};
  const pin={number:'01',name:'P',net};
  const components={link:{props:{...props,Footprint:enetFootprint},pinInfoMap:{'01':pin}}};
  if(multi)components.link.pinInfoMap['02']={number:'02',name:'Q',net:'second'};
  const peerProps={...props,'Unique ID':'peer',Designator:'R3'};
  if(peer)components.peer={props:peerProps,pinInfoMap:{'01':{...pin,net:pcbNet}}};
  if(other)components[other]={props:{'Unique ID':other,Designator:'R2'},pinInfoMap:{'01':pin}};
  const enet=Buffer.from(JSON.stringify({version:'2.0.0',projectId,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},components}));
  const instance=(id,uid)=>[row('COMPONENT',id,{attrs:uid==='peer'?peerProps:{...props,'Unique ID':uid,Designator:designator,Footprint:pcbFootprint,Device:pcbDevice}}),
    ...(noDeclaration?[]:[row('PAD_NET',JSON.stringify(['PAD_NET',id,padNumber,localPad]),{padNet:pcbNet})]),
    ...(multi?[row('PAD_NET',JSON.stringify(['PAD_NET',id,'02','other']),{padNet:'second'})]:[])];
  const title=row('META','META',{title:'R0603'});
  const second='9'.repeat(32);
  if(secondBoard)profile.pcbs[second]={uuid:second,title:'Other',board,parent_uuid:''};
  const files=new Map([['f.eprj3',Buffer.from(JSON.stringify({format:'folder',profile}))],
    ['sch/S/S.ecfg',bytes([head('SCH',sch),row('META','META',{board})])],
    ['sch/S/P.esch2',bytes([head('DEVICE',device),row('META','META',{attributes:{Symbol:wrongSymbol?device:symbol,Footprint:schMeta}}),
      head('SYMBOL',symbol),row('PART','R',{}),row('PIN','pin',{partId:'R'}),row('ATTR','pinPin Number',{partId:'R',parentId:'pin',key:'Pin Number',value:'01'}),
      row('ATTR','pinPin Name',{partId:'R',parentId:'pin',key:'Pin Name',value:'P'}),
      ...(multi?[row('PART','S',{}),row('PIN','q',{partId:'S'}),
        row('ATTR','qn',{partId:'S',parentId:'q',key:'Pin Number',value:'02'}),
        row('ATTR','qv',{partId:'S',parentId:'q',key:'Pin Name',value:'Q'})]:[]),
      head('SCH_PAGE',page),row('COMPONENT','r',{partId:'R'}),
      ...(multi?[row('COMPONENT','u',{partId:'S'}),...Object.entries(props)
        .filter(([k])=>k!=='Symbol'&&k!=='Footprint').map(([key,v])=>attr('u',key,v))]:[]),...Object.entries(props)
        .filter(([k])=>(!noSymbol||k!=='Symbol')&&(!noSchFootprint||k!=='Footprint')).map(([key,v])=>attr('r',key,v)),
      ...(peer?[row('COMPONENT','s',{partId:'R'}),...Object.entries(peerProps).map(([key,v])=>attr('s',key,v))]:[]),
      row('COMPONENT','unknown',{partId:'label'})])],
    ['pcb/Board.epcb2',bytes([
      ...(pcbMeta===undefined?[]:[head('DEVICE',device),
        ...(pcbMeta===null?[]:[row('META','META',{attributes:{Symbol:symbol,Footprint:pcbMeta}})]),
        head('FOOTPRINT',alternate),title,...(alternatePad?[row('PAD',alternateId,alternatePad)]:[])]),
      head('FOOTPRINT',footprint),...(pcbMeta===undefined?[]:[title]),...(multi?[row('PAD','other',{num:'02'})]:[]),row('PAD','pad',{num:padNumber}),
      ...(duplicate?[row('PAD','pad2',{num:'01'})]:[]),head('PCB',pcb),...instance('r','link'),
      ...(duplicateUid?instance('r4','link'):[]),
      ...(conflictingPad?[row('PAD_NET',JSON.stringify(['PAD_NET','r','02','pad']),{padNet:'other'})]:[]),
      ...(extra?instance('r2','pcb-only'):[]),
      ...(peer?instance('s','peer'):[]),
      ...otherNets.map((padNet,i)=>row('PAD_NET',JSON.stringify(['PAD_NET','r2',String(i+2),'missing'+i]),{padNet})),
      ...(orphan?instance('r3','orphan').slice(1):[])])]]);
  if(secondBoard)files.set('pcb/Other.epcb2',bytes([head('PCB',second),...instance('r2','other')]));
  const project=observeProjectReadOnly('f.eprj3',files,{project_uuid:projectId,enet:{path:'reader/project-netlist.enet',bytes:enet}});
  return [project,board,page,enet,projectId];
}
const run=options=>observeSourceCoverage(...fixture(options));

function claims(options) {
  const report=observeFootprintClaims(...fixture(options));
  assert.equal(report.engineering_gate,'blocked');
  assert.equal(report.engineering_verified,false);
  assert.equal(report.revision_authority,'unknown');
  return report.rows.map(r=>[r.uid,r.state,r.pins.map(p=>[p.number,p.state])]);
}
test('footprint claims preserve distinct same-title UUIDs and every ENET component',()=>{
  assert.deepEqual(claims({schMeta:alternate,pcbMeta:alternate,other:'export-only'}).sort(),[
    ['export-only','unresolved',[['01','unresolved']]],
    ['link','instance-vs-device',[['01','equal']]]
  ]);
  assert.deepEqual(claims({pcbMeta:footprint}),[['link','all-explicit-agree',[['01','equal']]]]);
});
test('footprint claims require both device declarations, all instance UUIDs and a unique board identity',()=>{
  for(const opts of [{pcbMeta:undefined},{pcbMeta:null},{schMeta:alternate},{pcbMeta:alternate},{enetFootprint:alternate},
    {pcbFootprint:alternate},{designator:'R2'},{duplicateUid:true}])
    assert.deepEqual(claims({pcbMeta:footprint,...opts}),[['link','unresolved',[['01','unresolved']]]],JSON.stringify(opts));
});
test('footprint pin comparison preserves blanks and requires an exact unique pad and declaration',()=>{
  for(const [opts,state] of [[{net:'',pcbNet:'rail'},'blank'],[{pcbNet:' '},'blank'],[{pcbNet:'Rail'},'different'],
    [{duplicate:true},'unresolved'],[{padNumber:'1'},'unresolved'],[{noDeclaration:true},'unresolved']])
    assert.deepEqual(claims({schMeta:alternate,pcbMeta:alternate,...opts}),[['link','instance-vs-device',[['01',state]]]],JSON.stringify(opts));
});

test('footprint template digests distinguish same-title records, absent templates and empty PAD lists',()=>{
  for(const [alternatePad,expected] of [[{num:'01',defaultPad:{width:12}},'different'],[null,'unknown'],[{num:'01'},'equal']]){
    const report=observeFootprintClaims(...fixture({pcbMeta:alternate,schMeta:alternate,alternatePad}));
    const {comparison}=report.rows[0];
    assert.equal(comparison.pcb_titles,'equal');
    assert.equal(comparison.pcb_ordered_pads,expected);
    assert.equal(comparison.device_pads_across_files,'unknown');
    assert.equal(report.templates.length,4);
    assert.equal(report.templates.find(t=>t.binding===page&&t.uuid===alternate).line,null);
    assert.equal(report.templates.find(t=>t.binding===pcb&&t.uuid===alternate).pads[0]?.defaultPad?.width,alternatePad?.defaultPad?.width);
  }
});
test('missing schematic claim cannot mask a four-way split or confer inheritance',()=>{
  for(const [meta,n] of [[footprint,1],[alternate,0]]){
    const report=observeFootprintClaims(...fixture({noSchFootprint:true,pcbMeta:meta,schMeta:meta}));
    assert.equal(report.summary.only_missing_schematic,n);
    assert.equal(report.rows[0].state,'unresolved');
    assert.equal(report.rows[0].issues.includes('device-export-footprint-conflict'),n===0);
  }
});
test('unknown UID and conflicting PAD_NET for one pad preserve all source records',()=>{
  const args=fixture({pcbMeta:footprint,other:' ',conflictingPad:true});
  const {rows}=observeFootprintClaims(...args);
  assert.equal(rows.find(c=>c.uid===' ').pins[0].state,'unresolved');
  const pin=rows.find(c=>c.uid==='link').pins[0];
  assert.equal(pin.state,'unresolved');
  assert.deepEqual(pin.declarations.map(d=>d.number),['01','02']);
  assert.notEqual(pin.declarations[0].source.line,pin.declarations[1].source.line);
  const changed=structuredClone(args[0]);
  changed.bindings.find(b=>b.uuid===pcb).path='pcb/Other.epcb2';
  assert.throws(()=>observeFootprintClaims(changed,...args.slice(1)),/layouts/);
  assert.throws(()=>observeFootprintClaims(args[0],sch,page,args[3],projectId),/board/);
  assert.throws(()=>observeFootprintClaims(args[0],board,page,Buffer.concat([args[3],Buffer.from(' ')]),projectId),/witness/);
});

function wire(options) {
  const args=fixture(options);
  assert.throws(()=>prepareSourceEndpoints(args[0],page),/Strict folder/);
  const {preparation,missing}=prepareScopedPageContacts(args[0],page);
  const contacts=observeSourceContacts(preparation,{schema_version:4,kind:'exact-wire-endpoints',unit:'sch-raw-0.01inch',
    axis:'up',rows:[],electrical_connectivity:'not-verified',wire_geometry:{groups:[],cross_group_intersections:[],electrical_connectivity:'not-verified'}});
  return [observeSourceCoverage(...args),contacts,missing];
}
test('wire trace preserves blank names and unsupported coordinates without inventing NC or connectivity',()=>{
  const t=joinWireTrace(...wire({net:''}));
  assert.equal(t.pins[0].exported.net,'');
  assert.equal(t.pins[0].exported.pcb.net,'');
  assert.equal(t.pins[0].exported.intentional_nc,'unknown');
  assert.equal(t.pins[0].state,'unsupported-geometry');
  assert.equal(t.trace_summary.mapped_without_contact,0);
  assert.equal(t.engineering_gate,'blocked');
  assert.equal(t.connectivity,'not-inferred');
});
test('wire trace separates absent instance symbols from unresolved ENET pins and missing observations',()=>{
  const args=wire({noSymbol:true,other:'unresolved'});
  const t=joinWireTrace(...args);
  assert.deepEqual(t.unsupported_export_pins.map(p=>p.id),['link']);
  assert.deepEqual(t.unresolved_export_pins.map(p=>p.id),['unresolved']);
  assert.equal(t.trace_summary.unsupported_page_pin_rows,1);
  assert.equal(t.geometry_gaps[0].source.atom_id,'r');
  assert.equal(t.trace_summary.mapped_pins,0);
  args[2].clear();
  assert.throws(()=>joinWireTrace(...args),/census/);
});
test('wire trace rejects wrong scope, changed source, duplicate mapping and coercion of 01 to 1',()=>{
  for(const change of [(c,t)=>t.selection.board='other',(c,t)=>t.selection.page_uuid='other',
    (c,t)=>t.pins[0].component_source.line++,(c,t)=>t.pins[0].pin_source.sha256='changed',
    (c,t)=>t.pins.push(t.pins[0]),c=>c.exported.push(c.exported[0]),c=>c.exported[0].pins[0].number='1',
    c=>c.exported[0].pins[0].source_pin=null]){
    const args=wire();change(...args);
    assert.throws(()=>joinWireTrace(...args),/wire trace/i);
  }
});
test('wire trace requires original native evidence',async()=>{
  await assert.rejects(observeNativeE5WireTrace('D:\\absent-e5-wire-run'));
});

test('conflict focus keeps reverse declarations on the actual instance, including unknown pads and blank nets',()=>{
  const r=run({pcbNet:'different',extra:true,otherNets:['third',''],other:'extra/~'});
  const before=structuredClone(r),f=focusSourceConflicts(r);
  assert.deepEqual(r,before);
  assert.equal(f.pins.length,2);
  assert.equal(f.pins.find(p=>p.id==='extra/~').state,'unresolved-page-pin');
  assert.equal(f.instances.length,1);
  const owner=f.instances[0];
  assert.equal(owner.source.atom_id,'r2'); // Both owners have the same designator.
  assert.equal(owner.uid_group,'pcb-only');
  assert.deepEqual(owner.touched_nets,['different']);
  assert.deepEqual(owner.unpaired_declarations.map(d=>d.net),['different','third','']);
  assert.equal(owner.unpaired_declarations[1].state,'local-pad-not-found');
  assert.equal(f.connectivity,'not-inferred');
  assert.equal(f.engineering_gate,'blocked');
  assert.deepEqual(f.blockers,r.blockers);
});
test('focus excludes same-set differences, blanks and unresolved identities without clearing blockers',()=>{
  for(const opts of [{pcbNet:'renamed'},{net:' ',pcbNet:'x'},{extra:true,wrongSymbol:true}]){
    const f=focusSourceConflicts(run(opts));
    assert.deepEqual([f.pins,f.differences,f.instances],[[],[],[]]);
    assert.equal(f.engineering_verified,false);
    assert.ok(f.blockers.includes('revision-authority-unknown'));
  }
});
test('focus includes the already paired side of a PCB net with a different ENET name',()=>{
  const f=focusSourceConflicts(run({peer:true,pcbNet:'other'}));
  assert.equal(f.differences.length,1);
  assert.equal(f.differences[0].pcb_total,2);
  assert.deepEqual(f.pins.map(p=>[p.instance.atom_id,p.state]),[['r','conflict'],['s','equal']]);
});
test('multiple PCB documents never share reverse context by net name',()=>{
  const f=focusSourceConflicts(run({pcbNet:'different',secondBoard:true}));
  assert.equal(f.summary.board_pcb_documents,2);
  assert.equal(f.reverse_scope,'requires-single-pcb');
  assert.equal(f.instances,null);
});
test('reverse owner cannot be borrowed by atom id from another PCB or a malformed declaration',()=>{
  for(const field of [{document_uuid:sch},{atom_id:'["PAD_NET","r2","02","pad"]'},{atom_id:'["PAD_NET","r2","01","bad"]'}]){
    const r=run({pcbNet:'different',extra:true});
    Object.assign(r.unpaired_pcb_declarations[0].source,field);
    assert.throws(()=>focusSourceConflicts(r),/reverse PAD_NET/);
  }
});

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
test('a second number on the same local pad prevents both equality and same-set comparisons',()=>{
  for(const pcbNet of ['rail','different']){
    const r=run({conflictingPad:true,pcbNet});
    assert.deepEqual(r.summary.comparison,{'unresolved-pad-declaration':1});
    assert.equal(r.exported[0].pins[0].pcb,null);
    assert.deepEqual(r.unpaired_pcb_declarations.map(d=>[d.number,d.net,d.state]),[
      ['01',pcbNet,'exact-template-reference'],['02','other','pad-number-conflict']]);
    assert.deepEqual(r.differences,[]);
    assert.ok(r.blockers.includes('board-comparison-incomplete-or-conflicting'));
  }
});
test('separate instances may use the same template pad ID without sharing declarations',()=>{
  const r=run({peer:true});
  assert.deepEqual(r.summary.comparison,{equal:2});
  assert.deepEqual(r.unpaired_pcb_declarations,[]);
  assert.deepEqual(r.exported.map(c=>JSON.parse(c.pins[0].pcb.source.atom_id)),[
    ['PAD_NET','r','01','pad'],['PAD_NET','s','01','pad']]);
});
test('mismatched board, changed ENET bytes, orphan PAD_NET and missing native evidence fail closed',async()=>{
  const args=fixture();
  assert.throws(()=>observeSourceCoverage(args[0],sch,...args.slice(2)),/board and page/);
  args[3]=Buffer.concat([args[3],Buffer.from(' ')]);
  assert.throws(()=>observeSourceCoverage(...args),/digest/);
  assert.throws(()=>run({orphan:true}),/PAD_NET|declaration inventory/);
  await assert.rejects(observeNativeE5Coverage('D:\\absent-e5-source-coverage-run'));
});

const boundary=(options={},ids=['s'])=>observeBoundaryClaims(...fixture({peer:true,pcbMeta:footprint,...options}),ids);
const conflict={schMeta:alternate,pcbMeta:alternate};
test('boundary reverses with the selection and preserves exact raw numbers and page owners',()=>{
  for(const [selected,uid,owner] of [['s','link','r'],['r','peer','s']]){
    const report=boundary({},[selected]);
    assert.equal(report.engineering_gate,'blocked');
    assert.equal(report.engineering_verified,false);
    assert.equal(report.summary.boundary_nets,1);
    assert.equal(report.summary.external_pins,1);
    const [net]=report.nets,[e]=net.external;
    assert.equal(net.raw_name,'rail');
    assert.deepEqual([e.uid,e.number,e.pin.source.component.atom_id,e.page_link],[uid,'01',owner,'exact']);
    assert.equal(net.selected[0].source_mapping.component_source.atom_id,selected);
    assert.equal(report.components[0].uid,uid);
    assert.equal(e.footprint_state,'all-explicit-agree');
  }
});
test('boundary keeps footprint conflict or missing field separate from page linkage',()=>{
  const report=boundary(conflict),e=report.nets[0].external[0];
  assert.deepEqual([e.footprint_state,e.pin.state,e.page_link],['instance-vs-device','equal','exact']);
  assert.deepEqual([report.summary.conflict_nets,report.summary.conflict_components,report.summary.conflict_pins],[1,1,1]);
  const missing=boundary({noSchFootprint:true}).nets[0].external[0];
  assert.deepEqual(missing.issues,['missing-schematic-footprint']);
  assert.equal(missing.page_link,'exact');
  assert.equal(missing.footprint_state,'unresolved');
});
test('boundary inspects local pad ID before number and leaves an empty template unknown',()=>{
  for(const [opts,state] of [[{},'same-number'],[{alternatePad:{num:'1'}},'number-differs-or-unknown'],
      [{alternateId:'other'},'absent'],[{alternatePad:null},'unknown']]){
    const report=boundary({...conflict,...opts});
    assert.equal(report.nets[0].external[0].device_pad_id,state);
    assert.equal(report.summary.absent_device_pad_ids,Number(state==='absent'));
  }
});
test('boundary retains duplicate and missing PAD and PAD_NET evidence',()=>{
  for(const [opts,pads,declarations] of [[{duplicate:true},2,1],[{conflictingPad:true},1,2],
      [{padNumber:'1'},0,0],[{noDeclaration:true},1,0]]){
    const e=boundary({...conflict,...opts}).nets[0].external[0];
    assert.deepEqual([e.pin.state,e.pin.pads.length,e.pin.declarations.length,e.device_pad_id],
      ['unresolved',pads,declarations,'unknown']);
  }
});
test('boundary counts unlocated exports without inventing a page link or NC',()=>{
  const report=boundary({other:'x/~'}),e=report.nets[0].external.find(p=>p.uid==='x/~');
  assert.equal(report.summary.external_pins,2);
  assert.equal(report.summary.unresolved_page_pins,1);
  assert.deepEqual([e.pointer,e.pin.source,e.page_link,e.pin.intentional_nc],
    ['/components/x~1~0/pinInfoMap/01',null,'unresolved','unknown']);
});
test('boundary excludes internal, empty and distinct raw names and rejects whitespace-only boundary nets',()=>{
  for(const r of [boundary({},['r','s']),boundary({net:''}),boundary({pcbNet:'Rail'})])assert.deepEqual(r.nets,[]);
  assert.throws(()=>boundary({net:' '}),/Blank boundary net/);
});
test('boundary rejects ambiguous or unlocated selection and changed ENET bytes',()=>{
  for(const ids of [[],['s','s'],['missing'],['r','unknown']])assert.throws(()=>boundary({},ids));
  const args=fixture({peer:true});
  args[3]=Buffer.concat([args[3],Buffer.from(' ')]);
  assert.throws(()=>observeBoundaryClaims(...args,['s']),/witness mismatch/);
});

const selected=(options={},ids=['r'])=>observeSelectedClaims(...fixture({pcbMeta:footprint,...options}),ids);
test('selected claims follow all units and reversed PAD order without inheriting direct fields',()=>{
  const opts={multi:true,noSymbol:true,noSchFootprint:true};
  const result=selected(opts,['u','r']);
  assert.deepEqual(result.summary,{components:1,primitives:2,pins:2,by_state:{equal:2},
    missing_direct_footprints:2,missing_direct_symbols:2});
  assert.deepEqual([result.engineering_gate,result.engineering_verified,result.physical_mapping,result.inheritance],
    ['blocked',false,'unverified','not-applied']);
  const [r]=result.rows;
  assert.equal(r.footprint_state,'unresolved');
  assert.deepEqual(r.primitives.map(c=>[c.primitive_id,c.part_id,c.footprint.state,c.device_footprint.value,
    c.pins[0].source.atom_id,c.pins[0].enet_pin.number,c.pins[0].pads[0].atom_id,c.pins[0].declarations[0].net]),
    [['r','R','missing',footprint,'pin','01','pad','rail'],['u','S','missing',footprint,'q','02','other','second']]);
  assert.throws(()=>selected(opts),/Partial multiunit/);
});
test('selected claims retain layout conflicts even for an exact export pointer and matching net',()=>{
  for(const opts of [{extra:true},{duplicateUid:true},{secondBoard:true},{designator:'R2'},
    {pcbDevice:alternate},{pcbFootprint:alternate},{enetFootprint:alternate}]){
    const [row]=selected(opts).rows;
    assert.ok(row.issues.length);
    assert.equal(row.primitives[0].pins[0].state,'unresolved-layout',JSON.stringify(opts));
    if(opts.extra)assert.equal(row.designator_owners.length,2);
  }
});
test('selected claims distinguish device disagreement, absent, ambiguous and conflicting local pads, blanks and raw names',()=>{
  for(const [opts,state] of [[conflict,'equal'],[{noDeclaration:true},'missing'],[{padNumber:'1'},'missing'],
    [{localPad:'other'},'conflict'],[{duplicate:true},'ambiguous'],[{conflictingPad:true},'ambiguous'],
    [{net:''},'blank'],[{pcbNet:' '},'blank'],[{pcbNet:'Rail'},'different']]){
    const [row]=selected(opts).rows,[pin]=row.primitives[0].pins;
    assert.deepEqual([pin.state,pin.intentional_nc],[state,'unknown'],JSON.stringify(opts));
    if(opts===conflict)assert.equal(row.footprint_state,'conflict');
    if(opts.conflictingPad)assert.equal(pin.declarations.length,2);
  }
});
test('selected claims reject unbound, duplicate, missing or unidentified primitives and changed bytes',()=>{
  for(const ids of [[],['r','r'],['absent'],['unknown']])assert.throws(()=>selected({},ids));
  const args=fixture();
  args[3]=Buffer.concat([args[3],Buffer.from(' ')]);
  assert.throws(()=>observeSelectedClaims(...args,['r']),/witness mismatch/);
});
