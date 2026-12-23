import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {verifyScopedMultiunitRunEvidence as verify} from '../build/scoped-multiunit-run-evidence.js';

const sha = value => createHash('sha256').update(value).digest('hex');
const contract = 'scoped-multiunit-page-read-v1';
const pin = (path, label) => ({path, bytes: Buffer.byteLength(label), sha256: sha(label)});
function fixture() {
  const project_uuid = 'a'.repeat(64), board_uuid = 'b'.repeat(16), page_uuid = 'c'.repeat(16), schematic_uuid = 'd'.repeat(16);
  const session_id = 'session-live', invocation_id = 'invoke-1', tab_id = `${page_uuid}@${project_uuid}`, pid = 123;
  const page = pin('sch/Main/P1.esch2', 'exact page'), inventory = [pin('sample.eprj3', 'exact manifest'), page];
  const project_root = 'D:\\run\\input\\project';
  const inventory_sha256 = sha(JSON.stringify(inventory));
  const sourceBody = {contract, inventory_sha256, page_sha256: page.sha256, board_uuid, schematic_uuid, page_uuid,
    path: page.path, groups: [{unique_id: 'U'}]};
  const source_identity_sha256 = sha(JSON.stringify(sourceBody));
  const expected = {project_uuid, board_uuid, page_uuid, session_id, inventory_sha256, inventory, project_root};
  const enet = '{"例":"a", "other":1}\n';
  const payload = {netlist: enet, samples: [{netlist: enet},{netlist: enet}]};
  const prjPath = encodeURIComponent(project_root + '\\sample.eprj3');
  const editor = {session_id, ui: {session: session_id}, ui_scope:'existing-schematic-page', design_write:'not-run', window_destroyed: true,
    start_url:'https://client/editor?cll=warn#prjPath=' + prjPath,
    final_url:`https://client/editor?cll=warn#id=${project_uuid},prjPath=${prjPath},tab=*${tab_id}`,
    handshake: {scope: 'read-only-handshake', design_write: 'not-run', payload,
      ack: {ok: true, accepted: true, invocationId: invocation_id},
      frame: {sessionId: session_id, invocationId: invocation_id, reply: {ok: true, json: JSON.stringify(payload)}}}};
  const expectedInventory = () => structuredClone(inventory);
  const launchTime = '2026-12-14T23:00:00.1000001Z';
  const receipts = {
    launch:{pid, exe:'D:\\runtime\\lceda-pro.exe', started_utc:launchTime, project_uuid, board_uuid, page_uuid, inventory_sha256},
    lifecycle:{pid, exited:true, exit_code:0, possible_residual_pids:[], census_error:null, observed_utc:'2026-12-14T23:00:12.0000000Z'},
    pre_launch:{original:expectedInventory(),copy:expectedInventory().reverse()},
    external_comparison:{original:'equal', copy:'equal', original_error:null, copy_error:null, original_inventory:expectedInventory(),copy_inventory:expectedInventory()},
    probe:{schema_version:1, kind:'owned-host-startup-probe', pid, mode:'page-readonly', design_write:'not-run', status:'probe-operations-returned', host_started:true,
      project_bytes_unchanged:true, window_all_closed_observed:true, engine_sha256:sha('engine'),
      started_at:'2026-12-14T23:00:00.090Z', finished_at:'2026-12-14T23:00:11.990Z',
      scoped_page_preflight:{schema_version:1, kind:'isolated-scoped-page-preflight', inventory_sha256,
        inventory:expectedInventory(),host_verification:'not-run',engineering_verified:false,
        selected:{board_uuid,page_uuid,schematic_uuid,path:page.path,sha256:page.sha256}, source_identity:{...sourceBody,source_identity_sha256}},
      project_files:{before:expectedInventory(),after:expectedInventory()},
      host_observation:{active_before:true,reused:false,active_after_dispose:false,mode:{mode:'OFFLINE'},editor:structuredClone(editor)}},
    editor,
    supervisor:{status:'scoped-readback-observed',pid,process_exit_code:0,project_bytes_unchanged:true,engineering_verified:false},
  };
  const history = {status:'historical-consistency-only', contract, sample_count:2, project_uuid, session_id, board_uuid, page_uuid, schematic_uuid,
    source_identity_sha256, tab_id, invocation_id, enet_bytes:Buffer.byteLength(enet),enet_sha256:sha(enet),
    source_authenticated:false, engineering_verified:false, atomic_snapshot:false};
  return {receipts, expected, history, enet};
}
const result = f => verify(f.receipts, f.expected, f.history);
const syncEditor = f => { f.receipts.probe.host_observation.editor = structuredClone(f.receipts.editor); };

test('exact bytes from the raw reply survive the recorded run provenance join', () => {
  const f = fixture();
  const r = result(f);
  assert.ok(r.enet_bytes.equals(Buffer.from(f.enet, 'utf8')));
  assert.equal(r.provenance.enet_sha256, sha(f.enet));
  assert.equal(r.provenance.enet_byte_count, Buffer.byteLength(f.enet));
  assert.equal(r.provenance.observed_file_count, 2);
  assert.equal(r.provenance.status, 'recorded-run-consistency-only');
  assert.equal(r.provenance.source_authenticated, false);
  assert.equal(r.provenance.engineering_verified, false);
  assert.equal(r.provenance.atomic_snapshot, false);
});

