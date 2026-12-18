import assert from 'node:assert/strict';
import test from 'node:test';
import { captureScopedPinSelection } from '../build/scoped-pin-selection.cjs';

const board_uuid = '1'.repeat(16);
const project_uuid = '2'.repeat(64);
const request = { board_uuid, project_uuid, cases: [
  { case_id: 'hit', designator: 'U1', pin_number: '2' },
  { case_id: 'miss', designator: 'U1', pin_number: 'missing' },
] };

function harness() {
  const doc = { documentType: 3, uuid: board_uuid, parentProjectUuid: project_uuid, tabId: 'tab-1' };
  const calls = [];
  let selected = ['stale'];
  const api = { dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ ...doc }) }, pcb_SelectControl: {
    clearSelected: async () => { calls.push('clear'); selected = []; return false; },
    getAllSelectedPrimitives_PrimitiveId: async () => selected,
    doCrossProbeSelect: async (parts, pins, nets, highlight, select) => {
      assert.equal(parts, undefined);
      assert.equal(nets, undefined);
      assert.equal(highlight, false);
      assert.equal(select, true);
      assert.deepEqual(selected, []);
      assert.equal(pins.length, 1);
      calls.push(pins[0]);
      selected = pins[0] === 'U1_2' ? ['non-classified-id'] : [];
      return selected.length !== 0;
    },
  } };
  return { api, doc, calls };
}

test('embeddable probe checks empty selection before each exact pin and cleans after each case', async () => {
  const { api, calls } = harness();
  const embedded = new Function(`return (${captureScopedPinSelection.toString()});`)();
  const result = await embedded(api, request);
  assert.deepEqual(result, { schema_version: 1, kind: 'scoped-pcb-pin-selection-observation',
    project_uuid, board_uuid, tab_id: 'tab-1', engineering_verified: false,
    observations: [
      { ...request.cases[0], triggered: true, selected_primitive_ids: ['non-classified-id'] },
      { ...request.cases[1], triggered: false, selected_primitive_ids: [] },
    ],
  });
  assert.deepEqual(calls, ['clear', 'U1_2', 'clear', 'clear', 'U1_missing', 'clear']);
});

test('rejects duplicate case IDs and ambiguous underscore delimiters before changing selection', async () => {
  const { api, calls } = harness();
  for (const cases of [[request.cases[0], request.cases[0]], [{ ...request.cases[0], pin_number: '2_3' }]]) {
    await assert.rejects(captureScopedPinSelection(api, { ...request, cases }), /Invalid or duplicate/);
  }
  assert.deepEqual(calls, []);
});

test('does not select if reset leaves stale primitives', async () => {
  const { api, calls } = harness();
  api.pcb_SelectControl.clearSelected = async () => true;
  await assert.rejects(captureScopedPinSelection(api, request), /selection and cleanup failed/);
  assert.deepEqual(calls, []);
});

test('rejects context drift and does not clear the wrong tab', async () => {
  const { api, calls, doc } = harness();
  api.pcb_SelectControl.doCrossProbeSelect = async () => { doc.tabId = 'wrong-tab'; return true; };
  await assert.rejects(captureScopedPinSelection(api, request), e =>
    e instanceof AggregateError && e.errors.length === 2 && e.errors.every(x => /context mismatch/.test(x.message)));
  assert.deepEqual(calls, ['clear']);
});

test('clears the original PCB after the selection call throws and aborts remaining cases', async () => {
  const { api, calls } = harness();
  api.pcb_SelectControl.doCrossProbeSelect = async () => { throw Error('SDK failure'); };
  await assert.rejects(captureScopedPinSelection(api, request), /SDK failure/);
  assert.deepEqual(calls, ['clear', 'clear']);
});

test('rejects oversized aggregate results and clears the original selection', async () => {
  const { api, calls } = harness();
  let selected = [];
  api.pcb_SelectControl.clearSelected = async () => { calls.push('clear'); selected = []; };
  api.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId = async () => selected;
  api.pcb_SelectControl.doCrossProbeSelect = async () => {
    selected = Array.from({ length: 150 }, (_, i) => `${i}${'a'.repeat(500)}`);
    return true;
  };
  await assert.rejects(captureScopedPinSelection(api, request), /aggregate response exceeds budget/);
  assert.deepEqual(calls, ['clear', 'clear']);
  assert.deepEqual(selected, []);
});
