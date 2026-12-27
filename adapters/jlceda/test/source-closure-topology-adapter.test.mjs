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

function directUnit(unit) {
  const bind=(value,atom_id,source=unit.source)=>({state:'explicit',value,claims:[{value,source:{...source,atom_id,field:'/value'}}]});
  unit.device=bind('dev','device');
  unit.symbol=bind('sym','symbol');
  unit.footprint=bind('fp-'+unit.primitive_id,'footprint-'+unit.primitive_id);
  unit.footprint_state='matching-declaration-only';
  unit.unique_id=bind(unit.unique_id.value,'uid');
  unit.designator=bind(unit.designator.value,'designator');
  for(const p of unit.pins){
    Object.assign(p.source,{document_type:'SYMBOL',document_uuid:'sym'});
    p.number=bind(p.number.value,p.source.atom_id+'-n',p.source);
    p.name=bind(p.name.value,p.source.atom_id+'-s',p.source);
  }
  return unit;
}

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
    identity: {},
    pins: [{net: null, intentional_nc: 'unknown'}],
  }));
  const ref=claim=>({state:'observed',value:claim.value,locators:structuredClone(claim.claims)});
  for(const [i,unit] of projection().components.entries()){
    const p=primitives[i];
    p.designator=ref(unit.designator);
    Object.assign(p.identity,{unique_id:ref(unit.unique_id),device:ref(unit.device),symbol:ref(unit.symbol),footprint:ref(unit.footprint)});
    p.pins=unit.pins.map(pin=>({state:'observed',net:null,intentional_nc:'unknown',pin_id:pin.source.atom_id,
      source_locator:pin.source,number:ref(pin.number),name:ref(pin.name)}));
  }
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
    components: [component('u1', 'a1', [['1', 'SIG'], ['3', 'GND']]), component('h2', 'b1', [['2', 'SIG']])].map(directUnit),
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

