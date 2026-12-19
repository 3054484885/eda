import test from 'node:test';
import assert from 'node:assert/strict';
import {auditCrossRunDrift, digestCrossRunAudit, explainCrossRunDrift} from '../build/cross-run-drift-audit.js';

const sha = (char) => char.repeat(64);
const observation = (suffix, project, archive, enet, pageSource) => ({
  schema_version: 1,
  kind: 'jlceda-scoped-host-export-observation',
  source_snapshot_id: 'snapshot-1',
  inventory_sha256: sha('a'),
  host_project_uuid: project,
  board_uuid: 'board-1',
  page_uuid: 'page-1',
  archive_sha256: archive,
  page_source_sha256: pageSource,
  supervisor_run_id: `run-${suffix}`,
  host_session_id: `session-${suffix}`,
  invocation_id: `invoke-${suffix}`,
  source_authenticated: false,
  engineering_verified: false,
  enet: {path: 'host-readback.enet', bytes: 12792, sha256: enet},
});

test('rejects cross-run project and artifact drift while preserving stable source identity', () => {
  const result = auditCrossRunDrift(
    observation('a', 'project-a', sha('b'), sha('c'), sha('d')),
    observation('b', 'project-b', sha('e'), sha('f'), sha('a')),
  );
  assert.equal(result.status, 'blocked');
  assert.equal(result.source_stable, true);
  assert.equal(result.host_outputs_stable, false);
  assert.equal(result.cross_run_binding, 'rejected');
  assert.ok(result.blockers.some(item => item.code === 'cross-run-project-identity-drift'));
  assert.ok(result.blockers.some(item => item.field === 'archive_sha256'));
  assert.equal(result.engineering_verified, false);
});

test('does not promote equal outputs to engineering verification', () => {
  const left = observation('a', 'project-a', sha('b'), sha('c'), sha('d'));
  const result = auditCrossRunDrift(left, {...left, supervisor_run_id: 'run-b', host_session_id: 'session-b', invocation_id: 'invoke-b'});
  assert.equal(result.status, 'matched-but-unverified');
  assert.equal(result.cross_run_binding, 'same-run-only');
  assert.equal(result.engineering_verified, false);
});

test('requires explicitly unverified observations', () => {
  assert.throws(() => auditCrossRunDrift(
    observation('a', 'project-a', sha('b'), sha('c'), sha('d')),
    {...observation('b', 'project-b', sha('e'), sha('f'), sha('a')), engineering_verified: true},
  ), /Unverified right observation required/);
});

test('audit digest is deterministic', () => {
  const result = auditCrossRunDrift(
    observation('a', 'project-a', sha('b'), sha('c'), sha('d')),
    observation('b', 'project-b', sha('e'), sha('f'), sha('a')),
  );
  assert.equal(digestCrossRunAudit(result), digestCrossRunAudit(structuredClone(result)));
});


test('records fully explained serializer drift without accepting a revision', () => {
  const audit = auditCrossRunDrift(
    observation('a', 'project-a', sha('b'), sha('c'), sha('d')),
    observation('b', 'project-b', sha('e'), sha('f'), sha('a')),
  );
  const explained = explainCrossRunDrift(audit, [
    {field: 'host_project_uuid', reason: 'supervisor-path-derived-project-identity', evidence: ['run_manifest.inputRoot']},
    {field: 'archive_sha256', reason: 'epro2-runtime-fields', evidence: ['epro2.project2.json', 'epro2.epru.DOCHEAD']},
    {field: 'enet_sha256', reason: 'enet-project-id', evidence: ['enet.projectId']},
    {field: 'page_source_sha256', reason: 'page-dochead-runtime-fields', evidence: ['page-source.DOCHEAD']},
  ]);
  assert.equal(explained.status, 'explained-drift-but-revision-unknown');
  assert.equal(explained.cross_run_binding, 'rejected');
  assert.equal(explained.revision_authority, 'unknown');
  assert.equal(explained.engineering_verified, false);
  assert.deepEqual(explained.unexplained_fields, []);
});

test('keeps unexplained drift blocked and rejects invalid explanation reasons', () => {
  const audit = auditCrossRunDrift(
    observation('a', 'project-a', sha('b'), sha('c'), sha('d')),
    observation('b', 'project-b', sha('e'), sha('f'), sha('a')),
  );
  const explained = explainCrossRunDrift(audit, [
    {field: 'host_project_uuid', reason: 'supervisor-path-derived-project-identity', evidence: ['run_manifest.inputRoot']},
  ]);
  assert.equal(explained.status, 'blocked');
  assert.deepEqual(explained.unexplained_fields, ['archive_sha256', 'enet_sha256', 'page_source_sha256']);
  assert.throws(() => explainCrossRunDrift(audit, [{field: 'archive_sha256', reason: 'enet-project-id', evidence: ['bad']}]), /Invalid drift explanation/);
});
