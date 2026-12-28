import { createHash } from 'node:crypto';

/**
 * A conservative, read-only binding witness for an EPRJ3 project snapshot.
 *
 * This contract records what bytes and locators were supplied together. It does
 * not certify host state, electrical connectivity, or that equal updateTime
 * values refer to one revision.
 */
export type RevisionWitnessState = 'observed' | 'blocked' | 'unknown';
export type RevisionClaimAuthority = 'source-commit' | 'project-revision' | 'host-readback' | 'updateTime' | 'caller';

export interface RevisionWitnessBinding {
  path: string;
  doc_type: string;
  uuid: string;
  board?: string | null;
  parent?: string | null;
  observation?: { source?: { sha256?: string; bytes?: number }; documents?: Array<{ uuid?: string; doc_type?: string; version?: string | number; updateTime?: string | number; editVersion?: string | number }> };
  source_sha256?: string;
  source_bytes?: number;
  revision?: string | null;
  revision_authority?: RevisionClaimAuthority;
  revision_fields?: { version?: string | number; updateTime?: string | number; editVersion?: string | number };
}

export interface RevisionWitnessInput {
  manifest_path: string;
  manifest_sha256: string;
  project_uuid?: string | null;
  inventory?: Array<{ path: string; bytes: number; sha256: string }>;
  inventory_sha256?: string;
  bindings: RevisionWitnessBinding[];
  enet?: {
    path?: string;
    bytes?: Uint8Array | Buffer;
    sha256?: string;
    revision?: string | null;
    revision_authority?: RevisionClaimAuthority;
  };
  revision?: string | null;
  revision_authority?: RevisionClaimAuthority;
  revision_claims?: Array<{
    locator: string;
    value?: string | null;
    authority: RevisionClaimAuthority;
    independent?: boolean;
  }>;
}

type Issue = { code: string; message: string; locator?: string };
type InputDigest = {
  kind: 'manifest' | 'inventory' | 'source-binding' | 'enet';
  locator: string;
  sha256: string | null;
  bytes: number | null;
  coverage: 'complete' | 'partial' | 'unknown';
  state: 'observed' | 'blocked' | 'unknown';
};

const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const stableJson = (value: unknown): string => JSON.stringify(value, (_key, item) => {
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    return Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)));
  }
  return item;
});
const digest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const finiteBytes = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const claimAuthority = new Set<RevisionClaimAuthority>(['source-commit', 'project-revision', 'host-readback', 'updateTime', 'caller']);

function requireDigest(value: unknown, label: string, issues: Issue[], locator: string): string | null {
  if (!digest(value)) {
    issues.push({ code: 'missing-or-invalid-digest', message: `${label} must be a lowercase or uppercase SHA-256 digest`, locator });
    return null;
  }
  return value.toLowerCase();
}

function readBytes(value: unknown): Uint8Array | null {
  return value instanceof Uint8Array ? value : null;
}

export function manifestRevisionIssues(locator: string, fields: Readonly<Record<string, unknown>>,
                                       observed: Readonly<Record<string, unknown>>): Issue[] {
  const issues: Issue[] = [];
  const invalidScalar = (value: unknown) => value !== undefined && typeof value !== 'string' && !Number.isFinite(value);
  for (const field of ['version', 'updateTime', 'editVersion'] as const) {
    const declared = Object.hasOwn(fields, field) ? fields[field] : undefined;
    const observedValue = Object.hasOwn(observed, field) ? observed[field] : undefined;
    if (invalidScalar(declared)) {
      issues.push({ code: 'revision-field-invalid', message: `Manifest ${field} must be a string or number`, locator: `${locator}#${field}` });
    } else if (invalidScalar(observedValue)) {
      issues.push({ code: 'revision-field-invalid', message: `Source DOCHEAD ${field} must be a string or number`, locator: `${locator}#${field}` });
    } else if (declared === undefined) {
      continue;
    } else if (observedValue === undefined) {
      issues.push({ code: 'revision-field-missing', message: `Source DOCHEAD lacks manifest ${field}`, locator: `${locator}#${field}` });
    } else if (String(declared) !== String(observedValue)) {
      issues.push({ code: 'revision-field-mismatch', message: `Manifest ${field} differs from source DOCHEAD`, locator: `${locator}#${field}` });
    }
  }
  return issues;
}

