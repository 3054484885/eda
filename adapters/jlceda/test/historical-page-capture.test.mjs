import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {verifyHistoricalPageCapture} from '../build/historical-page-capture.js';

const {readOwnedPage} = createRequire(import.meta.url)('../build/owned-page-read.cjs');
const expected = {project_uuid: 'a'.repeat(64), page_uuid: 'b'.repeat(16), session_id: 'test-editor'};
const tabId = 'sample-tab';
const netlist = JSON.stringify({projectId: expected.project_uuid, components: {
  u: {props: {Designator: 'U1', Device: 'device-u'}, pinInfoMap: {'1': {number: '1', name: '电源', net: 'VDD'}}},
  c: {props: {Designator: 'C1', Device: 'device-c'}, pinInfoMap: {'1': {number: '1', name: '1', net: 'VDD'}}},
  other: {props: {Designator: 'J1', Device: 'device-j'}},
}});

async function fixture() {
  const project = {uuid: expected.project_uuid, itemType: 'Project', data: [{itemType: 'Board', schematic: {page: [
    {itemType: 'Schematic Page', uuid: expected.page_uuid},
  ]}}]};
  const payload = await readOwnedPage({
    dmt_Project: {getCurrentProjectInfo: async () => project, getReadyState: async () => 'ready'},
    dmt_EditorControl: {openDocument: async () => tabId, waitForDocumentReady: async () => true},
    dmt_SelectControl: {getCurrentDocumentInfo: async () => ({uuid: expected.page_uuid, parentProjectUuid: expected.project_uuid, tabId, documentType: 1})},
    sch_PrimitiveComponent: {getAll: async () => [
      {uniqueId: 'u', designator: 'U1', component: {uuid: 'device-u'}},
      {uniqueId: 'c', designator: 'C1', component: {uuid: 'device-c'}},
    ]},
    sch_Netlist: {getNetlist: async () => netlist},
  }, expected);
  return {scope: 'read-only-handshake', design_write: 'not-run', ack: {ok: true, accepted: true, invocationId: 'invocation'},
    frame: {sessionId: expected.session_id, invocationId: 'invocation', reply: {ok: true, json: JSON.stringify(payload)}},
    payload: JSON.parse(JSON.stringify(payload))};
}

function resync(f) { f.frame.reply.json = JSON.stringify(f.payload); }

test('historical page consistency recomputes exact UTF-8 ENET identity and does not attest source', async () => {
  const f = await fixture();
  assert.deepEqual(verifyHistoricalPageCapture(f, expected), {
    status: 'historical-consistency-only', ...expected, invocation_id: 'invocation', tab_id: tabId, sample_count: 2,
    selected_component_count: 2, selected_pin_count: 2, enet_bytes: Buffer.byteLength(netlist, 'utf8'),
    enet_sha256: createHash('sha256').update(netlist).digest('hex'),
    atomic_snapshot: false, source_authenticated: false, engineering_verified: false,
  });
});

test('receiver-normalized archive digest is outside historical page consistency', async () => {
  const f = await fixture();
  f.payload.project_export = {file: {sha256: null, base64: 'YQ=='}};
  resync(f);
  f.payload.project_export.file.sha256 = 'a'.repeat(64);
  assert.equal(verifyHistoricalPageCapture(f, expected).status, 'historical-consistency-only');
  f.payload.components[0].designator = 'changed';
  assert.throws(() => verifyHistoricalPageCapture(f, expected), /decoded page fields differ/);
});

test('read identities must agree across acknowledgements, samples and expected context', async () => {
  for (const alter of [
    f => f.ack.invocationId = 'different', f => f.ack.accepted = false, f => f.frame.reply.ok = false,
    f => f.frame.sessionId = 'different',
  ]) {
    const f = await fixture(); alter(f);
    assert.throws(() => verifyHistoricalPageCapture(f, expected), /acknowledgement, invocation, session/);
  }
  for (const [key, bad] of [['tabId', 'other-tab'], ['uuid', 'c'.repeat(16)], ['parentProjectUuid', 'd'.repeat(64)], ['documentType', 2]]) {
    for (const position of ['before', 'after']) {
      const f = await fixture(); f.payload.samples[0][position][key] = bad; resync(f);
      assert.throws(() => verifyHistoricalPageCapture(f, expected), /Page context/);
    }
  }
  const f = await fixture();
  for (const wrong of [{...expected, session_id: ''}, {...expected, project_uuid: 'f'.repeat(64)}, {...expected, page_uuid: 'e'.repeat(16)}])
    assert.throws(() => verifyHistoricalPageCapture(f, wrong));
});

test('a missing sample, changed inventory, or falsely upgraded status is rejected', async () => {
  const cases = [
    [p => p.samples.pop(), /two consecutive/],
    [p => p.atomic_snapshot = true, /non-atomic/],
    [p => p.samples[0].design_write = 'run', /scope or status/],
    [p => p.engineering_verified = true, /scope or status/],
    [p => p.samples[0].components[0].value = 'changed', /inventory changed/],
    [p => p.selected_pin_count += 1, /pin count/],
    [p => p.samples[0].project.data[0].schematic.page = [], /membership/],
  ];
  for (const [change, reason] of cases) {
    const f = await fixture(); change(f.payload); resync(f);
    assert.throws(() => verifyHistoricalPageCapture(f, expected), reason);
  }
});

test('equivalent parsed ENET is insufficient if any stored ENET text differs', async () => {
  const equivalent = JSON.stringify(JSON.parse(netlist), null, 2);
  const decodedOnly = await fixture(); decodedOnly.payload.netlist = equivalent;
  assert.throws(() => verifyHistoricalPageCapture(decodedOnly, expected), /ENET text differs/);
  const mixed = await fixture(); mixed.payload.samples[0].netlist = equivalent; resync(mixed);
  assert.throws(() => verifyHistoricalPageCapture(mixed, expected), /ENET text differs/);
});

test('coherent copies still reject missing ENET pins and invalid Unicode', async () => {
  const invalidPin = JSON.parse(netlist); invalidPin.components.u.pinInfoMap['1'].net = null;
  for (const [bad, reason] of [[JSON.stringify(invalidPin), /pin is malformed/], [netlist + '\ud800', /UTF-8/]]) {
    const f = await fixture(); f.payload.netlist = bad;
    for (const sample of f.payload.samples) sample.netlist = bad;
    resync(f);
    assert.throws(() => verifyHistoricalPageCapture(f, expected), reason);
  }
});
