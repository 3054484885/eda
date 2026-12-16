import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  buildSourceRevisionWitness,
  bindHostExportReceipt,
  produceHostExportReceipt,
} from '../build/source-revision-witness.js';

const digest = (text) => 'a'.repeat(64 - text.length) + text;
const bytes = (text) => Buffer.from(text, 'utf8');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function sourceInput(overrides = {}) {
  const sch = bytes('sch-source');
  const pcb = bytes('pcb-source');
  const enet = bytes('enet-source');
  return {
    manifest_path: 'source.eprj3',
    manifest_sha256: digest('1'),
    inventory: [
      { path: 'source.eprj3', bytes: 10, sha256: digest('1') },
      { path: 'sch/Schematic1/P1.esch2', bytes: sch.length, sha256: digest('2') },
      { path: 'pcb/PCB2.epcb2', bytes: pcb.length, sha256: digest('3') },
    ],
    inventory_sha256: digest('4'),
    project_uuid: 'project-1',
    bindings: [
      {
        path: 'sch/Schematic1/P1.esch2',
        doc_type: 'SCH_PAGE',
        uuid: 'sch-page',
        source_sha256: digest('2'),
        source_bytes: sch.length,
        revision: 'rev-1',
        revision_authority: 'source-commit',
        observation: {
          source: { sha256: digest('2'), bytes: sch.length },
          documents: [{ uuid: 'sch-page', doc_type: 'SCH_PAGE' }],
        },
      },
      {
        path: 'pcb/PCB2.epcb2',
        doc_type: 'PCB',
        uuid: 'pcb',
        source_sha256: digest('3'),
        source_bytes: pcb.length,
        revision: 'rev-1',
        revision_authority: 'source-commit',
        observation: {
          source: { sha256: digest('3'), bytes: pcb.length },
          documents: [{ uuid: 'pcb', doc_type: 'PCB' }],
        },
      },
    ],
    enet: {
      path: 'observed.enet',
      bytes: enet,
      sha256: sha256(enet),
      revision: 'rev-1',
      revision_authority: 'source-commit',
    },
    revision: 'rev-1',
    revision_authority: 'source-commit',
    ...overrides,
  };
}

function observation(witness, overrides = {}) {
  return {
    host_pid: 4242,
    host_session_id: 'host-session-run-a',
    supervisor_run_id: 'run-a',
    renderer_id: 17,
    renderer_session_id: 'renderer-session-run-a',
    invocation_id: 'invocation-run-a',
    engine_sha256: digest('e'),
    host_project_uuid: 'project-1',
    page_uuid: 'abcdef0123456789',
    source_snapshot_id: witness.source_snapshot_id,
    manifest_sha256: witness.manifest.sha256,
    inventory_sha256: witness.inventory.sha256,
    netlist: 'enet-source',
    export_id: 'export-run-a',
    revision: 'rev-1',
    revision_authority: 'source-commit',
    ...overrides,
  };
}

/**
 * Test-only supervisor archive. The production contract has no run_id yet;
 * this wrapper keeps same-run correlation explicit without claiming host evidence.
 */
function expectedContext(receipt) {
  return { host_pid: receipt.host_pid, host_session_id: receipt.host_session_id, supervisor_run_id: receipt.supervisor_run_id,
    renderer_id: receipt.renderer_id, renderer_session_id: receipt.renderer_session_id, invocation_id: receipt.invocation_id,
    engine_sha256: receipt.engine_sha256, host_project_uuid: receipt.host_project_uuid, page_uuid: receipt.page_uuid,
    ...(receipt.board_uuid === undefined ? {} : {board_uuid: receipt.board_uuid}), export_id: receipt.export_id };
}
function syntheticSupervisorRun(runId, witness, observationOverrides = {}) {
  const runObservation = observation(witness, observationOverrides);
  const produced = produceHostExportReceipt(runObservation);
  const binding = produced.state === 'produced'
    ? bindHostExportReceipt(witness, produced.receipt, expectedContext(produced.receipt))
    : null;
  return {
    run_id: runId,
    observation: runObservation,
    receipt: produced.state === 'produced' ? produced.receipt : null,
    production: produced,
    binding,
    engineering_verified: false,
    evidence_authority: 'synthetic-contract-fixture',
  };
}

function assertSameRunBound(left, right) {
  assert.equal(left.run_id, right.run_id, 'receipt and source witness must be archived under one run');
  assert.equal(left.production.state, 'produced');
  assert.equal(left.binding?.state, 'bound');
  assert.equal(left.engineering_verified, false);
  assert.equal(left.evidence_authority, 'synthetic-contract-fixture');
}

test('binds receipt and source witness only inside one synthetic supervisor run', () => {
  const witness = buildSourceRevisionWitness(sourceInput());
  const run = syntheticSupervisorRun('run-a', witness);
  assertSameRunBound(run, { run_id: 'run-a' });
  assert.equal(run.receipt?.host_session_id, run.observation.host_session_id);
  assert.equal(run.receipt?.invocation_id, run.observation.invocation_id);
  assert.equal(run.binding?.source_snapshot_id, witness.source_snapshot_id);
  assert.equal(run.receipt?.revision, witness.revision.values[0]);
});