/** Build a conservative revision witness from already observed immutable inputs. */
export function buildSourceRevisionWitness(input: RevisionWitnessInput) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Revision witness input object required');
  const issues: Issue[] = [];
  const blockers: Issue[] = [];
  const inputs: InputDigest[] = [];
  const manifestLocator = input.manifest_path;
  const manifestSha = requireDigest(input.manifest_sha256, 'manifest_sha256', issues, manifestLocator);
  if (!nonempty(manifestLocator)) issues.push({ code: 'missing-manifest-locator', message: 'manifest_path is required', locator: 'manifest' });
  inputs.push({ kind: 'manifest', locator: manifestLocator || 'manifest', sha256: manifestSha, bytes: null, coverage: manifestSha ? 'complete' : 'unknown', state: manifestSha ? 'observed' : 'blocked' });

  if (!Array.isArray(input.bindings) || input.bindings.length === 0 || input.bindings.length > 512) {
    throw new Error('At least one and at most 512 source bindings required');
  }
  if (input.inventory !== undefined && !Array.isArray(input.inventory)) throw new Error('inventory must be an array when provided');

  const inventoryPaths = new Set<string>();
  for (const row of input.inventory ?? []) {
    if (!row || !nonempty(row.path) || !finiteBytes(row.bytes)) throw new Error('Invalid inventory row');
    const rowSha = requireDigest(row.sha256, 'inventory.sha256', issues, row.path);
    const folded = row.path.toLowerCase();
    if (inventoryPaths.has(folded)) issues.push({ code: 'duplicate-inventory-path', message: 'Inventory path is repeated', locator: row.path });
    inventoryPaths.add(folded);
    inputs.push({ kind: 'inventory', locator: row.path, sha256: rowSha, bytes: row.bytes, coverage: rowSha ? 'complete' : 'unknown', state: rowSha ? 'observed' : 'blocked' });
  }
  const inventorySha = input.inventory_sha256 === undefined ? null : requireDigest(input.inventory_sha256, 'inventory_sha256', issues, 'inventory');
  if (input.inventory !== undefined && !inventorySha) issues.push({ code: 'inventory-digest-unbound', message: 'Inventory rows require an inventory_sha256 witness', locator: 'inventory' });

  const seenPaths = new Set<string>();
  const seenUuids = new Set<string>();
  const revisions: Array<{ locator: string; value: string | null; authority: RevisionClaimAuthority; independent: boolean }> = [];
  for (const binding of input.bindings) {
    if (!binding || !nonempty(binding.path) || !nonempty(binding.doc_type) || !nonempty(binding.uuid)) throw new Error('Invalid source binding');
    const locator = binding.path;
    const foldedPath = locator.toLowerCase();
    if (seenPaths.has(foldedPath)) issues.push({ code: 'duplicate-source-locator', message: 'Source binding locator is repeated', locator });
    seenPaths.add(foldedPath);
    if (seenUuids.has(binding.uuid)) issues.push({ code: 'duplicate-document-uuid', message: 'Document UUID is repeated across selected bindings', locator });
    seenUuids.add(binding.uuid);
    const observed = binding.observation?.source;
    const declaredSourceSha = binding.source_sha256;
    const observedSourceSha = observed?.sha256;
    const sourceSha = requireDigest(declaredSourceSha ?? observedSourceSha, 'source binding digest', issues, locator);
    if (declaredSourceSha !== undefined && observedSourceSha !== undefined && digest(declaredSourceSha) && digest(observedSourceSha) && declaredSourceSha.toLowerCase() !== observedSourceSha.toLowerCase()) {
      issues.push({ code: 'source-bytes-digest-mismatch', message: 'Declared source bytes differ from observed source digest', locator });
    }
    const declaredBytes = binding.source_bytes;
    const observedBytes = observed?.bytes;
    const bytes = declaredBytes ?? observedBytes ?? null;
    if (declaredBytes !== undefined && observedBytes !== undefined && finiteBytes(declaredBytes) && finiteBytes(observedBytes) && declaredBytes !== observedBytes) {
      issues.push({ code: 'source-byte-count-mismatch', message: 'Declared source byte count differs from observed source byte count', locator });
    }
    if (bytes !== null && !finiteBytes(bytes)) issues.push({ code: 'invalid-source-byte-count', message: 'Source byte count must be a safe non-negative integer', locator });
    const docs = binding.observation?.documents;
    const observedDoc = docs?.find(d => d.uuid === binding.uuid && d.doc_type === binding.doc_type);
    if (binding.revision_fields && observedDoc) {
      issues.push(...manifestRevisionIssues(locator, binding.revision_fields, observedDoc));
    }
    if (docs) {
      const uuids = docs.map(d => d.uuid).filter(nonempty);
      if (!uuids.includes(binding.uuid)) issues.push({ code: 'binding-document-missing', message: 'Observed source does not contain its bound document UUID', locator });
      if (new Set(uuids).size !== uuids.length) issues.push({ code: 'duplicate-observed-document-uuid', message: 'Observed source contains duplicate document UUIDs', locator });
    }
    inputs.push({ kind: 'source-binding', locator, sha256: sourceSha, bytes: typeof bytes === 'number' ? bytes : null, coverage: sourceSha && bytes !== null ? 'complete' : 'partial', state: sourceSha ? 'observed' : 'blocked' });
    if (binding.revision !== undefined) {
      const authority = binding.revision_authority ?? 'caller';
      if (!claimAuthority.has(authority)) issues.push({ code: 'invalid-revision-authority', message: 'Unknown revision authority', locator });
      revisions.push({ locator, value: nonempty(binding.revision) ? binding.revision : null, authority, independent: authority !== 'caller' && authority !== 'updateTime' });
    }
  }

  const enetBytes = readBytes(input.enet?.bytes);
  let enetSha: string | null = null;
  if (input.enet) {
    const locator = input.enet.path || 'enet';
    if (enetBytes) {
      enetSha = sha256(enetBytes);
      if (input.enet.sha256 !== undefined && !digest(input.enet.sha256)) issues.push({ code: 'missing-or-invalid-digest', message: 'enet.sha256 must be a SHA-256 digest', locator });
      if (digest(input.enet.sha256) && input.enet.sha256.toLowerCase() !== enetSha) issues.push({ code: 'enet-bytes-digest-mismatch', message: 'ENET bytes differ from supplied digest', locator });
    } else {
      enetSha = requireDigest(input.enet.sha256, 'enet.sha256', issues, locator);
      issues.push({ code: 'enet-bytes-unavailable', message: 'ENET digest is declared without source bytes; byte identity is unknown', locator });
    }
    inputs.push({ kind: 'enet', locator, sha256: enetSha, bytes: enetBytes?.byteLength ?? null, coverage: enetBytes ? 'complete' : 'unknown', state: enetBytes && enetSha ? 'observed' : 'unknown' });
    if (input.enet.revision !== undefined) revisions.push({ locator, value: nonempty(input.enet.revision) ? input.enet.revision : null, authority: input.enet.revision_authority ?? 'caller', independent: (input.enet.revision_authority ?? 'caller') !== 'caller' && (input.enet.revision_authority ?? 'caller') !== 'updateTime' });
  }

  if (input.revision !== undefined) revisions.push({ locator: 'project', value: nonempty(input.revision) ? input.revision : null, authority: input.revision_authority ?? 'caller', independent: (input.revision_authority ?? 'caller') !== 'caller' && (input.revision_authority ?? 'caller') !== 'updateTime' });
  for (const claim of input.revision_claims ?? []) {
    if (!claim || !nonempty(claim.locator) || !claimAuthority.has(claim.authority)) throw new Error('Invalid revision claim');
    revisions.push({ locator: claim.locator, value: nonempty(claim.value) ? claim.value : null, authority: claim.authority, independent: claim.independent === true && claim.authority !== 'updateTime' && claim.authority !== 'caller' });
  }
  const nonemptyRevisions = revisions.filter(r => r.value !== null);
  const revisionValues = new Set(nonemptyRevisions.map(r => r.value));
  const updateTimeClaims = revisions.filter(r => r.authority === 'updateTime');
  if (updateTimeClaims.length > 0) issues.push({ code: 'update-time-not-authoritative', message: 'Equal updateTime values cannot certify a common project revision', locator: 'revision' });
  if (revisionValues.size > 1) blockers.push({ code: 'revision-conflict', message: 'Selected inputs declare different revision values', locator: 'revision' });
  const independentComplete = nonemptyRevisions.length > 0 && revisionValues.size === 1 && revisions.every(r => r.value !== null && r.independent);
  const structurallyComplete = issues.length === 0 && blockers.length === 0 && inputs.every(i => i.state === 'observed');
  const revisionState: RevisionWitnessState = blockers.length > 0 ? 'blocked' : independentComplete && structurallyComplete ? 'observed' : 'unknown';
  if (!independentComplete) blockers.push({ code: 'revision-witness-missing', message: 'No independent, non-updateTime revision witness covers every selected input', locator: 'revision' });
  const state: RevisionWitnessState = blockers.length > 0 || issues.length > 0 ? 'blocked' : revisionState;
  const sourceSnapshotPayload = {
    manifest: { locator: manifestLocator, sha256: manifestSha },
    inventory: (input.inventory ?? []).map(row => ({ path: row.path, bytes: row.bytes, sha256: row.sha256.toLowerCase() })).sort((a, b) => a.path.localeCompare(b.path)),
    bindings: input.bindings.map(binding => ({ path: binding.path, doc_type: binding.doc_type, uuid: binding.uuid, board: binding.board ?? null, parent: binding.parent ?? null, source_sha256: binding.source_sha256 ?? binding.observation?.source?.sha256 ?? null, source_bytes: binding.source_bytes ?? binding.observation?.source?.bytes ?? null, revision: binding.revision ?? null, revision_authority: binding.revision_authority ?? 'caller' })).sort((a, b) => a.path.localeCompare(b.path) || a.uuid.localeCompare(b.uuid)),
    enet: input.enet ? { path: input.enet.path ?? 'enet', sha256: enetSha, bytes: enetBytes?.byteLength ?? null } : null,
  };
  const sourceSnapshotId = sha256(Buffer.from(stableJson(sourceSnapshotPayload), 'utf8'));
  const enetBinding = input.enet ? { path: input.enet.path ?? 'enet', sha256: enetSha, source_snapshot_id: sourceSnapshotId, state: enetBytes && enetSha ? 'unbound' : 'unknown' as const } : null;
  return {
    schema_version: 1,
    kind: 'jlceda-source-revision-witness',
    state,
    project_uuid: nonempty(input.project_uuid) ? input.project_uuid : null,
    manifest: { locator: manifestLocator, sha256: manifestSha },
    source_snapshot_id: sourceSnapshotId,
    enet_binding: enetBinding,
    inventory: { sha256: inventorySha, rows: input.inventory?.length ?? 0, coverage: input.inventory ? (inventorySha ? 'complete' : 'unknown') : 'unknown' },
    inputs,
    revision: { state: revisionState, values: [...revisionValues], claims: revisions, updateTime_claims: updateTimeClaims.length, verification: 'not-run' },
    blockers,
    issues,
    assessment: { engineering_verified: false, host_verification: 'not-run', electrical_verification: 'not-run', design_wide_coverage: 'unverified' },
    limits: [
      'This witness binds supplied locators and byte digests only; it does not authenticate EDA host state or electrical connectivity.',
      'Equal updateTime or caller-declared revision strings never prove a shared revision without an independent authority.',
      'A complete ENET byte digest is export identity evidence, not proof of source design-wide coverage or pin-pad correctness.'
    ]
  } as const;
}


