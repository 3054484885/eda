import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readdirSync, rmSync, rmdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyScopedExport} from '../build/scoped-export-supervisor.js';

const {readOwnedPage} = createRequire(import.meta.url)('../build/owned-page-read.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const context = {
  supervisor_run_id: '06000000-0000-4000-a000-000000000001', pid: 3001,
  engine_sha256: '1'.repeat(64), project_uuid: '2'.repeat(64),
  board_uuid: '3'.repeat(16), page_uuid: '4'.repeat(16), inventory_sha256: '5'.repeat(64),
};
const attemptIssues = [
  {code: 'run-revision-missing', message: 'Independent revision is required', locator: 'revision'},
  {code: 'run-revision-authority-missing', message: 'Independent revision authority is required', locator: 'revision_authority'},
];

async function fixture() {
  const expected = {...context};
  const {board_uuid, page_uuid, project_uuid, inventory_sha256, pid, engine_sha256, supervisor_run_id} = expected;
  const session_id = 'editor-qa';
  const invocationId = '17000000-0000-4000-a000-000000000002';
  const board_title = 'Fixture board';
  const schematic_uuid = '6'.repeat(16);
  const tabId = 'tab-qa';
  const netlist = JSON.stringify({projectId: project_uuid, components: {
    first: {props: {Designator: 'U1', Device: 'fixture-device'}, pinInfoMap: {'1': {number: '1', name: '电源', net: 'VDD'}}},
  }}) + '\r\n';
  const bytes = Buffer.from(netlist, 'utf8');
  const project = {uuid: project_uuid, itemType: 'Project', data: [{
    uuid: board_uuid, name: board_title, itemType: 'Board', parentProjectUuid: project_uuid,
    schematic: {uuid: schematic_uuid, itemType: 'Schematic', parentBoardName: board_title,
      parentProjectUuid: project_uuid, page: [{itemType: 'Schematic Page', uuid: page_uuid, parentSchematicUuid: schematic_uuid}]},
  }]};
  const payload = JSON.parse(JSON.stringify(await readOwnedPage({
    dmt_Project: {getCurrentProjectInfo: async () => project, getReadyState: async () => 'ready'},
    dmt_EditorControl: {openDocument: async () => tabId, waitForDocumentReady: async () => true},
    dmt_SelectControl: {getCurrentDocumentInfo: async () => ({uuid: page_uuid, parentProjectUuid: project_uuid, tabId, documentType: 1})},
    sch_PrimitiveComponent: {getAll: async () => [{uniqueId: 'first', designator: 'U1', component: {uuid: 'fixture-device'}}]},
    sch_Netlist: {getNetlist: async () => netlist},
  }, {project_uuid, page_uuid, board_uuid, schematic_uuid, board_title, session_id})));
  const handshake = {scope: 'read-only-handshake', design_write: 'not-run',
    ack: {ok: true, accepted: true, invocationId},
    frame: {sessionId: session_id, invocationId, reply: {ok: true, json: JSON.stringify(payload)}}, payload};
  const inventory = [{path: 'Fixture.eprj3', bytes: 7, sha256: '7'.repeat(64)}];
  const observation = {
    schema_version: 1, kind: 'jlceda-scoped-host-export-observation', supervisor_run_id,
    host_session_id: '28000000-0000-4000-a000-000000000003', host_pid: pid, renderer_id: 29,
    renderer_session_id: session_id, invocation_id: invocationId, export_id: invocationId,
    engine_sha256, host_project_uuid: project_uuid, board_uuid, page_uuid,
    source_snapshot_id: '8'.repeat(64), manifest_sha256: inventory[0].sha256, inventory_sha256,
    enet: {path: 'host-readback.enet', bytes: bytes.length, sha256: hash(bytes)},
    receipt_attempt: {state: 'blocked', issues: structuredClone(attemptIssues)},
    binding: {state: 'blocked', enet_binding: 'unbound', reason: 'no-independent-revision-receipt'},
    revision: {state: 'unknown', blockers: ['revision-witness-missing']},
    source_authenticated: false, engineering_verified: false,
  };
  const probe = {schema_version: 1, kind: 'owned-host-startup-probe', pid, engine_sha256, supervisor_run_id,
    mode: 'page-readonly', status: 'probe-operations-returned', host_started: true,
    design_write: 'not-run', project_bytes_unchanged: true,
    scoped_page_preflight: {inventory_sha256, inventory, selected: {board_uuid, page_uuid, board_title, schematic_uuid}},
    project_files: {before: inventory, after: structuredClone(inventory)},
    host_observation: {active_before: true, reused: false, active_after_dispose: false,
      editor: {renderer_id: 29, session_id, design_write: 'not-run', window_destroyed: true, handshake}},
    host_export_observation: observation,
  };
  return {expected, probe, bytes};
}

