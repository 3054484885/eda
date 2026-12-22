import test from 'node:test';
import assert from 'node:assert/strict';
import {compileModuleEvidencePackage} from '../build/module-evidence-package.js';
import {prepareModulePorts} from '../build/source-module-ports.js';

const shaA='a'.repeat(64), shaB='b'.repeat(64);
const source=(hash=shaA,id='atom')=>({path:'sch/Schematic1/P1.esch2',sha256:hash,document_uuid:'page-1',document_type:'SCH_PAGE',line:10,atom_id:id});
const pinPointer=(component,number)=>`/components/exp-${component}/pinInfoMap/${number}`;
const knownSnapshot={snapshot_id:'snap-1',project_id:'project-1',root_sha256:'c'.repeat(64),revision:'commit:abc123',identity_kind:'jlceda-source-project-observation',identity_scope:'complete-project'};
function fixture({componentIds=['R1','U1'],pins=['1','1','2'],nets=['internal-net-candidate','boundary-port-candidate'],candidateHash=shaA,netlistHash=shaA,snapshot=knownSnapshot,candidateComponents=componentIds}={}){
 const components=componentIds.map(id=>({atom:{id},source:source(netlistHash,id)}));
 const netName=i=>i<2?'N_INT':'N_BOUNDARY';
 const selections=componentIds.map(id=>({component_id:id,state:'identity-candidate',export_component_id:`exp-${id}`}));
 const pinMappings=pins.flatMap((number,i)=>{
  const component=componentIds[i===0?0:1];
  return component?[{component_id:component,pin_id:`pin-${i}`,source:source(netlistHash,`pin-${i}`),state:'number-candidate',
   export_pin:{number,net:netName(i),source:{sha256:shaB,pointer:pinPointer(component,number)},connection_state:'net-reported',intentional_nc:'unknown'}}]:[];
 });
 const graphNets=nets.map(kind=>{
  const internal=kind==='internal-net-candidate';
  const name=internal?'N_INT':'N_BOUNDARY';
  const selected_pins=pinMappings.filter(p=>p.export_pin.net===name).map(p=>({component_id:`exp-${p.component_id}`,pin_id:p.export_pin.number,
   source_pointer:pinPointer(p.component_id,p.export_pin.number)}));
  const external_pins=internal?[]:[{component_id:'exp-EXT',pin_id:'1',source_pointer:'/components/EXT/pins/1'}];
  return {name,pins:[...selected_pins,...external_pins],selected_pins,external_pins,boundary:internal?'internal-export':'boundary-export'};
 });
 const candidateRows=candidateComponents.map(id=>({component_id:id,source:source(candidateHash,id)}));
 const candidate={schema_version:1,kind:'jlceda-source-module-candidate-discovery',source_snapshot:structuredClone(knownSnapshot),selection:{page_uuid:'page-1',component_ids:componentIds},candidates:[{candidate_id:'candidate-1',selection:{page_uuid:'page-1',component_ids:candidateComponents},components:candidateRows}],conflicts:[],unknowns:[]};
 const netlist={schema_version:1,kind:'jlceda-source-module-netlist-candidates',source_snapshot:structuredClone(knownSnapshot),module:{selection:{page_uuid:'page-1',component_ids:componentIds},components,package_candidates:{components:[]},summary:{}},selections,pin_mappings:pinMappings,export_subgraph:{nets:graphNets,unconnected_pins:[]},export_source:{sha256:shaB,provenance:'caller-supplied-not-authenticated',freshness:'not-verified'},summary:{},conflicts:[],unknowns:[]};
 const ports={...structuredClone(prepareModulePorts(netlist)),source_snapshot:structuredClone(knownSnapshot)};
 return {identity_kind:'jlceda-source-project-observation',identity_scope:'complete-project',source_snapshot:structuredClone(snapshot),candidate,netlist,ports};
}
const has=(result,code)=>result.blockers.some((b)=>b.code===code);

