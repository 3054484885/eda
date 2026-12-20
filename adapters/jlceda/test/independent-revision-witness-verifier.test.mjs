import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyIndependentRevisionWitness } from '../build/independent-revision-witness-verifier.js';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const artifact = (kind, locator, content) => ({
  kind, locator, bytes: Buffer.byteLength(content), sha256: sha(content),
  revision: 'rev-1', authority_evidence_id: 'auth-1', coverage: 'complete'
});
const base = () => {
  const sourceArtifacts = [
    artifact('manifest', 'P.eprj3', 'project'),
    {...artifact('schematic-page', 'sch/P1.esch2', 'schematic'), document_uuid: 'sch-doc'},
    {...artifact('pcb-page', 'pcb/PCB1.epcb2', 'PCB'), document_uuid: 'pcb-doc'}
  ];
  const inventory = sourceArtifacts.map(({ locator: path, bytes, sha256 }) => ({ path, bytes, sha256 }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return {
    snapshot: { snapshot_id: 'snap-1', project_uuid: 'project-1', root_sha256: sha('root'), inventory_sha256: sha(JSON.stringify(inventory)), inventory },
    authority: [{ evidence_id: 'auth-1', authority: 'host-readback', observed_value: 'rev-1', locator: 'host/revision', verification_state: 'observed' }],
    artifacts: [...sourceArtifacts, {...artifact('enet', 'page.enet', 'netlist'), enet_side: 'schematic'}, {...artifact('enet', 'pcb.enet', 'netlist'), enet_side: 'pcb'}],
    runs: [{ run_id: 'run-1', snapshot_id: 'snap-1', project_uuid: 'project-1', host_session_id: 'session-1', schematic_document_uuid: 'sch-doc', pcb_document_uuid: 'pcb-doc' }],
    expected_run_id: 'run-1'
  };
};
const verifying = () => ({ verify: () => ({ status: 'verified', reason: 'independent test verifier' }) });

const captureReader = (change = (_, capture) => capture) => ({read: side => change(side, {
  locator: side === 'schematic' ? 'page.enet' : 'pcb.enet',
  file_identity: `file-${side}`, export_id: `export-${side}`,
  run_id: 'run-1', host_session_id: 'session-1', document_uuid: side === 'schematic' ? 'sch-doc' : 'pcb-doc',
  bytes: Buffer.from('netlist'),
})});

test('missing trusted authority verifier stays unknown and blocked', () => {
  const result = verifyIndependentRevisionWitness(base());
  assert.equal(result.state, 'blocked');
  assert.equal(result.statuses.authority, 'unknown');
  assert.match(result.unknowns.join('|'), /verifier unavailable/);
});

test('two independent exports can have identical bytes and verify', () => {
  const result = verifyIndependentRevisionWitness(base(), verifying(), captureReader());
  assert.equal(result.state, 'verified');
  assert.equal(result.revision, 'rev-1');
  assert.equal(result.statuses['authority:auth-1'], 'verified');
  assert.equal(result.statuses.enet, 'verified');
});

for (const kind of ['manifest', 'schematic-page', 'pcb-page', 'enet']) {
  test(`verified authority cannot replace a missing ${kind} artifact`, () => {
    const input = base();
    input.artifacts = input.artifacts.filter((observation) => observation.kind !== kind);
    const result = verifyIndependentRevisionWitness(input, verifying(), captureReader());
    assert.equal(result.state, 'blocked');
    assert.equal(result.checks.authority, true);
    assert.equal(result.checks.revision, true);
    assert.equal(result.checks.inventory, true);
    assert.equal(result.checks.artifacts, false);
    assert.equal(result.statuses[`required-artifact:${kind}`], 'unknown');
    assert.ok(result.unknowns.includes(`required-artifact:${kind}`));
  });
}

test('a listed ENET with partial coverage still blocks verified authority', () => {
  const input = base();
  input.artifacts.find((observation) => observation.kind === 'enet').coverage = 'partial';
  const result = verifyIndependentRevisionWitness(input, verifying(), captureReader());
  assert.equal(result.state, 'blocked');
  assert.equal(result.checks.authority, true);
  assert.equal(result.checks.artifacts, false);
  assert.equal(result.statuses['enet:page.enet'], 'unknown');
});

test('inventory mismatch and cross-run pairing fail closed', () => {
  const input = base();
  input.snapshot.inventory_sha256 = sha('wrong');
  input.runs[0].snapshot_id = 'other-snapshot';
  const result = verifyIndependentRevisionWitness(input, verifying(), captureReader());
  assert.equal(result.state, 'blocked');
  assert.ok(result.blockers.some((item) => item.includes('inventory digest mismatch')));
  assert.ok(result.blockers.some((item) => item.includes('expected run')));
});

test('caller supplied authority is not an independent verifier result', () => {
  const input = base();
  input.authority[0].authority = 'host-readback';
  const result = verifyIndependentRevisionWitness(input);
  assert.equal(result.statuses.authority, 'unknown');
  assert.equal(result.state, 'blocked');
});

test('every referenced authority observation must be independently verified', () => {
  const input = base();
  input.authority.push({ evidence_id: 'auth-2', authority: 'project-revision', observed_value: 'rev-1', locator: 'project/revision', verification_state: 'observed' });
  input.artifacts.find((observation) => observation.kind === 'enet').authority_evidence_id = 'auth-2';
  const result = verifyIndependentRevisionWitness(input, { verify: (observation) => observation.evidence_id === 'auth-1' ? { status: 'verified', reason: 'ok' } : { status: 'unknown', reason: 'second authority unavailable' } });
  assert.equal(result.state, 'blocked');
  assert.equal(result.statuses['authority:auth-2'], 'unknown');
});

test('expected revision mismatch blocks an otherwise coherent witness', () => {
  const result = verifyIndependentRevisionWitness({ ...base(), expected_revision: 'rev-2' }, verifying());
  assert.equal(result.state, 'blocked');
  assert.ok(result.blockers.some((item) => item.includes('expected revision')));
});

test('duplicate inventory paths are rejected even when digest is recomputed', () => {
  const input = base();
  input.snapshot.inventory.push({ ...input.snapshot.inventory.find((row) => row.path === 'P.eprj3') });
  input.snapshot.inventory_sha256 = sha(JSON.stringify(input.snapshot.inventory));
  const result = verifyIndependentRevisionWitness(input, verifying(), captureReader());
  assert.equal(result.state, 'blocked');
  assert.equal(result.statuses.inventory, 'failed');
});

test('malformed evidence rows return blocked rather than throw', () => {
  for (const rows of [input => input.snapshot.inventory, input => input.authority, input => input.artifacts, input => input.runs]) {
    const input = base();
    rows(input).push(null);
    assert.equal(verifyIndependentRevisionWitness(input, verifying()).state, 'blocked');
  }
});

test('a second record for the expected run cannot be ignored', () => {
  const input = base();
  input.runs.push({ ...input.runs[0], host_session_id: 'other-session' });
  assert.equal(verifyIndependentRevisionWitness(input, verifying()).state, 'blocked');
});

test('a complete duplicate must not erase incomplete coverage for the same artifact', () => {
  const input = base();
  input.artifacts.unshift({ ...input.artifacts[0], coverage: 'partial' });
  assert.equal(verifyIndependentRevisionWitness(input, verifying()).state, 'blocked');
});

test('source artifact bytes must match the frozen inventory even with a verified revision', () => {
  const input = base();
  input.artifacts[0].sha256 = sha('other project bytes');
  assert.equal(verifyIndependentRevisionWitness(input, verifying()).state, 'blocked');
});

test('inventory digest uses ordinal UTF-16 paths including mixed case and non-ASCII', () => {
  const input = base();
  const rows = new Map(input.snapshot.inventory.map(row => [row.path, row]));
  const expectedPaths = ['P.eprj3', 'Z.txt', 'a.txt', 'pcb/PCB1.epcb2', 'sch/P1.esch2', '\u00e9.txt', '\ud83d\ude00.txt', '\uff3a.txt'];
  const ordered = expectedPaths.map(path => rows.get(path) ?? {path, bytes: 0, sha256: sha('')});
  input.snapshot.inventory = [...ordered].reverse();
  input.snapshot.inventory_sha256 = sha(JSON.stringify(ordered));
  const result = verifyIndependentRevisionWitness(input, verifying(), captureReader());
  assert.equal(result.statuses.inventory, 'verified');
  assert.equal(result.state, 'verified');
  assert.deepEqual(input.snapshot.inventory.map(row => row.path), [...expectedPaths].reverse());
});

for (const [authority, state, status] of [
  ['caller', 'observed', 'unsupported'],
  ['updateTime', 'observed', 'unsupported'],
  ['host-readback', 'unknown', 'unknown'],
  ['project-revision', 'blocked', 'unknown'],
  ['source-commit', undefined, 'unknown'],
]) {
  test(`authority ${authority}/${state} is rejected before the verifier`, () => {
    const input = base();
    input.authority[0].authority = authority;
    input.authority[0].verification_state = state;
    let calls = 0;
    const result = verifyIndependentRevisionWitness(input, {verify: () => {
      calls++;
      return {status: 'verified', reason: 'test double only'};
    }});
    assert.equal(calls, 0);
    assert.equal(result.state, 'blocked');
    assert.equal(result.checks.authority, false);
    assert.equal(result.statuses['authority:auth-1'], status);
  });
}

test('missing artifact revision fails closed even when bytes and authority match', () => {
  const input = base();
  input.artifacts.find((observation) => observation.kind === 'schematic-page').revision = '';
  const result = verifyIndependentRevisionWitness(input, verifying(), captureReader());
  assert.equal(result.state, 'blocked');
  assert.equal(result.statuses['schematic-page:sch/P1.esch2'], 'failed');
  assert.ok(result.blockers.some((item) => item.includes('invalid artifact schematic-page:sch/P1.esch2')));
  assert.equal(result.checks.artifacts, false);
});

test('verified revision alone does not authenticate export bytes', () => {
  const result = verifyIndependentRevisionWitness(base(), verifying());
  assert.equal(result.checks.authority, true);
  assert.equal(result.statuses.enet, 'unknown');
  assert.equal(result.state, 'blocked');
});

for (const [label, mutate] of [
  ['single side', rows => rows.pop()],
  ['two schematic roles', rows => rows.at(-1).enet_side = 'schematic'],
  ['one locator reused', rows => rows.at(-1).locator = 'page.enet'],
  ['empty ENET', rows => Object.assign(rows.at(-1), {bytes: 0, sha256: sha('')})],
]) {
  test(`rejects ${label} even with verified revision`, () => {
    const input = base();
    mutate(input.artifacts);
    const result = verifyIndependentRevisionWitness(input, verifying(), captureReader());
    assert.equal(result.state, 'blocked');
    assert.equal(result.checks.enet, false);
  });
}

for (const [label, fields] of [
  ['same file via alias', {file_identity: 'file-schematic'}],
  ['same export event', {export_id: 'export-schematic'}],
  ['another session', {host_session_id: 'session-2'}],
  ['another run', {run_id: 'run-2'}],
  ['swapped document', {document_uuid: 'sch-doc'}],
  ['bytes changed at equal length', {bytes: Buffer.from('NETLIST')}],
]) {
  test(`rejects capture with ${label}`, () => {
    const result = verifyIndependentRevisionWitness(base(), verifying(), captureReader((side, capture) => side === 'pcb' ? {...capture, ...fields} : capture));
    assert.equal(result.state, 'blocked');
    assert.equal(result.statuses.enet, 'conflict');
  });
}
test('source page roles cannot be relabelled or detached from the active document', () => {
  for (const mutation of [
    input => Object.assign(input.artifacts[1], {locator: 'P.eprj3', bytes: input.artifacts[0].bytes, sha256: input.artifacts[0].sha256}),
    input => { input.artifacts[1].document_uuid = 'pcb-doc'; },
    input => { delete input.artifacts[2].document_uuid; },
    input => {
      const other = {...artifact('pcb-page', 'pcb/PCB2.epcb2', 'other PCB'), document_uuid: 'pcb-doc'};
      input.artifacts.push(other);
      input.snapshot.inventory.push({path: other.locator, bytes: other.bytes, sha256: other.sha256});
      input.snapshot.inventory.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      input.snapshot.inventory_sha256 = sha(JSON.stringify(input.snapshot.inventory));
    },
  ]) {
    const input = base();
    mutation(input);
    const result = verifyIndependentRevisionWitness(input, verifying(), captureReader());
    assert.equal(result.state, 'blocked');
    assert.equal(result.checks.artifacts, false);
    assert.match(result.blockers.join('|'), /wrong role path or active document binding|multiple source artifacts/);
  }
});
