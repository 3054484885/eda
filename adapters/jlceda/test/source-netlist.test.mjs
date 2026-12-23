import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir,mkdtemp,readFile,writeFile,realpath,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,dirname,basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { observeProject,observeProjectReadOnly } from '../build/source-project.js';
import { observeNetlistBinding,observeScopedNetlistBinding } from '../build/source-netlist.js';
import {compareModulePads,sourcePadEvidence} from '../build/module-pads.js';

// Partial source parser fixtures, deliberately not generated deliverable EDA designs.
const row=(type,id,data)=>JSON.stringify({type,...(id?{id,ticket:1}:{})})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',null,{docType,uuid,client:'fixture'});
const attr=(id,parent,key,value)=>row('ATTR',id,{parentId:parent,key,value});
function fixture({uid='u/~',number='01',net=' GND ',padNet=net,extraSch='',extraPcb='',extraLibrary='',schUid=uid,pcbUid=uid}={}) {
  const manifest={format:'folder',profile:{boards:{b:{uuid:'b'}},schematics:{s:{uuid:'s',name:'Main',board:'b'}},
    sheets:{p:{uuid:'p',title:'Page',schematic_uuid:'s'}},pcbs:{c:{uuid:'c',title:'Board',board:'b',parent_uuid:''}},panels:{}}};
  const sch=head('SYMBOL','symbol')+row('PART','part',{})+row('PIN','pin',{partId:'part'})+
    attr('num','pin','Pin Number',number)+attr('name','pin','Pin Name','VDD')+extraLibrary+
    head('SCH_PAGE','p')+row('COMPONENT','sch',{partId:'part'})+attr('uid','sch','Unique ID',schUid)+
    attr('sym','sch','Symbol','symbol')+attr('dev','sch','Device','device')+attr('fp','sch','Footprint',null)+
    attr('des','sch','Designator','U1')+extraSch;
  const pcb=head('FOOTPRINT','footprint')+row('PAD','pad',{num:number})+
    head('PCB','c')+row('COMPONENT','pcb',{})+attr('uid','pcb','Unique ID',pcbUid)+attr('fp','pcb','Footprint','footprint')+
    attr('dev','pcb','Device','device')+attr('des','pcb','Designator','U1')+
    row('PAD_NET',JSON.stringify(['PAD_NET','pcb',number,'pad']),{padNet})+extraPcb;
  const files=new Map([['design.eprj3',Buffer.from(JSON.stringify(manifest))],['sch/Main/Main.ecfg',Buffer.from(head('SCH','s')+row('META','META',{board:'b'}))],
    ['sch/Main/Page.esch2',Buffer.from(sch)],['pcb/Board.epcb2',Buffer.from(pcb)]]);
  const enet={version:'2.0.0',components:{[uid]:{props:{'Unique ID':uid,Designator:'U1',Device:'device',Symbol:'symbol',Footprint:'footprint'},
    pinInfoMap:{[number]:{number,name:'VDD',net,props:{'Pin Number':number}}}}},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}};
  return {files,enet};
}
const execute=f=>observeNetlistBinding(observeProject('design.eprj3',f.files),Buffer.from(JSON.stringify(f.enet)),'b');
function multiPageFixture(otherUid='other',selectedUnresolved=false) {
  const f=fixture(),manifest=JSON.parse(f.files.get('design.eprj3').toString());
  if(selectedUnresolved) f.files.set('sch/Main/Page.esch2',Buffer.from(f.files.get('sch/Main/Page.esch2').toString()+row('COMPONENT','selectedNoUid',{})+attr('selectedDes','selectedNoUid','Designator','U4')));
  manifest.profile.sheets.p2={uuid:'p2',title:'Page2',schematic_uuid:'s'};
  f.files.set('design.eprj3',Buffer.from(JSON.stringify(manifest)));
  const page2=head('SYMBOL','symbol')+row('PART','part',{})+row('PIN','pin',{partId:'part'})+
    attr('num2','pin','Pin Number','01')+attr('name2','pin','Pin Name','VDD')+
    head('SCH_PAGE','p2')+row('COMPONENT','sch2',{partId:'part'})+
    attr('uid2','sch2','Unique ID',otherUid)+attr('sym2','sch2','Symbol','symbol')+
    attr('dev2','sch2','Device','device')+attr('fp2','sch2','Footprint',null)+attr('des2','sch2','Designator','U2')+
    row('COMPONENT','sch3',{partId:'part'})+attr('sym3','sch3','Symbol','symbol')+
    attr('dev3','sch3','Device','device')+attr('fp3','sch3','Footprint',null)+attr('des3','sch3','Designator','U3');
  f.files.set('sch/Main/Page2.esch2',Buffer.from(page2));
  const component=structuredClone(f.enet.components['u/~']);
  component.props['Unique ID']=otherUid;component.props.Designator='U2';
  f.enet.components[otherUid]=component;
  return f;
}