test('valid producer-shape graph reconciles but lacks trusted export binding',()=>{
 const result=compileModuleEvidencePackage(fixture());
 assert.equal(result.state,'blocked');
 assert.deepEqual(result.blockers.map(b=>b.code),['source-export-revision-unverified']);
 assert.equal(result.review_state,'candidate-unreviewed');
 assert.equal(result.module.components.length,2);
 assert.equal(result.module.pins.length,3);
 assert.equal(result.module.internal_nets.length,1);
 assert.equal(result.module.boundary_ports.length,1);
 assert.equal(result.provenance.source_observations.ports_kind,'jlceda-module-port-candidates');
 assert.equal(result.assessments.functional_recognition,'not-run');
 assert.equal(result.assessments.library_dependency_closure,'not-verified');
 assert.equal(result.assessments.pin_pad_mapping,'not-verified');
 assert.equal(result.assessments.engineering_verification,'not-run');
 assert.equal(result.provenance.source_snapshot_identity,'caller-supplied-not-authenticated');
});

test('zero-device and single-device candidates are blocked',()=>{
 for(const componentIds of [[],['R1']]){
  const result=compileModuleEvidencePackage(fixture({componentIds,pins:componentIds.length?['1']:[]}));
  assert.equal(result.state,'blocked');
  assert.ok(has(result,'insufficient-components'));
 }
});

test('empty pin inventory is blocked',()=>{
 const result=compileModuleEvidencePackage(fixture({pins:[]}));
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'empty-pin-inventory'));
});

test('empty internal-net inventory is blocked',()=>{
 const result=compileModuleEvidencePackage(fixture({nets:['boundary-port-candidate']}));
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'empty-internal-net-inventory'));
});

test('a dropped boundary port is blocked rather than silently accepted',()=>{
 const result=compileModuleEvidencePackage(fixture({nets:['internal-net-candidate']}));
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'empty-boundary-port-inventory'));
});

test('missing or malformed snapshot id, root hash, and revision are blocked',()=>{
 const snapshots=[
  {snapshot_id:'',root_sha256:'c'.repeat(64),revision:'rev-1'},
  {snapshot_id:'snap-1',root_sha256:'bad',revision:'rev-1'},
  {snapshot_id:'snap-1',root_sha256:'c'.repeat(64),revision:''},
 ];
 for(const source_snapshot of snapshots){
  const result=compileModuleEvidencePackage(fixture({snapshot:source_snapshot}));
  assert.equal(result.state,'blocked');
  assert.ok(has(result,'invalid-source-snapshot-identity'));
 }
});

test('only complete-project identity_scope is accepted at every source location',()=>{
 const locations=[
  {path:'/identity_scope',apply:(input,value)=>input.identity_scope=value},
  {path:'/source_snapshot/identity_scope',apply:(input,value)=>input.source_snapshot.identity_scope=value},
  {path:'/evidence/candidate/source_snapshot/identity_scope',apply:(input,value)=>input.candidate.source_snapshot.identity_scope=value},
  {path:'/evidence/netlist/source_snapshot/identity_scope',apply:(input,value)=>input.netlist.source_snapshot.identity_scope=value},
  {path:'/evidence/ports/source_snapshot/identity_scope',apply:(input,value)=>input.ports.source_snapshot.identity_scope=value},
 ];
 for(const {path,apply} of locations){
  for(const value of ['single-source-document','target-library','unrecognized-scope',null]){
   const input=fixture();
   apply(input,value);
   const result=compileModuleEvidencePackage(input);
   assert.equal(result.state,'blocked',`${path}=${value}`);
   assert.ok(result.blockers.some(b=>b.code==='source-identity-not-complete-project'&&b.path===path),JSON.stringify(result.blockers));
  }
  const input=fixture();
  apply(input,'complete-project');
  const result=compileModuleEvidencePackage(input);
  assert.ok(!result.blockers.some(b=>b.code==='source-identity-not-complete-project'&&b.path===path),JSON.stringify(result.blockers));
 }
});

test('missing identity_scope is blocked at every source location',()=>{
 const locations=[
  {path:'/identity_scope',apply:input=>delete input.identity_scope},
  {path:'/source_snapshot/identity_scope',apply:input=>delete input.source_snapshot.identity_scope},
  {path:'/evidence/candidate/source_snapshot/identity_scope',apply:input=>delete input.candidate.source_snapshot.identity_scope},
  {path:'/evidence/netlist/source_snapshot/identity_scope',apply:input=>delete input.netlist.source_snapshot.identity_scope},
  {path:'/evidence/ports/source_snapshot/identity_scope',apply:input=>delete input.ports.source_snapshot.identity_scope},
 ];
 for(const {path,apply} of locations){
  const input=fixture();
  apply(input);
  const result=compileModuleEvidencePackage(input);
  assert.equal(result.state,'blocked',path);
  assert.ok(result.blockers.some(b=>b.code==='source-identity-not-complete-project'&&b.path===path),JSON.stringify(result.blockers));
 }
});