export interface HostExportReceipt {
  schema_version: 2;
  kind: 'jlceda-host-export-receipt';
  status: 'exported';
  host_pid: number;
  host_session_id: string;
  supervisor_run_id: string;
  renderer_id: number;
  renderer_session_id: string;
  invocation_id: string;
  engine_sha256: string;
  host_project_uuid: string;
  page_uuid: string;
  board_uuid?: string;
  source_snapshot_id: string;
  manifest_sha256: string;
  inventory_sha256: string;
  enet_sha256: string;
  enet_bytes: number;
  export_id: string;
  revision: string;
  revision_authority: 'host-readback' | 'project-revision' | 'source-commit';
  independent: true;
}

export interface HostExportBindingIssue { code: string; message: string; locator: string; }

export interface HostExportExpectedContext {
  host_pid: number;
  host_session_id: string;
  supervisor_run_id: string;
  renderer_id: number;
  renderer_session_id: string;
  invocation_id: string;
  engine_sha256: string;
  host_project_uuid: string;
  page_uuid: string;
  board_uuid?: string;
  export_id: string;
}
export interface HostExportRunObservation {
  /** Supervisor-observed process and renderer identities for this single invocation. */
  host_pid: number;
  host_session_id: string;
  supervisor_run_id: string;
  renderer_id: number;
  renderer_session_id: string;
  invocation_id: string;
  engine_sha256: string;
  host_project_uuid: string;
  page_uuid: string;
  board_uuid?: string;
  source_snapshot_id: string;
  manifest_sha256: string;
  inventory_sha256: string;
  /** Exact host ENET text or bytes; multiline content is preserved without normalization. */
  netlist: string | Uint8Array;
  export_id: string;
  revision?: string;
  revision_authority?: 'host-readback' | 'project-revision' | 'source-commit';
}

/**
 * Produce a v2 receipt from a supervisor-checked, single read-only host invocation.
 * Process/session/invocation identities are carried through for the supervisor to
 * validate; these fields alone do not authenticate a process or host observation.
 * ENET is hashed as exact supplied bytes (or UTF-8 encoding of the exact host string),
 * without newline normalization. Missing independent revision authority remains blocked.
 */
