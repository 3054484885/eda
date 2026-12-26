import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {compileScopedTopologyCandidateFromClosure} from '../build/source-closure-topology-adapter.js';

const sourceSha = 'a'.repeat(64);
const enetSha = 'b'.repeat(64);
const project = 'project-uuid';
const page = 'page-uuid';
const snapshot = 'snapshot-1';
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
const topologyDigest = value => createHash('sha256').update(canonical(value)).digest('hex');
const closureDigest = value => {
  const copy = structuredClone(value);
  delete copy.closure_id;
  return `sha256:${createHash('sha256').update(canonical(copy)).digest('hex')}`;
};
const redigest = value => { value.closure_id = closureDigest(value); return value; };

const pin = (number, net) => ({number: {value: number}, name: {value: `P${number}`}, source: {path: 'sch/P1.esch2', sha256: sourceSha, document_uuid: page, document_type: 'SCH_PAGE', atom_id: `pin-${number}`, line: Number(number)}, state: 'matched-pin', enet_pin: {number, name: `P${number}`, net}, network_state: 'reported-network'});
const component = (logical, primitive, pins) => ({unique_id: {value: logical}, designator: {value: logical.toUpperCase()}, primitive_id: primitive, selected: true, identity_state: 'matched-identity', pin_coverage: 'exact', part_id:primitive, source: {path:'sch/P1.esch2',sha256:sourceSha,document_uuid:page,document_type:'SCH_PAGE',line:primitive==='a1'?1:2,atom_id:primitive}, source_part: {atom_id: `part-${primitive}`}, enet_component: {pointer: `/components/${logical}`}, pins: pins.map(([number, net]) => pin(number, net))});

function topology() {
  const value = {
    project_uuid: project,
    enet_sha256: enetSha,
    internal_nets: [{raw_name: 'SIG', endpoints: [{component_id: 'u1', pin_id: '1'}, {component_id: 'h2', pin_id: '2'}]}],
    boundary_nets: [{raw_name: 'GND', endpoints: [{component_id: 'u1', pin_id: '3'}, {component_id: 'external', pin_id: '9'}]}],
  };
  return {...value, digest: topologyDigest(value)};
}

function closure(overrides = {}) {
  const primitives = ['a1', 'b1'].map((primitive, index) => ({
    primitive_id: primitive, part_id:primitive, designator:{value:index?'H2':'U1'},
    logical_component_id: `logical:${index ? 'h2' : 'u1'}`,
    source_locator: {path: 'sch/P1.esch2', sha256: sourceSha, document_uuid: page, document_type: 'SCH_PAGE', atom_id: primitive, line: index + 1},
    identity: {unique_id: {state: 'observed', value: index ? 'h2' : 'u1'}, footprint: {state: 'observed', value: `fp-${primitive}`}},
    pins: [{net: null, intentional_nc: 'unknown'}],
  }));
  const value = {
    schema_version: 1,
    kind: 'm41-source-closure-input',
    closure_id: '',
    source_project: {snapshot_id: snapshot, project_uuid: project, revision: 'rev-1'},
    scope: {
      inventory_state: 'complete',
      electrical_state: 'design-wide',
      boards: [{uuid:'board-1',state:'observed'}],
      pages: [{uuid: page, state:'observed', source_hash: sourceSha, locator: 'sch/P1.esch2'}],
      exports: [{page_uuid: page, state:'observed', bytes:100, scope: 'one-emitted-enet-export', export_hash: enetSha, project_uuid: project, snapshot_id: snapshot, revision: 'rev-1'}],
    },
    primitives,
    logical_components: [
      {logical_component_id: 'logical:u1', unique_id: 'u1', primitive_ids: ['a1'], board:'board-1', state:'candidate', expected_primitive_count:1},
      {logical_component_id: 'logical:h2', unique_id: 'h2', primitive_ids: ['b1'], board:'board-1', state:'candidate', expected_primitive_count:1},
    ],
    blockers: [],
    status: 'candidate',
    ...overrides,
  };
  return redigest(value);
}

