import assert from 'node:assert/strict';
import {test} from 'node:test';
import {observeActivePcbPads, buildActivePcbPadScript} from '../build/active-pcb-pad-observation.js';

const request = {project_uuid: 'aaaaaaaaaaaaaaaa', pcb_uuid: 'bbbbbbbbbbbbbbbb', designators: ['R1', 'LED1']};
function fixture({switchTab = false, duplicate = false, wrongParent = false, missingGetter = false, layer = 1} = {}) {
  const doc = {documentType: 3, uuid: request.pcb_uuid, parentProjectUuid: request.project_uuid, tabId: 'pcb-tab'};
  const pad = (id, parent, number, net) => ({
    getState_PrimitiveId: () => id, getState_ParentComponentPrimitiveId: () => parent,
    getState_PadNumber: () => number, getState_Net: () => net,
    getState_X: () => 3.2, getState_Y: () => -4, getState_Layer: () => layer,
  });
  const r1 = pad('e40e13', wrongParent ? 'e37' : 'e40', '1', '+3V3');
  if (missingGetter) delete r1.getState_Net;
  return {
    dmt_SelectControl: {getCurrentDocumentInfo: async () => ({...doc})},
    pcb_PrimitiveComponent: {
      getAll: async () => [['e40', 'R1'], ['e37','LED1']].map(([id,tag]) => ({getState_PrimitiveId: () => id, getState_Designator: () => tag})),
      getAllPinsByPrimitiveId: async id => {
        if (switchTab) doc.tabId = 'another-tab-for-same-pcb';
        return id === 'e40' ? [r1, pad('e40e12', 'e40', '2', '')] : [pad(duplicate ? 'e40e13' : 'e37e15', 'e37', undefined, undefined)];
      },
    },
    dmt_EditorControl: new Proxy({}, {get() {throw Error('Cannot call an editor operation');}}),
    pcb_SelectControl: new Proxy({}, {get() {throw Error('Cannot change selection');}}),
  };
}

test('compiled host script reads the established two-component tab and preserves empty versus missing', async () => {
  const run = new (Object.getPrototypeOf(async function () {}).constructor)('eda', buildActivePcbPadScript(request));
  const result = await run(fixture());
  assert.equal(result.tab_id, 'pcb-tab');
  assert.equal(result.engineering_verified, false);
  assert.deepEqual(result.components.map(c => c.designator), request.designators);
  assert.deepEqual(result.components[0].pads[0], {primitive_id: 'e40e13', pad_number: '1', net: '+3V3', x: 3.2, y: -4, layer: 1});
  assert.equal(result.components[0].pads[1].net, '');
  assert.equal(result.components[1].pads[0].net, null);
  assert.equal(result.components[1].pads[0].pad_number, null);
});

test('rejects focus changes even when two tabs refer to the same PCB', async () => {
  await assert.rejects(observeActivePcbPads(fixture({switchTab: true}), request), /tab identity mismatch/);
});

test('rejects duplicate primitive IDs and pads attached to another component', async () => {
  await assert.rejects(observeActivePcbPads(fixture({duplicate: true}), request), /duplicate pad primitive ID/);
  await assert.rejects(observeActivePcbPads(fixture({wrongParent: true}), request), /pad parent mismatch/);
});

test('fails on missing requested designator or unavailable host getter', async () => {
  await assert.rejects(observeActivePcbPads(fixture(), {...request, designators: ['UNKNOWN']}), /Missing requested/);
  await assert.rejects(observeActivePcbPads(fixture({missingGetter: true}), request), /getState_Net/);
});

test('accepts the three SDK pad layers and rejects a silkscreen layer', async () => {
  for (const layer of [1, 2, 12]) {
    const result = await observeActivePcbPads(fixture({layer}), request);
    assert.equal(result.components[0].pads[0].layer, layer);
  }
  await assert.rejects(observeActivePcbPads(fixture({layer: 3}), request), /Invalid PCB pad property/);
});