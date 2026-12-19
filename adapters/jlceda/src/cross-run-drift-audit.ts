import {createHash} from 'node:crypto';

type Obj = Record<string, unknown>;
const object = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const sha256 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/**
 * Compare two complete, independently captured scoped-host observations.
 * This is a negative gate: equal counts or equal source hashes do not promote
 * different host outputs to one project revision. It never writes EDA data.
 */
export function auditCrossRunDrift(leftInput: unknown, rightInput: unknown) {
  const left = requireObservation(leftInput, 'left');
  const right = requireObservation(rightInput, 'right');
  const fields = [
    ['source_snapshot_id', left.source_snapshot_id, right.source_snapshot_id],
    ['inventory_sha256', left.inventory_sha256, right.inventory_sha256],
    ['host_project_uuid', left.host_project_uuid, right.host_project_uuid],
    ['board_uuid', left.board_uuid, right.board_uuid],
    ['page_uuid', left.page_uuid, right.page_uuid],
    ['archive_sha256', left.archive_sha256, right.archive_sha256],
    ['enet_sha256', left.enet.sha256, right.enet.sha256],
    ['page_source_sha256', left.page_source_sha256, right.page_source_sha256],
  ] as const;
  const comparisons = fields.map(([field, leftValue, rightValue]) => ({
    field,
    left: leftValue,
    right: rightValue,
    equal: leftValue === rightValue,
  }));
  const drift = comparisons.filter(item => !item.equal).map(item => item.field);
  const blockers = drift.map(field => ({
    code: field === 'host_project_uuid' ? 'cross-run-project-identity-drift' :
      field.endsWith('_sha256') ? 'cross-run-artifact-drift' : 'cross-run-binding-drift',
    field,
    message: `Independent runs disagree on ${field}; cross-run pairing is rejected.`,
  }));
  const sourceStable = comparisons.filter(item => ['source_snapshot_id', 'inventory_sha256', 'board_uuid', 'page_uuid'].includes(item.field)).every(item => item.equal);
  const hostStable = comparisons.filter(item => ['host_project_uuid', 'archive_sha256', 'enet_sha256', 'page_source_sha256'].includes(item.field)).every(item => item.equal);
  return {
    schema_version: 1,
    kind: 'jlceda-cross-run-drift-audit',
    status: blockers.length === 0 ? 'matched-but-unverified' : 'blocked',
    source_stable: sourceStable,
    host_outputs_stable: hostStable,
    cross_run_binding: blockers.length === 0 ? 'same-run-only' : 'rejected',
    comparisons,
    blockers,
    independent_runs: [runIdentity(left), runIdentity(right)],
    engineering_verified: false,
    limits: [
      'Run IDs, process IDs, session IDs and invocation IDs identify observations, not project revisions.',
      'Equal component/pin/net counts do not prove object identity, connectivity, ERC, DRC or persistence.',
      'This audit cannot establish a revision authority or atomic snapshot; it only records whether supplied observations drift.',
    ],
  } as const;
}

function requireObservation(input: unknown, side: string): Obj & {enet: Obj} {
  const value = object(input) ? input : null;
  const enet = value && object(value.enet) ? value.enet : null;
  const required = value && [
    'source_snapshot_id', 'inventory_sha256', 'host_project_uuid', 'board_uuid', 'page_uuid',
    'archive_sha256', 'page_source_sha256', 'supervisor_run_id', 'host_session_id', 'invocation_id',
  ].every(key => nonempty(value[key]));
  if (!required || !enet || !sha256(enet.sha256) || enet.path !== 'host-readback.enet' || !Number.isSafeInteger(enet.bytes) || (enet.bytes as number) < 1)
    throw new Error(`Invalid complete ${side} scoped-host observation`);
  for (const key of ['inventory_sha256', 'archive_sha256', 'page_source_sha256'] as const)
    if (!sha256(value[key])) throw new Error(`Invalid ${side} ${key}`);
  if (value.engineering_verified !== false || value.source_authenticated !== false)
    throw new Error(`Unverified ${side} observation required; promotion is forbidden`);
  return {...value, enet};
}

function runIdentity(value: Obj) {
  return {
    supervisor_run_id: value.supervisor_run_id,
    host_session_id: value.host_session_id,
    invocation_id: value.invocation_id,
    host_project_uuid: value.host_project_uuid,
  };
}

export function digestCrossRunAudit(value: unknown) {
  const bytes = Buffer.from(JSON.stringify(value), 'utf8');
  return createHash('sha256').update(bytes).digest('hex');
}

export type DriftExplanation = {
  field: string;
  reason: 'supervisor-path-derived-project-identity' | 'epro2-runtime-fields' | 'enet-project-id' | 'page-dochead-runtime-fields';
  evidence: string[];
};

const EXPLANATION_RULES: Readonly<Record<string, DriftExplanation['reason']>> = {
  host_project_uuid: 'supervisor-path-derived-project-identity',
  archive_sha256: 'epro2-runtime-fields',
  enet_sha256: 'enet-project-id',
  page_source_sha256: 'page-dochead-runtime-fields',
};

/**
 * Attach a bounded root-cause explanation to a blocked cross-run audit.
 * Explanation never authorizes cross-run binding, revision identity, or EDA writes.
 */
export function explainCrossRunDrift(auditInput: unknown, explanationsInput: unknown) {
  const audit = object(auditInput) ? auditInput : null;
  if (!audit || audit.kind !== 'jlceda-cross-run-drift-audit' || !Array.isArray(audit.blockers))
    throw new Error('Invalid cross-run drift audit');
  if (!Array.isArray(explanationsInput) || explanationsInput.length === 0)
    throw new Error('At least one drift explanation is required');
  const explanations = explanationsInput.map((entry, index) => {
    if (!object(entry) || typeof entry.field !== 'string' || typeof entry.reason !== 'string' || !Array.isArray(entry.evidence) || entry.evidence.length === 0 ||
        entry.evidence.some(value => typeof value !== 'string' || value.length === 0) || EXPLANATION_RULES[entry.field] !== entry.reason)
      throw new Error(`Invalid drift explanation at index ${index}`);
    return { field: entry.field, reason: entry.reason, evidence: [...entry.evidence] };
  });
  const driftFields = audit.blockers.map(item => object(item) ? item.field : null).filter((field): field is string => typeof field === 'string');
  const explainedFields = new Set(explanations.map(item => item.field));
  const complete = driftFields.length > 0 && driftFields.every(field => explainedFields.has(field));
  return {
    schema_version: 1,
    kind: 'jlceda-cross-run-explained-drift-audit',
    status: complete ? 'explained-drift-but-revision-unknown' : 'blocked',
    cross_run_binding: 'rejected',
    revision_authority: 'unknown',
    engineering_verified: false,
    explained_fields: explanations,
    unexplained_fields: driftFields.filter(field => !explainedFields.has(field)),
    source_audit: audit,
    limits: [
      'Explanations are bounded observations about serializer or supervisor behavior; they do not rewrite source bytes or artifact hashes.',
      'A path-derived project identity is a run binding, not a project revision witness.',
      'Explained drift still requires save, close/reopen, independent fresh-process readback and a host/project revision authority before A1 can pass.',
    ],
  } as const;
}
