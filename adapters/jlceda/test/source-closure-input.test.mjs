import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {compileSourceClosureInput,validateSourceClosureInput} from '../build/source-closure-input.js';

const sha='a'.repeat(64), page='p'.repeat(16), board='b'.repeat(16);
const stable=v=>Array.isArray(v)?'['+v.map(stable).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);
const claim=(value,state='explicit')=>({state,value,claims:state==='explicit'?[{value,source:{path:'sch/P1.esch2',document_uuid:page,document_type:'SCH_PAGE',atom_id:'a',line:1}}]:[]});
function component(atom,uid='u1',footprint='fp'){
  return {source:{path:'sch/P1.esch2',sha256:sha,document_uuid:page,document_type:'SCH_PAGE',atom_id:atom,line:1},
    board,component:{data:{partId:'part'}},
    identifiers:{unique_id:claim(uid),designator:claim(atom),device:claim('dev'),symbol:claim('sym'),footprint:footprint?claim(footprint):claim(null,'missing')},
    pins:{state:'observed-part',part_id:'part',pins:[{source:{path:'sch/P1.esch2',sha256:sha,document_uuid:page,document_type:'SCH_PAGE',atom_id:'pin',line:2},number:claim('1'),name:claim('SIG')}]},
    pads:{state:'unknown',pads:[]},device:{},source_sha256:sha};
}
function project(){
  return {kind:'jlceda-source-project-scoped-observation',manifest_path:'RA6E2.eprj3',
    manifest:{profile:{boards:{[board]:{title:'Board'}}}},
    inventory:[{path:'RA6E2.eprj3',bytes:1,sha256:sha}],summary:{files:1},
    bindings:[{doc_type:'SCH_PAGE',uuid:page,path:'sch/P1.esch2',observation:{source:{sha256:sha}}}],
    excluded_design_files:[{reason:'simulation-not-analyzed',uuid:'s',path:'sim/x',sha256:sha}],
    revision_witness:{state:'blocked',project_uuid:'project',source_snapshot_id:'snap',inventory:{sha256:sha},manifest:{sha256:sha},revision:null}};
}
function correspondence(components){
  return {components,correspondences:[{board,unique_id:'u1',state:'identity-candidate'}],
    summary:{components:components.length,identity_candidates:1,ambiguous_identities:0,unresolved_components:0}};
}

test('compiler emits a blocked emitted-only input and typed blockers',()=>{
  const out=compileSourceClosureInput(project(),correspondence([component('U1')]),{
    selected_board_uuid:board,selected_page_uuid:page,selected_unique_ids:['u1'],
    enet:{sha256:'e'.repeat(64),page_uuid:page,scope:'one-emitted-enet-export'}});
  assert.equal(out.kind,'m41-source-closure-input');
  assert.equal(out.status,'blocked');
  assert.equal(out.scope.electrical_state,'emitted-only');
  assert.ok(out.blockers.some(x=>x.code==='revision-unbound'));
  assert.ok(out.blockers.some(x=>x.code==='pin-pad-mapping-unverified'));
  assert.equal(validateSourceClosureInput(out).valid,true);
});

test('repeated logical UID stays ambiguous and missing footprint stays blocked',()=>{
  const out=compileSourceClosureInput(project(),correspondence([component('U1'),component('U1b')]),{
    selected_board_uuid:board,selected_page_uuid:page,selected_unique_ids:['u1'],enet:{sha256:'e'.repeat(64),page_uuid:page}});
  assert.ok(out.blockers.some(x=>x.code==='multiunit-identity-ambiguous'));
  assert.ok(out.blockers.some(x=>x.code==='primitive-footprint-locator-missing')===false);
  const missing=compileSourceClosureInput(project(),correspondence([component('U1','u1',null)]),{selected_board_uuid:board,selected_page_uuid:page,enet:{sha256:'e'.repeat(64),page_uuid:page}});
  assert.ok(missing.blockers.some(x=>x.code==='primitive-footprint-locator-missing'));
});