function pair(net,padNet,uid='second') {
  const extraPcb=row('COMPONENT','other',{})+attr('u2','other','Unique ID',uid)+attr('f2','other','Footprint','footprint')+
    attr('d2','other','Device','device')+attr('r2','other','Designator','U2')+
    row('PAD_NET',JSON.stringify(['PAD_NET','other','01','pad']),{padNet});
  const f=fixture({net:'A',padNet:'B',extraPcb});
  const second=structuredClone(f.enet.components['u/~']);
  second.props['Unique ID']='second';second.props.Designator='U2';second.pinInfoMap['01'].net=net;
  f.enet.components.second=second;return execute(f).net_partition;
}
test('scoped readonly audit is isolated, board-limited and retains full inventory and exclusions',()=>{
  const f=fixture(),scoped=observeProjectReadOnly('design.eprj3',f.files),bytes=Buffer.from(JSON.stringify(f.enet));
  const report=observeScopedNetlistBinding(scoped,bytes,'b','p');
  assert.equal(report.kind,'jlceda-source-scoped-netlist-observation');
  assert.equal(report.design_wide_coverage,'unverified');
  assert.equal(report.selected_source_scope.board,'b');
  assert.equal(report.selected_source_scope.document_uuid,'p');
  assert.equal(report.selected_source_scope.document_type,'SCH_PAGE');
  assert.deepEqual(report.selected_source_scope.selected_unique_ids,['u/~']);
  assert.equal(report.selected_source_scope.source_documents[0].document_uuid,'p');
  assert.deepEqual(report.inventory,scoped.inventory);
  assert.deepEqual(report.excluded_design_files,scoped.excluded_design_files);
  assert.equal(report.summary.host_verification,'not-run');
  assert.equal(report.summary.electrical_verification,'not-run');
  assert.equal(report.summary.connectivity,'export-claims-only');
  assert.equal(report.net_partition,null);
  assert.equal(report.bindings.length,1);
  assert.throws(()=>observeScopedNetlistBinding(scoped,bytes,'unknown','p'),/known board/);
  assert.throws(()=>observeScopedNetlistBinding(scoped,bytes,'b','absent'),/page not found/);
  assert.throws(()=>observeScopedNetlistBinding(scoped,Buffer.alloc(0),'b','p'),/ENET source/);
  const strict=observeNetlistBinding(observeProject('design.eprj3',f.files),bytes,'b');
  assert.equal(strict.kind,'jlceda-source-netlist-observation');
  assert.equal(Object.hasOwn(strict,'design_wide_coverage'),false);
});
test('scoped summary excludes other-page matches and unresolved components',()=>{
  const f=multiPageFixture('other'),report=observeScopedNetlistBinding(observeProjectReadOnly('design.eprj3',f.files),Buffer.from(JSON.stringify(f.enet)),'b','p');
  assert.deepEqual(report.bindings.map(b=>b.unique_id),['u/~']);
  assert.equal(report.summary.bindings,1);
  assert.equal(report.summary.identity_candidates,1);
  assert.equal(report.summary.export_only,0);
  assert.equal(report.summary.unresolved_source_components,0);
  assert.equal(report.summary.excluded_scope_bindings,1);
  assert.equal(report.summary.out_of_scope_components,2);
  assert.equal(report.unresolved_source_components.length,0);
  assert.equal(report.selected_source_scope.cross_page_identity_collisions.length,0);
  const withSelectedUnknown=multiPageFixture('other',true);
  const selectedUnknownReport=observeScopedNetlistBinding(observeProjectReadOnly('design.eprj3',withSelectedUnknown.files),Buffer.from(JSON.stringify(withSelectedUnknown.enet)),'b','p');
  assert.equal(selectedUnknownReport.summary.unresolved_source_components,1);
  assert.equal(selectedUnknownReport.unresolved_source_components.length,1);
  assert.equal(selectedUnknownReport.unresolved_source_components[0].source.document_uuid,'p');
});
test('scoped summary withholds a selected UID repeated on another schematic page',()=>{
  const f=multiPageFixture('u/~'),report=observeScopedNetlistBinding(observeProjectReadOnly('design.eprj3',f.files),Buffer.from(JSON.stringify(f.enet)),'b','p');
  assert.equal(report.bindings.length,0);
  assert.deepEqual(report.selected_source_scope.cross_page_identity_collisions,['u/~']);
  assert.equal(report.summary.bindings,0);
  assert.equal(report.summary.identity_candidates,0);
  assert.equal(report.summary.ambiguous_cross_page_identities,1);
  assert.equal(report.summary.excluded_scope_bindings,1);
  assert.equal(report.summary.unresolved_source_components,0);
  assert.equal(report.summary.out_of_scope_components,3);
  assert.equal(report.correspondence.correspondences.length,0);
});
test('scoped declaration audit keeps empty net declarations and never upgrades them to NC',()=>{
  const f=fixture({net:''}),report=observeScopedNetlistBinding(observeProjectReadOnly('design.eprj3',f.files),Buffer.from(JSON.stringify(f.enet)),'b','p');
  assert.equal(report.bindings[0].pad_candidates[0].net_comparison,'equal-export-declaration');
  assert.equal(report.bindings[0].pad_candidates[0].export_pin.intentional_nc,'unknown');
  assert.equal(report.summary.electrical_verification,'not-run');
});
test('reciprocal endpoint sets distinguish swapped labels from split and merged nets',()=>{
  assert.deepEqual(pair('B','A').enet.map(n=>[n.state,n.peers]),[['rename-candidate',['B']],['rename-candidate',['A']]]);
  assert.equal(pair('A','B').enet[0].members.length,2);
  assert.equal(pair('A','C').enet[0].state,'multiple-peer-nets');
  assert.equal(pair('C','B').pcb[0].state,'multiple-peer-nets');
  assert.equal(pair('C','B').enet[0].state,'partial-overlap');
});
test('unidentified PCB members prevent a rename claim and empty nets stay separate',()=>{
  const r=pair('C','B','');assert.equal(r.pcb[0].unresolved,1);assert.equal(r.enet[0].state,'incomplete');
  const empty=execute(fixture({net:''})).net_partition;
  assert.deepEqual(empty.empty,{enet:1,pcb:1});assert.deepEqual(empty.enet,[]);assert.deepEqual(empty.pcb,[]);
  const f=fixture();const path='pcb/Board.epcb2';
  f.files.set(path,Buffer.from(f.files.get(path).toString().replace(head('PCB','c'),row('PAD','duplicate',{num:'01'})+head('PCB','c'))));
  assert.equal(execute(f).net_partition.enet[0].state,'incomplete');
});

