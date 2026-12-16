import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildSourceRevisionWitness, bindHostExportReceipt, produceHostExportReceipt } from '../build/source-revision-witness.js';

const digest = (text) => 'a'.repeat(64 - text.length) + text;
const bytes = (text) => Buffer.from(text);
const actualDigest = (value) => createHash('sha256').update(value).digest('hex');
function input(overrides = {}) {
  const sch = bytes('sch-source');
  const pcb = bytes('pcb-source');
  const enet = bytes('enet-source');
  return {
    manifest_path: 'RA6E2.eprj3', manifest_sha256: digest('1'),
    inventory: [
      { path: 'RA6E2.eprj3', bytes: 10, sha256: digest('1') },
      { path: 'sch/Schematic1/P1.esch2', bytes: sch.length, sha256: digest('2') },
      { path: 'pcb/PCB2.epcb2', bytes: pcb.length, sha256: digest('3') },
    ], inventory_sha256: digest('4'), project_uuid: 'project-1',
    bindings: [
      { path: 'sch/Schematic1/P1.esch2', doc_type: 'SCH_PAGE', uuid: 'sch-page', source_sha256: digest('2'), source_bytes: sch.length, revision: 'rev-1', revision_authority: 'source-commit', observation: { source: { sha256: digest('2'), bytes: sch.length }, documents: [{ uuid: 'sch-page', doc_type: 'SCH_PAGE' }] } },
      { path: 'pcb/PCB2.epcb2', doc_type: 'PCB', uuid: 'pcb', source_sha256: digest('3'), source_bytes: pcb.length, revision: 'rev-1', revision_authority: 'source-commit', observation: { source: { sha256: digest('3'), bytes: pcb.length }, documents: [{ uuid: 'pcb', doc_type: 'PCB' }] } },
    ],
    enet: { path: 'RA6E2-observed.enet', bytes: enet, sha256: actualDigest(enet), revision: 'rev-1', revision_authority: 'source-commit' },
    revision: 'rev-1', revision_authority: 'source-commit',
    ...overrides,
  };
}

test('records a complete byte and locator witness without certifying engineering state', () => {
  const result = buildSourceRevisionWitness(input());
  assert.equal(result.kind, 'jlceda-source-revision-witness');
  assert.equal(result.state, 'observed');
  assert.equal(result.revision.state, 'observed');
  assert.deepEqual(result.revision.values, ['rev-1']);
  assert.equal(result.inputs.filter((row) => row.kind === 'source-binding').length, 2);
  assert.equal(result.inputs.find((row) => row.kind === 'enet')?.coverage, 'complete');
  assert.equal(result.assessment.engineering_verified, false);
  assert.equal(result.assessment.electrical_verification, 'not-run');
});

test('equal updateTime claims remain unknown and are never treated as a revision witness', () => {
  const base = input();
  for (const binding of base.bindings) { binding.revision = '2026-12-15T00:00:00Z'; binding.revision_authority = 'updateTime'; }
  base.enet.revision = '2026-12-15T00:00:00Z'; base.enet.revision_authority = 'updateTime';
  base.revision = '2026-12-15T00:00:00Z'; base.revision_authority = 'updateTime';
  const result = buildSourceRevisionWitness(base);
  assert.equal(result.state, 'blocked');
  assert.equal(result.revision.state, 'unknown');
  assert.ok(result.issues.some((issue) => issue.code === 'update-time-not-authoritative'));
  assert.ok(result.blockers.some((issue) => issue.code === 'revision-witness-missing'));
});

test('rejects missing or inconsistent source and ENET digests', () => {
  const missing = input();
  delete missing.bindings[0].source_sha256;
  delete missing.bindings[0].observation.source.sha256;
  const missingResult = buildSourceRevisionWitness(missing);
  assert.equal(missingResult.state, 'blocked');
  assert.ok(missingResult.issues.some((issue) => issue.code === 'missing-or-invalid-digest'));

  const mismatch = input();
  mismatch.enet.sha256 = digest('f');
  const mismatchResult = buildSourceRevisionWitness(mismatch);
  assert.equal(mismatchResult.state, 'blocked');
  assert.ok(mismatchResult.issues.some((issue) => issue.code === 'enet-bytes-digest-mismatch'));

  const sourceMismatch = input();
  sourceMismatch.bindings[0].observation.source.sha256 = digest('f');
  const sourceMismatchResult = buildSourceRevisionWitness(sourceMismatch);
  assert.equal(sourceMismatchResult.state, 'blocked');
  assert.ok(sourceMismatchResult.issues.some((issue) => issue.code === 'source-bytes-digest-mismatch'));
});

