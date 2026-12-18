import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewRa6e2Pcb2PinControls} from '../build/scoped-pin-controls.js';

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
import {replayRa6e2Pcb2PinControls} from '../build/scoped-pin-controls-replay.js';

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
    ack:{ok:true, accepted:true, invocationId}, frame:{sessionId, invocationId, reply:{ok:true,json:JSON.stringify(payload)}}};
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
  handshake.frame.reply.json = JSON.stringify(handshake.payload);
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
  ['decoded payload tampering', ({handshake}) => {handshake.payload.observations[0].triggered = false;}, /payload/],
  ['project identity swapped in both payload copies', ({handshake}) => {handshake.payload.project_uuid = '4f'.repeat(32); handshake.frame.reply.json = JSON.stringify(handshake.payload);}, /payload/],
]) {
  test(`saved control replay rejects ${label}`, () => {
    const context = replayFixture();
    edit(context);
    assert.throws(() => replayRa6e2Pcb2PinControls(context.input,context.expected),reason);
  });
}
