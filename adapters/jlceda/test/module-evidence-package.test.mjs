import test from 'node:test';
import assert from 'node:assert/strict';
import {compileModuleEvidencePackage} from '../build/module-evidence-package.js';

const shaA='a'.repeat(64), shaB='b'.repeat(64);
const source=(hash=shaA,id='atom')=>({path:'source.epru',sha256:hash,document_uuid:'page-1',document_type:'SCH_PAGE',line:10,atom_id:id});
function fixture({componentIds=['R1','U1'],pins=['1','2'],nets=['internal-net-candidate','boundary-port-candidate'],candidateHash=shaA,netlistHash=shaA,snapshot={snapshot_id:'snap-1',root_sha256:'c'.repeat(64),revision:'commit:abc123'},candidateComponents=componentIds}={}){
 const components=componentIds.map((id,i)=>({component_id:id,source:source(netlistHash,`atom-${id}`)}));
 const pinMappings=pins.map((number,i)=>({pin_id:`pin-${i}`,state:'number-candidate',export_pin:{number,net:i===0?'VLOCAL':'VOUT'}}));
 const netRows=nets.map((kind,i)=>({net:`N${i}`,interface_kind:kind,source_coverage:'all-export-selected-pins-mapped',pins:[]}));
 const candidateRows=candidateComponents.map((id)=>({component_id:id,source:source(candidateHash,`atom-${id}`)}));
 const candidate={kind:'jlceda-source-module-candidate-discovery',selection:{page_uuid:'page-1',component_ids:componentIds},candidates:[{candidate_id:'candidate-1',selection:{page_uuid:'page-1',component_ids:candidateComponents},components:candidateRows}],conflicts:[],unknowns:[]};
 const netlist={kind:'jlceda-source-module-netlist-candidates',module:{selection:{page_uuid:'page-1',component_ids:componentIds},components},selections:componentIds.map(id=>({component_id:id,state:'identity-candidate',export_component_id:`exp-${id}`})),pin_mappings:pinMappings,unresolved_source_pins:[],unconnected_pins:[],conflicts:[],unknowns:[]};
 const ports={kind:'jlceda-module-ports-candidates',nets:netRows,unresolved_source_pins:[],unconnected_pins:[],conflicts:[],unknowns:[]};
 return {source_snapshot:snapshot,candidate,netlist,ports};
}
const has=(result,code)=>result.blockers.some((b)=>b.code===code);

test('valid non-empty multi-device graph stays candidate and preserves provenance boundaries',()=>{
 const result=compileModuleEvidencePackage(fixture());
 assert.equal(result.state,'candidate');
 assert.equal(result.review_state,'candidate-unreviewed');
 assert.equal(result.module.components.length,2);
 assert.equal(result.module.pins.length,2);
 assert.equal(result.module.internal_nets.length,1);
 assert.equal(result.module.boundary_ports.length,1);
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
