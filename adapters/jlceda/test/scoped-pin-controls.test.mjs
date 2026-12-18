import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewRa6e2Pcb2PinControls, reviewRa6e2Pcb2PinSweep} from '../build/scoped-pin-controls.js';

const componentId = 'host-component-U1';
const fixture = () => ({
  schema_version: 2,
  kind: 'scoped-pcb-pin-selection-observation',
  board_uuid: 'ea7c232c881335e0',
  project_uuid: 'fa'.repeat(32),
  tab_id: 'mock-pcb-tab',
  engineering_verified: false,
  component_pads: [{
    designator: 'U1',
    component_primitive_id: componentId,
    pads: [
      ['host-pad-Z', '1'], ['host-pad-Y', '6'], ['host-pad-X', '13'], ['host-pad-W', '1'],
    ].map(([primitive_id, pad_number]) => ({primitive_id, parent_component_primitive_id: componentId, pad_number})),
  }],
  observations: [
    ['known-pin', '1', ['host-pad-Z'], true],
    ['shared-net-a', '6', ['host-pad-Y'], true],
    ['shared-net-b', '13', ['host-pad-X'], true],
    ['missing-pin', '999999', [], false],
    ['repeated-pin', '1', ['host-pad-Z'], true],
  ].map(([case_id, pin_number, selected_primitive_ids, triggered]) => ({
    case_id, designator: 'U1', pin_number, selected_primitive_ids, triggered,
  })),
});

function assertReview(value, expectedStatus) {
  const before = structuredClone(value);
  const result = reviewRa6e2Pcb2PinControls(value);
  assert.equal(result.status, expectedStatus);
  assert.equal(result.engineering_verified, false);
  assert.equal(result.pin_pad_authority, 'unknown');
  assert.deepEqual(value, before, 'review must not rewrite the observation');
}

test('the frozen selector sequence can agree with opaque host IDs without promoting authority', () => {
  assertReview(fixture(), 'controls-consistent');
});

test('cross-probe boolean diagnostics do not make or veto raw ID evidence', () => {
  const observation = fixture();
  for (const row of observation.observations) row.triggered = !row.triggered;
  assertReview(observation, 'controls-consistent');
});

for (const [description, edit] of [
  ['the two same-net pad IDs are returned in one selection', v => {v.observations[1].selected_primitive_ids.push('host-pad-X');}],
  ['one same-net case selects the other pad', v => {v.observations[2].selected_primitive_ids = ['host-pad-Y'];}],
  ['the selected ID is only the component', v => {v.observations[0].selected_primitive_ids = [componentId];}],
  ['the selected ID is unknown even though the inventory has the expected number', v => {v.observations[0].selected_primitive_ids = ['e53'];}],
  ['a correctly numbered but different pad is selected on repeat', v => {v.observations[4].selected_primitive_ids = ['host-pad-W'];}],
  ['the missing selector still selects an existing pad', v => {v.observations[3].selected_primitive_ids = ['host-pad-X'];}],
  ['an unclassified ID is returned by the missing selector', v => {v.observations[3].selected_primitive_ids = ['unknown-id'];}],
  ['the inventory lists the supposedly missing number despite an empty selection', v => {
    v.component_pads[0].pads.push({primitive_id: 'unexpected-host-pad', parent_component_primitive_id: componentId, pad_number: '999999'});
  }],
  ['the selected pad number is unknown', v => {v.component_pads[0].pads[0].pad_number = null;}],
  ['a positive selector returns no ID despite a successful diagnostic', v => {v.observations[0].selected_primitive_ids = [];}],
]) {
  test(`controls remain inconclusive when ${description}`, () => {
    const observation = fixture();
    edit(observation);
    assertReview(observation, 'controls-inconclusive');
  });
}