test('preserves duplicate UUIDs and revision conflicts as blockers', () => {
  const duplicate = input();
  duplicate.bindings[1].uuid = duplicate.bindings[0].uuid;
  const duplicateResult = buildSourceRevisionWitness(duplicate);
  assert.ok(duplicateResult.issues.some((issue) => issue.code === 'duplicate-document-uuid'));

  const conflict = input();
  conflict.bindings[1].revision = 'rev-2';
  const conflictResult = buildSourceRevisionWitness(conflict);
  assert.equal(conflictResult.state, 'blocked');
  assert.ok(conflictResult.blockers.some((issue) => issue.code === 'revision-conflict'));
});

test('does not infer a source document from a binding locator', () => {
  const wrong = input();
  wrong.bindings[0].observation.documents = [{ uuid: 'other', doc_type: 'SCH_PAGE' }];
  const result = buildSourceRevisionWitness(wrong);
  assert.equal(result.state, 'blocked');
  assert.ok(result.issues.some((issue) => issue.code === 'binding-document-missing'));
});





test('source snapshot identity is deterministic across inventory and binding enumeration order', () => {
  const first = input();
  const second = input();
  second.inventory.reverse();
  second.bindings.reverse();
  const a = buildSourceRevisionWitness(first);
  const b = buildSourceRevisionWitness(second);
  assert.equal(a.source_snapshot_id, b.source_snapshot_id);
  assert.equal(a.enet_binding.state, 'unbound');
  assert.equal(a.enet_binding.sha256, a.inputs.find((row) => row.kind === 'enet').sha256);
});








function validHostExportReceipt(witness) {
  return {
    schema_version: 2, kind: 'jlceda-host-export-receipt', status: 'exported',
    host_pid: 4242, host_session_id: 'session-1', supervisor_run_id: 'run-a', renderer_id: 17, renderer_session_id: 'renderer-session-1', invocation_id: 'invocation-1', engine_sha256: digest('e'), host_project_uuid: 'project-1',
    page_uuid: 'abcdef0123456789', board_uuid: '0123456789abcdef',
    source_snapshot_id: witness.source_snapshot_id, manifest_sha256: witness.manifest.sha256,
    inventory_sha256: witness.inventory.sha256,
    enet_sha256: witness.inputs.find((row) => row.kind === 'enet').sha256,
    enet_bytes: 11, export_id: 'export-1', revision: 'rev-1',
    revision_authority: 'host-readback', independent: true,
  };
}


function expectedContext(receipt) {
  return {
    host_pid: receipt.host_pid, host_session_id: receipt.host_session_id, supervisor_run_id: receipt.supervisor_run_id,
    renderer_id: receipt.renderer_id, renderer_session_id: receipt.renderer_session_id, invocation_id: receipt.invocation_id,
    engine_sha256: receipt.engine_sha256, host_project_uuid: receipt.host_project_uuid, page_uuid: receipt.page_uuid,
    ...(receipt.board_uuid === undefined ? {} : {board_uuid: receipt.board_uuid}), export_id: receipt.export_id,
  };
}
test('binds a fresh host export only when snapshot, inventory, manifest and ENET identities agree', () => {
  const witness = buildSourceRevisionWitness(input());
  const bound = bindHostExportReceipt(witness, validHostExportReceipt(witness), expectedContext(validHostExportReceipt(witness)));
  assert.equal(bound.state, 'bound');
  assert.equal(bound.enet_binding.state, 'same-revision-host-bound');
  assert.equal(bound.assessment.host_verification, 'observed');
  assert.equal(bound.assessment.engineering_verified, false);
});