const editorOf = probe => probe.host_observation.editor;

test('accepts a synthetic scoped readback while the receipt and binding remain blocked', async () => {
  const {expected, probe, bytes} = await fixture();
  const verified = verifyScopedExport(expected, probe, bytes);
  assert.deepEqual(verified, probe.host_export_observation);
  assert.equal(verified.receipt_attempt.state, 'blocked');
  assert.deepEqual(verified.receipt_attempt.issues, attemptIssues);
  assert.equal(verified.binding.enet_binding, 'unbound');
  assert.equal(verified.source_authenticated, false);
  assert.equal(verified.engineering_verified, false);
});

test('rejects a coherent probe/observation pair from a different supervisor run', async () => {
  const {expected, probe, bytes} = await fixture();
  probe.supervisor_run_id = probe.host_export_observation.supervisor_run_id = '39000000-0000-4000-a000-000000000004';
  assert.throws(() => verifyScopedExport(expected, probe, bytes), /launch identity mismatch/);
});

test('rejects an acknowledgement from another invocation even when the frame and observation agree', async () => {
  const {expected, probe, bytes} = await fixture();
  editorOf(probe).handshake.ack.invocationId = '49000000-0000-4000-a000-000000000005';
  assert.throws(() => verifyScopedExport(expected, probe, bytes), /renderer handshake mismatch/);
});

test('rejects same-size replacement ENET, even with the claimed file hash updated', async () => {
  const {expected, probe, bytes} = await fixture();
  const replacement = Buffer.from(bytes.toString('utf8').replace('VDD', 'GND'), 'utf8');
  assert.equal(replacement.length, bytes.length);
  assert.notDeepEqual(replacement, bytes);
  assert.throws(() => verifyScopedExport(expected, probe, replacement), /ENET bytes mismatch/);
  probe.host_export_observation.enet.sha256 = hash(replacement);
  assert.throws(() => verifyScopedExport(expected, probe, replacement), /ENET bytes mismatch/);
});

test('rejects status upgrades despite intact launch identity and netlist bytes', async () => {
  for (const change of [
    obs => obs.receipt_attempt.state = 'produced',
    obs => obs.receipt_attempt.receipt = {},
    obs => obs.binding.enet_binding = 'same-revision-host-bound',
    obs => obs.revision.state = 'observed',
    obs => obs.source_authenticated = true,
    obs => obs.engineering_verified = true,
  ]) {
    const {expected, probe, bytes} = await fixture();
    change(probe.host_export_observation);
    assert.throws(() => verifyScopedExport(expected, probe, bytes), /receipt state mismatch/);
  }
});

test('CLI emits the checked run identity and rejects post-exit inventories from another run or process', async t => {
  const {expected, probe, bytes} = await fixture();
  const root = mkdtempSync(join(tmpdir(), 'eda-scoped-summary-'));
  t.after(() => {
    for (const file of readdirSync(root)) rmSync(join(root, file));
    rmdirSync(root);
  });
  const write = (name, data) => writeFileSync(join(root, name), JSON.stringify(data));
  const processIdentity = {supervisor_run_id: expected.supervisor_run_id, pid: expected.pid};
  write('launch.json', expected);
  write('lifecycle-observation.json', {...processIdentity, exited: true, exit_code: 0, possible_residual_pids: [], census_error: null});
  write('probe-result.json', probe);
  writeFileSync(join(root, 'host-readback.enet'), bytes);
  const compare = override => write('external-source-comparison.json', {...processIdentity, original: 'equal', copy: 'equal', ...override});
  const invoke = () => spawnSync(process.execPath, [fileURLToPath(new URL('../build/scoped-export-supervisor-cli.js', import.meta.url)), root, expected.engine_sha256], {encoding: 'utf8'});
  compare({});
  const result = invoke();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {status: 'scoped-export-consistent', run_id: expected.supervisor_run_id, receipt: null, enet: probe.host_export_observation.enet, source_authenticated: false, engineering_verified: false});
  for (const override of [{supervisor_run_id: 'other-run'}, {pid: expected.pid + 1}, {supervisor_run_id: undefined}]) {
    compare(override);
    const rejected = invoke();
    assert.notEqual(rejected.status, 0);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /lifecycle or inventory observation mismatch/);
  }
});