test('pad candidates require exact full inventories and preserve native declaration evidence',()=>{
 const b=execute(fixture()).bindings[0];
 const inventory={request:{subParts:[]},pins:[{number:'01',name:'VDD',pinId:'target-pin'}],pads:[{number:'01',padId:'target-pad'}]};
 const result=compareModulePads(b,inventory);
 assert.equal(result.rows[0].targetPadId,'target-pad');assert.equal(result.rows[0].net,' GND ');
 assert.equal(result.rows[0].sourcePad.atom_id,'pad');assert.equal(result.rows[0].declaration.document_uuid,'c');
 assert.equal(result.physical_mapping,'not-verified');
 for(const pads of [[],[{number:'1',padId:'other'}],[...inventory.pads,{number:'01',padId:'other'}]]){
  assert.deepEqual(compareModulePads(b,{...inventory,pads}).rows,[]);
 }
 inventory.pins[0].name='VSS';assert.equal(compareModulePads(b,inventory).state,'unavailable');
});
test('source pad conflict retains both names and open net never supplies a mapping',()=>{
 const bad=sourcePadEvidence(execute(fixture({padNet:'GND'})).bindings[0]);
 assert.deepEqual(bad.rows,[]);assert.equal(bad.discrepancies[0].exportPin.net,' GND ');
 assert.equal(bad.discrepancies[0].declarations[0].net,'GND');
 assert.deepEqual(sourcePadEvidence(execute(fixture({net:''})).bindings[0]).rows,[]);
});
test('exact source/export identities link original pointers, without default inheritance or verification',()=>{
  const r=execute(fixture()),b=r.bindings[0];
  assert.equal(r.summary.identity_candidates,1);assert.equal(r.summary.pin_number_candidates,1);assert.equal(r.summary.equal_pad_net_declarations,1);
  assert.equal(b.export_component.pointer,'/components/u~1~0');assert.equal(b.pin_candidates[0].export_pin.source.pointer,'/components/u~1~0/pinInfoMap/01');
  assert.equal(b.property_comparisons.schematic.footprint,'unknown');assert.equal(b.property_comparisons.pcb.footprint,'equal-source-claims');
  assert.equal(b.pin_candidates[0].name_comparison,'equal-source-claims');assert.equal(b.pad_candidates[0].export_pin.net,' GND ');
  assert.equal(b.mapping_verification,'not-run');assert.equal(r.summary.connectivity,'export-claims-only');
  assert.equal(r.export_scope,'caller-declared-board');assert.equal(r.enet.graph.physical_pin_verification,'not-run');
});