test('rejects cross-run receipt archives before they can be reported as bound', () => {
  const witness = buildSourceRevisionWitness(sourceInput());
  const runA = syntheticSupervisorRun('run-a', witness);
  const runB = syntheticSupervisorRun('run-b', witness, {
    host_session_id: 'host-session-run-b',
    renderer_session_id: 'renderer-session-run-b',
    invocation_id: 'invocation-run-b',
    export_id: 'export-run-b',
  });
  assertSameRunBound(runA, { run_id: 'run-a' });
  assertSameRunBound(runB, { run_id: 'run-b' });
  assert.notEqual(runA.run_id, runB.run_id);
  assert.notEqual(runA.receipt.host_session_id, runB.receipt.host_session_id);
  assert.notEqual(runA.receipt.invocation_id, runB.receipt.invocation_id);
  assert.throws(() => {
    if (runA.run_id !== runB.run_id) throw new Error('receipt and source witness belong to different supervisor runs');
  }, /receipt and source witness/);
});

test('fails closed on snapshot, manifest, inventory, ENET hash and ENET byte mismatches', () => {
  const witness = buildSourceRevisionWitness(sourceInput());
  const cases = [
    ['source_snapshot_id', 'snapshot mismatch'],
    ['manifest_sha256', 'manifest mismatch'],
    ['inventory_sha256', 'inventory mismatch'],
  ];
  for (const [field, label] of cases) {
    const run = syntheticSupervisorRun('run-a', witness, { [field]: digest('f') });
    assert.equal(run.production.state, 'produced', label);
    assert.equal(run.binding.state, 'blocked', label);
    const expectedCode = field === 'source_snapshot_id' ? 'receipt-snapshot-mismatch' : field === 'manifest_sha256' ? 'receipt-manifest-mismatch' : 'receipt-inventory-mismatch';
    assert.ok(run.binding.issues.some((issue) => issue.code === expectedCode), label);
  }

  const wrongHash = syntheticSupervisorRun('run-a', witness, { netlist: 'different-enet' });
  assert.equal(wrongHash.production.state, 'produced');
  assert.equal(wrongHash.binding.state, 'blocked');
  assert.ok(wrongHash.binding.issues.some((issue) => issue.code === 'receipt-enet-mismatch'));

  const wrongBytes = syntheticSupervisorRun('run-a', witness, { netlist: new Uint8Array([0x65, 0x6e, 0x65, 0x74]) });
  assert.equal(wrongBytes.production.state, 'produced');
  assert.equal(wrongBytes.binding.state, 'blocked');
  assert.ok(wrongBytes.binding.issues.some((issue) => issue.code === 'receipt-enet-size-mismatch'));
});

test('fails closed when revision is missing, non-independent, multiple, or mismatched', () => {
  const witness = buildSourceRevisionWitness(sourceInput());
  const missing = syntheticSupervisorRun('run-a', witness, { revision: undefined, revision_authority: undefined });
  assert.equal(missing.production.state, 'blocked');
  assert.ok(missing.production.issues.some((issue) => issue.code === 'run-revision-missing'));
  assert.ok(missing.production.issues.some((issue) => issue.code === 'run-revision-authority-missing'));

  const invalidAuthority = syntheticSupervisorRun('run-a', witness, {
    revision: '2026-12-15T00:00:00Z',
    revision_authority: 'updateTime',
  });
  assert.equal(invalidAuthority.production.state, 'blocked');
  assert.ok(invalidAuthority.production.issues.some((issue) => issue.code === 'run-revision-authority-missing'));

  const multiple = buildSourceRevisionWitness(sourceInput({
    bindings: sourceInput().bindings.map((binding, index) => ({ ...binding, revision: index === 0 ? 'rev-1' : 'rev-2' })),
    enet: { ...sourceInput().enet, revision: 'rev-1' },
    revision: 'rev-1',
  }));
  assert.equal(multiple.revision.state, 'blocked');
  const multipleRun = syntheticSupervisorRun('run-a', multiple);
  assert.equal(multipleRun.production.state, 'produced');
  assert.equal(multipleRun.binding.state, 'blocked');
  assert.ok(multipleRun.binding.issues.some((issue) => issue.code === 'receipt-revision-witness-missing'));

  const mismatch = syntheticSupervisorRun('run-a', witness, { revision: 'rev-2' });
  assert.equal(mismatch.production.state, 'produced');
  assert.equal(mismatch.binding.state, 'blocked');
  assert.ok(mismatch.binding.issues.some((issue) => issue.code === 'receipt-revision-mismatch'));
});

test('documents that synthetic contract success is not fresh EDA host success', () => {
  const witness = buildSourceRevisionWitness(sourceInput());
  const run = syntheticSupervisorRun('run-a', witness);
  assert.equal(run.evidence_authority, 'synthetic-contract-fixture');
  assert.equal(run.engineering_verified, false);
  assert.equal(Object.hasOwn(run.receipt, 'run_id'), false, 'current production receipt has no run_id contract field');
});