test('single-document content identity remains blocked',()=>{
 for(const [path,apply] of [
  ['/source_snapshot/identity_kind',input=>input.source_snapshot.identity_kind='source-document-content'],
  ['/evidence/candidate/source_snapshot/identity_kind',input=>input.candidate.source_snapshot.identity_kind='source-document-content'],
  ['/evidence/netlist/source_snapshot/identity_kind',input=>input.netlist.source_snapshot.identity_kind='source-document-content'],
  ['/evidence/ports/source_snapshot/identity_kind',input=>input.ports.source_snapshot.identity_kind='source-document-content'],
  ['/identity_kind',input=>input.identity_kind='source-document-content'],
 ]){
  const input=fixture();
  apply(input);
  const result=compileModuleEvidencePackage(input);
  assert.equal(result.state,'blocked',path);
  assert.ok(result.blockers.some(b=>b.code==='source-identity-not-complete-project'&&b.path===path),JSON.stringify(result.blockers));
 }
});


test('project id is required on the package snapshot and every source observation',()=>{
 const locations=[
  {path:'/source_snapshot/project_id',apply:input=>delete input.source_snapshot.project_id},
  {path:'/evidence/candidate/source_snapshot/project_id',apply:input=>delete input.candidate.source_snapshot.project_id},
  {path:'/evidence/netlist/source_snapshot/project_id',apply:input=>delete input.netlist.source_snapshot.project_id},
  {path:'/evidence/ports/source_snapshot/project_id',apply:input=>delete input.ports.source_snapshot.project_id},
 ];
 for(const {path,apply} of locations){
  const input=fixture();
  apply(input);
  const result=compileModuleEvidencePackage(input);
  assert.equal(result.state,'blocked',path);
  assert.ok(result.blockers.some(b=>b.code==='invalid-source-snapshot-identity'||b.code==='missing-source-observation-snapshot'),JSON.stringify(result.blockers));
 }
});

test('snapshot observations must match the complete four-field tuple, including project_id',()=>{
 for(const [label,observation] of [['candidate','candidate'],['netlist','netlist'],['ports','ports']]){
  const input=fixture();
  input[observation].source_snapshot.project_id='different-project';
  const result=compileModuleEvidencePackage(input);
  assert.equal(result.state,'blocked',label);
  assert.ok(result.blockers.some(b=>b.code==='source-observation-snapshot-mismatch'&&b.path===`/evidence/${label}/source_snapshot`),JSON.stringify(result.blockers));
 }
});

test('only the observed EPRJ3 project producer identity kind is accepted at every source location',()=>{
 const locations=[
  {path:'/identity_kind',apply:(input,value)=>input.identity_kind=value},
  {path:'/source_snapshot/identity_kind',apply:(input,value)=>input.source_snapshot.identity_kind=value},
  {path:'/evidence/candidate/source_snapshot/identity_kind',apply:(input,value)=>input.candidate.source_snapshot.identity_kind=value},
  {path:'/evidence/netlist/source_snapshot/identity_kind',apply:(input,value)=>input.netlist.source_snapshot.identity_kind=value},
  {path:'/evidence/ports/source_snapshot/identity_kind',apply:(input,value)=>input.ports.source_snapshot.identity_kind=value},
 ];
 for(const {path,apply} of locations){
  for(const value of ['source-document-content','jlceda-source-project-scoped-observation','unknown-kind',null]){
   const input=fixture();
   apply(input,value);
   const result=compileModuleEvidencePackage(input);
   assert.equal(result.state,'blocked',`${path}=${value}`);
   assert.ok(result.blockers.some(b=>b.code==='source-identity-not-complete-project'&&b.path===path),JSON.stringify(result.blockers));
  }
  const input=fixture();
  apply(input,'jlceda-source-project-observation');
  const result=compileModuleEvidencePackage(input);
  assert.ok(!result.blockers.some(b=>b.code==='source-identity-not-complete-project'&&b.path===path),JSON.stringify(result.blockers));
 }
});
test('candidate and netlist source hashes must agree; a conflict is blocked',()=>{
 const result=compileModuleEvidencePackage(fixture({candidateHash:shaA,netlistHash:shaB}));
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'candidate-source-mismatch'));
});

