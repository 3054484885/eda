import test from 'node:test';
import assert from 'node:assert/strict';
import {compileModuleLibraryClosure} from '../build/module-library-closure.js';

const sha = (value) => value.repeat(64);
const packageSource = {path:'source.eprj3', sha256:sha('a'), document_uuid:'page-1', document_type:'SCH_PAGE', line:10, atom_id:'atom-1'};
const modulePackage = (overrides = {}) => ({
  schema_version:1, kind:'jlceda-module-evidence-package', state:'candidate', review_state:'candidate-unreviewed',
  source_snapshot:{snapshot_id:'snap-1',root_sha256:sha('c'),revision:'commit:source-1'},
  source_page:{page_uuid:'page-1',source_paths:['source.eprj3'],source_sha256:[sha('a')]},
  module:{candidate_id:'candidate-1',component_ids:['R1','U1'],components:[
    {component_id:'R1',source:packageSource}, {component_id:'U1',source:{...packageSource,atom_id:'atom-2'}}
  ],pins:[{component_id:'R1',pin_id:'1'},{component_id:'U1',pin_id:'1'}],internal_nets:[{id:'n1'}],boundary_ports:[{id:'b1'}],conflicts:[],unknowns:[]},
  ...overrides
});
function identity(kind, suffix) {
  return {source_uuid:`id-${kind}-${suffix}`,target_uuid:`id-${kind}-${suffix}`,
    source_name:`source-${kind}-${suffix}`,target_name:`target-${kind}-${suffix}`,
    source_revision:'source-rev-1',target_revision:'target-rev-1',source_sha256:sha('a'),target_sha256:sha('a'),source_snapshot:{snapshot_id:'snap-1',root_sha256:sha('c'),revision:'commit:source-1'}};
}
function component(component_id, suffix) {
  return {component_id, observations:[{source_snapshot:{snapshot_id:'snap-1',root_sha256:sha('c'),revision:'commit:source-1'}}],
    device:identity('device',suffix), symbol:identity('symbol',suffix), footprint:identity('footprint',suffix),
    model3d:identity('model3d',suffix), pins:[identity('pin',suffix)], pads:[identity('pad',suffix)],
    pin_pad:[{...identity('pin-pad',suffix),pin:'1',pad:'1',state:'verified'}],
    revision:{source:'source-rev-1',target:'target-rev-1'}, uuid_remap:{state:'verified',mapping:[]},source_snapshot:{snapshot_id:'snap-1',root_sha256:sha('c'),revision:'commit:source-1'}};
}
const complete = () => [component('R1','r1'),component('U1','u1')];
const run = (component_observations, pkg=modulePackage(), witness_context) => compileModuleLibraryClosure({module_package:pkg,component_observations,...(witness_context ? {witness_context} : {})});
const has = (result,code) => result.blockers.some(row=>row.code===code);

test('complete dependency observations remain candidate and never authorize engineering',()=>{
 const result=run(complete());
 assert.equal(result.state,'unknown');
 assert.equal(result.review_state,'candidate-unreviewed');
 assert.equal(result.closure.required_kinds.includes('device'),true);
 assert.equal(result.closure.required_kinds.includes('model3d'),true);
 assert.equal(result.closure.dependency_state,'not-verified');
 assert.ok(has(result,'pin-pad-mapping-unverified'));
 assert.ok(has(result,'content-equivalence-unverified'));
 assert.equal(result.assessments.source_target_content_equivalence,'not-verified');
 assert.equal(result.assessments.physical_mapping,'not-verified');
 assert.equal(result.assessments.engineering_verification,'not-run');
 assert.equal(result.engineering_verified,undefined);
 assert.equal(result.components.length,2);
});

test('missing symbol, footprint, or 3D model is an explicit unresolved dependency',()=>{
 for (const [field,kind] of [['symbol','symbol'],['footprint','footprint'],['model3d','model3d']]) {
  const rows=complete(); delete rows[0][field];
  const result=run(rows);
  assert.equal(result.state,'blocked',`${field} absence must block`);
  assert.ok(has(result,'missing-library-kind') || has(result,'unresolved-dependency'));
  assert.ok(result.blockers.some(row=>row.kind===kind));
 }
});

