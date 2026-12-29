import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyIndependentRevisionWitness } from '../build/independent-revision-witness-verifier.js';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const artifact = (kind, locator, content) => ({
  kind, locator, bytes: Buffer.byteLength(content), sha256: sha(content),
  revision: 'rev-1', run_id: 'run-1', snapshot_id: 'snap-1', project_uuid: 'project-1', root_sha256: sha('root'),
  authority_evidence_id: 'auth-1', coverage: 'complete'
});
const base = () => {
  const sourceArtifacts = [
    artifact('manifest', 'P.eprj3', 'project'),
    artifact('schematic-page', 'sch/P1.esch2', 'schematic'),
    artifact('pcb-page', 'pcb/PCB1.epcb2', 'PCB')
  ];
  const inventory = sourceArtifacts.map(({ locator: path, bytes, sha256 }) => ({ path, bytes, sha256 }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return {
    snapshot: { snapshot_id: 'snap-1', project_uuid: 'project-1', root_sha256: sha('root'), inventory_sha256: sha(JSON.stringify(inventory)), inventory },
    authority: [{ evidence_id: 'auth-1', run_id: 'run-1', snapshot_id: 'snap-1', project_uuid: 'project-1', root_sha256: sha('root'), authority: 'host-readback', observed_value: 'rev-1', locator: 'host/revision', verification_state: 'observed' }],
    artifacts: [...sourceArtifacts, artifact('enet', 'page.enet', 'netlist')],
    runs: [{ run_id: 'run-1', snapshot_id: 'snap-1', project_uuid: 'project-1', root_sha256: sha('root'), host_session_id: 'session-1' }],
    expected_run_id: 'run-1'
  };
};
// Keep trusted test observations separate from the submitted witness.
const verifying = (observed = base()) => ({
  verify: ({evidence_id}) => ({
    status: 'verified', reason: 'independent test verifier',
    inventory_sha256: observed.snapshot.inventory_sha256,
    artifacts: observed.artifacts.filter(a => a.authority_evidence_id === evidence_id)
  })
});

test('missing trusted authority verifier stays unknown and blocked', () => {
  const result = verifyIndependentRevisionWitness(base());
  assert.equal(result.state, 'blocked');
  assert.equal(result.statuses.authority, 'unknown');
  assert.match(result.unknowns.join('|'), /verifier unavailable/);
});

test('independent authority port can verify a structurally complete witness', () => {
  const result = verifyIndependentRevisionWitness(base(), verifying());
  assert.equal(result.state, 'verified');
  assert.equal(result.revision, 'rev-1');
  assert.equal(result.statuses['authority:auth-1'], 'verified');
});

test('one snapshot file cannot satisfy all three required source roles', () => {
  const input = base();
  const [manifest, schematic, pcb, enet] = input.artifacts;
  input.artifacts = [manifest, {...manifest, kind: schematic.kind}, {...manifest, kind: pcb.kind}, enet];
  input.snapshot.inventory = input.snapshot.inventory.filter(row => row.path === manifest.locator);
  input.snapshot.inventory_sha256 = sha(JSON.stringify(input.snapshot.inventory));
  for (const verifier of [undefined, verifying(structuredClone(input))]) {
    const result = verifyIndependentRevisionWitness(input, verifier);
    assert.equal(result.state, 'blocked');
    assert.equal(result.checks.artifacts, false);
    for (const {kind} of [manifest, schematic, pcb]) {
      assert.equal(result.statuses[`${kind}:${manifest.locator}`], 'conflict');
    }
  }
});

test('case aliases or noncanonical paths cannot stand in for separate source files', () => {
  for (const locator of ['p.EPRJ3', './P.eprj3']) {
    const input = base();
    const [manifest] = input.artifacts;
    input.artifacts[1] = {...manifest, kind: 'schematic-page', locator};
    input.snapshot.inventory = [
      input.snapshot.inventory[0], {path: locator, bytes: manifest.bytes, sha256: manifest.sha256},
      ...input.snapshot.inventory.slice(1)
    ].sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    input.snapshot.inventory_sha256 = sha(JSON.stringify(input.snapshot.inventory));
    const result = verifyIndependentRevisionWitness(input, verifying(structuredClone(input)));
    assert.equal(result.state, 'blocked', locator);
    assert.equal(result.checks.artifacts, false, locator);
  }
});

test('the ENET locator must be separate from every snapshot file', () => {
  for (const locator of ['p.eprj3', 'Z.gbr']) {
    const input = base();
    // The ancillary row is not claimed by any source-role observation.
    input.snapshot.inventory.push({path: 'z.gbr', bytes: 1, sha256: sha('x')});
    input.snapshot.inventory_sha256 = sha(JSON.stringify(input.snapshot.inventory));
    input.artifacts.at(-1).locator = locator;
    const result = verifyIndependentRevisionWitness(input, verifying(structuredClone(input)));
    assert.equal(result.state, 'blocked', locator);
    assert.equal(result.checks.artifacts, false, locator);
    assert.equal(result.statuses[`enet:${locator}`], 'conflict');
  }
});

test('a scope observation can still reference an existing source-role locator', () => {
  const input = base();
  input.artifacts.push({...input.artifacts[0], kind: 'project-scope'});
  assert.equal(verifyIndependentRevisionWitness(input, verifying(structuredClone(input))).state, 'verified');
});

test('an unavailable verifier fails closed without disclosing its exception or mutating the input', () => {
  const input = base();
  const result = verifyIndependentRevisionWitness(input, { verify(authority, run) {
    authority.locator = run.run_id = 'edited';
    throw Error('private path');
  }});
  assert.deepEqual(input, base());
  assert.equal(result.state, 'blocked');
  assert.equal(result.statuses['authority:auth-1'], 'failed');
  assert.ok(!JSON.stringify(result).includes('private path'));
});

test('a bare revision verdict cannot attest an export or an inventory', () => {
  for (const missing of ['inventory_sha256', 'artifacts']) {
    const receipt = verifying().verify({evidence_id: 'auth-1'});
    delete receipt[missing];
    const result = verifyIndependentRevisionWitness(base(), {verify: () => receipt});
    assert.equal(result.state, 'blocked');
    assert.equal(result.statuses['authority:auth-1'], 'unknown');
  }
});

test('an independently observed inventory must include even ancillary snapshot files', () => {
  const input = base();
  input.snapshot.inventory.push({path:'z.txt', bytes:1, sha256:sha('z')});
  input.snapshot.inventory_sha256 = sha(JSON.stringify(input.snapshot.inventory));
  const result = verifyIndependentRevisionWitness(input, verifying());
  assert.equal(result.checks.inventory, true);
  assert.equal(result.statuses['authority:auth-1'], 'conflict');
  assert.equal(result.state, 'blocked');
});

test('replacing the submitted ENET digest, locator or size breaks the authority binding', () => {
  for (const change of [{sha256:sha('other')}, {locator:'other.enet'}, {bytes:1}]) {
    const input = base();
    Object.assign(input.artifacts.at(-1), change);
    const result = verifyIndependentRevisionWitness(input, verifying());
    assert.equal(result.state, 'blocked');
    assert.equal(result.statuses['authority:auth-1'], 'conflict');
  }
});

test('even matching testimony cannot qualify a zero-byte ENET', () => {
  const input = base();
  Object.assign(input.artifacts.at(-1), {bytes:0, sha256:sha('')});
  const result = verifyIndependentRevisionWitness(input, verifying(structuredClone(input)));
  assert.equal(result.state, 'blocked');
  assert.equal(result.statuses['enet:page.enet'], 'failed');
});

test('trusted observations must exactly match every artifact field', () => {
  for (const [field, value] of Object.entries({
    kind:'binding', locator:'other.enet', bytes:1, sha256:sha('other'), revision:'rev-2',
    run_id:'other', snapshot_id:'other', project_uuid:'other', root_sha256:sha('other root'),
    authority_evidence_id:'other', coverage:'partial', extra:true
  })) {
    const receipt = verifying().verify({evidence_id:'auth-1'});
    receipt.artifacts.at(-1)[field] = value;
    const result = verifyIndependentRevisionWitness(base(), {verify: () => receipt});
    assert.equal(result.state, 'blocked', field);
    assert.equal(result.statuses['authority:auth-1'], 'conflict', field);
  }
});

test('authority observations form an unordered set without missing, extra or repeated artifacts', () => {
  const observed = base();
  observed.artifacts.reverse();
  assert.equal(verifyIndependentRevisionWitness(base(), verifying(observed)).state, 'verified');
  for (const edit of [
    rows => rows.pop(),
    rows => rows.push({...rows.at(-1),locator:'other.enet'}),
    rows => rows.push({...rows[0]}),
    rows => { rows[2] = {...rows[0]}; },
    rows => { rows[2] = null; }
  ]) {
    const receipt = verifying().verify({evidence_id:'auth-1'});
    edit(receipt.artifacts);
    const result = verifyIndependentRevisionWitness(base(), {verify: () => receipt});
    assert.equal(result.state, 'blocked');
    assert.equal(result.checks.authority, false);
  }
});

test('unknown runtime artifact kinds fail closed even with verified authority', () => {
  const input = base();
  input.artifacts.push({ ...input.artifacts[0], kind: 'unexpected-kind', locator: 'unknown.json' });
  const result = verifyIndependentRevisionWitness(input, verifying());
  assert.equal(result.state, 'blocked');
  assert.equal(result.checks.authority, true);
  assert.equal(result.checks.artifacts, false);
  assert.equal(result.statuses['unexpected-kind:unknown.json'], 'failed');
  assert.ok(result.blockers.some((item) => item.includes('invalid artifact observation')));
});

for (const kind of ['manifest', 'schematic-page', 'pcb-page', 'enet']) {
  test(`verified authority cannot replace a missing ${kind} artifact`, () => {
    const input = base();
    input.artifacts = input.artifacts.filter((observation) => observation.kind !== kind);
    const result = verifyIndependentRevisionWitness(input, verifying(structuredClone(input)));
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
  const result = verifyIndependentRevisionWitness(input, verifying(structuredClone(input)));
  assert.equal(result.state, 'blocked');
  assert.equal(result.checks.authority, true);
  assert.equal(result.checks.artifacts, false);
  assert.equal(result.statuses['enet:page.enet'], 'unknown');
});

test('inventory mismatch and cross-run pairing fail closed', () => {
  const input = base();
  input.snapshot.inventory_sha256 = sha('wrong');
  input.runs[0].snapshot_id = 'other-snapshot';
  const result = verifyIndependentRevisionWitness(input, verifying());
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
  input.authority.push({ ...input.authority[0], evidence_id: 'auth-2', authority: 'project-revision', locator: 'project/revision' });
  input.artifacts.find((observation) => observation.kind === 'enet').authority_evidence_id = 'auth-2';
  const trusted = verifying(structuredClone(input));
  assert.equal(verifyIndependentRevisionWitness(input, trusted).state, 'verified');
  const result = verifyIndependentRevisionWitness(input, { verify: (observation) => observation.evidence_id === 'auth-1' ? trusted.verify(observation) : { status: 'unknown', reason: 'second authority unavailable' } });
  assert.equal(result.state, 'blocked');
  assert.equal(result.statuses['authority:auth-1'], 'verified');
  assert.equal(result.statuses['authority:auth-2'], 'unknown');
  const mixed = verifyIndependentRevisionWitness(input, { verify: (observation) => ({
    ...trusted.verify(observation), artifacts: base().artifacts
  }) });
  assert.equal(mixed.state, 'blocked');
  assert.equal(mixed.statuses['authority:auth-1'], 'conflict');
  assert.equal(mixed.statuses['authority:auth-2'], 'conflict');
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
  const result = verifyIndependentRevisionWitness(input, verifying());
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

test('snapshot root digest is bound to the selected run and every artifact', () => {
  const changedRun = base();
  changedRun.runs[0].root_sha256 = sha('other root');
  assert.equal(verifyIndependentRevisionWitness(changedRun, verifying()).state, 'blocked');

  const changedArtifact = base();
  changedArtifact.artifacts[1].root_sha256 = sha('other root');
  assert.equal(verifyIndependentRevisionWitness(changedArtifact, verifying()).state, 'blocked');
});

test('malformed snapshot root digests return blocked instead of throwing', () => {
  for (const root of [undefined, null, {}, 'not-a-sha256']) {
    const input = base();
    if (root === undefined) delete input.snapshot.root_sha256;
    else input.snapshot.root_sha256 = root;
    assert.doesNotThrow(() => assert.equal(verifyIndependentRevisionWitness(input, verifying()).state, 'blocked'));
  }
});

test('artifact readback from another run is rejected', () => {
  const input = base();
  input.artifacts[1].run_id = 'run-other';
  const result = verifyIndependentRevisionWitness(input, verifying());
  assert.equal(result.state, 'blocked');
  assert.ok(result.blockers.some((item) => item.includes('artifact binding identity mismatch')));
});

for (const [field, value] of [
  ['run_id', 'run-other'],
  ['snapshot_id', 'snap-other'],
  ['project_uuid', 'project-other'],
  ['root_sha256', sha('other root')]
]) {
  test(`revision authority witness with mismatched ${field} is rejected before trusted verification`, () => {
    const input = base();
    input.authority[0][field] = value;
    let calls = 0;
    const verifier = { verify: () => { calls++; return {status: 'verified', reason: 'test double only'}; } };
    const result = verifyIndependentRevisionWitness(input, verifier);
    assert.equal(result.state, 'blocked');
    assert.equal(result.checks.authority, false);
    assert.equal(result.statuses['authority:auth-1'], 'conflict');
    assert.equal(calls, 0);
  });
}

test('revision authority witness with malformed root digest is rejected before trusted verification', () => {
  const input = base();
  input.authority[0].root_sha256 = 'invalid';
  let calls = 0;
  const result = verifyIndependentRevisionWitness(input, { verify: () => { calls++; return {status: 'verified', reason: 'test double only'}; } });
  assert.equal(result.state, 'blocked');
  assert.equal(result.checks.authority, false);
  assert.equal(result.statuses['authority:auth-1'], 'failed');
  assert.equal(calls, 0);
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
  const result = verifyIndependentRevisionWitness(input, verifying(structuredClone(input)));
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
