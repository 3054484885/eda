import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildStrictSourceRevisionWitness, bindStrictHostExportReceipt } from '../build/source-revision-witness.js';

const d = (suffix) => 'a'.repeat(64 - suffix.length) + suffix;
const actualDigest = (value) => createHash('sha256').update(value).digest('hex');
const base = () => {
  const sch = Buffer.from('sch-source');
  const pcb = Buffer.from('pcb-source');
  const enet = Buffer.from('enet-source');
  const inventory = [
    { path: 'RA6E2.eprj3', bytes: 10, sha256: d('1') },
    { path: 'sch/Schematic1/P1.esch2', bytes: sch.length, sha256: d('2') },
    { path: 'pcb/PCB2.epcb2', bytes: pcb.length, sha256: d('3') },
  ];
  const authority = [{ authority: 'host-readback', evidence_id: 'auth-1', locator: 'host/revision', source_sha256: d('a'), observed_value: 'rev-1', producer: 'trusted-host-verifier', verification_state: 'observed' }];
  const claims = [
    ['manifest', 'RA6E2.eprj3', d('1')], ['inventory', 'inventory', d('4')],
    ['binding', 'sch/Schematic1/P1.esch2', d('2')], ['schematic-page', 'sch/Schematic1/P1.esch2', d('2')],
    ['binding', 'pcb/PCB2.epcb2', d('3')], ['pcb-page', 'pcb/PCB2.epcb2', d('3')],
    ['enet', 'RA6E2-observed.enet', d('5')], ['project-scope', 'project-1', d('6')], ['page-scope', 'sch-page', d('7')],
  ].map(([artifact_kind, artifact_locator, artifact_sha256]) => ({ artifact_kind, artifact_locator, artifact_sha256, revision: 'rev-1', authority_evidence_id: 'auth-1', coverage: 'complete' }));
  return {
    manifest_path: 'RA6E2.eprj3', manifest_sha256: d('1'), inventory, inventory_sha256: d('4'), project_uuid: 'project-1',
    bindings: [
      { path: 'sch/Schematic1/P1.esch2', doc_type: 'SCH_PAGE', uuid: 'sch-page', source_sha256: d('2'), source_bytes: sch.length, revision: 'rev-1', revision_authority: 'source-commit', observation: { source: { sha256: d('2'), bytes: sch.length }, documents: [{ uuid: 'sch-page', doc_type: 'SCH_PAGE' }] } },
      { path: 'pcb/PCB2.epcb2', doc_type: 'PCB', uuid: 'pcb', source_sha256: d('3'), source_bytes: pcb.length, revision: 'rev-1', revision_authority: 'source-commit', observation: { source: { sha256: d('3'), bytes: pcb.length }, documents: [{ uuid: 'pcb', doc_type: 'PCB' }] } },
    ],
    enet: { path: 'RA6E2-observed.enet', bytes: enet, sha256: actualDigest(enet), revision: 'rev-1', revision_authority: 'source-commit' },
    revision: 'rev-1', revision_authority: 'source-commit', source_scope: { project_uuid: 'project-1', page_uuid: 'sch-page', document_uuids: ['sch-page', 'pcb'], scope_digest: d('8'), coverage: 'complete' }, authority_evidence: authority, coverage_claims: claims, lifecycle_receipts: [
      { receipt_id: 'saved-1', phase: 'saved', project_uuid: 'project-1', manifest_sha256: d('1'), inventory_sha256: d('4'), scope_digest: d('8'), revision: 'rev-1', process_identity: 'proc-saved', verification_state: 'observed' },
      { receipt_id: 'closed-1', phase: 'closed', project_uuid: 'project-1', manifest_sha256: d('1'), inventory_sha256: d('4'), scope_digest: d('8'), revision: 'rev-1', process_identity: 'proc-saved', parent_receipt_id: 'saved-1', verification_state: 'observed' },
      { receipt_id: 'fresh-1', phase: 'fresh', project_uuid: 'project-1', manifest_sha256: d('1'), inventory_sha256: d('4'), scope_digest: d('8'), revision: 'rev-1', process_identity: 'proc-fresh', parent_receipt_id: 'closed-1', verification_state: 'observed' },
      { receipt_id: 'reopened-1', phase: 'reopened', project_uuid: 'project-1', manifest_sha256: d('1'), inventory_sha256: d('4'), scope_digest: d('8'), revision: 'rev-1', process_identity: 'proc-fresh', parent_receipt_id: 'fresh-1', verification_state: 'observed' },
    ]  };
};