test('direct footprints require the projected page attribute even after a new closure digest', () => {
  for (const mutate of [
    f=>f.value='other', f=>f.locators=[], f=>f.locators[0].source.line++,
    f=>f.locators[0].source.atom_id='another', f=>f.locators.push(f.locators[0]),
    (f,u)=>{u.footprint.claims[0].value=f.locators[0].value='another';},
    (f,u)=>{u.footprint.claims[0].source=f.locators[0].source={...u.source,document_type:'DEVICE',atom_id:'META',field:'/attributes/Footprint'};},
    (f,u)=>{u.footprint.claims[0].source.document_uuid=f.locators[0].source.document_uuid='foreign';},
    (f,u)=>{u.footprint.claims[0].source.field=f.locators[0].source.field='/attrs/Footprint';},
    (_,u)=>delete u.footprint,
  ]) {
    const n=closure(), c=context();
    mutate(n.primitives[0].identity.footprint,c.projection.components[0]);
    const result=compileScopedTopologyCandidateFromClosure(redigest(n),c);
    assert.equal(result.reason_code,'source-footprint-mismatch',String(mutate));
    assert.equal(result.candidate,null);
    assert.equal(result.topology,null);
    assert.equal(result.observation,null);
  }
  const n=closure(), c=context(), u=c.projection.components[0];
  u.footprint.claims[0].source={...u.source,field:'/attrs/Footprint'};
  n.primitives[0].identity.footprint.locators=structuredClone(u.footprint.claims);
  assert.equal(compileScopedTopologyCandidateFromClosure(redigest(n),c).reason_code,'candidate-gate-blocked');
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
  assert.ok(compileScopedTopologyCandidateFromClosure(n, c).observation);
  for (const mutate of [
    p=>p.pins.pop(),p=>p.pins=[],p=>p.pins[0].state='unknown',p=>p.pins[0].net='other',
    p=>p.pins[0].source_locator.line++,p=>p.pins[1]=p.pins[0],p=>p.pins[0].name.locators=[],
    p=>p.pins[0].number.locators[0].source.line++,p=>p.pins[0].intentional_nc='confirmed',
    p=>delete p.identity.symbol,p=>p.identity.device.value='other',p=>p.designator.locators=[],
  ]) {
    const input=structuredClone(n);
    mutate(input.primitives[0]);
    const result=compileScopedTopologyCandidateFromClosure(redigest(input),c);
    assert.equal(result.observation,null,String(mutate));
    assert.equal(result.candidate,null);
    assert.equal(result.topology,null);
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

function templateContext() {
  const n=closure({status:'blocked'}), c=context();
  const component=c.projection.components[0];
  const second=structuredClone(component);
  second.primitive_id=second.part_id=second.source.atom_id='a2';
  second.source.line=3;
  second.pins=[component.pins.pop()];
  c.projection.components.push(second);
  const logical=n.logical_components[0];
  logical.primitive_ids.push('a2');
  logical.expected_primitive_count=2;
  const primitive=structuredClone(n.primitives[0]);
  n.primitives=n.primitives.slice(1);
  for (const unit of [component,second]) {
    const loc=(atom_id,document_type='SYMBOL',document_uuid='sym')=>({...unit.source,atom_id,document_type,document_uuid});
    const bind=(value,source)=>({state:'explicit',value,claims:[{value,source}]});
    const ref=claim=>({state:'observed',value:claim.value,locators:structuredClone(claim.claims)});
    unit.source_part=loc(unit.part_id);
    unit.device_symbol={value:'sym',source:{...loc('META','DEVICE','dev'),line:99,field:'/attributes/Symbol'}};
    n.relations=[{kind:'device-symbol',from_id:'dev',to_id:'sym',state:'observed',source_locator:unit.device_symbol.source}];
    unit.device=bind('dev',unit.source);
    unit.symbol={state:'missing',value:null,claims:[]};
    unit.footprint={state:'missing',value:null,claims:[]};
    unit.footprint_state='unknown';
    n.blockers.push({code:'primitive-footprint-locator-missing',primitive_id:unit.primitive_id});
    unit.unique_id=bind('u1',unit.source);
    unit.designator=bind('U1',unit.source);
    const pin=unit.pins[0];
    pin.source=loc(pin.source.atom_id);
    pin.number=bind(pin.number.value,loc('number'));
    pin.name=bind(pin.name.value,loc('name'));
    n.primitives.push(structuredClone({...primitive,primitive_id:unit.primitive_id,part_id:unit.part_id,
      source_locator:unit.source,designator:ref(unit.designator),state:'unresolved',
      identity:{...primitive.identity,unique_id:ref(unit.unique_id),device:ref(unit.device),symbol:{state:'missing',value:null,locators:[]},
        footprint:{state:'missing',value:null,locators:[]}},
      pin_basis:'device-symbol-part',device_symbol:unit.device_symbol,source_part:unit.source_part,
      pins:[{state:'observed',net:null,intentional_nc:'unknown',pin_id:pin.source.atom_id,
        source_locator:pin.source,number:ref(pin.number),name:ref(pin.name)}]}));
  }
  return {n,c};
}

test('a missing direct footprint is only replayable as a per-unit blocked observation',()=>{
  const {n,c}=templateContext();
  assert.ok(compileScopedTopologyCandidateFromClosure(redigest(n),c).observation);
  for (const mutate of [
    p=>p.identity.footprint.value='device-fp', p=>p.identity.footprint.locators=[{source:p.source_locator}],
    (p,input)=>input.blockers=input.blockers.filter(b=>b.primitive_id!==p.primitive_id),
    (p,input)=>p.identity.footprint=input.primitives[0].identity.footprint,
    (_,input)=>input.status='candidate',
  ]) {
    const input=structuredClone(n);
    mutate(input.primitives[2],input);
    const result=compileScopedTopologyCandidateFromClosure(redigest(input),c);
    assert.equal(result.reason_code,'source-footprint-mismatch',String(mutate));
    assert.equal(result.observation,null);
    assert.equal(result.candidate,null);
  }
});

test('rehashed template claim must retain the device, part and every pin attribute',()=>{
  const {n,c}=templateContext();
  assert.ok(compileScopedTopologyCandidateFromClosure(redigest(n),c).observation);
  for(const mutate of [
    p=>p.state='observed',(_,input)=>input.relations.pop(),p=>delete p.pin_basis, p=>p.device_symbol.source.line++, p=>p.device_symbol.value='other',
    p=>p.source_part.atom_id='a2', p=>p.identity.device.locators[0].source.line++,
    p=>p.identity.symbol.value='sym', p=>p.pins.pop(), p=>p.pins.push(p.pins[0]),
    p=>p.pins[0].name.locators[0].source.line++, p=>p.pins[0].number.locators=[],
    p=>p.pins[0].state='unknown',p=>p.pins[0].intentional_nc='confirmed',
  ]){
    const input=structuredClone(n);
    mutate(input.primitives[1],input);
    const result=compileScopedTopologyCandidateFromClosure(redigest(input),c);
    assert.equal(result.observation,null,String(mutate));
    assert.equal(result.candidate,null);
    assert.match(result.reason_code,/^((logical-primitive|source-pin)-mismatch|source-closure-validation-failed)$/);
  }
});

test('boundary diagnosis preserves empty device evidence without claiming an endpoint match',()=>{
  const c=context(), n=closure({status:'blocked'}), end=c.projection.nets[1].endpoints[1];
  end.source_mapping=null;
  const external={selected:false,unique_id:{value:'external'},identity_issues:['unknown-source-device'],
    device:{state:'empty-reported',value:''},source:{atom_id:'unmapped'}};
  c.projection.components.push(external);
  const read=()=>compileScopedTopologyCandidateFromClosure(n,c).observation.unknown[0];
  assert.equal(read().unresolved_identity.device.value,'');
  assert.equal(end.source_mapping,null);
  c.projection.components.push({...external,source:{atom_id:'another'}});
  assert.equal(read().unresolved_identity,undefined);
});

test('N2 requires an independent full source comparison even after a page census is removed or rehashed',()=>{
  const input=closure({status:'blocked',blockers:[{code:'revision-unbound',message:'missing'}]});
  input.scope.electrical_state='emitted-only';
  input.scope.pages.push({uuid:'second',source_hash:'7'.repeat(64)});
  input.coverage={design_wide_coverage:'unverified',page_census:{
    active_page:page,active_board:'board-1',enet_page_scope:'unknown',summary:{exact_pins:3},
    selected:[{uid:'u1',state:'active-page'},{uid:'h2',state:'active-page'}]}};
  const ctx=context({observed_closure_id:closureDigest(input)});
  assert.ok(compileScopedTopologyCandidateFromClosure(redigest(input),ctx).observation);
  const rejects=(row,source)=>{
    const result=compileScopedTopologyCandidateFromClosure(redigest(row),source);
    assert.equal(result.reason_code,'page-census-mismatch');
    for(const key of ['candidate','observation','topology'])assert.equal(result[key],null);
  };
  rejects(input,context());
  for(const change of [
    c=>delete c.coverage.page_census,c=>c.scope.pages.pop(),
    c=>c.coverage.page_census.summary.exact_pins++,c=>c.blockers.pop(),
    c=>c.scope.exports[0].snapshot_id='substituted',
  ]){
    const copy=structuredClone(input);
    change(copy);
    rejects(copy,ctx);
  }
  input.coverage.page_census.selected[0].state='multiple-pages';
  rejects(input,context({observed_closure_id:closureDigest(input)}));
});

test('a detached revision receipt cannot fall back to legacy replay after removing the page census',()=>{
  const n=closure({status:'blocked'});
  n.coverage={design_wide_coverage:'unverified',revision_receipt:{revision:n.source_project.revision}};
  const out=compileScopedTopologyCandidateFromClosure(redigest(n),context());
  assert.equal(out.reason_code,'page-census-mismatch');
  for(const key of ['candidate','observation','topology'])assert.equal(out[key],null);
});

test('a PCB candidate cannot discard the independently regenerated page census or change a pad link',()=>{
  const n=closure({status:'blocked'});
  n.scope.electrical_state='emitted-only';
  n.coverage={design_wide_coverage:'unverified',pcb_identity:'same-board-declarations-v1',page_census:{
    active_page:page,active_board:'board-1',enet_page_scope:'unknown',selected:[{uid:'u1',state:'active-page'}]}};
  n.relations=[{kind:'schematic-pcb',state:'identity-candidate',matches:[{number:'01'}]}];
  const ctx=context({observed_closure_id:closureDigest(n)});
  for(const change of [r=>r.relations[0].matches[0].number='1',r=>delete r.coverage.pcb_identity,
    r=>delete r.coverage.page_census,r=>delete r.coverage]){
    const copy=structuredClone(n);change(copy);
    for(const source of [ctx,context()]){
      const out=compileScopedTopologyCandidateFromClosure(redigest(copy),source);
      assert.equal(out.reason_code,'page-census-mismatch');
      assert.equal(out.candidate,null);
      assert.equal(out.observation,null);
    }
  }
});