export function produceHostExportReceipt(observation: HostExportRunObservation):
  {state: 'produced'; receipt: HostExportReceipt; enet: {bytes: Uint8Array; sha256: string}} |
  {state: 'blocked'; issues: HostExportBindingIssue[]} {
  const issues: HostExportBindingIssue[] = [];
  const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && !/[\x00\x7f]/.test(v);
  const hex = (v: unknown, min = 64, max = min): v is string => typeof v === 'string' && v.length >= min && v.length <= max && /^[0-9a-f]+$/i.test(v);
  const check = (ok: boolean, code: string, message: string, locator: string) => { if (!ok) issues.push({code, message, locator}); };
  check(!!observation && typeof observation === 'object' && !Array.isArray(observation), 'run-invalid', 'Host run observation is required', 'observation');
  check(Number.isSafeInteger(observation?.host_pid) && observation.host_pid > 0, 'run-host-pid-missing', 'Owned host process identity is required', 'host_pid');
  check(text(observation?.host_session_id), 'run-session-missing', 'Host session identity is required', 'host_session_id');
  check(text(observation?.supervisor_run_id), 'run-supervisor-session-missing', 'Supervisor run identity is required', 'supervisor_run_id');
  check(Number.isSafeInteger(observation?.renderer_id) && observation.renderer_id > 0, 'run-renderer-missing', 'Renderer identity is required', 'renderer_id');
  check(text(observation?.renderer_session_id), 'run-renderer-session-missing', 'Renderer session identity is required', 'renderer_session_id');
  check(text(observation?.invocation_id), 'run-invocation-missing', 'Renderer invocation identity is required', 'invocation_id');
  check(hex(observation?.engine_sha256), 'run-engine-missing', 'Host engine digest is required', 'engine_sha256');
  check(text(observation?.host_project_uuid), 'run-project-missing', 'Host project identity is required', 'host_project_uuid');
  check(hex(observation?.page_uuid, 16, 64), 'run-page-missing', 'Page identity must be 16 to 64 hexadecimal characters', 'page_uuid');
  if (observation?.board_uuid !== undefined) check(hex(observation.board_uuid, 16, 64), 'run-board-invalid', 'Board identity must be 16 to 64 hexadecimal characters', 'board_uuid');
  check(hex(observation?.source_snapshot_id), 'run-snapshot-missing', 'Source snapshot identity is required', 'source_snapshot_id');
  check(hex(observation?.manifest_sha256), 'run-manifest-missing', 'Manifest digest is required', 'manifest_sha256');
  check(hex(observation?.inventory_sha256), 'run-inventory-missing', 'Inventory digest is required', 'inventory_sha256');
  const hasNetlist = (typeof observation?.netlist === 'string' && observation.netlist.length > 0) ||
    (observation?.netlist instanceof Uint8Array && observation.netlist.byteLength > 0);
  check(hasNetlist, 'run-netlist-missing', 'Read-only host ENET bytes are required', 'netlist');
  check(text(observation?.export_id), 'run-export-id-missing', 'Export identity is required', 'export_id');
  check(text(observation?.revision), 'run-revision-missing', 'Independent revision is required', 'revision');
  check(['host-readback', 'project-revision', 'source-commit'].includes(observation?.revision_authority as string), 'run-revision-authority-missing', 'Independent revision authority is required', 'revision_authority');
  if (issues.length) return {state: 'blocked', issues};
  const enet = typeof observation.netlist === 'string' ? Buffer.from(observation.netlist, 'utf8') : Buffer.from(observation.netlist);
  if (typeof observation.netlist === 'string' && enet.toString('utf8') !== observation.netlist)
    return {state: 'blocked', issues: [{code: 'run-netlist-utf8-invalid', message: 'Host ENET text does not round-trip through UTF-8 without loss', locator: 'netlist'}]};
  const enet_sha256 = sha256(enet);
  return {state: 'produced', enet: {bytes: new Uint8Array(enet), sha256: enet_sha256}, receipt: {
    schema_version: 2, kind: 'jlceda-host-export-receipt', status: 'exported', independent: true,
    host_pid: observation.host_pid, host_session_id: observation.host_session_id, supervisor_run_id: observation.supervisor_run_id,
    renderer_id: observation.renderer_id, renderer_session_id: observation.renderer_session_id, invocation_id: observation.invocation_id,
    engine_sha256: observation.engine_sha256.toLowerCase(),
    host_project_uuid: observation.host_project_uuid, page_uuid: observation.page_uuid.toLowerCase(),
    ...(observation.board_uuid === undefined ? {} : {board_uuid: observation.board_uuid.toLowerCase()}),
    source_snapshot_id: observation.source_snapshot_id.toLowerCase(), manifest_sha256: observation.manifest_sha256.toLowerCase(),
    inventory_sha256: observation.inventory_sha256.toLowerCase(), enet_sha256, enet_bytes: enet.byteLength,
    export_id: observation.export_id, revision: observation.revision!, revision_authority: observation.revision_authority!
  }};
}

/**
 * Bind a host export receipt to an already-built source witness. This does not
 * certify electrical correctness; it only closes the exact identity edge that
 * was previously missing between a fresh host session and an ENET export.
 */