for (const [description, edit] of [
  ['a PCB document is replaced with its engineering board UUID', v => {v.board_uuid = '0d6fdceced7bb345';}],
  ['the project UUID is malformed', v => {v.project_uuid = 'A'.repeat(64);}],
  ['the schema is the older selection-only revision', v => {v.schema_version = 1;}],
  ['the capture asserts engineering verification', v => {v.engineering_verified = true;}],
  ['the target component inventory is missing', v => {v.component_pads = [];}],
  ['a pad is listed under the wrong parent component', v => {v.component_pads[0].pads[1].parent_component_primitive_id = 'another-component';}],
  ['the same primitive ID occurs twice', v => {v.component_pads[0].pads[1].primitive_id = 'host-pad-Z';}],
  ['two ordered controls are reversed', v => {[v.observations[1], v.observations[2]] = [v.observations[2], v.observations[1]];}],
  ['one control is missing', v => {v.observations.pop();}],
  ['a control changes the exact pin string', v => {v.observations[1].pin_number = '06';}],
]) {
  test(`rejects the input contract when ${description}`, () => {
    const observation = fixture();
    edit(observation);
    assert.throws(() => reviewRa6e2Pcb2PinControls(observation), Error);
  });
}

import {createHash} from 'node:crypto';
import {replayRa6e2Pcb2PinControls, replayRa6e2Pcb2PinSweep} from '../build/scoped-pin-controls-replay.js';

const wireResult = (result, diagnostics = {stage:'complete',last_completed:'final-project-membership'}) =>
  JSON.stringify({__ownedPinProbe:1,diagnostics,result});

function replayFixture() {
  const payload = fixture();
  const inventory = [{path:'pcb/PCB2.epcb2',bytes:21,sha256:'b397d46b568a09f6f320fa3c85cfc04f8d581157b8225bfb5b79c50cb2985ba3'},
    {path:'RA6E2.eprj3',bytes:11,sha256:'3f'.repeat(32)}];
  const inventorySha = createHash('sha256').update(JSON.stringify(inventory)).digest('hex');
  const expected = {inventory, inventorySha, engineSha:'ee'.repeat(32), projectUuid:payload.project_uuid};
  const run = {pid:123, supervisor_run_id:'2f9f03a0-d2e3-4cb0-ac16-5822dd43900f'};
  const board = '0d6fdceced7bb345', sessionId = 'a55ac845-3e37-4953-b93b-da3954b362bc';
  const invocationId = 'c775c8aa-2ccb-43ef-b489-22554ad24d02';
  const files = () => structuredClone(inventory).reverse();
  const handshake = {scope:'read-only-handshake', design_write:'not-run', payload,
    ack:{ok:true, accepted:true, invocationId}, frame:{sessionId, invocationId, reply:{ok:true,json:wireResult(payload)}}};
  const input = {launch:{...run, project_uuid:payload.project_uuid, board_uuid:board, page_uuid:null, pcb_uuid:payload.board_uuid, inventory_sha256:inventorySha},
    lifecycle:{...run, exited:true, exit_code:0, possible_residual_pids:[], census_error:null},
    before:{original:files(),copy:files()}, after:{original:'equal',copy:'equal',original_error:null,copy_error:null,original_inventory:files(),copy_inventory:files()},
    build:{engine_sha256:expected.engineSha},
    supervisor:{...run, status:'scoped-pcb-pin-selection-observed', process_exit_code:0, project_bytes_unchanged:true, engineering_verified:false,pin_pad_authority:'unknown'},
    probe:{pid:run.pid, pin_supervisor_run_id:run.supervisor_run_id, mode:'pcb-pin-selection',engine_sha256:expected.engineSha,status:'probe-operations-returned',host_started:true,design_write:'not-run',project_bytes_unchanged:true,
      host_observation:{active_before:true,reused:false,active_after_dispose:false,editor:{window_destroyed:true,renderer_id:7,session_id:sessionId,handshake}},
      project_files:{before:files(),after:files()}, scoped_pcb_pin_preflight:{inventory_sha256:inventorySha,inventory:structuredClone(inventory),
        selected:{manifest_board_uuid:board,pcb_uuid:payload.board_uuid,path:inventory[0].path,sha256:inventory[0].sha256}}}};
  return {input, expected, handshake};
}