test('empty export and pad net declarations remain reported empty, never intentional NC',()=>{
  const r=execute(fixture({net:''})),p=r.bindings[0].pad_candidates[0];
  assert.equal(p.net_comparison,'equal-export-declaration');assert.equal(p.export_pin.connection_state,'unconnected-reported');
  assert.equal(p.export_pin.intentional_nc,'unknown');
});

test('disagreement in exact net name and pin name remains visible',()=>{
  const f=fixture({padNet:'GND'}),c=f.enet.components['u/~'];
  c.pinInfoMap['01'].name='OTHER';
  const r=execute(f),b=r.bindings[0];
  assert.equal(r.summary.conflicting_pad_net_declarations,1);assert.equal(r.summary.pin_name_conflicts,1);
  assert.equal(b.mapping_verification,'not-run');
});

test('reused gge IDs from unrelated components cannot bind when any library or designator claim conflicts',()=>{
  for(const key of ['Device','Symbol','Footprint','Designator']) {
    const f=fixture({uid:'gge1'});f.enet.components.gge1.props[key]='unrelated';
    const r=execute(f),b=r.bindings[0];assert.equal(b.state,'conflicting-component-claims',key);
    assert.equal(r.summary.conflicting_component_claims,1);assert.equal(r.summary.identity_candidates,0);
    assert.deepEqual(b.pin_candidates,[]);assert.deepEqual(b.pad_candidates,[]);
  }
});

test('missing corroborating library identity is unconfirmed and never silently inherits or joins',()=>{
  for(const key of ['Device','Symbol','Footprint']) {
    const f=fixture();delete f.enet.components['u/~'].props[key];const r=execute(f);
    assert.equal(r.bindings[0].state,'identity-unconfirmed');assert.equal(r.summary.unconfirmed_identities,1);
    assert.equal(r.summary.identity_candidates,0);assert.deepEqual(r.bindings[0].pin_candidates,[]);assert.deepEqual(r.bindings[0].pad_candidates,[]);
  }
});

test('leading zeros and missing source identities do not match by designator, name or MPN',()=>{
  const f=fixture(),c=f.enet.components['u/~'];c.pinInfoMap={'1':{...c.pinInfoMap['01'],number:'1',props:{}}};
  const r=execute(f);assert.deepEqual(r.bindings[0].pin_candidates.map(p=>[p.number,p.state]),[['01','source-only'],['1','export-only']]);
  assert.equal(r.summary.pin_number_candidates,0);assert.equal(r.summary.equal_pad_net_declarations,0);
  const absent=execute(fixture({schUid:null,pcbUid:''}));
  assert.equal(absent.summary.unresolved_source_components,2);assert.equal(absent.bindings[0].state,'export-only');
  assert.equal(absent.summary.identity_candidates,0);
});

test('source-only and export-only components stay separate even with the same designator',()=>{
  const f=fixture({schUid:'source',pcbUid:'source'}),r=execute(f);
  assert.deepEqual(r.bindings.map(b=>[b.unique_id,b.state]),[['source','source-only'],['u/~','export-only']]);
  assert.equal(r.summary.source_only,1);assert.equal(r.summary.export_only,1);
});

test('repeated source UID blocks all joins including the otherwise unique PCB side',()=>{
  const r=execute(fixture({extraSch:row('COMPONENT','second',{partId:'part'})+attr('uid2','second','Unique ID','u/~')}));
  assert.equal(r.summary.ambiguous_identities,1);assert.equal(r.bindings[0].state,'ambiguous-source-identity');
  assert.deepEqual(r.bindings[0].pin_candidates,[]);assert.deepEqual(r.bindings[0].pad_candidates,[]);
});