export function bindHostExportReceipt(witness: ReturnType<typeof buildSourceRevisionWitness>, receipt: HostExportReceipt, expectedContext?: HostExportExpectedContext) {
  const issues: HostExportBindingIssue[] = [];
  const hex = (v: unknown, min = 64, max = min): v is string => typeof v === 'string' && v.length >= min && v.length <= max && /^[0-9a-f]+$/i.test(v);
  const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && !/[\x00\x7f]/.test(v);
  const check = (ok: boolean, code: string, message: string, locator: string) => { if (!ok) issues.push({code, message, locator}); };
  check(!!witness && witness.kind === 'jlceda-source-revision-witness', 'witness-invalid', 'Source revision witness is required', 'witness');
  check(receipt?.schema_version === 2 && receipt?.kind === 'jlceda-host-export-receipt' && receipt?.status === 'exported', 'receipt-invalid', 'Version 2 host export receipt shape is required', 'receipt');
  check(Number.isSafeInteger(receipt?.host_pid) && receipt.host_pid > 0, 'receipt-host-pid-missing', 'Owned host process identity is required', 'receipt.host_pid');
  check(text(receipt?.host_session_id), 'receipt-session-missing', 'Host session identity is required', 'receipt.host_session_id');
  check(text(receipt?.supervisor_run_id), 'receipt-supervisor-session-missing', 'Supervisor run identity is required', 'receipt.supervisor_run_id');
  check(Number.isSafeInteger(receipt?.renderer_id) && receipt.renderer_id > 0, 'receipt-renderer-missing', 'Renderer identity is required', 'receipt.renderer_id');
  check(text(receipt?.renderer_session_id), 'receipt-renderer-session-missing', 'Renderer session identity is required', 'receipt.renderer_session_id');
  check(text(receipt?.invocation_id), 'receipt-invocation-missing', 'Renderer invocation identity is required', 'receipt.invocation_id');
  check(hex(receipt?.engine_sha256), 'receipt-engine-missing', 'Host engine digest is required', 'receipt.engine_sha256');
  check(text(receipt?.host_project_uuid), 'receipt-project-missing', 'Host project identity is required', 'receipt.host_project_uuid');
  check(hex(receipt?.page_uuid, 16, 64), 'receipt-page-missing', 'Page identity must be 16 to 64 hexadecimal characters', 'receipt.page_uuid');
  if (receipt?.board_uuid !== undefined) check(hex(receipt.board_uuid, 16, 64), 'receipt-board-invalid', 'Board identity must be 16 to 64 hexadecimal characters', 'receipt.board_uuid');
  check(hex(receipt?.source_snapshot_id), 'receipt-snapshot-missing', 'Source snapshot identity is required', 'receipt.source_snapshot_id');
  check(hex(receipt?.manifest_sha256), 'receipt-manifest-missing', 'Manifest digest is required', 'receipt.manifest_sha256');
  check(hex(receipt?.inventory_sha256), 'receipt-inventory-missing', 'Inventory digest is required', 'receipt.inventory_sha256');
  check(hex(receipt?.enet_sha256), 'receipt-enet-missing', 'ENET digest is required', 'receipt.enet_sha256');
  check(Number.isSafeInteger(receipt?.enet_bytes) && receipt.enet_bytes > 0, 'receipt-enet-size-invalid', 'ENET byte count must be positive', 'receipt.enet_bytes');
  check(text(receipt?.export_id), 'receipt-export-id-missing', 'Export identity is required', 'receipt.export_id');
  check(text(receipt?.revision), 'receipt-revision-missing', 'Independent revision value is required', 'receipt.revision');
  check(['host-readback','project-revision','source-commit'].includes(receipt?.revision_authority), 'receipt-revision-authority-invalid', 'Receipt revision authority must be independent', 'receipt.revision_authority');
  check(receipt?.independent === true, 'receipt-not-independent', 'Receipt must explicitly be independent', 'receipt.independent');
  check(!!expectedContext && typeof expectedContext === 'object' && !Array.isArray(expectedContext), 'run-context-missing', 'Independent supervisor run context is required', 'expectedContext');
  if (expectedContext) {
    const contextFields: Array<keyof HostExportExpectedContext> = [
      'host_pid', 'host_session_id', 'supervisor_run_id', 'renderer_id', 'renderer_session_id',
      'invocation_id', 'engine_sha256', 'host_project_uuid', 'page_uuid', 'export_id'
    ];
    for (const field of contextFields)
      check(receipt?.[field] === expectedContext[field], `run-context-${field}-mismatch`, `Receipt ${field} differs from supervisor context`, `receipt.${field}`);
    check((receipt?.board_uuid ?? null) === (expectedContext.board_uuid ?? null), 'run-context-board_uuid-mismatch', 'Receipt board differs from supervisor context', 'receipt.board_uuid');
  }
  if (witness && receipt) {
    check(receipt.source_snapshot_id === witness.source_snapshot_id, 'receipt-snapshot-mismatch', 'Receipt source snapshot differs from witness', 'receipt.source_snapshot_id');
    check(hex(receipt.manifest_sha256) && receipt.manifest_sha256.toLowerCase() === witness.manifest.sha256, 'receipt-manifest-mismatch', 'Receipt manifest digest differs from witness', 'receipt.manifest_sha256');
    check(hex(receipt.inventory_sha256) && receipt.inventory_sha256.toLowerCase() === witness.inventory.sha256, 'receipt-inventory-mismatch', 'Receipt inventory digest differs from witness', 'receipt.inventory_sha256');
    const enet = witness.inputs.find(row => row.kind === 'enet');
    check(!!enet && hex(receipt.enet_sha256) && receipt.enet_sha256.toLowerCase() === enet.sha256, 'receipt-enet-mismatch', 'Receipt ENET digest differs from witness', 'receipt.enet_sha256');
    check(!!enet && enet.bytes === receipt.enet_bytes, 'receipt-enet-size-mismatch', 'Receipt ENET byte count differs from witness', 'receipt.enet_bytes');
    check(witness.project_uuid === null || witness.project_uuid === receipt.host_project_uuid, 'receipt-project-mismatch', 'Receipt host project differs from witness project', 'receipt.host_project_uuid');
    check(witness.revision.state === 'observed' && witness.revision.values.length === 1,
      'receipt-revision-witness-missing', 'A unique independent source revision is required before binding', 'witness.revision');
    if (witness.revision.state === 'observed' && witness.revision.values.length === 1)
      check(receipt.revision === witness.revision.values[0], 'receipt-revision-mismatch', 'Receipt revision differs from the witnessed independent revision', 'receipt.revision');
  }
  const state = issues.length === 0 ? 'bound' : 'blocked';
  return {
    schema_version: 1,
    kind: 'jlceda-host-export-binding',
    state,
    receipt: issues.length === 0 ? JSON.parse(JSON.stringify(receipt)) : null,
    source_snapshot_id: witness?.source_snapshot_id ?? null,
    enet_binding: issues.length === 0 ? {state: 'same-revision-host-bound', source_snapshot_id: witness.source_snapshot_id, enet_sha256: receipt.enet_sha256.toLowerCase(), export_id: receipt.export_id, host_session_id: receipt.host_session_id} : {state: 'unbound'},
    issues,
    assessment: {host_verification: issues.length === 0 ? 'observed' : 'not-run', electrical_verification: 'not-run', engineering_verified: false}
  } as const;
}