test('requires exact supervisor context for a binding', () => {
  const witness = buildSourceRevisionWitness(input());
  const receipt = validHostExportReceipt(witness);
  const context = expectedContext(receipt);
  const missing = bindHostExportReceipt(witness, receipt);
  assert.equal(missing.state, 'blocked');
  assert.ok(missing.issues.some((issue) => issue.code === 'run-context-missing'));
  for (const field of ['host_pid', 'host_session_id', 'supervisor_run_id', 'renderer_id', 'renderer_session_id', 'invocation_id', 'engine_sha256', 'host_project_uuid', 'page_uuid', 'export_id']) {
    const mismatched = { ...context, [field]: typeof context[field] === 'number' ? context[field] + 1 : `${context[field]}-other` };
    const result = bindHostExportReceipt(witness, receipt, mismatched);
    assert.equal(result.state, 'blocked', field);
    assert.ok(result.issues.some((issue) => issue.code === `run-context-${field}-mismatch`), field);
  }
  const boardMismatch = bindHostExportReceipt(witness, receipt, { ...context, board_uuid: 'fedcba9876543210' });
  assert.equal(boardMismatch.state, 'blocked');
  assert.ok(boardMismatch.issues.some((issue) => issue.code === 'run-context-board_uuid-mismatch'));
});

test('returns a blocked binding for a missing receipt or malformed receipt digests', () => {
  const witness = buildSourceRevisionWitness(input());
  function assertBlocked(receipt, expectedCode, label) {
    const result = bindHostExportReceipt(witness, receipt, receipt ? expectedContext(receipt) : undefined);
    assert.equal(result.state, 'blocked', label);
    assert.equal(result.enet_binding.state, 'unbound', label);
    assert.equal(result.receipt, null, label);
    assert.equal(result.assessment.host_verification, 'not-run', label);
    assert.ok(result.issues.some((issue) => issue.code === expectedCode), `${label}: ${expectedCode}`);
  }

  for (const receipt of [undefined, null]) {
    assertBlocked(receipt, 'receipt-invalid', String(receipt));
  }
  for (const [field, code] of [
    ['engine_sha256', 'receipt-engine-missing'],
    ['source_snapshot_id', 'receipt-snapshot-missing'],
    ['manifest_sha256', 'receipt-manifest-missing'],
    ['inventory_sha256', 'receipt-inventory-missing'],
    ['enet_sha256', 'receipt-enet-missing'],
  ]) {
    for (const value of [undefined, null, 42]) {
      const receipt = validHostExportReceipt(witness);
      if (value === undefined) delete receipt[field];
      else receipt[field] = value;
      assertBlocked(receipt, code, `${field}=${String(value)}`);
    }
  }
});

test('keeps host export unbound when any source identity changes', () => {
  const witness = buildSourceRevisionWitness(input());
  const receipt = {
    schema_version: 2, kind: 'jlceda-host-export-receipt', status: 'exported',
    host_pid: 4242, host_session_id: 'session-1', supervisor_run_id: 'run-a', renderer_id: 17, renderer_session_id: 'renderer-session-1', invocation_id: 'invocation-1', engine_sha256: digest('e'), host_project_uuid: 'project-1',
    page_uuid: 'abcdef0123456789', source_snapshot_id: witness.source_snapshot_id,
    manifest_sha256: witness.manifest.sha256, inventory_sha256: witness.inventory.sha256,
    enet_sha256: witness.inputs.find((row) => row.kind === 'enet').sha256,
    enet_bytes: 11, export_id: 'export-1', revision: 'rev-1',
    revision_authority: 'host-readback', independent: true,
  };
  receipt.enet_sha256 = digest('z');
  const blocked = bindHostExportReceipt(witness, receipt, expectedContext(receipt));
  assert.equal(blocked.state, 'blocked');
  assert.equal(blocked.enet_binding.state, 'unbound');
  assert.ok(blocked.issues.some((issue) => issue.code === 'receipt-enet-mismatch'));
  assert.equal(blocked.assessment.engineering_verified, false);
});


test('rejects a host receipt whose ENET byte count differs from the witness', () => {
  const witness = buildSourceRevisionWitness(input());
  const receipt = {
    schema_version: 2, kind: 'jlceda-host-export-receipt', status: 'exported',
    host_pid: 4242, host_session_id: 'session-1', supervisor_run_id: 'run-a', renderer_id: 17, renderer_session_id: 'renderer-session-1', invocation_id: 'invocation-1', engine_sha256: digest('e'), host_project_uuid: 'project-1',
    page_uuid: 'abcdef0123456789', source_snapshot_id: witness.source_snapshot_id,
    manifest_sha256: witness.manifest.sha256, inventory_sha256: witness.inventory.sha256,
    enet_sha256: witness.inputs.find((row) => row.kind === 'enet').sha256,
    enet_bytes: 999, export_id: 'export-1', revision: 'rev-1',
    revision_authority: 'source-commit', independent: true,
  };
  const blocked = bindHostExportReceipt(witness, receipt, expectedContext(receipt));
  assert.equal(blocked.state, 'blocked');
  assert.ok(blocked.issues.some((issue) => issue.code === 'receipt-enet-size-mismatch'));
});

