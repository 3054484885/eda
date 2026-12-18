import assert from 'node:assert/strict';
import test from 'node:test';
import { captureScopedPinSelection } from '../build/scoped-pin-selection.cjs';

const board_uuid = '1'.repeat(16);
const project_uuid = '2'.repeat(64);
const request = { board_uuid, project_uuid, cases: [
  { case_id: 'hit', designator: 'U1', pin_number: '2' },
  { case_id: 'miss', designator: 'U1', pin_number: 'missing' },
] };

const component = (id, designator) => ({getState_PrimitiveId: () => id, getState_Designator: () => designator});
const pad = (id, parent, number) => ({getState_PrimitiveId: () => id,
  getState_ParentComponentPrimitiveId: () => parent, getState_PadNumber: () => number});

function harness() {
  const doc = { documentType: 3, uuid: board_uuid, parentProjectUuid: project_uuid, tabId: 'tab-1' };
  const calls = [];
  let selected = ['stale'];
  const api = { dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ ...doc }) },
    pcb_PrimitiveComponent: {
      getAll: async () => [component('h2', 'H2'), component('u1', 'U1')],
      getAllPinsByPrimitiveId: async id => id === 'u1' ? [pad('p1', id, '2'), pad('p2', id, '2'), pad('p3', id, undefined), pad('p4', id, '')] : [pad('p5', id, ' 01 ')],
    }, pcb_SelectControl: {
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
  assert.deepEqual(result, { schema_version: 2, kind: 'scoped-pcb-pin-selection-observation',
    project_uuid, board_uuid, tab_id: 'tab-1', engineering_verified: false,
    component_pads: [{designator:'U1', component_primitive_id:'u1', pads:[
      {primitive_id:'p1', parent_component_primitive_id:'u1', pad_number:'2'},
      {primitive_id:'p2', parent_component_primitive_id:'u1', pad_number:'2'},
      {primitive_id:'p3', parent_component_primitive_id:'u1', pad_number:null},
      {primitive_id:'p4', parent_component_primitive_id:'u1', pad_number:''},
    ]}],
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


test('reads complete requested pad rows before touching selection and preserves exact defined numbers', async () => {
  const {api, calls} = harness();
  const original = api.pcb_PrimitiveComponent.getAllPinsByPrimitiveId;
  api.pcb_PrimitiveComponent.getAllPinsByPrimitiveId = async id => {
    assert.deepEqual(calls, []);
    return original(id);
  };
  const cases = [...request.cases, {case_id:'h2', designator:'H2', pin_number:'01'}];
  const r = await captureScopedPinSelection(api, {...request, cases});
  assert.deepEqual(r.component_pads.map(row => [row.designator, row.component_primitive_id]), [['U1','u1'], ['H2','h2']]);
  assert.equal(r.component_pads[1].pads[0].pad_number, ' 01 ');
});

test('rejects missing, ambiguous or malformed component identities before touching selection', async () => {
  for (const [items, pattern] of [
    [[component('u1', 'u1')], /Missing requested PCB component designator/],
    [[component('u1', 'U1'), component('u2', 'U1')], /Ambiguous PCB component designator/],
    [[component('u1', 'U1'), component('u1', 'H2')], /duplicate PCB component primitive ID/],
    [new Array(4097), /oversized PCB component inventory/],
  ]) {
    const {api, calls} = harness();
    api.pcb_PrimitiveComponent.getAll = async () => items;
    await assert.rejects(captureScopedPinSelection(api, request), pattern);
    assert.deepEqual(calls, []);
  }
});

test('rejects foreign parents, ambiguous physical IDs and malformed pad rows before touching selection', async () => {
  for (const [items, pattern] of [
    [[pad('p1','other','2')], /pad parent component mismatch/],
    [[pad('p1','u1','2'), pad('p1','u1','3')], /duplicate PCB component pad primitive ID/],
    [[pad('h2','u1','2')], /duplicate PCB component pad primitive ID/],
    [[pad('p1','u1',2)], /Invalid PCB pad number/],
    [undefined, /invalid or oversized pcb component pad inventory/i],
    [new Array(257), /oversized PCB component pad inventory/],
  ]) {
    const {api, calls} = harness();
    api.pcb_PrimitiveComponent.getAllPinsByPrimitiveId = async () => items;
    await assert.rejects(captureScopedPinSelection(api, request), pattern);
    assert.deepEqual(calls, []);
  }
});

test('rejects a pad ID returned for two requested parents', async () => {
  const {api, calls} = harness();
  api.pcb_PrimitiveComponent.getAllPinsByPrimitiveId = async id => [pad('same-pad',id,'2')];
  const cases = [...request.cases, {case_id:'h2', designator:'H2', pin_number:'2'}];
  await assert.rejects(captureScopedPinSelection(api, {...request, cases}), /duplicate PCB component pad primitive ID/);
  assert.deepEqual(calls, []);
});

test('rejects focus drift during independent pad read before touching selection', async () => {
  const {api, calls, doc} = harness();
  api.pcb_PrimitiveComponent.getAllPinsByPrimitiveId = async id => {
    doc.tabId = 'wrong-tab';
    return [pad('p1',id,'2')];
  };
  await assert.rejects(captureScopedPinSelection(api, request), /document context mismatch/);
  assert.deepEqual(calls, []);
});

test('applies the same compact row budget to component pads and selection observations', async () => {
  const {api, calls} = harness();
  api.pcb_PrimitiveComponent.getAllPinsByPrimitiveId = async id =>
    Array.from({length:150}, (_, i) => pad(`${i}${'a'.repeat(375)}`,id,'2'));
  await assert.rejects(captureScopedPinSelection(api, request), /aggregate response exceeds budget/);
  assert.deepEqual(calls, []);
});