test('selection mismatch cannot be silently compiled as a matching candidate',()=>{
 const result=compileModuleEvidencePackage(fixture({componentIds:['R1','U1'],candidateComponents:['R1','U2']}));
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'candidate-source-mismatch'));
});

test('conflict and unknown rows remain in output and prevent candidate closure',()=>{
 const input=fixture();
 input.candidate.conflicts=[{kind:'identity-conflict',source:'candidate'}];
 input.netlist.unknowns=[{kind:'unsupported-pin',pin:'3'}];
 const result=compileModuleEvidencePackage(input);
 assert.equal(result.state,'blocked');
 assert.deepEqual(result.module.conflicts,input.candidate.conflicts);
 assert.ok(result.module.unknowns.some((x)=>x.kind==='unsupported-pin'));
 assert.ok(has(result,'source-conflicts-present'));
 assert.ok(has(result,'source-unknowns-present'));
});

test('missing or different observation snapshot claims are reported per observation',()=>{
 const input=fixture();
 delete input.candidate.source_snapshot;
 input.netlist.source_snapshot.revision='commit:def456';
 input.ports.source_snapshot.root_sha256=shaB;
 const result=compileModuleEvidencePackage(input);
 assert.ok(result.blockers.some(b=>b.code==='missing-source-observation-snapshot'&&b.path==='/evidence/candidate/source_snapshot'));
 for(const name of ['netlist','ports']) assert.ok(result.blockers.some(b=>b.code==='source-observation-snapshot-mismatch'&&b.path===`/evidence/${name}/source_snapshot`));
 assert.deepEqual(result.evidence.netlist,input.netlist);
 assert.deepEqual(result.evidence.ports,input.ports);
 input.candidate.source_snapshot={...knownSnapshot,snapshot_id:'different-id'};
 assert.ok(compileModuleEvidencePackage(input).blockers.some(b=>b.code==='source-observation-snapshot-mismatch'&&b.path==='/evidence/candidate/source_snapshot'));
});

test('a supplied byte-verification marker cannot authorize unrelated export observations',()=>{
 const input=fixture();
 for(const observation of [input.candidate,input.netlist,input.ports]) observation.snapshot_provenance={
  ok:true,kind:'jlceda-project-snapshot-verification',snapshot_record_id:knownSnapshot.snapshot_id,
  archive_inventory_sha256:knownSnapshot.root_sha256,verification:'bytes-and-binding-verified',
 };
 const result=compileModuleEvidencePackage(input);
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'source-export-revision-unverified'));
});

test('swapped internal and boundary labels are quarantined per net while raw observations remain available',()=>{
 const input=fixture();
 const [a,b]=input.ports.nets;
 [a.interface_kind,b.interface_kind]=[b.interface_kind,a.interface_kind];
 const result=compileModuleEvidencePackage(input);
 assert.deepEqual(result.blockers.filter(b=>b.code==='boundary-classification-mismatch').map(b=>b.path),['/evidence/ports/nets/0','/evidence/ports/nets/1']);
 assert.deepEqual(result.module.internal_nets,[]);
 assert.deepEqual(result.module.boundary_ports,[]);
 assert.deepEqual(result.evidence.ports,input.ports);
});