function projection() {
  return {
    kind: 'jlceda-scoped-source-endpoint-projection', scope: 'explicit-selection', engineering_verified: false,
    source: {page_uuid: page, board_uuid:'board-1', path: 'sch/P1.esch2', sha256: sourceSha}, export_source: {project_uuid: project, sha256: enetSha, bytes: 100},
    coverage: {selected_unresolved_primitive_count: 0},
    components: [component('u1', 'a1', [['1', 'SIG'], ['3', 'GND']]), component('h2', 'b1', [['2', 'SIG']])],
    nets: [
      {raw_name: 'SIG', state: 'internal-interconnect', endpoints: [{component_id: 'u1', pin_id: '1', membership: 'selected'}, {component_id: 'h2', pin_id: '2', membership: 'selected'}]},
      {raw_name: 'GND', state: 'external-endpoints', endpoints: [
        {component_id: 'u1', pin_id: '3', membership: 'selected'},
        {component_id: 'external', pin_id: '9', membership: 'external-mapped-page-pin', source_pointer: '/nets/1/pins/1', sha256: enetSha,
          source_mapping: {component_source: {path: 'sch/P1.esch2', sha256: sourceSha, document_uuid: page, document_type: 'SCH_PAGE', atom_id: 'external'}, pin_source: {path: 'sch/P1.esch2', sha256: sourceSha, document_uuid: page, document_type: 'SCH_PAGE', atom_id: 'pin9'}}},
      ]},
    ],
  };
}

function context(overrides = {}) { return {projection: projection(), topology: topology(), selected_page_uuid: page, ...overrides}; }

test('blocked closure is returned as a structured blocked result without derivation', () => {
  const input = closure({status: 'blocked', blockers: [{code: 'revision-unbound', message: 'missing'}]});
  input.scope.electrical_state = 'emitted-only';
  const result = compileScopedTopologyCandidateFromClosure(redigest(input), context());
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'source-closure-blocked');
  assert.equal(result.scope.electrical_state, 'emitted-only');
  assert.equal(result.candidate, null);
  assert.ok(result.blockers.some(row => row.code === 'revision-unbound'));
  input.status = 'candidate';
  const forged = compileScopedTopologyCandidateFromClosure(redigest(input), context());
  assert.equal(forged.reason_code, 'source-closure-validation-failed');
  assert.match(forged.blockers[0].message, /Emitted-only/);
  input.scope.electrical_state = 'design-wide';
  assert.equal(compileScopedTopologyCandidateFromClosure(redigest(input), context()).reason_code, 'source-closure-blocked');
});

test('blocked output preserves source identity, selection, topology and unknowns without upgrading revision', () => {
  const input = closure({
    status: 'blocked',
    source_project: {snapshot_id: snapshot, project_uuid: project, revision: null},
    unknowns: [{kind: 'pin', state: 'unknown'}],
    conflicts: [{kind: 'footprint', state: 'conflict'}],
  });
  input.scope.exports[0].revision = null;
  const result = compileScopedTopologyCandidateFromClosure(redigest(input), context({selected_board_uuid: 'board-1', topology: topology()}));
  assert.equal(result.state, 'blocked');
  assert.deepEqual(result.source_project, input.source_project);
  assert.equal(result.exports[0].export_hash, enetSha);
  assert.deepEqual(result.selection, {selected_page_uuid: page, selected_board_uuid: 'board-1',primitive_ids:['a1','b1'],logical_ids:['u1','h2']});
  assert.equal(result.topology.internal_nets.length, 1);
  assert.deepEqual(result.unknowns, input.unknowns);
  assert.deepEqual(result.conflicts, input.conflicts);
});

test('missing revision cannot be supplied by the caller context', () => {
  const result = compileScopedTopologyCandidateFromClosure(closure({source_project: {snapshot_id: snapshot, project_uuid: project, revision: null}}), context({enet: {revision: 'caller-revision'}}));
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'revision-unbound');
});