test('rejects a host receipt whose revision differs from an observed witness revision', () => {
  const witness = buildSourceRevisionWitness(input());
  const receipt = {
    schema_version: 2, kind: 'jlceda-host-export-receipt', status: 'exported',
    host_pid: 4242, host_session_id: 'session-1', supervisor_run_id: 'run-a', renderer_id: 17, renderer_session_id: 'renderer-session-1', invocation_id: 'invocation-1', engine_sha256: digest('e'), host_project_uuid: 'project-1',
    page_uuid: 'abcdef0123456789', source_snapshot_id: witness.source_snapshot_id,
    manifest_sha256: witness.manifest.sha256, inventory_sha256: witness.inventory.sha256,
    enet_sha256: witness.inputs.find((row) => row.kind === 'enet').sha256,
    enet_bytes: witness.inputs.find((row) => row.kind === 'enet').bytes,
    export_id: 'export-1', revision: 'rev-other',
    revision_authority: 'host-readback', independent: true,
  };
  const blocked = bindHostExportReceipt(witness, receipt, expectedContext(receipt));
  assert.equal(blocked.state, 'blocked');
  assert.ok(blocked.issues.some((issue) => issue.code === 'receipt-revision-mismatch'));
});


test('produces a receipt from one typed host observation and binds its netlist bytes', () => {
  const source = input();
  const witness = buildSourceRevisionWitness(source);
  const produced = produceHostExportReceipt({
    host_pid: 4242, host_session_id: 'session-1', supervisor_run_id: 'run-a', renderer_id: 17, renderer_session_id: 'renderer-session-1', invocation_id: 'invocation-1', engine_sha256: digest('e'), host_project_uuid: 'project-1',
    page_uuid: 'abcdef0123456789', board_uuid: '0123456789abcdef', source_snapshot_id: witness.source_snapshot_id,
    manifest_sha256: witness.manifest.sha256, inventory_sha256: witness.inventory.sha256, netlist: 'enet-source',
    export_id: 'export-1', revision: 'rev-1', revision_authority: 'source-commit'
  });
  assert.equal(produced.state, 'produced');
  assert.equal(produced.receipt.enet_bytes, Buffer.byteLength('enet-source'));
  assert.equal(produced.receipt.enet_sha256, actualDigest('enet-source'));
  const bound = bindHostExportReceipt(witness, produced.receipt, expectedContext(produced.receipt));
  assert.equal(bound.state, 'bound');
});

test('does not produce a host receipt without independent revision authority', () => {
  const source = input();
  const witness = buildSourceRevisionWitness(source);
  const produced = produceHostExportReceipt({
    host_pid: 4242, host_session_id: 'session-1', supervisor_run_id: 'run-a', renderer_id: 17, renderer_session_id: 'renderer-session-1', invocation_id: 'invocation-1', engine_sha256: digest('e'), host_project_uuid: 'project-1',
    page_uuid: 'abcdef0123456789', source_snapshot_id: witness.source_snapshot_id,
    manifest_sha256: witness.manifest.sha256, inventory_sha256: witness.inventory.sha256, netlist: 'enet-source',
    export_id: 'export-1'
  });
  assert.equal(produced.state, 'blocked');
  assert.ok(produced.issues.some((issue) => issue.code === 'run-revision-missing'));
});