test('duplicate component observations remain ambiguous',()=>{
 const rows=complete(); rows.push({...rows[0]});
 const result=run(rows);
 assert.equal(result.state,'unknown');
 assert.ok(has(result,'duplicate-component-observation'));
});

test('same UUID with different source and target digests is an identity conflict',()=>{
 const rows=complete(); rows[0].symbol={...identity('symbol','r1'),source_uuid:'same-id',target_uuid:'same-id',source_sha256:sha('a'),target_sha256:sha('b')};
 const result=run(rows);
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'source-target-identity-conflict'));
});

test('UUID remapping is retained as a candidate and blocks automatic closure',()=>{
 const rows=complete();
 rows[0].uuid_remap={state:'candidate',source_uuid:'source-symbol',target_uuid:'target-symbol'};
 const result=run(rows);
 assert.equal(result.state,'unknown');
 assert.ok(has(result,'uuid-remap-unverified'));
});

test('incomplete pin inventory or unverified pin-pad rows remain blocked',()=>{
 const rows=complete(); rows[0].pin_pad=[{pin:'1',pad:'1',state:'candidate'}];
 const result=run(rows);
 assert.equal(result.state,'unknown');
 assert.ok(has(result,'pin-pad-mapping-unverified'));
 assert.equal(result.closure.pin_pad_state,'not-verified');
});

test('missing revision witness blocks dependency assessment',()=>{
 const rows=complete(); delete rows[0].revision;
 const result=run(rows);
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'missing-revision-witness'));
});

test('missing or malformed component revision claims block without a witness context',()=>{
 for (const [field, value] of [
  ['revision',null],
  ['revision','source-rev-1'],
  ['revision',[]],
  ['source',undefined],
  ['source',42],
  ['target',undefined],
  ['target','   '],
 ]) {
  const rows=complete();
  if (field==='revision') rows[0].revision=value;
  else if (value===undefined) delete rows[0].revision[field];
  else rows[0].revision[field]=value;
  const result=run(rows);
  const path=field==='revision'?'/revision':`/revision/${field}`;
  assert.equal(result.state,'blocked',path);
  assert.ok(result.blockers.some(row=>row.component_id==='R1' && row.code==='missing-revision-witness' && row.path===path));
 }
});

test('top-level source and target revision contradictions block without a witness context',()=>{
 for (const side of ['source','target']) {
  const rows=complete();
  rows[0].revision[side]='stale';
  const result=run(rows);
  assert.equal(result.state,'blocked');
  assert.ok(result.blockers.some(row=>row.component_id==='R1' && row.code==='source-target-identity-conflict' && row.path===`/revision/${side}`));
 }
});

test('an earlier pad revision contradiction cannot hide behind a matching later row',()=>{
 const rows=complete();
 rows[0].pads=[
  {...identity('pad','stale'),target_revision:'stale'},
  identity('pad','current'),
 ];
 const result=run(rows);
 assert.equal(result.state,'blocked');
 assert.ok(result.blockers.some(row=>row.component_id==='R1' && row.code==='source-target-identity-conflict' && row.path==='/revision/target'));
 assert.deepEqual(result.components[0].pads,rows[0].pads);
});

test('source snapshot mismatch is a blocker',()=>{
 const rows=complete(); rows[0].observations=[{source_snapshot:{snapshot_id:'other',root_sha256:sha('z'),revision:'commit:other'}}];
 const result=run(rows);
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'source-target-identity-conflict'));
});

test('mixed-revision evidence cannot hide behind a matching first observation',()=>{
 const rows=complete(), pkg=modulePackage();
 rows[0].observations.push({source_snapshot:{...pkg.source_snapshot,revision:'stale'}});
 const result=run(rows,pkg);
 assert.equal(result.state,'blocked');
 assert.ok(result.blockers.some(row=>row.component_id==='R1' && row.path==='/source_snapshot'));
 rows[0].observations[1].source_snapshot=pkg.source_snapshot;
 assert.equal(run(rows,pkg).state,'unknown');
});

test('duplicate or malformed package component rows cannot collapse into a valid set',()=>{
 for(const extra of [{component_id:'R1'},{}]){
  const pkg=modulePackage();
  pkg.module.components.push(extra);
  const result=run(complete(),pkg);
  assert.equal(result.state,'blocked');
  assert.ok(result.blockers.some(row=>row.code==='invalid-module-package' && row.path==='/module_package/module/components'));
 }
});