test('unknown and repeated pin number claims remain unresolved or ambiguous instead of first match',()=>{
  const f=fixture({extraLibrary:row('PIN','second',{partId:'part'})+attr('n2','second','Pin Number','01')}),r=execute(f);
  assert.equal(r.bindings[0].pin_candidates[0].state,'ambiguous-source-number');assert.equal(r.summary.pin_number_candidates,0);
  const unknown=execute(fixture({extraLibrary:attr('num2','pin','Pin Number','01')}));
  assert.equal(unknown.bindings[0].unresolved_source_pins.length,1);assert.equal(unknown.bindings[0].pin_candidates[0].state,'export-only');
});

test('wrong local pad and contradictory number declarations cannot silently compare as equal',()=>{
  const f=fixture();f.files.set('pcb/Board.epcb2',Buffer.from(f.files.get('pcb/Board.epcb2').toString().replace('\\"pad\\"','\\"absent\\"')));
  const r=execute(f);assert.equal(r.bindings[0].pad_candidates[0].net_comparison,'missing-declaration');
  assert.equal(r.bindings[0].orphan_pad_declarations[0].state,'local-pad-not-found');
  const conflict=execute(fixture({extraPcb:row('PAD_NET',JSON.stringify(['PAD_NET','pcb','1','pad']),{padNet:' GND '})}));
  assert.equal(conflict.bindings[0].pad_candidates[0].net_comparison,'ambiguous-declaration');
  assert.equal(conflict.bindings[0].pad_candidates[0].declarations.length,2);
  assert.equal(conflict.bindings[0].orphan_pad_declarations[0].state,'pad-number-conflict');
});

test('repeated pad numbers are ambiguous even when one declaration agrees',()=>{
  const f=fixture();f.files.set('pcb/Board.epcb2',Buffer.from(f.files.get('pcb/Board.epcb2').toString().replace(head('PCB','c'),row('PAD','second',{num:'01'})+head('PCB','c'))));
  const r=execute(f);assert.equal(r.bindings[0].pad_candidates[0].state,'ambiguous-source-number');
  assert.equal(r.bindings[0].pad_candidates[0].net_comparison,'unknown-pad-identity');assert.equal(r.summary.equal_pad_net_declarations,0);
});

test('compares each physical pad declaration without promoting repeated pad numbers',()=>{
  const added=(net,number='01')=>row('PAD_NET',JSON.stringify(['PAD_NET','pcb',number,'second']),{padNet:net});
  for(const [extra,expected] of [
    [added(' GND '),'equal-export-declaration'],
    [added('other'),'conflicting-export-declaration'],
    ['','missing-declaration'],
    [added(' GND ','1'),'invalid-template-reference'],
    [added(' GND ')+added(' GND ','1'),'ambiguous-declaration'],
  ]) {
    const f=fixture({extraPcb:extra}),path='pcb/Board.epcb2';
    f.files.set(path,Buffer.from(f.files.get(path).toString().replace(head('PCB','c'),row('PAD','second',{num:'01'})+head('PCB','c'))));
    const r=execute(f),p=r.bindings[0].pad_candidates[0];
    assert.equal(p.net_comparison,'unknown-pad-identity');
    assert.equal(p.mapping_verification,'not-run');
    assert.equal(r.summary.equal_pad_net_declarations,0);
    assert.deepEqual(p.per_pad_declarations.map(d=>[d.local_pad_id,d.net_comparison]),[
      ['pad','equal-export-declaration'],['second',expected],
    ]);
    assert.ok(p.per_pad_declarations.every(d=>d.declarations.every(claim=>claim.local_pad_id===d.local_pad_id)));
  }
});

test('board selection is explicit and identical UID on another board never contributes',()=>{
  const f=fixture(),m=JSON.parse(f.files.get('design.eprj3'));m.profile.boards.b2={uuid:'b2'};m.profile.pcbs.c.board='b2';
  f.files.set('design.eprj3',Buffer.from(JSON.stringify(m)));
  const p=observeProject('design.eprj3',f.files),bytes=Buffer.from(JSON.stringify(f.enet)),r=observeNetlistBinding(p,bytes,'b');
  assert.equal(r.summary.excluded_other_board_components,1);assert.equal(r.bindings[0].pcb.length,0);assert.equal(r.summary.equal_pad_net_declarations,0);
  assert.throws(()=>observeNetlistBinding(p,bytes,''),/known board/);assert.throws(()=>observeNetlistBinding(p,bytes,'absent'),/known board/);
});