/** Evidence-backed v1 gate for N1-B-4E1. The legacy builder remains available
 * for compatibility; callers claiming A1 eligibility must use this entrypoint. */
export type StrictArtifactKind = 'manifest' | 'inventory' | 'schematic-page' | 'pcb-page' | 'binding' | 'enet' | 'project-scope' | 'page-scope' | 'board-scope';
export interface RevisionAuthorityEvidence {
  authority: 'source-commit' | 'project-revision' | 'host-readback';
  evidence_id: string;
  locator: string;
  source_sha256: string;
  observed_value: string;
  producer: string;
  verification_state: 'observed' | 'blocked' | 'unknown';
}
export interface RevisionCoverageClaim {
  artifact_kind: StrictArtifactKind;
  artifact_locator: string;
  artifact_sha256: string;
  revision: string;
  authority_evidence_id: string;
  coverage: 'complete' | 'partial' | 'unknown';
}
export interface SourceScope {
  project_uuid: string;
  page_uuid: string;
  board_uuid?: string;
  document_uuids: string[];
  scope_digest: string;
  coverage: 'complete' | 'partial' | 'unknown';
}

export type RevisionLifecyclePhase = 'saved' | 'closed' | 'fresh' | 'reopened';
export interface RevisionLifecycleReceipt {
  receipt_id: string;
  phase: RevisionLifecyclePhase;
  project_uuid: string;
  manifest_sha256: string;
  inventory_sha256: string;
  scope_digest: string;
  revision: string;
  process_identity: string;
  parent_receipt_id?: string | null;
  verification_state: 'observed' | 'blocked' | 'unknown';
}
export interface StrictRevisionWitnessInput extends RevisionWitnessInput {
  inventory: Array<{ path: string; bytes: number; sha256: string }>;
  inventory_sha256: string;
  source_scope: SourceScope;
  authority_evidence: RevisionAuthorityEvidence[];
  coverage_claims: RevisionCoverageClaim[];
  lifecycle_receipts: RevisionLifecycleReceipt[];
}

/**
 * Validate the new A1 gate without claiming that the host itself was observed.
 * It is intentionally independent from the legacy caller-provided authority
 * strings: only verified authority evidence referenced by complete claims can
 * make the revision eligible.
 */