const topologyCases=[
 ['missing net',x=>x.ports.nets.pop(),'net-observation-mismatch'],
 ['duplicate port net',x=>x.ports.nets.push(structuredClone(x.ports.nets[0])),'net-observation-mismatch'],
 ['duplicate export net',x=>x.netlist.export_subgraph.nets.push(structuredClone(x.netlist.export_subgraph.nets[0])),'net-observation-mismatch'],
 ['wrong net identity',x=>x.ports.nets[0].id='another id','net-observation-mismatch'],
 ['missing selected endpoint',x=>x.ports.nets[0].selected_pins.pop(),'net-observation-mismatch'],
 ['duplicate selected endpoint',x=>x.ports.nets[0].selected_pins.push(structuredClone(x.ports.nets[0].selected_pins[0])),'net-observation-mismatch'],
 ['wrong external endpoint',x=>x.ports.nets[1].external_pins=[{...x.ports.nets[1].external_pins[0],pin_id:'2'}],'net-observation-mismatch'],
 ['wrong export partition',x=>x.netlist.export_subgraph.nets[1].pins.pop(),'net-observation-mismatch'],
 ['wrong export boundary label',x=>x.netlist.export_subgraph.nets[1].boundary='internal-export','boundary-classification-mismatch'],
 ['wrong source pin identity',x=>x.ports.nets[0].selected_pins[0].source_pin.pin_id='wrong','incomplete-net-pin-coverage'],
 ['wrong pin to net mapping',x=>x.netlist.pin_mappings[0].export_pin.net='N_BOUNDARY','incomplete-net-pin-coverage'],
 ['duplicate source mapping',x=>x.netlist.pin_mappings.push(structuredClone(x.netlist.pin_mappings[0])),'unresolved-pin-bindings'],
];
for(const [name,mutate,code] of topologyCases) test(`${name} introduces a specific topology blocker`,()=>{
 const input=fixture();
 mutate(input);
 const original=structuredClone(input);
 const result=compileModuleEvidencePackage(input);
 assert.ok(has(result,code),JSON.stringify(result.blockers));
 assert.deepEqual(input,original);
});

test('endpoint and port array order do not change exact topology matching',()=>{
 const input=fixture();
 input.ports.nets.reverse();
 input.ports.nets.find(n=>n.name==='N_INT').selected_pins.reverse();
 const result=compileModuleEvidencePackage(input);
 assert.deepEqual(result.blockers.map(b=>b.code),['source-export-revision-unverified']);
});

test('pin mapping must preserve the export pointer and digest; both reports must describe the same export',()=>{
 const cases=[
  [x=>x.netlist.pin_mappings[0].export_pin.source.pointer='/other', 'incomplete-net-pin-coverage',1],
  [x=>x.netlist.pin_mappings[0].export_pin.source.sha256=shaA, 'incomplete-net-pin-coverage',1],
  [x=>x.ports.export_source.sha256=shaA,'net-observation-mismatch',0],
  [x=>delete x.netlist.export_source.sha256,'net-observation-mismatch',0],
 ];
 for(const [mutate,code,boundaries] of cases){
  const input=fixture();
  mutate(input);
  const result=compileModuleEvidencePackage(input);
  assert.ok(has(result,code));
  assert.deepEqual(result.module.internal_nets,[]);
  assert.equal(result.module.boundary_ports.length,boundaries);
 }
});

test('duplicate net names exclude every occurrence regardless of observation or order',()=>{
 for(const source of ['ports','graph']) for(const reverse of [false,true]){
  const input=fixture();
  const nets=source==='ports'?input.ports.nets:input.netlist.export_subgraph.nets;
  nets.push(structuredClone(nets[0]));
  if(reverse) nets.reverse();
  const result=compileModuleEvidencePackage(input);
  assert.ok(has(result,'net-observation-mismatch'));
  assert.deepEqual(result.module.internal_nets,[]);
  assert.equal(result.module.boundary_ports.length,1);
 }
});

test('all nets sharing an endpoint are excluded even when one side alone makes the claim',()=>{
 for(const reverse of [false,true]){
  const input=fixture();
  input.ports.nets[1].selected_pins.push(structuredClone(input.ports.nets[0].selected_pins[0]));
  if(reverse){ input.ports.nets.reverse(); input.netlist.export_subgraph.nets.reverse(); }
  const result=compileModuleEvidencePackage(input);
  assert.equal(result.blockers.filter(b=>b.code==='net-observation-mismatch'&&b.detail.includes('shares an endpoint')).length,2);
  assert.deepEqual(result.module.internal_nets,[]);
  assert.deepEqual(result.module.boundary_ports,[]);
 }
});