test('validator rejects empty net marked as intentional NC and PCB footprint impersonation',()=>{
  const out=compileSourceClosureInput(project(),correspondence([component('U1')]),{selected_board_uuid:board,selected_page_uuid:page,enet:{sha256:'e'.repeat(64),page_uuid:page}});
  const nc=structuredClone(out);nc.primitives[0].pins[0].net='';nc.primitives[0].pins[0].intentional_nc='confirmed';
  delete nc.closure_id;nc.closure_id='sha256:'+createHash('sha256').update(stable(nc)).digest('hex');
  assert.throws(()=>validateSourceClosureInput(nc),/Empty net/);

  const pcb=structuredClone(out);
  pcb.primitives[0].identity.footprint.locators=[{source:{document_type:'PCB',path:'pcb/Board.epcb2'}}];
  delete pcb.closure_id;pcb.closure_id='sha256:'+createHash('sha256').update(stable(pcb)).digest('hex');
  assert.throws(()=>validateSourceClosureInput(pcb),/PCB footprint/);
});

test('digest alone cannot bind an ENET export to a source revision',()=>{
  const out=compileSourceClosureInput(project(),correspondence([component('U1')]),{
    selected_board_uuid:board,selected_page_uuid:page,
    enet:{sha256:'e'.repeat(64),project_uuid:'project',page_uuid:page}});
  assert.ok(out.blockers.some(x=>x.code==='revision-export-unbound'));
  assert.equal(out.source_project.revision,null);
});

test('validator rejects a revision witness object in the source-project field',()=>{
  const out=compileSourceClosureInput(project(),correspondence([component('U1')]),{
    selected_board_uuid:board,selected_page_uuid:page,
    enet:{sha256:'e'.repeat(64),project_uuid:'project',page_uuid:page}});
  const malformed=structuredClone(out);
  malformed.source_project.revision={state:'unknown'};
  delete malformed.closure_id;malformed.closure_id='sha256:'+createHash('sha256').update(stable(malformed)).digest('hex');
  assert.throws(()=>validateSourceClosureInput(malformed),/source-project revision/);
});

test('legacy observed revisions never authenticate primitives or exported bytes',()=>{
  const source=project(), c=component('U1');
  source.bindings[0].board=board;
  source.bindings[0].observation.documents=[{uuid:page,doc_type:'SCH_PAGE',atoms:[]}];
  source.revision_witness.state='observed';
  source.revision_witness.revision={values:['rev-1'],verification:'not-run'};
  source.revision_witness.enet_binding={sha256:sha};
  const read=()=>compileSourceClosureInput(source,correspondence([c]),{selected_board_uuid:board,selected_page_uuid:page,
    enet:{revision:'rev-1',project_uuid:'project',snapshot_id:'snap',page_uuid:page,sha256:sha,bytes:7}});
  for(const verification of ['not-run','verified']){
    source.revision_witness.revision.verification=verification;
    const out=read();
    assert.equal(out.primitives[0].state,'unresolved');
    assert.equal(out.source_project.revision,null);
    assert.equal(out.scope.exports[0].revision,null);
    assert.ok(out.blockers.some(b=>b.code==='revision-unbound'));
    assert.ok(out.blockers.some(b=>b.code==='revision-export-unbound'));
  }
  c.pins.pins=[];
  assert.equal(read().primitives[0].state,'unresolved');
  assert.ok(read().blockers.some(b=>b.code==='primitive-pin-locator-missing'));
});

test('explicit snapshot and revision assertions cannot replace the observed witness',()=>{
  const compile=options=>compileSourceClosureInput(project(),correspondence([component('U1')]),options);
  assert.throws(()=>compile({snapshot_id:'different'}),/snapshot mismatch/);
  assert.throws(()=>compile({revision:'rev-1'}),/revision mismatch/);
  assert.equal(compile({snapshot_id:'snap',revision:null}).source_project.revision,null);
});