test('export identity and scope must bind project, snapshot, page and digest', () => {
  for (const mutate of [
    input => input.scope.exports.pop(),
    input => input.scope.exports.push({...input.scope.exports[0]}),
    ...Object.entries({project_uuid:'other-project', snapshot_id:'other', revision:'rev-2', page_uuid:'other-page',
      scope:'design-wide', export_hash:sourceSha, bytes:101, state:'unknown'}).map(([key, value]) =>
        input => { input.scope.exports[0][key] = value; }),
    (_, ctx) => { ctx.selected_board_uuid = 'other-board'; },
    (_, ctx) => { ctx.selected_page_uuid = 'other-page'; },
    (_, ctx) => { ctx.projection.source.page_uuid = 'other-page'; },
    (_, ctx) => { ctx.projection.source.sha256 = enetSha; },
    (_, ctx) => { ctx.topology.enet_sha256 = sourceSha; },
    (_, ctx) => { ctx.enet = {revision:'other-revision'}; },
  ]) {
    const input = closure(), ctx = context();
    mutate(input, ctx);
    const result = compileScopedTopologyCandidateFromClosure(redigest(input), ctx);
    assert.equal(result.state, 'blocked');
    assert.equal(result.reason_code, 'revision-export-unbound');
    assert.equal(result.candidate, null);
  }
});

test('closure digest mismatch is rejected before topology derivation', () => {
  const input = closure();
  input.closure_id = 'sha256:' + '0'.repeat(64);
  const result = compileScopedTopologyCandidateFromClosure(input, context());
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'source-closure-validation-failed');
  assert.match(result.blockers[0].message, /Closure digest mismatch/);
});

test('missing source locator is rejected by the source closure contract', () => {
  const input = closure();
  delete input.primitives[0].source_locator;
  redigest(input);
  const result = compileScopedTopologyCandidateFromClosure(input, context());
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'source-closure-validation-failed');
  assert.match(result.blockers[0].message, /primitive locator/);
});

test('projection and topology evidence are required', () => {
  const result = compileScopedTopologyCandidateFromClosure(closure());
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'topology-evidence-missing');
});

test('a synthetic design-wide claim yields only a blocked emitted-only candidate', () => {
  const result = compileScopedTopologyCandidateFromClosure(closure(), context());
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'candidate-gate-blocked');
  assert.equal(result.scope.electrical_state, 'emitted-only');
  assert.equal(result.candidate.identity.coverage_state, 'emitted-only');
  assert.equal(result.candidate.engineering_verified, false);
});

test('PCB footprint locator is not mapped as a source footprint locator', () => {
  const input = closure();
  input.primitives[0].identity.footprint.locators = [{source: {document_type: 'PCB', path: 'pcb/Board.epcb2'}}];
  redigest(input);
  const result = compileScopedTopologyCandidateFromClosure(input, context());
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'source-closure-validation-failed');
  assert.match(result.blockers[0].message, /PCB footprint/);
});

test('duplicate primitive and unresolved logical identities are blocked before derive', () => {
  const duplicate = closure();
  duplicate.primitives[1].primitive_id = 'a1';
  redigest(duplicate);
  let result = compileScopedTopologyCandidateFromClosure(duplicate, context());
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'source-closure-validation-failed');
  assert.match(result.blockers[0].message, /repeated primitive/);
  const unresolved = closure();
  unresolved.logical_components[1].unique_id = null;
  redigest(unresolved);
  result = compileScopedTopologyCandidateFromClosure(unresolved, context());
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'unresolved-logical-unit');
  const repeated = closure();
  repeated.logical_components[1].unique_id = 'u1';
  assert.equal(compileScopedTopologyCandidateFromClosure(redigest(repeated), context()).reason_code, 'duplicate-logical-id');
  for (const mutate of [
    input => { input.logical_components[0].expected_primitive_count = 2; },
    input => { input.logical_components[0].primitive_ids = ['b1']; },
    input => { input.primitives[0].identity.unique_id.state = 'conflict'; },
    input => { input.primitives[0].source_locator.document_uuid = 'other-page'; },
    input => { input.primitives[0].source_locator.document_type = 'PCB'; },
    (_, ctx) => { ctx.projection.components[0].selected = false; },
  ]) {
    const input = closure(), ctx = context();
    mutate(input, ctx);
    const rejected = compileScopedTopologyCandidateFromClosure(redigest(input), ctx);
    assert.equal(rejected.reason_code, 'logical-primitive-mismatch');
    assert.equal(rejected.candidate, null);
  }
});