test('strict builder returns structured blocked result for malformed top-level inputs', () => {
  for (const value of [null, 42, [], {}, { bindings: null }, { bindings: {} }]) {
    assert.doesNotThrow(() => buildStrictSourceRevisionWitness(value));
    const result = buildStrictSourceRevisionWitness(value);
    assert.equal(result.state, 'blocked');
    assert.equal(result.strict_gate.eligible, false);
    assert.equal(result.assessment.engineering_verified, false);
    assert.ok(result.blockers.some((x) => x.code === 'strict-input-malformed'));
  }
});
test('strict complete structure remains blocked without trusted authority authentication', () => {
  const result = buildStrictSourceRevisionWitness(base());
  assert.equal(result.schema_version, 2);
  assert.equal(result.state, 'blocked');
  assert.equal(result.strict_gate.eligible, false);
  assert.ok(result.blockers.some((x) => x.code === 'authority-evidence-authentication-unavailable'));
  assert.equal(result.assessment.engineering_verified, false);
});

test('strict gate requires inventory and inventory digest', () => {
  const value = base(); delete value.inventory; delete value.inventory_sha256;
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.blockers.some((x) => x.code === 'inventory-coverage-missing'));
  assert.ok(result.blockers.some((x) => x.code === 'inventory-digest-missing'));
});

test('strict gate requires complete source scope', () => {
  const value = base(); value.source_scope = { ...value.source_scope, page_uuid: '', coverage: 'partial' };
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.blockers.some((x) => x.code === 'source-scope-incomplete'));
});

test('strict gate requires every artifact coverage claim', () => {
  const value = base(); value.coverage_claims = value.coverage_claims.filter((x) => x.artifact_kind !== 'enet');
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.blockers.some((x) => x.code === 'revision-coverage-missing'));
  assert.match(result.blockers.find((x) => x.code === 'revision-coverage-missing').locator, /enet/);
});

test('partial or unknown coverage cannot satisfy strict gate', () => {
  const value = base(); value.coverage_claims[0] = { ...value.coverage_claims[0], coverage: 'partial' };
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.issues.some((x) => x.code === 'revision-coverage-invalid'));
});

test('unknown authority evidence references are rejected', () => {
  const value = base(); value.coverage_claims[0] = { ...value.coverage_claims[0], authority_evidence_id: 'missing' };
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.issues.some((x) => x.code === 'revision-coverage-invalid'));
});

test('mixed revisions are rejected even with one authority evidence', () => {
  const value = base(); value.coverage_claims[1] = { ...value.coverage_claims[1], revision: 'rev-2' };
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.blockers.some((x) => x.code === 'coverage-revision-conflict'));
});

test('strict host binding never falls back to the legacy v1 binder', () => {
  const witness = buildStrictSourceRevisionWitness(base());
  const result = bindStrictHostExportReceipt(witness, {});
  assert.equal(result.state, 'blocked');
  assert.ok(result.issues.some((x) => x.code === 'strict-revision-witness-ineligible'));
  assert.equal(result.assessment.engineering_verified, false);
});

test('strict gate rejects a coverage digest that differs from observed bytes', () => {
  const value = base(); value.coverage_claims[0] = { ...value.coverage_claims[0], artifact_sha256: d('f') };
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.blockers.some((x) => x.code === 'revision-coverage-digest-mismatch'));
});

test('strict gate rejects duplicate and unknown artifact claims', () => {
  const value = base();
  value.coverage_claims.push({ ...value.coverage_claims[0] });
  value.coverage_claims.push({ ...value.coverage_claims[0], artifact_kind: 'manifest', artifact_locator: 'unobserved', artifact_sha256: d('9') });
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.blockers.some((x) => x.code === 'revision-coverage-duplicate'));
  assert.ok(result.issues.some((x) => x.code === 'revision-coverage-unknown-artifact'));
});



test('strict lifecycle requires all four ordered receipts and parent links', () => {
  const value = base(); value.lifecycle_receipts = value.lifecycle_receipts.filter((x) => x.phase !== 'fresh');
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.blockers.some((x) => x.code === 'lifecycle-receipt-missing'));
});

test('strict lifecycle rejects cross-project identity and reused fresh process', () => {
  const value = base(); value.lifecycle_receipts[2] = { ...value.lifecycle_receipts[2], project_uuid: 'other-project', process_identity: 'proc-saved' };
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.blockers.some((x) => x.code === 'lifecycle-identity-mismatch'));
  assert.ok(result.blockers.some((x) => x.code === 'lifecycle-process-not-independent'));
});

test('strict lifecycle rejects broken parent chain and malformed digest', () => {
  const value = base(); value.lifecycle_receipts[3] = { ...value.lifecycle_receipts[3], parent_receipt_id: 'wrong', scope_digest: 'bad' };
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.issues.some((x) => x.code === 'lifecycle-receipt-invalid'));
  assert.ok(result.blockers.some((x) => x.code === 'lifecycle-parent-mismatch' || x.code === 'lifecycle-receipt-missing'));
});


test('strict lifecycle rejects duplicate receipt ids', () => {
  const value = base(); value.lifecycle_receipts[3] = { ...value.lifecycle_receipts[3], receipt_id: 'saved-1' };
  const result = buildStrictSourceRevisionWitness(value);
  assert.ok(result.blockers.some((x) => x.code === 'lifecycle-receipt-duplicate'));
});
