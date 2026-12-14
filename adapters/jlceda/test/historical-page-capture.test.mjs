import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {verifyHistoricalPageCapture, verifyScopedMultiunitHistoricalPageCapture} from '../build/historical-page-capture.js';

const {readOwnedPage} = createRequire(import.meta.url)('../build/owned-page-read.cjs');
const expected = {project_uuid: 'a'.repeat(64), page_uuid: 'b'.repeat(16), session_id: 'test-editor'};
const scope = {board_uuid: 'c'.repeat(16), board_title: 'Board with selected page', schematic_uuid: 'd'.repeat(16)};
const hostBoardIdentity = 'host-board-uuid';
const manifestBoardIdentity = 'manifest-bound-host-board-uuid-unavailable';
const tabId = 'sample-tab';
const netlist = JSON.stringify({projectId: expected.project_uuid, components: {
  u: {props: {Designator: 'U1', Device: 'device-u'}, pinInfoMap: {'1': {number: '1', name: '电源', net: 'VDD'}}},
  c: {props: {Designator: 'C1', Device: 'device-c'}, pinInfoMap: {'1': {number: '1', name: '1', net: 'VDD'}}},
  other: {props: {Designator: 'J1', Device: 'device-j'}},
}});

async function fixture(mode) {
  const project = {uuid: expected.project_uuid, itemType: 'Project', data: [{itemType: 'Board', schematic: {page: [
    {itemType: 'Schematic Page', uuid: expected.page_uuid},
  ]}}]};
  if (mode) {
    const board = project.data[0];
    Object.assign(board, {name: scope.board_title, parentProjectUuid: expected.project_uuid});
    if (mode === hostBoardIdentity) board.uuid = scope.board_uuid;
    Object.assign(board.schematic, {uuid: scope.schematic_uuid, itemType: 'Schematic', parentBoardName: scope.board_title,
      parentProjectUuid: expected.project_uuid});
    board.schematic.page[0].parentSchematicUuid = scope.schematic_uuid;
  }
  const payload = await readOwnedPage({
    dmt_Project: {getCurrentProjectInfo: async () => project, getReadyState: async () => 'ready'},
    dmt_EditorControl: {openDocument: async () => tabId, waitForDocumentReady: async () => true},
    dmt_SelectControl: {getCurrentDocumentInfo: async () => ({uuid: expected.page_uuid, parentProjectUuid: expected.project_uuid, tabId, documentType: 1})},
    sch_PrimitiveComponent: {getAll: async () => [
      {uniqueId: 'u', designator: 'U1', component: {uuid: 'device-u'}},
      {uniqueId: 'c', designator: 'C1', component: {uuid: 'device-c'}},
    ]},
    sch_Netlist: {getNetlist: async () => netlist},
  }, mode ? {...expected, ...scope} : expected);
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

function copies(payload) { return [payload, ...payload.samples]; }
function boardOf(sample) { return sample.project.data[0]; }

for (const mode of [hostBoardIdentity, manifestBoardIdentity]) {
  test(`offline scoped receipt independently validates ${mode}`, async () => {
    const f = await fixture(mode);
    const verified = verifyHistoricalPageCapture(f, expected, scope);
    assert.equal(verified.board_uuid, scope.board_uuid);
    assert.equal(verified.schematic_uuid, scope.schematic_uuid);
    assert.equal(verified.board_identity, mode);
    assert.equal(verified.source_authenticated, false);
    assert.equal(verified.engineering_verified, false);
    assert.throws(() => verifyHistoricalPageCapture(f, expected), /explicit expected scope/);
  });
}

test('legacy receipts reject a scope field in any raw or decoded sample or result', async () => {
  for (const raw of [false, true]) for (const position of [0, 1, 2]) for (const field of ['board_uuid', 'board_identity']) {
    const f = await fixture();
    const p = raw ? JSON.parse(f.frame.reply.json) : f.payload;
    copies(p)[position][field] = null;
    if (raw) f.frame.reply.json = JSON.stringify(p);
    assert.throws(() => verifyHistoricalPageCapture(f, expected), /explicit expected scope/);
  }
});

test('scoped receipts require scope fields in every copy and compare exact values', async () => {
  for (const raw of [false, true]) for (const position of [0, 1, 2]) for (const field of ['board_uuid', 'board_identity']) {
    const f = await fixture(hostBoardIdentity);
    const p = raw ? JSON.parse(f.frame.reply.json) : f.payload;
    delete copies(p)[position][field];
    if (raw) f.frame.reply.json = JSON.stringify(p);
    assert.throws(() => verifyHistoricalPageCapture(f, expected, scope), new RegExp(`field missing: ${field}`));
  }
  const unscoped = await fixture();
  assert.throws(() => verifyHistoricalPageCapture(unscoped, expected, scope), /field missing: board_uuid/);
  const f = await fixture(hostBoardIdentity);
  for (const wrong of [null, {...scope, board_uuid: ''}, {...scope, board_title: ' '}, {...scope, schematic_uuid: null}])
    assert.throws(() => verifyHistoricalPageCapture(f, expected, wrong), /Explicit expected board UUID/);
  f.payload.samples[1].board_identity = manifestBoardIdentity;
  assert.throws(() => verifyHistoricalPageCapture(f, expected, scope), /decoded page fields differ/);
});

test('a coherent forged scope declaration or any mismatched tree is rejected', async () => {
  const cases = [
    [p => p.board_uuid = 'e'.repeat(16), /scope fields disagree/],
    [p => p.board_identity = manifestBoardIdentity, /scope fields disagree/],
    [p => p.project.uuid = 'f'.repeat(16), /project mismatch/],
    [p => boardOf(p).name = 'Other title', /membership mismatch/],
    [p => boardOf(p).parentProjectUuid = 'e'.repeat(16), /membership mismatch/],
    [p => boardOf(p).schematic.parentProjectUuid = 'e'.repeat(16), /membership mismatch/],
    [p => boardOf(p).schematic.parentBoardName = 'Other title', /membership mismatch/],
    [p => boardOf(p).schematic.itemType = 'Different Type', /membership mismatch/],
    [p => boardOf(p).schematic.uuid = 'e'.repeat(16), /membership mismatch/],
    [p => boardOf(p).schematic.page[0].parentSchematicUuid = 'e'.repeat(16), /membership mismatch/],
    [p => p.project.data.push({itemType: 'Board', name: scope.board_title}), /membership mismatch/],
    [p => p.project.data.push({itemType: 'Board', uuid: scope.board_uuid}), /UUID.*ambiguous/],
    [p => p.project.data.push({itemType: 'Board', schematic: {uuid: scope.schematic_uuid}}), /membership mismatch/],
    [p => p.project.data.push({itemType: 'Board', schematic: {page: [structuredClone(boardOf(p).schematic.page[0])]}}), /membership missing or ambiguous/],
  ];
  for (const [change, reason] of cases) {
    const f = await fixture(hostBoardIdentity);
    for (const sample of copies(f.payload)) change(sample);
    resync(f);
    assert.throws(() => verifyHistoricalPageCapture(f, expected, scope), reason);
  }
  const f = await fixture(hostBoardIdentity);
  f.payload.samples[0].board_uuid = 'e'.repeat(16); resync(f);
  assert.throws(() => verifyHistoricalPageCapture(f, expected, scope), /scope fields disagree/);
});

test('manifest fallback rejects invalid UUID properties and conflicting sibling claims', async () => {
  for (const value of [null, '', 'e'.repeat(16), scope.board_uuid]) {
    const f = await fixture(manifestBoardIdentity);
    for (const sample of copies(f.payload)) boardOf(sample).uuid = value;
    resync(f);
    assert.throws(() => verifyHistoricalPageCapture(f, expected, scope), /Host board UUID|scope fields disagree/);
  }
  const f = await fixture(manifestBoardIdentity);
  f.payload.samples[0].project.data.push({itemType: 'Board', uuid: scope.board_uuid}); resync(f);
  assert.throws(() => verifyHistoricalPageCapture(f, expected, scope), /UUID claims conflict/);
});

test('locally valid scope modes cannot drift between the two stored samples', async () => {
  const f = await fixture(hostBoardIdentity);
  delete boardOf(f.payload.samples[0]).uuid;
  f.payload.samples[0].board_identity = manifestBoardIdentity;
  resync(f);
  assert.throws(() => verifyHistoricalPageCapture(f, expected, scope), /identity mode changed/);
});

const sourceIdentity = {source_identity_sha256: '9'.repeat(64), groups: [{unique_id: 'u', designator: 'U1',
  device: 'device-u', symbol: 'symbol-u', units: [
    {primitive_id: 'part-a', part_id: 'A', pins: [{source_pin_id: 'pa', number: '1', name: '电源'}]},
    {primitive_id: 'part-b', part_id: 'B', pins: [{source_pin_id: 'pb', number: '2', name: 'ALT'}]},
  ]}]};
const multiunitContract = 'scoped-multiunit-page-read-v1';
async function multiunitFixture() {
  const f = await fixture(manifestBoardIdentity);
  const enet = JSON.parse(netlist);
  Object.assign(enet.components.u.props, {'Unique ID': 'u', Symbol: 'symbol-u'});
  enet.components.u.pinInfoMap['2'] = {number: '2', name: 'ALT', net: ''};
  for (const p of copies(f.payload)) {
    p.netlist = JSON.stringify(enet);
    p.selected_pin_count = 3;
    const [u, c] = p.components;
    p.components = [{...u, primitiveId: 'part-a', subPartName: 'A'}, {...u, primitiveId: 'part-b', subPartName: 'B'}, {...c, primitiveId: 'cap'}];
    p.multiunit = {contract: multiunitContract, source_identity_sha256: sourceIdentity.source_identity_sha256,
      observed_pins: [
        {primitive_id: 'part-a', pins: [{primitiveId: 'part-a-pa', pinNumber: '1', pinName: '电源'}]},
        {primitive_id: 'part-b', pins: [{primitiveId: 'part-b-pb', pinNumber: '2', pinName: 'ALT'}]},
      ]};
  }
  resync(f);
  return f;
}
const verifyMultiunit = (f, source = sourceIdentity) => verifyScopedMultiunitHistoricalPageCapture(f, expected, scope, source);

test('scoped multiunit verifier recomputes logical and primitive counts against independent evidence', async () => {
  const f = await multiunitFixture();
  const result = verifyMultiunit(f);
  assert.equal(result.contract, multiunitContract);
  assert.equal(result.board_identity, manifestBoardIdentity);
  assert.equal(result.selected_component_count, 2);
  assert.equal(result.selected_primitive_count, 3);
  assert.equal(result.selected_pin_count, 3);
  assert.equal(result.enet_sha256, createHash('sha256').update(f.payload.netlist).digest('hex'));
  assert.equal(result.atomic_snapshot, false);
  assert.equal(result.source_authenticated, false);
  assert.equal(result.engineering_verified, false);
});

test('legacy verifier rejects the multiunit field even when only one otherwise valid copy carries it', async () => {
  for (const isRaw of [false, true]) for (const position of [0, 1, 2]) {
    const f = await fixture(hostBoardIdentity);
    const p = isRaw ? JSON.parse(f.frame.reply.json) : f.payload;
    copies(p)[position].multiunit = null;
    if (isRaw) f.frame.reply.json = JSON.stringify(p);
    assert.throws(() => verifyHistoricalPageCapture(f, expected, scope), /explicit scoped multiunit/);
  }
  const f = await fixture(hostBoardIdentity);
  f.frame.reply.multiunit = {};
  assert.throws(() => verifyHistoricalPageCapture(f, expected, scope), /outside page read payload/);
});

test('multiunit verifier refuses missing or mismatched independent witness even if receipt is coherent', async () => {
  const f = await multiunitFixture();
  assert.throws(() => verifyScopedMultiunitHistoricalPageCapture(f, expected, scope), /Explicit scoped source/);
  assert.throws(() => verifyMultiunit(f, {...sourceIdentity, source_identity_sha256: '8'.repeat(64)}), /source identity digest mismatch/);
  const wrong = structuredClone(sourceIdentity);
  wrong.groups[0].units[1].pins[0].source_pin_id = 'borrowed';
  assert.throws(() => verifyMultiunit(f, wrong), /host pin primitive ID/);
});

test('multiunit fields are required and compared; per-primitive and pin drift cannot pass', async () => {
  const cases = [
    [f => delete f.payload.samples[0].multiunit, true, /field missing: multiunit/],
    [f => f.payload.samples[0].multiunit.observed_pins[0].pins[0].pinName = 'different', false, /decoded page fields differ/],
    [f => f.payload.samples[0].multiunit.observed_pins[0].pins[0].pinName = 'different', true, /host pin primitive ID/],
    [f => f.payload.samples[0].multiunit.observed_pins[0].pins[0].x = 30, true, /Observed pins changed/],
    [f => f.payload.samples[0].components[1].value = 'different', true, /inventory changed/],
    [f => f.payload.samples[0].before.tabId = 'other-tab', true, /Page context/],
    [f => f.payload.samples[0].selected_component_count = 3, true, /logical component count/],
    [f => f.payload.samples[0].selected_pin_count = 5, true, /pin count/],
    [f => f.payload.samples[0].netlist += '\n', true, /ENET text differs/],
    [f => f.payload.project_export = {}, true, /cannot carry export data/],
  ];
  for (const [mutate, sync, message] of cases) {
    const f = await multiunitFixture();
    mutate(f);
    if (sync) resync(f);
    assert.throws(() => verifyMultiunit(f), message);
  }
});

test('multiunit verifier rejects escaped duplicate keys in raw frame and coherent raw ENET', async () => {
  const frame = await multiunitFixture();
  frame.frame.reply.json = frame.frame.reply.json.replace('"multiunit":', '"m\\u0075ltiunit":null,"multiunit":');
  assert.throws(() => verifyMultiunit(frame), /Frame reply: invalid JSON: Duplicate JSON key/);
  const enet = await multiunitFixture();
  for (const p of copies(enet.payload)) p.netlist = p.netlist.replace('"u":', '"\\u0075":null,"u":');
  resync(enet);
  assert.throws(() => verifyMultiunit(enet), /ENET: invalid JSON: Duplicate JSON key/);
});
