import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyIndependentRevisionWitness } from '../build/independent-revision-witness-verifier.js';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const base = () => {
  const inventory = [{ path: 'P.eprj3', bytes: 1, sha256: sha('p') }];
  return {
    snapshot: { snapshot_id: 'snap-1', project_uuid: 'project-1', root_sha256: sha('root'), inventory_sha256: sha(JSON.stringify(inventory)), inventory },
    authority: [{ evidence_id: 'auth-1', authority: 'host-readback', observed_value: 'rev-1', locator: 'host/revision', verification_state: 'observed' }],
    artifacts: [{ kind: 'manifest', locator: 'P.eprj3', bytes: 1, sha256: sha('p'), revision: 'rev-1', authority_evidence_id: 'auth-1', coverage: 'complete' }],
    runs: [{ run_id: 'run-1', snapshot_id: 'snap-1', project_uuid: 'project-1', host_session_id: 'session-1' }],
    expected_run_id: 'run-1'
  };
};
const verifying = () => ({ verify: () => ({ status: 'verified', reason: 'independent test verifier' }) });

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
  input.authority.push({ evidence_id: 'auth-2', authority: 'project-revision', observed_value: 'rev-1', locator: 'project/revision', verification_state: 'observed' });
  input.artifacts.push({ kind: 'enet', locator: 'page.enet', bytes: 1, sha256: sha('e'), revision: 'rev-1', authority_evidence_id: 'auth-2', coverage: 'complete' });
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
  input.snapshot.inventory.push({ path: 'P.eprj3', bytes: 1, sha256: sha('p') });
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

test('source artifact bytes must match the frozen inventory even with a verified revision', () => {
  const input = base();
  input.artifacts[0].sha256 = sha('other project bytes');
  assert.equal(verifyIndependentRevisionWitness(input, verifying()).state, 'blocked');
});