test('strict export parser rejects unsupported, unsafe, injected and damaged inputs before producing matches',()=>{
  const f=fixture(),p=observeProject('design.eprj3',f.files),raw=JSON.stringify(f.enet);
  for(const bytes of [Buffer.alloc(0),Buffer.alloc(4*1024*1024+1),Buffer.from([255]),Buffer.from('{"version":"wrong"}'),
    Buffer.from(raw+',"other":true'),Buffer.from(raw.replace('"version":"2.0.0"','"version":"2.0.0","version":"2.0.0"')),
    Buffer.from(raw.replace('"designRule":{}','"designRule":{"x":9007199254740992}'))]) assert.throws(()=>observeNetlistBinding(p,bytes,'b'));
});

test('raw export BOM/hash and both input representations survive observation unchanged',()=>{
  const f=fixture(),p=observeProject('design.eprj3',f.files),before=JSON.stringify(p);
  const bytes=Buffer.from('\uFEFF'+JSON.stringify(f.enet,null,2)+'\r\n'),hash=createHash('sha256').update(bytes).digest('hex');
  const r=observeNetlistBinding(p,bytes,'b');assert.equal(r.enet.source_sha256,hash);assert.equal(r.enet.source_text,bytes.toString('utf8'));
  assert.equal(JSON.stringify(p),before);assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
});

test('actual D-only CLI produces source/export observation and refuses invalid inputs without replacing outputs',async t=>{
  if(process.platform!=='win32') return t.skip('Windows D-only CLI');
  const parent=await realpath(tmpdir());assert.match(parent,/^D:[\\/]/i);
  const root=await mkdtemp(join(parent,'source-netlist-'));
  t.after(async()=>{const actual=await realpath(root);assert.equal(dirname(actual),parent);assert.ok(basename(actual).startsWith('source-netlist-'));await rm(actual,{recursive:true,force:true});});
  const project=join(root,'project'),reports=join(root,'reports');await mkdir(project);await mkdir(reports);
  const f=fixture();for(const [path,bytes] of f.files) {const target=join(project,path);await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes);}
  const exported=join(root,'source.enet');await writeFile(exported,JSON.stringify(f.enet));
  const cli=fileURLToPath(new URL('../build/source-project-cli.js',import.meta.url)),output=join(reports,'new.json');
  const args=['--manifest',join(project,'design.eprj3'),'--output',output,'--analysis','netlist','--enet',exported,'--board','b'];
  const run=a=>spawnSync(process.execPath,[cli,...a],{encoding:'utf8',windowsHide:true});
  const ok=run(args);assert.equal(ok.status,0,ok.stderr);const original=await readFile(output);
  assert.equal(JSON.parse(original).summary.equal_pad_net_declarations,1);
  const scopedOutput=join(reports,'scoped.json'),scopedArgs=['--manifest',join(project,'design.eprj3'),'--output',scopedOutput,'--analysis','scoped-netlist','--enet',exported,'--board','b','--source-document','p'];
  const scopedRun=run(scopedArgs);assert.equal(scopedRun.status,0,scopedRun.stderr);
  const scopedReport=JSON.parse(await readFile(scopedOutput,'utf8'));assert.equal(scopedReport.kind,'jlceda-source-scoped-netlist-observation');
  assert.equal(scopedReport.selected_source_scope.document_uuid,'p');assert.equal(scopedReport.design_wide_coverage,'unverified');
  const missingScope=[...scopedArgs];missingScope.splice(missingScope.indexOf('--source-document'),2);missingScope[missingScope.indexOf('--output')+1]=join(reports,'missing-scope.json');assert.equal(run(missingScope).status,1);
  assert.equal(run(args).status,1);assert.deepEqual(await readFile(output),original);
  const changed=(key,value)=>{const a=[...args];a[a.indexOf(key)+1]=value;a[a.indexOf('--output')+1]=join(reports,'rejected.json');return a;};
  assert.equal(run(changed('--enet','C:/must-not-read.enet')).status,1);
  assert.equal(run(changed('--board','unknown')).status,1);
  assert.equal(run(changed('--analysis','correspondence')).status,1);
  await writeFile(exported,'{"version":"wrong"}');assert.equal(run(changed('--board','b')).status,1);
  await assert.rejects(readFile(join(reports,'rejected.json')),e=>e.code==='ENOENT');
});