export function buildStrictSourceRevisionWitness(input: StrictRevisionWitnessInput | null | undefined) {
  const malformedStrictInput = (locator: string, message: string) => ({
    schema_version: 2 as const,
    kind: 'jlceda-source-revision-witness' as const,
    state: 'blocked' as const,
    project_uuid: null,
    manifest: { locator: 'manifest', sha256: null },
    source_snapshot_id: null,
    enet_binding: null,
    inventory: { sha256: null, rows: 0, coverage: 'unknown' as const },
    inputs: [],
    revision: { state: 'blocked' as const, values: [], claims: [], updateTime_claims: 0, verification: 'not-run' as const },
    strict_gate: { eligible: false, revision: null, authority_evidence_id: null, required_artifacts: 0, covered_artifacts: 0 },
    blockers: [{ code: 'strict-input-malformed', message, locator }],
    issues: [],
    assessment: { engineering_verified: false, host_verification: 'not-run' as const, electrical_verification: 'not-run' as const, design_wide_coverage: 'unverified' as const },
    limits: ['Malformed strict input cannot be used as revision or authority evidence.']
  });

  if (!input || typeof input !== 'object' || Array.isArray(input)) return malformedStrictInput('input', 'Strict revision witness input must be an object');
  if (!Array.isArray(input.bindings) || input.bindings.length === 0 || input.bindings.length > 512) return malformedStrictInput('bindings', 'Strict revision witness bindings must be a non-empty array of at most 512 rows');
  if (input.bindings.some(binding => !binding || typeof binding !== 'object' || Array.isArray(binding))) return malformedStrictInput('bindings', 'Strict revision witness bindings contain a malformed row');
  if (input.inventory !== undefined && !Array.isArray(input.inventory)) return malformedStrictInput('inventory', 'Strict revision witness inventory must be an array');
  if (input.inventory?.some(row => !row || typeof row !== 'object' || Array.isArray(row))) return malformedStrictInput('inventory', 'Strict revision witness inventory contains a malformed row');
  if (input.revision_claims !== undefined && !Array.isArray(input.revision_claims)) return malformedStrictInput('revision_claims', 'Strict revision witness revision_claims must be an array when provided');
  if (input.lifecycle_receipts !== undefined && !Array.isArray(input.lifecycle_receipts)) return malformedStrictInput('lifecycle_receipts', 'Strict revision witness lifecycle_receipts must be an array when provided');
  const blockers: Issue[] = [];
  const issues: Issue[] = [];
  if (!Array.isArray(input.inventory) || input.inventory.length === 0) blockers.push({ code: 'inventory-coverage-missing', message: 'Complete inventory is required', locator: 'inventory' });
  if (!digest(input.inventory_sha256)) blockers.push({ code: 'inventory-digest-missing', message: 'Inventory digest is required', locator: 'inventory_sha256' });
  const scope = input.source_scope;
  if (!scope || !nonempty(scope.project_uuid) || !nonempty(scope.page_uuid) || !Array.isArray(scope.document_uuids) || scope.document_uuids.length === 0 || !digest(scope.scope_digest) || scope.coverage !== 'complete') blockers.push({ code: 'source-scope-incomplete', message: 'Complete project/page/board scope is required', locator: 'source_scope' });
  const lifecycle = Array.isArray(input.lifecycle_receipts) ? input.lifecycle_receipts : [];
  const lifecycleByPhase = new Map<RevisionLifecyclePhase, RevisionLifecycleReceipt>();
  const lifecycleById = new Set<string>();
  const phaseOrder: RevisionLifecyclePhase[] = ['saved', 'closed', 'fresh', 'reopened'];
  if (lifecycle.length !== phaseOrder.length) blockers.push({ code: 'lifecycle-receipt-missing', message: 'Exactly one saved, closed, fresh and reopened receipt is required', locator: 'lifecycle_receipts' });
  for (const receipt of lifecycle) {
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || !nonempty(receipt.receipt_id) || !phaseOrder.includes(receipt.phase) || !nonempty(receipt.project_uuid) || !digest(receipt.manifest_sha256) || !digest(receipt.inventory_sha256) || !digest(receipt.scope_digest) || !nonempty(receipt.revision) || !nonempty(receipt.process_identity) || receipt.verification_state !== 'observed') {
      issues.push({ code: 'lifecycle-receipt-invalid', message: 'Lifecycle receipt is incomplete or not independently observed', locator: receipt?.receipt_id ?? 'lifecycle_receipts' });
      continue;
    }
    if (lifecycleById.has(receipt.receipt_id)) blockers.push({ code: 'lifecycle-receipt-duplicate', message: 'Lifecycle receipt id is repeated', locator: receipt.receipt_id });
    lifecycleById.add(receipt.receipt_id);
    if (lifecycleByPhase.has(receipt.phase)) blockers.push({ code: 'lifecycle-phase-duplicate', message: 'Lifecycle phase must have exactly one receipt', locator: receipt.phase });
    lifecycleByPhase.set(receipt.phase, receipt);
  }
  for (const phase of phaseOrder) if (!lifecycleByPhase.has(phase)) blockers.push({ code: 'lifecycle-receipt-missing', message: 'Lifecycle phase is missing', locator: 'lifecycle_receipts' });
  const ordered = phaseOrder.map(phase => lifecycleByPhase.get(phase)).filter((receipt): receipt is RevisionLifecycleReceipt => !!receipt);
  if (ordered.length) {
    for (const receipt of ordered) {
      const checks: Array<[string, unknown, unknown]> = [['project_uuid', receipt.project_uuid, scope?.project_uuid], ['manifest_sha256', receipt.manifest_sha256, input.manifest_sha256], ['inventory_sha256', receipt.inventory_sha256, input.inventory_sha256], ['scope_digest', receipt.scope_digest, scope?.scope_digest], ['revision', receipt.revision, input.revision]];
      for (const [field, actual, expected] of checks) if (expected !== undefined && String(actual).toLowerCase() !== String(expected).toLowerCase()) blockers.push({ code: 'lifecycle-identity-mismatch', message: 'Lifecycle receipt disagrees with witness', locator: 'lifecycle_receipts' });
    }
    for (let index = 1; index < ordered.length; index += 1) if (ordered[index]!.parent_receipt_id !== ordered[index - 1]!.receipt_id) blockers.push({ code: 'lifecycle-parent-mismatch', message: 'Lifecycle receipts must form a saved→closed→fresh→reopened chain', locator: ordered[index]!.receipt_id });
    if (ordered.length === phaseOrder.length) {
      if (ordered[0]!.process_identity !== ordered[1]!.process_identity) blockers.push({ code: 'lifecycle-process-mismatch', message: 'Saved and closed receipts must use the same process identity', locator: 'lifecycle_receipts.closed' });
      if (ordered[2]!.process_identity === ordered[0]!.process_identity) blockers.push({ code: 'lifecycle-process-not-independent', message: 'Fresh process identity must differ from the saved process', locator: 'lifecycle_receipts.fresh' });
      if (ordered[2]!.process_identity !== ordered[3]!.process_identity) blockers.push({ code: 'lifecycle-process-mismatch', message: 'Fresh and reopened receipts must use the same fresh process identity', locator: 'lifecycle_receipts.reopened' });
    }
  }
  const authorities = Array.isArray(input.authority_evidence) ? input.authority_evidence : [];
  const byId = new Map<string, RevisionAuthorityEvidence>();
  for (const evidence of authorities) {
    if (!evidence || !nonempty(evidence.evidence_id) || !nonempty(evidence.locator) || !digest(evidence.source_sha256) || !nonempty(evidence.observed_value) || !nonempty(evidence.producer) || evidence.verification_state !== 'observed') {
      issues.push({ code: 'revision-authority-evidence-invalid', message: 'Authority evidence is not independently observed', locator: evidence?.evidence_id ?? 'authority_evidence' });
      continue;
    }
    if (byId.has(evidence.evidence_id)) issues.push({ code: 'duplicate-authority-evidence', message: 'Authority evidence id is repeated', locator: evidence.evidence_id });
    byId.set(evidence.evidence_id, evidence);
  }
  const claims = Array.isArray(input.coverage_claims) ? input.coverage_claims : [];
  const claimKeys = new Set<string>();
  const expectedArtifacts = new Map<string, string>();
  if (digest(input.manifest_sha256)) expectedArtifacts.set(`manifest:${input.manifest_path}`, input.manifest_sha256.toLowerCase());
  if (digest(input.inventory_sha256)) expectedArtifacts.set('inventory:inventory', input.inventory_sha256.toLowerCase());
  for (const binding of input.bindings) {
    const sourceDigest = binding.source_sha256 ?? binding.observation?.source?.sha256;
    if (digest(sourceDigest)) {
      const kind = binding.doc_type === 'PCB' ? 'pcb-page' : 'schematic-page';
      expectedArtifacts.set(`binding:${binding.path}`, sourceDigest.toLowerCase());
      expectedArtifacts.set(`${kind}:${binding.path}`, sourceDigest.toLowerCase());
    }
  }
  const legacyEnet = input.enet?.bytes instanceof Uint8Array ? sha256(input.enet.bytes) : input.enet?.sha256;
  if (input.enet && digest(legacyEnet)) expectedArtifacts.set(`enet:${input.enet.path ?? 'enet'}`, legacyEnet.toLowerCase());
  expectedArtifacts.set(`project-scope:${scope?.project_uuid ?? 'project'}`, scope?.scope_digest?.toLowerCase() ?? '');
  expectedArtifacts.set(`page-scope:${scope?.page_uuid ?? 'page'}`, scope?.scope_digest?.toLowerCase() ?? '');
  if (scope?.board_uuid) expectedArtifacts.set(`board-scope:${scope.board_uuid}`, scope.scope_digest.toLowerCase());
  let revision: string | null = null;
  let authorityId: string | null = null;
  for (const claim of claims) {
    const key = `${claim?.artifact_kind}:${claim?.artifact_locator}`;
    const authority = byId.get(claim?.authority_evidence_id);
    const expectedDigest = expectedArtifacts.get(key);
    if (claimKeys.has(key)) {
      blockers.push({ code: 'revision-coverage-duplicate', message: 'Coverage claim is duplicated for one artifact', locator: key });
      continue;
    }
    if (!claim || !nonempty(claim.artifact_locator) || !digest(claim.artifact_sha256) || !nonempty(claim.revision) || claim.coverage !== 'complete' || !authority) {
      issues.push({ code: 'revision-coverage-invalid', message: 'Coverage must be complete and reference observed authority evidence', locator: key });
      continue;
    }
    if (expectedDigest === undefined) {
      issues.push({ code: 'revision-coverage-unknown-artifact', message: 'Coverage claim does not match an observed required artifact', locator: key });
      continue;
    }
    if (expectedDigest && claim.artifact_sha256.toLowerCase() !== expectedDigest) {
      blockers.push({ code: 'revision-coverage-digest-mismatch', message: 'Coverage digest differs from observed artifact digest', locator: key });
      continue;
    }
    if (revision === null) revision = claim.revision;
    if (authorityId === null) authorityId = claim.authority_evidence_id;
    if (revision !== claim.revision) blockers.push({ code: 'coverage-revision-conflict', message: 'Coverage claims disagree on revision', locator: key });
    if (authorityId !== claim.authority_evidence_id) blockers.push({ code: 'coverage-authority-conflict', message: 'Coverage claims disagree on authority evidence', locator: key });
    claimKeys.add(key);
  }  const required = [
    ['manifest', input.manifest_path], ['inventory', 'inventory'],
    ...input.bindings.flatMap(binding => [['binding', binding.path], [binding.doc_type === 'PCB' ? 'pcb-page' : 'schematic-page', binding.path]]),
    ...(input.enet ? [['enet', input.enet.path ?? 'enet']] : []),
    ['project-scope', scope?.project_uuid ?? 'project'], ['page-scope', scope?.page_uuid ?? 'page'],
    ...(scope?.board_uuid ? [['board-scope', scope.board_uuid]] : [])
  ];
  const missing = required.filter(([kind, locator]) => !claimKeys.has(`${kind}:${locator}`));
  if (missing.length) blockers.push({ code: 'revision-coverage-missing', message: 'Authority coverage does not cover every required artifact', locator: missing.map(([kind, locator]) => `${kind}:${locator}`).join(',') });
  const legacy = buildSourceRevisionWitness(input);
  // Caller-supplied JSON cannot authenticate its own authority. Until a trusted
  // host/source verifier produces a cryptographically or operationally bound
  // verification receipt, this offline builder must never grant A1 eligibility.
  const authorityAuthenticationAvailable = false;
  if (!authorityAuthenticationAvailable) blockers.push({ code: 'authority-evidence-authentication-unavailable', message: 'Authority evidence is structurally present but has no trusted verifier receipt', locator: authorityId ?? 'authority_evidence' });
  const eligible = authorityAuthenticationAvailable && blockers.length === 0 && issues.length === 0 && revision !== null && authorityId !== null && byId.get(authorityId)?.observed_value === revision && legacy.state !== 'blocked';
  return {
    ...legacy,
    schema_version: 2,
    state: eligible ? 'observed' : 'blocked',
    strict_gate: { eligible, revision, authority_evidence_id: authorityId, required_artifacts: required.length, covered_artifacts: claimKeys.size },
    blockers: [...legacy.blockers, ...blockers],
    issues: [...legacy.issues, ...issues],
    assessment: { ...legacy.assessment, engineering_verified: false, design_wide_coverage: eligible ? 'authority-attested' : 'unverified' }
  } as const;
}