test('saved control evidence accepts order-independent inventories and preserves unknown authority', () => {
  const {input, expected} = replayFixture();
  const receipt = replayRa6e2Pcb2PinControls(input,expected);
  assert.equal(receipt.status,'controls-consistent');
  assert.equal(receipt.source_authenticated,false);
  assert.equal(receipt.engineering_verified,false);
  assert.equal(receipt.pin_pad_authority,'unknown');
});

test('matching raw frame preserves an inconclusive control outcome', () => {
  const {input, expected, handshake} = replayFixture();
  handshake.payload.observations[3].selected_primitive_ids = ['host-pad-X'];
  handshake.frame.reply.json = wireResult(handshake.payload);
  assert.equal(replayRa6e2Pcb2PinControls(input,expected).status,'controls-inconclusive');
});

for (const [label, edit, reason] of [
  ['cross-run lifecycle', ({input}) => {input.lifecycle.supervisor_run_id = 'b'.repeat(36);}, /lifecycle/],
  ['probe from a different run despite reusing the PID', ({input}) => {input.probe.pin_supervisor_run_id = '145c8eb2-1470-45aa-8365-c472fb39e784';}, /preflight/],
  ['probe without the pin run ID', ({input}) => {delete input.probe.pin_supervisor_run_id;}, /preflight/],
  ['pending process', ({input}) => {input.lifecycle.possible_residual_pids.push(124);}, /lifecycle/],
  ['authority promotion', ({input}) => {input.supervisor.engineering_verified = true;}, /supervisor/],
  ['preflight board substitution', ({input}) => {input.probe.scoped_pcb_pin_preflight.selected.manifest_board_uuid = 'other';}, /preflight/],
  ['post-exit source digest drift behind an equal flag', ({input}) => {input.after.original_inventory[0].sha256 = 'aa'.repeat(32);}, /inventory/],
  ['forged preflight inventory behind the expected digest', ({input}) => {input.probe.scoped_pcb_pin_preflight.inventory[0].bytes += 1;}, /inventory/],
  ['duplicate project path', ({input}) => {input.before.copy[0] = input.before.copy[1];}, /inventory/],
  ['frame from a different invocation', ({handshake}) => {handshake.frame.invocationId = handshake.frame.sessionId;}, /frame/],
  ['legacy bare frame', ({handshake}) => {handshake.frame.reply.json = JSON.stringify(handshake.payload);}, /envelope/],
  ['renderer failure', ({handshake}) => {handshake.frame.reply.json = JSON.stringify({__ownedPinProbe:1,diagnostics:{stage:'pin-selection',last_completed:'active-pcb-identity'},failed:true});}, /envelope/],
  ['completion without final project membership', ({handshake}) => {handshake.frame.reply.json = wireResult(handshake.payload,{stage:'complete',last_completed:'final-active-identity'});}, /stage/],
  ['decoded payload tampering', ({handshake}) => {handshake.payload.observations[0].triggered = false;}, /payload/],
  ['project identity swapped in both payload copies', ({handshake}) => {handshake.payload.project_uuid = '4f'.repeat(32); handshake.frame.reply.json = wireResult(handshake.payload);}, /payload/],
]) {
  test(`saved control replay rejects ${label}`, () => {
    const context = replayFixture();
    edit(context);
    assert.throws(() => replayRa6e2Pcb2PinControls(context.input,context.expected),reason);
  });
}

function sweepFixture() {
  const components = [['U1', 49], ['H2', 20]];
  const expectedCases = components.flatMap(([designator, count]) =>
    Array.from({length: count}, (_, index) => String(index + 1)).sort().map(pin_number => ({
      case_id: `${designator}/${pin_number}`, designator, pin_number,
    })),
  );
  const componentPrimitiveId = designator => `sweep-component-${designator}`;
  const padPrimitiveId = (designator, number) => `sweep-pad-${designator}-${number}`;
  const value = {
    ...fixture(),
    component_pads: components.map(([designator]) => ({
      designator,
      component_primitive_id: componentPrimitiveId(designator),
      pads: expectedCases.filter(row => row.designator === designator).map(({pin_number}) => ({
        primitive_id: padPrimitiveId(designator, pin_number),
        parent_component_primitive_id: componentPrimitiveId(designator),
        pad_number: pin_number,
      })),
    })),
    observations: expectedCases.map(row => ({
      ...row,
      selected_primitive_ids: [padPrimitiveId(row.designator, row.pin_number)],
      triggered: true,
    })),
  };
  return {value, expectedCases};
}