test('component observation set must exactly match module package component set',()=>{
 const result=run(complete().slice(0,1));
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'missing-component-observation'));
});
test('unknown dependency evidence is preserved and blocks an unverified closure',()=>{
 const rows=complete(); rows[0].dependencies=[{kind:'external-model',state:'unknown',reason:'not in source bundle'}];
 const result=run(rows);
 assert.deepEqual(result.components[0].dependencies,rows[0].dependencies);
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'unresolved-dependency'));
});
test('observed nested dependency resolution must be explicitly resolved to avoid a blocker',()=>{
 for (const state of ['unknown','absent','ambiguous','unsupported','conflict','typo']) {
  const rows=complete(); rows[0].dependencies=[{kind:'symbol',resolution:{state}}];
  const result=run(rows);
  assert.equal(result.state,'blocked',`${state} resolution must block`);
  assert.ok(has(result,'unresolved-dependency'));
 }
});
test('missing and conflicting dependency states fail closed',()=>{
 for (const dependency of [{kind:'external-model'},{kind:'external-model',resolution:null},{kind:'external-model',state:'resolved',resolution:null},{kind:'external-model',state:'resolved',resolution:{}},{kind:'external-model',state:'resolved',resolution:{state:'unknown'}}]) {
  const rows=complete(); rows[0].dependencies=[dependency];
  const result=run(rows);
  assert.equal(result.state,'blocked');
  assert.ok(has(result,'unresolved-dependency'));
 }
});
test('nested resolved dependency is recognized but does not verify the whole closure',()=>{
 const rows=complete(); rows[0].dependencies=[{kind:'symbol',resolution:{state:'resolved'}}];
 const result=run(rows);
 assert.deepEqual(result.components[0].dependencies,rows[0].dependencies);
 assert.equal(has(result,'unresolved-dependency'),false);
 assert.equal(result.state,'unknown');
 assert.equal(result.closure.dependency_state,'not-verified');
});
test('module package conflicts cannot be dropped by dependency compilation',()=>{
 const pkg=modulePackage({module:{...modulePackage().module,conflicts:[{kind:'identity-conflict'}]}});
 const result=run(complete(),pkg);
 assert.deepEqual(result.module_package.module.conflicts,pkg.module.conflicts);
});

test('caller-supplied verified witness claims cannot bypass bound verification',()=>{
 const rows=complete();
 rows[0].observations=[{source_snapshot:{snapshot_id:'snap-1',root_sha256:sha('c'),revision:'commit:source-1'},source_package_witness:{state:'verified',signature:'forged'},pin_pad_witness:{state:'verified',signature:'forged'}}];
 rows[0].pin_pad=[{pin:'1',pad:'1',state:'verified',witness:{state:'verified',signature:'forged'}}];
 const result=run(rows);
 assert.equal(result.state,'unknown');
 assert.ok(has(result,'pin-pad-mapping-unverified'));
 assert.ok(has(result,'content-equivalence-unverified'));
 assert.equal(result.assessments.engineering_verification,'not-run');
});

test('matching UUID and caller digest claims without sufficient revision evidence stay blocked',()=>{
 const rows=complete();
 rows[0].symbol={source_uuid:'same-id',target_uuid:'same-id',source_sha256:sha('a'),target_sha256:sha('a'),source_revision:'',target_revision:'',source_name:'symbol',target_name:'symbol'};
 const result=run(rows);
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'missing-revision-witness'));
 assert.ok(has(result,'content-equivalence-unverified'));
 assert.equal(result.components[0].identities.find(row=>row.kind==='symbol').equivalence_state,'unverified');
});

test('multiple target library candidates remain ambiguous',()=>{
 const rows=complete();
 rows[0].symbol=[identity('symbol','first'),identity('symbol','second')];
 const result=run(rows);
 assert.equal(result.state,'unknown');
 assert.ok(has(result,'ambiguous-target-identity'));
 assert.equal(result.components[0].identities.filter(row=>row.kind==='symbol').length,2);
});