test('does not bind a receipt when source revision authority remains unknown', () => {
  const source = input();
  for (const binding of source.bindings) { binding.revision = '2026-12-15T00:00:00Z'; binding.revision_authority = 'updateTime'; }
  source.enet.revision = '2026-12-15T00:00:00Z'; source.enet.revision_authority = 'updateTime';
  source.revision = '2026-12-15T00:00:00Z'; source.revision_authority = 'updateTime';
  const witness = buildSourceRevisionWitness(source);
  const produced = produceHostExportReceipt({
    host_pid: 4242, host_session_id: 'session-1', supervisor_run_id: 'run-a', renderer_id: 17, renderer_session_id: 'renderer-session-1', invocation_id: 'invocation-1', engine_sha256: digest('e'), host_project_uuid: 'project-1',
    page_uuid: 'abcdef0123456789', source_snapshot_id: witness.source_snapshot_id,
    manifest_sha256: witness.manifest.sha256, inventory_sha256: witness.inventory.sha256, netlist: 'enet-source',
    export_id: 'export-1', revision: '2026-12-15T00:00:00Z', revision_authority: 'host-readback'
  });
  assert.equal(produced.state, 'produced');
  const bound = bindHostExportReceipt(witness, produced.receipt, expectedContext(produced.receipt));
  assert.equal(bound.state, 'blocked');
  assert.ok(bound.issues.some((issue) => issue.code === 'receipt-revision-witness-missing'));
});


test('preserves multiline ENET bytes and accepts host page identifiers across the observed 16 to 64 hex range', () => {
  const source = input();
  const witness = buildSourceRevisionWitness(source);
  const enet = Buffer.from('{\"components\":{}}\r\n{\"nets\":[\"GND\"]}\n', 'utf8');
  const produced = produceHostExportReceipt({
    host_pid: 4242, host_session_id: 'session-1', supervisor_run_id: 'run-a', renderer_id: 17, renderer_session_id: 'renderer-session-1', invocation_id: 'invocation-1',
    engine_sha256: digest('e'), host_project_uuid: 'project-1', page_uuid: 'abcdef0123456789abcdef0123456789',
    source_snapshot_id: witness.source_snapshot_id, manifest_sha256: witness.manifest.sha256, inventory_sha256: witness.inventory.sha256,
    netlist: enet, export_id: 'export-2', revision: 'rev-1', revision_authority: 'source-commit'
  });
  assert.equal(produced.state, 'produced');
  assert.equal(produced.receipt.schema_version, 2);
  assert.equal(produced.receipt.page_uuid, 'abcdef0123456789abcdef0123456789');
  assert.equal(produced.receipt.enet_bytes, enet.byteLength);
  assert.equal(produced.receipt.enet_sha256, actualDigest(enet));
  assert.deepEqual(Buffer.from(produced.enet.bytes), enet);
});

test('blocks receipts missing fresh host process, renderer, or invocation identity', () => {
  const source = input();
  const witness = buildSourceRevisionWitness(source);
  const observation = {
    host_pid: 4242, host_session_id: 'session-1', supervisor_run_id: 'run-a', renderer_id: 17, renderer_session_id: 'renderer-session-1', invocation_id: 'invocation-1',
    engine_sha256: digest('e'), host_project_uuid: 'project-1', page_uuid: 'abcdef0123456789',
    source_snapshot_id: witness.source_snapshot_id, manifest_sha256: witness.manifest.sha256, inventory_sha256: witness.inventory.sha256,
    netlist: 'enet-source', export_id: 'export-3', revision: 'rev-1', revision_authority: 'source-commit'
  };
  for (const [field, code] of [['host_pid', 'run-host-pid-missing'], ['renderer_id', 'run-renderer-missing'], ['invocation_id', 'run-invocation-missing']]) {
    const result = produceHostExportReceipt({...observation, [field]: null});
    assert.equal(result.state, 'blocked');
    assert.ok(result.issues.some(issue => issue.code === code));
  }
});

test('caller cannot promote structurally complete bytes by asserting an independent revision claim', () => {
  const base = input();
  delete base.revision;
  delete base.enet.revision;
  for (const binding of base.bindings) delete binding.revision;
  base.revision_claims = [{ locator: 'project', value: 'rev-1', authority: 'caller', independent: true }];
  const witness = buildSourceRevisionWitness(base);
  assert.equal(witness.state, 'blocked');
  assert.equal(witness.revision.state, 'unknown');
  assert.deepEqual(witness.revision.claims, [{ locator: 'project', value: 'rev-1', authority: 'caller', independent: false }]);
  assert.ok(witness.blockers.some((issue) => issue.code === 'revision-witness-missing'));
  assert.equal(witness.enet_binding.state, 'unbound');
});