function unconnectedFixture(){
 const input=fixture();
 const mapping={component_id:'U1',pin_id:'pin-3',source:source(shaA,'pin-3'),state:'number-candidate',
  export_pin:{number:'3',net:'',source:{sha256:shaB,pointer:pinPointer('U1','3')},connection_state:'unconnected-reported',intentional_nc:'unknown'}};
 input.netlist.pin_mappings.push(mapping);
 input.netlist.export_subgraph.unconnected_pins.push({component_id:'exp-U1',pin_id:'3',source_pointer:pinPointer('U1','3')});
 input.ports={...structuredClone(prepareModulePorts(input.netlist)),source_snapshot:structuredClone(knownSnapshot)};
 return input;
}

test('duplicate pin mappings exclude all implicated rows and nets independent of mapping order',()=>{
 const cases=[
  {mutate:rows=>rows.push(structuredClone(rows[0])), keptPins:['pin-1','pin-2'], boundaryCount:1},
  {mutate:rows=>rows[2].pin_id=rows[0].pin_id, keptPins:['pin-1'], boundaryCount:0},
  {mutate:rows=>rows.push({...structuredClone(rows[0]),pin_id:'another-source-pin'}), keptPins:['pin-1','pin-2'], boundaryCount:1},
 ];
 for(const {mutate,keptPins,boundaryCount} of cases) for(const reverse of [false,true]){
  const input=fixture();
  mutate(input.netlist.pin_mappings);
  if(reverse) input.netlist.pin_mappings.reverse();
  const original=structuredClone(input);
  const result=compileModuleEvidencePackage(input);
  assert.ok(has(result,'unresolved-pin-bindings'));
  assert.ok(has(result,'source-export-revision-unverified'));
  assert.equal(result.state,'blocked');
  assert.deepEqual(result.module.pins.map(row=>row.pin_id).sort(),keptPins);
  assert.deepEqual(result.module.internal_nets,[]);
  assert.equal(result.module.boundary_ports.length,boundaryCount);
  assert.deepEqual(result.evidence.netlist,original.netlist);
  assert.deepEqual(result.evidence.ports,original.ports);
  assert.deepEqual(input,original);
 }
});

test('a shared source pin across a connected and unconnected endpoint cannot count toward either',()=>{
 for(const reverse of [false,true]){
  const input=unconnectedFixture();
  input.netlist.pin_mappings[3].pin_id=input.netlist.pin_mappings[0].pin_id;
  if(reverse) input.netlist.pin_mappings.reverse();
  const result=compileModuleEvidencePackage(input);
  assert.ok(has(result,'unresolved-pin-bindings'));
  assert.ok(result.blockers.some(b=>b.code==='incomplete-net-pin-coverage'&&b.path==='/evidence/ports/unconnected_pins/0'));
  assert.deepEqual(result.module.internal_nets,[]);
  assert.equal(result.module.boundary_ports.length,1);
  assert.deepEqual(result.module.pins.map(row=>row.pin_id).sort(),['pin-1','pin-2']);
  assert.deepEqual(result.evidence.netlist.pin_mappings,input.netlist.pin_mappings);
  assert.equal(result.evidence.ports.unconnected_pins[0].intentional_nc,'unknown');
 }
});

test('an observed unconnected pin stays unknown; a false NC assertion fails coverage',()=>{
 const input=unconnectedFixture();
 const result=compileModuleEvidencePackage(input);
 assert.ok(has(result,'source-unknowns-present'));
 assert.ok(!has(result,'source-conflicts-present'));
 assert.ok(!has(result,'incomplete-net-pin-coverage'));
 assert.ok(result.module.unknowns.some(row=>row.state==='unconnected-reported'&&row.intentional_nc==='unknown'));
 input.ports.unconnected_pins[0].intentional_nc='true';
 assert.ok(has(compileModuleEvidencePackage(input),'incomplete-net-pin-coverage'));
});

test('producer explicit pin and wire name disagreements remain conflicts, unknown wire names stay unknown',()=>{
 const input=fixture();
 input.netlist.pin_mappings[0].name_comparison='different-source-claims';
 input.netlist.pin_mappings[1].contacts=[{comparison:'different-name-claims'},{comparison:'unknown-wire-name'}];
 const result=compileModuleEvidencePackage(input);
 assert.ok(has(result,'source-conflicts-present'));
 assert.ok(has(result,'source-unknowns-present'));
 assert.deepEqual(result.module.conflicts.map(row=>row.pin_id),['pin-0','pin-1']);
 assert.deepEqual(result.module.unknowns.map(row=>row.comparison),['unknown-wire-name']);
});