function assertSweep(value, expectedCases, status) {
  const before = structuredClone({value, expectedCases});
  const result = reviewRa6e2Pcb2PinSweep(value, expectedCases);
  assert.equal(result.status, status);
  assert.equal(result.engineering_verified, false);
  assert.equal(result.pin_pad_authority, 'unknown');
  assert.deepEqual({value, expectedCases}, before);
  assert.equal(result.expected_cases, 69);
  assert.deepEqual(result.cases.map(row => row.case_id), expectedCases.map(row => row.case_id));
  return result;
}

test('the full sweep resolves 69 singleton selections within each component without promoting authority', () => {
  const {value, expectedCases} = sweepFixture();
  const result = assertSweep(value, expectedCases, 'sweep-consistent');
  assert.equal(result.matched_cases, 69);
  assert.deepEqual(result.cases.map(row => row.matched_pad_id), value.observations.map(row => row.selected_primitive_ids[0]));
});

for (const [label, edit] of [
  ['selection identifies the other component’s pad with the same number', v => {
    v.observations[49].selected_primitive_ids = ['sweep-pad-U1-1'];
  }],
  ['selection identifies a different number on the correct component', v => {
    v.observations[49].selected_primitive_ids = ['sweep-pad-H2-2'];
  }],
  ['two distinct pads of the same component have the requested number', v => {
    v.component_pads[1].pads.push({
      primitive_id: 'sweep-duplicate-number-pad',
      parent_component_primitive_id: 'sweep-component-H2',
      pad_number: '1',
    });
  }],
  ['the selection includes two distinct pad IDs', v => {
    v.observations[49].selected_primitive_ids.push('sweep-pad-H2-2');
  }],
]) {
  test(`the sweep remains inconclusive when ${label}`, () => {
    const {value, expectedCases} = sweepFixture();
    edit(value);
    const result = assertSweep(value, expectedCases, 'sweep-inconclusive');
    assert.equal(result.matched_cases, 68);
    assert.deepEqual(result.cases.filter(row => row.matched_pad_id === null).map(row => row.case_id), ['H2/1']);
  });
}

test('the sweep rejects reordered rows even when the full set of cases is preserved', () => {
  const {value, expectedCases} = sweepFixture();
  [value.observations[0], value.observations[49]] = [value.observations[49], value.observations[0]];
  assert.throws(() => reviewRa6e2Pcb2PinSweep(value, expectedCases), /observation case mismatch/);
});

test('the sweep rejects a truncated receipt and a correspondingly truncated request', () => {
  const {value, expectedCases} = sweepFixture();
  value.observations.pop();
  assert.throws(() => reviewRa6e2Pcb2PinSweep(value, expectedCases), Error);
  expectedCases.pop();
  assert.throws(() => reviewRa6e2Pcb2PinSweep(value, expectedCases), Error);
});

test('saved sweep replay checks the original renderer frame before scoring the 69 cases', () => {
  const {input, expected, handshake} = replayFixture();
  const {value, expectedCases} = sweepFixture();
  handshake.payload = value;
  handshake.frame.reply.json = wireResult(value);
  const receipt = replayRa6e2Pcb2PinSweep(input, expected, expectedCases);
  assert.equal(receipt.status, 'sweep-consistent');
  assert.equal(receipt.source_authenticated, false);
  assert.equal(receipt.supervisor_run_id, input.launch.supervisor_run_id);
  handshake.payload.observations[0].selected_primitive_ids = [];
  assert.throws(() => replayRa6e2Pcb2PinSweep(input, expected, expectedCases), /renderer payload mismatch/);
});