/** A1 binding gate. Legacy bindHostExportReceipt remains diagnostic-only. */
export function bindStrictHostExportReceipt(witness: ReturnType<typeof buildStrictSourceRevisionWitness>, receipt: HostExportReceipt, expectedContext?: HostExportExpectedContext) {
  if (!witness?.strict_gate?.eligible) {
    return {
      schema_version: 1,
      kind: 'jlceda-strict-host-export-binding',
      state: 'blocked' as const,
      receipt: null,
      issues: [{ code: 'strict-revision-witness-ineligible', message: 'A1 requires an authenticated strict revision witness', locator: 'witness.strict_gate' }],
      assessment: { host_verification: 'not-run', electrical_verification: 'not-run', engineering_verified: false }
    };
  }
  // Strict v2 cannot be passed into the v1 binder: its schema is different,
  // and v1 binding does not authenticate the strict revision authority.
  return {
    schema_version: 1,
    kind: 'jlceda-strict-host-export-binding',
    state: 'blocked' as const,
    receipt: null,
    issues: [{ code: 'strict-binding-authenticator-unavailable', message: 'No trusted authority verifier is available to bind a strict host export receipt', locator: 'authority_evidence' }],
    assessment: { host_verification: 'not-run', electrical_verification: 'not-run', engineering_verified: false }
  } as const;
}