test('rejects every missing, drifted or duplicated inventory even with success labels intact', () => {
  for (const select of [
    f => f.receipts.pre_launch.original, f => f.receipts.pre_launch.copy,
    f => f.receipts.external_comparison.original_inventory, f => f.receipts.external_comparison.copy_inventory,
    f => f.receipts.probe.project_files.before, f => f.receipts.probe.project_files.after,
    f => f.receipts.probe.scoped_page_preflight.inventory,
  ]) {
    for (const alter of [a => a.pop(), a => a[0].bytes++, a => a.push(structuredClone(a[0]))]) {
      const f = fixture(); alter(select(f));
      assert.throws(() => result(f), /inventory/i);
    }
  }
  const f = fixture(); f.expected.inventory[0].sha256 = sha('unbound');
  assert.throws(() => result(f), /Pinned source inventory digest mismatch/);
});

test('rejects swapped launch, incomplete or adverse exit observations, and inconsistent chronology', () => {
  for (const [change, pattern] of [
    [f => f.receipts.launch.board_uuid = 'e'.repeat(16), /Launch identity/],
    [f => f.receipts.launch.pid++, /Clean exit/],
    [f => f.receipts.lifecycle.exited = 1, /Clean exit/],
    [f => f.receipts.lifecycle.exit_code = '0', /Clean exit/],
    [f => f.receipts.lifecycle.possible_residual_pids = null, /residual census/],
    [f => f.receipts.lifecycle.possible_residual_pids.push(5), /residual census/],
    [f => f.receipts.lifecycle.census_error = '', /residual census/],
    [f => f.receipts.lifecycle.observed_utc = '2026-12-14T23:00:05.000Z', /chronology/],
    [f => f.receipts.lifecycle.observed_utc = '2026-02-31T23:00:05.000Z', /invalid timestamp/],
    [f => f.receipts.supervisor.project_bytes_unchanged = false, /Supervisor result/],
    [f => f.receipts.external_comparison.copy_error = 'unavailable', /post-exit comparison/],
  ]) {const f = fixture(); change(f); assert.throws(() => result(f), pattern);}
});

test('rejects swapped editor sessions, manifests, tabs, witnesses and historical summary', () => {
  for (const [change, pattern] of [
    [f => {f.receipts.editor.session_id = 'other'; syncEditor(f);}, /session/],
    [f => f.receipts.editor.window_destroyed = false, /session/],
    [f => {f.receipts.editor.start_url += ',prjPath=x'; syncEditor(f);}, /ambiguous editor URL/],
    [f => {f.receipts.editor.start_url = f.receipts.editor.start_url.replace('sample.eprj3', 'other.eprj3'); syncEditor(f);}, /isolated copy/],
    [f => {f.receipts.editor.final_url = f.receipts.editor.final_url.replace(f.expected.page_uuid, 'f'.repeat(16)); syncEditor(f);}, /exact tab/],
    [f => f.receipts.probe.scoped_page_preflight.source_identity.groups[0].unique_id = 'wrong', /witness digest/],
    [f => f.history.invocation_id = 'other invocation', /historical replay/],
    [f => f.history.source_authenticated = true, /historical replay/],
    [f => f.history.enet_sha256 = sha('same length?'), /Raw ENET does not match/],
    [f => {f.receipts.editor.handshake.payload.samples[1].netlist += ' '; syncEditor(f);}, /raw ENET samples differ/],
  ]) {const f = fixture(); change(f); assert.throws(() => result(f), pattern);}
});

test('binds declared run IDs and rejects contradictory receipts even when PID and bytes match', () => {
  const keys = ['launch', 'lifecycle', 'pre_launch', 'external_comparison', 'probe', 'supervisor'];
  const id = '12345678-1234-4123-8123-123456789abc';
  const fixtureWithRun = () => {
    const f = fixture();
    for (const key of keys) f.receipts[key].supervisor_run_id = id;
    f.receipts.supervisor.run_id = id;
    return f;
  };
  for (const key of keys) {
    const f = fixtureWithRun();
    f.receipts[key].supervisor_run_id = '87654321-1234-4123-8123-123456789abc';
    assert.throws(() => result(f), /run identity/i, key);
  }
  const malformed = fixtureWithRun();
  malformed.receipts.launch.run_id = null;
  assert.throws(() => result(malformed), /run identity/i);
  assert.equal(result(fixtureWithRun()).provenance.run_id, id);
  const nested = fixtureWithRun();
  nested.receipts.supervisor.host_export = {run_id: id, state: 'blocked'};
  assert.equal(result(nested).provenance.run_id, id);
  nested.receipts.supervisor.host_export.run_id = '87654321-1234-4123-8123-123456789abc';
  assert.throws(() => result(nested), /run identity/i);
  nested.receipts.supervisor.host_export.run_id = null;
  assert.throws(() => result(nested), /run identity/i);
  const onlyNested = fixtureWithRun();
  delete onlyNested.receipts.supervisor.run_id;
  delete onlyNested.receipts.supervisor.supervisor_run_id;
  onlyNested.receipts.supervisor.host_export = {run_id: id, state: 'blocked'};
  assert.equal(result(onlyNested).provenance.run_identity_state, 'unknown');
  const partial = fixtureWithRun();
  delete partial.receipts.pre_launch.supervisor_run_id;
  for (const f of [partial, fixture()]) {
    assert.equal(result(f).provenance.run_identity_state, 'unknown');
    assert.equal(result(f).provenance.run_id, null);
  }
});