test('matching pin and pad strings do not establish physical pin-pad mapping',()=>{
 const rows=complete();
 rows[0].pins=[{pin:'1',name:'GND',state:'verified'}];
 rows[0].pads=[{pad:'1',name:'GND',state:'verified'}];
 rows[0].pin_pad=[{pin:'1',pad:'1',pin_name:'GND',pad_name:'GND',state:'verified'}];
 const result=run(rows);
 assert.equal(result.state,'blocked');
 assert.ok(has(result,'pin-pad-mapping-unverified'));
 assert.equal(result.assessments.physical_mapping,'not-verified');
});

test('caller-supplied verified UUID remap remains unverified',()=>{
 const rows=complete();
 rows[0].uuid_remap={state:'verified',mapping:[{source_uuid:'source-id',target_uuid:'target-id'}]};
 const result=run(rows);
 assert.equal(result.state,'unknown');
 assert.ok(has(result,'uuid-remap-unverified'));
 assert.deepEqual(result.components[0].uuid_remap.claim,rows[0].uuid_remap);
 assert.equal(result.components[0].uuid_remap.verification_state,'not-verified');
 assert.equal(result.components[0].blockers.some(row=>row.code==='uuid-remap-unverified'),true);
 assert.equal(result.assessments.engineering_verification,'not-run');
});

test('missing UUID or malformed hashes never establish identity equivalence',()=>{
 for (const mutate of [
  row=>{row.source_uuid=undefined;row.target_uuid=undefined;},
  row=>{row.source_sha256='not-a-digest';row.target_sha256='not-a-digest';},
  row=>{row.source_uuid=undefined;row.target_uuid=undefined;row.source_sha256='not-a-digest';row.target_sha256='not-a-digest';}
 ]) {
  const rows=complete();
  const claim=identity('symbol','r1');
  mutate(claim);
  rows[0].symbol=claim;
  const result=run(rows);
  const observed=result.components[0].identities.find(row=>row.kind==='symbol');
  assert.equal(result.state,'unknown');
  assert.ok(['candidate','unresolved'].includes(observed.identity_state));
  assert.equal(observed.equivalence_state,'unverified');
  assert.equal(result.assessments.engineering_verification,'not-run');
 }
});

test('fabricated request and observation with fake project context fail witness recomputation',()=>{
 const pkg=modulePackage();
 const fabricated={request:{schema_version:1,kind:'source-package-witness-request',source:{path:'source.eprj3',sha256:sha('a')},page_uuid:'page-1',component_ids:['R1','U1']},
  observation:{state:'verified',project_uuid:'forged-project',page_uuid:'page-1',components:[{component_id:'R1'},{component_id:'U1'}]}};
 const fakeContext={project:{schema_version:1,kind:'forged-project',project_uuid:'forged-project',documents:[]},
  binding:{path:'source.eprj3',observation:{source:{sha256:sha('a')}}},page_uuid:'page-1',package_witnesses:[fabricated]};
 const result=run(complete(),pkg,fakeContext);
 assert.equal(result.state,'blocked');
 assert.ok(result.blockers.some(row=>row.path==='/witness_context/package_witnesses'&&row.code==='source-target-identity-conflict'));
 assert.equal(result.assessments.source_target_content_equivalence,'not-verified');
 assert.equal(result.assessments.engineering_verification,'not-run');
 assert.ok(result.components.every(row=>row.recomputed_package_observation===null));
});

test('every pin and pad identity is checked even when followed by a complete row',()=>{
 for (const [field,kind] of [['pins','pin'],['pads','pad']]) {
  const examples = [
   ['unresolved-dependency', {source_revision:'s',target_revision:'t'}],
   ['source-target-identity-conflict', {...identity(kind,'bad'),target_sha256:sha('b')}],
   ['missing-revision-witness', {...identity(kind,'bad'),target_revision:null}],
   ['uuid-remap-unverified', {...identity(kind,'bad'),target_uuid:'other'}],
  ];
  for (const [code,bad] of examples) {
   for (const index of [0,1]) {
    const rows=complete();
    const good=identity(kind,'good');
    rows[0][field]=index===0?[bad,good]:[good,bad];
    const result=run(rows);
    if (code!=='uuid-remap-unverified') assert.equal(result.state,'blocked');
    assert.ok(result.blockers.some(b=>b.component_id==='R1' && b.kind===kind && b.code===code && b.path===`/${field}/${index}`),`${field} ${code} at ${index}`);
   }
  }
 }
});