test('derive failures preserve the original rejection message', () => {
  const badTopology = topology();
  badTopology.internal_nets = [];
  const payload = {...badTopology};
  delete payload.digest;
  badTopology.digest = topologyDigest(payload);
  const result = compileScopedTopologyCandidateFromClosure(closure(), context({topology: badTopology}));
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'candidate-derivation-rejected');
  assert.match(result.blockers[0].message, /no internal interconnect observed/);
});

test('wrong pin net in the projection is retained as a blocked conflict', () => {
  const projected = projection();
  projected.components[0].pins[0].enet_pin.net = 'WRONG_NET';
  const result = compileScopedTopologyCandidateFromClosure(closure(), context({projection: projected}));
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'candidate-gate-blocked');
  assert.ok(result.conflicts.some(row=>row.kind==='pin-net-topology-conflict' && row.reported_net==='WRONG_NET'));
});

test('empty net marked as NC is rejected by the source closure contract', () => {
  const input = closure();
  input.primitives[0].pins[0].net = '';
  input.primitives[0].pins[0].intentional_nc = 'confirmed';
  redigest(input);
  const result = compileScopedTopologyCandidateFromClosure(input, context());
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason_code, 'source-closure-validation-failed');
  assert.match(result.blockers[0].message, /Empty net/);
});

test('blocked inputs must still bind every declared source and export identity', () => {
  for (const mutate of [
    (n, c) => { c.selected_page_uuid = 'other'; },
    (n, c) => { c.selected_board_uuid = 'other'; },
    n => { n.scope.exports[0].snapshot_id = 'other'; },
    n => { n.primitives[0].part_id = 'other'; },
    n => { n.primitives[0].source_locator.line++; },
    (n, c) => { c.topology.digest = '0'.repeat(64); },
    (n, c) => { c.projection.components[0].pins[0].state = 'unresolved'; },
    (n, c) => {
      const pin = c.projection.components[0].pins[0];
      pin.intentional_nc = 'confirmed';
      pin.enet_pin.net = '';
    },
  ]) {
    const n = closure({status:'blocked'}), c = context();
    mutate(n, c);
    const result = compileScopedTopologyCandidateFromClosure(redigest(n), c);
    assert.equal(result.state, 'blocked');
    assert.equal(result.observation, null);
    assert.equal(result.topology, null);
    assert.equal(result.candidate, null);
  }
});

test('direct pin evidence is checked even when the closure is blocked', () => {
  const n = closure({status:'blocked'}), c = context();
  const pin = c.projection.components[0].pins[0];
  const claim = {pin_id:pin.source.atom_id, state:'observed', source_locator:pin.source, number:pin.number, net:'SIG'};
  n.primitives[0].pins = [claim];
  assert.ok(compileScopedTopologyCandidateFromClosure(redigest(n), c).observation);
  for (const rows of [[claim, claim], [{...claim, net:'other'}], [{...claim, source_locator:{...pin.source,line:9}}]]) {
    n.primitives[0].pins = rows;
    assert.equal(compileScopedTopologyCandidateFromClosure(redigest(n), c).reason_code, 'source-pin-mismatch');
  }
});

test('missing boundary locator stays unknown only in blocked observation', () => {
  const c = context();
  delete c.projection.nets[1].endpoints[1].source_mapping;
  const result = compileScopedTopologyCandidateFromClosure(closure({status:'blocked'}), c);
  assert.equal(result.observation.assessment.topology, 'unresolved');
  assert.equal(result.unknowns[0].kind, 'boundary-locator');
  assert.equal(result.candidate, null);
  assert.ok(!('gate' in result.observation));
  const strict = compileScopedTopologyCandidateFromClosure(closure(), c);
  assert.equal(strict.reason_code, 'candidate-derivation-rejected');
  assert.match(strict.blockers[0].message, /boundary endpoint lacks/);
});

test('blocked observations preserve duplicate pin and wrong net conflicts', () => {
  const c = context(), pins = c.projection.components[0].pins;
  pins[0].enet_pin.net = 'other';
  pins.push(structuredClone(pins[1]));
  const result = compileScopedTopologyCandidateFromClosure(closure({status:'blocked'}), c);
  assert.equal(result.candidate, null);
  assert.equal(result.observation.assessment.topology, 'conflict');
  assert.deepEqual(result.conflicts.map(row=>row.kind).sort(), ['duplicate-logical-pin-number','pin-net-topology-conflict']);
});
