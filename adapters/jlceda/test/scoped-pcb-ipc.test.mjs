import assert from 'node:assert/strict';
import test from 'node:test';
import { captureScopedPcbIpc } from '../build/scoped-pcb-ipc.cjs';

const project_uuid = 'a'.repeat(64), board_uuid = 'b'.repeat(16), tab_id = 'pcb-tab';
const sample = {
  project_uuid, board_uuid, tab_id,
  components: [
    { id: 'e1', designator: 'U1', pads: [{ id: 'e1p1', number: '01', net: 'GND' },
      { id: 'e1p2', number: '01', net: '' }] },
    { id: 'e2', designator: 'R2', pads: [{ id: 'e2p1', number: '1', net: 'SIG' }] },
  ],
};
const ipcBytes = Uint8Array.from([67, 32, 13, 10, 255]);

function harness() {
  const doc = { documentType: 3, uuid: board_uuid, parentProjectUuid: project_uuid, tabId: tab_id };
  const pcb = { itemType: 'PCB', uuid: board_uuid, parentProjectUuid: project_uuid };
  const calls = [];
  const coordinates = new Map([['e1p1', [10, 20]], ['e1p2', [12.5, 20]], ['e2p1', [-10, 15]]]);
  const pins = Object.fromEntries(sample.components.map(c => [c.id, c.pads.map(p => ({
    getState_ParentComponentPrimitiveId: () => c.id,
    getState_PrimitiveId: () => p.id,
    getState_PadNumber: () => p.number,
    getState_Net: () => p.net,
    getState_X: () => coordinates.get(p.id)[0],
    getState_Y: () => coordinates.get(p.id)[1],
  }))]));
  const eda = {
    dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ ...doc }) },
    dmt_Pcb: { getCurrentPcbInfo: async () => ({ ...pcb }) },
    pcb_ManufactureData: { getIpcD356AFile: async () => {
      calls.push('ipc');
      return { size: ipcBytes.byteLength, arrayBuffer: async () => ipcBytes.slice().buffer };
    } },
    pcb_PrimitiveComponent: { getAllPinsByPrimitiveId: async id => {
      calls.push(id);
      return pins[id];
    } },
  };
  return { eda, doc, pcb, calls, pins, coordinates };
}

test('scoped PCB IPC brackets two exact pad reads and preserves raw bytes and duplicate pad numbers', async () => {
  const h = harness();
  const renderer = new Function('eda', 'pads', 'return (' + captureScopedPcbIpc.toString() + ')(eda,pads);');
  const result = await renderer(h.eda, structuredClone(sample));
  assert.deepEqual(h.calls, ['ipc', 'e1', 'e2', 'e1', 'e2', 'ipc']);
  assert.equal(result.project_uuid, project_uuid);
  assert.equal(result.pcb_uuid, board_uuid);
  assert.equal(result.tab_id, tab_id);
  const expected = { size: ipcBytes.byteLength, base64: Buffer.from(ipcBytes).toString('base64') };
  assert.deepEqual(result.ipc_before, expected);
  assert.deepEqual(result.ipc_after, expected);
  assert.deepEqual(result.pads, sample.components.flatMap(c => c.pads.map(p => {
    const [x, y] = h.coordinates.get(p.id);
    return { component_id: c.id, primitive_id: p.id, designator: c.designator, number: p.number, net: p.net, x, y };
  })));
});

test('scoped PCB IPC rejects a wrong project, PCB or tab and rejects context drift after export', async () => {
  for (const alter of [
    h => { h.doc.parentProjectUuid = 'other'; },
    h => { h.pcb.uuid = 'other'; },
    h => { h.doc.tabId = 'other'; },
  ]) {
    const h = harness();
    alter(h);
    await assert.rejects(captureScopedPcbIpc(h.eda, structuredClone(sample)));
    assert.deepEqual(h.calls, []);
  }

  const h = harness();
  const manufacture = h.eda.pcb_ManufactureData;
  const read = manufacture.getIpcD356AFile;
  manufacture.getIpcD356AFile = async () => {
    const file = await read();
    h.doc.tabId = 'other';
    return file;
  };
  await assert.rejects(captureScopedPcbIpc(h.eda, structuredClone(sample)));
  assert.deepEqual(h.calls, ['ipc']);
});

test('scoped PCB IPC rejects absent, unbounded and size-mismatched File-like results', async () => {
  for (const file of [undefined, {}, { size: 1 },
    { size: 0, arrayBuffer: async () => new ArrayBuffer(0) },
    { size: 512 * 1024 + 1, arrayBuffer: async () => { throw Error('over-budget bytes were read'); } },
    { size: 2, arrayBuffer: async () => new ArrayBuffer(1) },
  ]) {
    const h = harness();
    let bytesRead = false;
    h.eda.pcb_ManufactureData.getIpcD356AFile = async () => {
      if (typeof file?.arrayBuffer !== 'function') return file;
      return { size: file.size, arrayBuffer: async () => { bytesRead = true; return file.arrayBuffer(); } };
    };
    await assert.rejects(captureScopedPcbIpc(h.eda, structuredClone(sample)));
    if (file?.size > 512 * 1024) assert.equal(bytesRead, false);
    assert.deepEqual(h.calls, []);
  }
});

test('scoped PCB IPC checks original pad membership and coordinates on each read', async () => {
  for (const alter of [
    h => { delete h.pins.e1[0].getState_X; },
    h => { h.pins.e1[0].getState_Y = () => NaN; },
    h => { h.pins.e1[0].getState_Net = () => 'changed'; },
    h => { h.pins.e1[0].getState_ParentComponentPrimitiveId = () => 'e2'; },
    h => { h.pins.e1.pop(); },
  ]) {
    const h = harness();
    alter(h);
    await assert.rejects(captureScopedPcbIpc(h.eda, structuredClone(sample)));
  }

  const h = harness();
  let first = true;
  h.pins.e1[0].getState_X = () => {
    if (!first) return 51;
    first = false;
    return 10;
  };
  await assert.rejects(captureScopedPcbIpc(h.eda, structuredClone(sample)));
});
