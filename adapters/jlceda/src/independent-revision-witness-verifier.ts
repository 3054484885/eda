import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { safeSegment } from './folder-manifest.js';

export type IndependentStatus = 'verified' | 'unknown' | 'conflict' | 'unsupported' | 'failed';
export type IndependentGateState = 'verified' | 'blocked';

export interface RevisionAuthorityObservation {
  evidence_id: string;
  run_id: string;
  snapshot_id: string;
  project_uuid: string;
  root_sha256: string;
  authority: 'source-commit' | 'project-revision' | 'host-readback';
  observed_value: string;
  locator: string;
  verification_state: 'observed' | 'blocked' | 'unknown';
}

export interface RevisionArtifactObservation {
  kind: 'manifest' | 'inventory' | 'schematic-page' | 'pcb-page' | 'binding' | 'enet' | 'project-scope' | 'page-scope' | 'board-scope';
  locator: string;
  bytes: number;
  sha256: string;
  revision: string;
  run_id: string;
  snapshot_id: string;
  project_uuid: string;
  root_sha256: string;
  authority_evidence_id: string;
  coverage: 'complete' | 'partial' | 'unknown';
}

export interface RevisionRunContext {
  run_id: string;
  snapshot_id: string;
  project_uuid: string;
  root_sha256: string;
  host_session_id?: string;
  renderer_id?: string;
  invocation_id?: string;
  process_identity?: string;
}

export interface IndependentRevisionWitnessInput {
  snapshot: {
    snapshot_id: string;
    project_uuid: string;
    root_sha256: string;
    inventory_sha256: string;
    inventory: Array<{ path: string; bytes: number; sha256: string }>;
  };
  authority: RevisionAuthorityObservation[];
  artifacts: RevisionArtifactObservation[];
  runs: RevisionRunContext[];
  expected_run_id: string;
  expected_revision?: string;
}

export type AuthorityVerification =
  | { status: Exclude<IndependentStatus, 'verified'>; reason: string }
  | { status: 'verified'; reason: string; inventory_sha256: string; artifacts: readonly RevisionArtifactObservation[] };

export interface AuthorityVerifier {
  /** Independently retrieve the inventory digest and all artifacts covered by this evidence ID. */
  verify(observation: RevisionAuthorityObservation, context: RevisionRunContext): AuthorityVerification;
}

export interface IndependentRevisionWitnessResult {
  schema_version: 1;
  kind: 'jlceda-independent-revision-witness-verification';
  state: IndependentGateState;
  statuses: Record<string, IndependentStatus>;
  revision: string | null;
  authority_evidence_id: string | null;
  blockers: string[];
  unknowns: string[];
  checks: Record<string, boolean>;
}

// A single-page M4.1 witness needs all four roles. Wider coverage is checked
// by the source closure gate, not inferred from these minimum artifact kinds.
const ARTIFACT_KINDS = new Set<RevisionArtifactObservation['kind']>([
  'manifest', 'inventory', 'schematic-page', 'pcb-page', 'binding', 'enet', 'project-scope', 'page-scope', 'board-scope'
]);
const REQUIRED_ARTIFACT_KINDS = ['manifest', 'schematic-page', 'pcb-page', 'enet'] as const;

const SHA256 = /^[0-9a-f]{64}$/i;
const stableDigest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validSha = (value: unknown): value is string => typeof value === 'string' && SHA256.test(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const ordinal = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;
const revisionAuthorities = new Set<unknown>(['source-commit', 'project-revision', 'host-readback']);

function projectPathKey(path: string): string | null {
  try {
    path.split('/').forEach(safeSegment);
  } catch {
    return null;
  }
  return path.toLowerCase();
}

function verifyCoverage(verifier: AuthorityVerifier, authority: RevisionAuthorityObservation, run: RevisionRunContext,
  inventoryDigest: string, claimed: ReadonlyMap<string, RevisionArtifactObservation>) {
  let receipt: AuthorityVerification;
  try {
    receipt = verifier.verify({...authority}, {...run});
  } catch {
    return { status: 'failed', reason: 'authority verifier failed' } as const;
  }
  if (!receipt || !nonempty(receipt.status)) return { status: 'failed', reason: 'invalid verifier result' } as const;
  if (receipt.status !== 'verified') return receipt;
  if (!validSha(receipt.inventory_sha256) || !Array.isArray(receipt.artifacts)) {
    return { status: 'unknown', reason: 'verifier did not supply inventory and artifact observations' } as const;
  }
  if (receipt.inventory_sha256 !== inventoryDigest) {
    return { status: 'conflict', reason: 'verifier inventory digest mismatch' } as const;
  }
  // Delete each match so a repeated observation cannot replace a missing one.
  const remaining = new Map(claimed);
  for (const observed of receipt.artifacts) {
    if (!nonempty(observed?.kind) || !nonempty(observed.locator)) {
      return { status: 'failed', reason: 'invalid verifier artifact' } as const;
    }
    const key = `${observed.kind}:${observed.locator}`;
    if (!remaining.has(key) || !isDeepStrictEqual(remaining.get(key), observed)) {
      return { status: 'conflict', reason: `verifier artifact mismatch or duplicate: ${key}` } as const;
    }
    remaining.delete(key);
  }
  if (remaining.size) return { status: 'conflict', reason: 'verifier artifact set incomplete' } as const;
  return receipt;
}

/**
 * Independent A1.2 verifier port. It recomputes structural bindings and calls
 * an explicitly supplied trusted authority verifier. Without that port the
 * authority check remains unknown and the aggregate gate is blocked.
 */
export function verifyIndependentRevisionWitness(input: IndependentRevisionWitnessInput, verifier?: AuthorityVerifier): IndependentRevisionWitnessResult {
  const blockers: string[] = [];
  const unknowns: string[] = [];
  const statuses: Record<string, IndependentStatus> = {};
  const checks = { snapshot: false, inventory: false, artifacts: false, authority: false, run: false, revision: false };
  if (!input || !input.snapshot || !Array.isArray(input.snapshot.inventory) || !Array.isArray(input.authority) || !Array.isArray(input.artifacts) || !Array.isArray(input.runs)) {
    return { schema_version: 1, kind: 'jlceda-independent-revision-witness-verification', state: 'blocked', statuses: { input: 'failed' }, revision: null, authority_evidence_id: null, blockers: ['malformed input'], unknowns: [], checks };
  }
  const snap = input.snapshot;
  if (!nonempty(snap.snapshot_id) || !nonempty(snap.project_uuid) || !validSha(snap.root_sha256) || !validSha(snap.inventory_sha256)) {
    blockers.push('snapshot identity or digest is invalid'); statuses.snapshot = 'failed';
  } else {
    statuses.snapshot = 'verified'; checks.snapshot = true;
  }

  const inventoryByPath = new Map<string, typeof snap.inventory[number]>();
  const invalidInventoryRow = snap.inventory.some(row => {
    const path = nonempty(row?.path) ? projectPathKey(row.path) : null;
    if (path === null || inventoryByPath.has(path) || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || !validSha(row.sha256)) return true;
    inventoryByPath.set(path, row);
    return false;
  });
  if (invalidInventoryRow) {
    blockers.push('inventory contains invalid or duplicate row'); statuses.inventory = 'failed';
  } else {
    // Match source-project's UTF-16 path ordering independent of locale.
    const inventoryDigest = stableDigest(snap.inventory.map(row => ({ path: row.path, bytes: row.bytes, sha256: row.sha256 })).sort((a, b) => ordinal(a.path, b.path)));
    if (!validSha(snap.inventory_sha256) || inventoryDigest !== snap.inventory_sha256.toLowerCase()) {
      blockers.push('inventory digest mismatch'); statuses.inventory = 'conflict';
    } else {
      statuses.inventory = 'verified'; checks.inventory = true;
    }
  }

  const matchingRuns = input.runs.filter(candidate => candidate?.run_id === input.expected_run_id);
  const run = matchingRuns.length === 1 ? matchingRuns[0] : undefined;
  if (input.runs.some(candidate => !nonempty(candidate?.run_id))) {
    blockers.push('run observation identity is invalid');
  }
  if (!run || run.snapshot_id !== snap.snapshot_id || run.project_uuid !== snap.project_uuid || !validSha(run.root_sha256) || !validSha(snap.root_sha256) || run.root_sha256.toLowerCase() !== snap.root_sha256.toLowerCase()) {
    blockers.push('expected run is missing, ambiguous, or not bound to snapshot/project/root'); statuses.run = 'conflict';
  } else {
    statuses.run = 'verified'; checks.run = true;
  }

  const authorityById = new Map<string, RevisionAuthorityObservation>();
  const rejectedAuthority = new Map<string, {status: IndependentStatus; reason: string}>();
  for (const authority of input.authority) {
    if (!nonempty(authority?.evidence_id) || !nonempty(authority.observed_value) || !nonempty(authority.locator)) {
      blockers.push('authority observation identity or locator is invalid');
      continue;
    }
    const id = authority.evidence_id;
    if (authorityById.has(id) || rejectedAuthority.has(id)) {
      const reason = `duplicate authority evidence ${id}`;
      blockers.push(reason);
      authorityById.delete(id);
      rejectedAuthority.set(id, {status: 'conflict', reason});
      continue;
    }
    if (!nonempty(authority.run_id) || !nonempty(authority.snapshot_id) || !nonempty(authority.project_uuid) || !validSha(authority.root_sha256)) {
      const reason = `authority evidence ${id} has invalid run/snapshot/project/root binding`;
      blockers.push(reason);
      rejectedAuthority.set(id, {status: 'failed', reason});
      continue;
    }
    if (!run || !validSha(snap.root_sha256) || authority.run_id !== run.run_id || authority.snapshot_id !== snap.snapshot_id || authority.project_uuid !== snap.project_uuid || authority.root_sha256.toLowerCase() !== snap.root_sha256.toLowerCase()) {
      const reason = `authority evidence ${id} binding identity mismatch`;
      blockers.push(reason);
      rejectedAuthority.set(id, {status: 'conflict', reason});
      continue;
    }
    const recognized = revisionAuthorities.has(authority.authority);
    if (!recognized || authority.verification_state !== 'observed') {
      const status = recognized ? 'unknown' : 'unsupported';
      const reason = `authority evidence ${id} is ${recognized ? 'not observed' : 'an unsupported authority kind'}`;
      blockers.push(reason);
      rejectedAuthority.set(id, {status, reason});
      continue;
    }
    authorityById.set(authority.evidence_id, authority);
  }

  const revisions = new Set<string>();
  const byAuthority = new Map<string, Map<string, RevisionArtifactObservation>>();
  let selectedAuthority: string | null = null;
  const artifactKeys = new Set<string>();
  const requiredFiles = new Map<string, string>();
  const observedKinds = new Set<RevisionArtifactObservation["kind"]>();
  for (const [index, artifact] of input.artifacts.entries()) {
    if (!artifact || typeof artifact.kind !== 'string' || !ARTIFACT_KINDS.has(artifact.kind as RevisionArtifactObservation['kind']) || !nonempty(artifact.locator)) {
      blockers.push(`invalid artifact observation at index ${index}`);
      if (artifact && nonempty(artifact.kind) && nonempty(artifact.locator)) statuses[`${artifact.kind}:${artifact.locator}`] = 'failed';
      continue;
    }
    const key = `${artifact.kind}:${artifact.locator}`;
    if (artifactKeys.has(key)) {
      blockers.push(`duplicate artifact observation for ${key}`); statuses[key] = 'conflict'; continue;
    }
    artifactKeys.add(key);
    observedKinds.add(artifact.kind);
    const authority = authorityById.get(artifact.authority_evidence_id);
    const group = byAuthority.get(artifact.authority_evidence_id) ?? new Map<string, RevisionArtifactObservation>();
    group.set(key, artifact);
    byAuthority.set(artifact.authority_evidence_id, group);
    if (!authority) { blockers.push(`missing authority for ${key}`); statuses[key] = 'unknown'; unknowns.push(key); continue; }
    if (!nonempty(artifact.locator) || artifact.coverage !== 'complete') { unknowns.push(`${key}:incomplete-coverage`); statuses[key] = 'unknown'; continue; }
    if (!validSha(artifact.sha256) || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < (artifact.kind === 'enet' ? 1 : 0) || !nonempty(artifact.revision)) { blockers.push(`invalid artifact ${key}`); statuses[key] = 'failed'; continue; }
    if (!nonempty(artifact.run_id) || !nonempty(artifact.snapshot_id) || !nonempty(artifact.project_uuid) || !validSha(artifact.root_sha256)) { blockers.push(`invalid artifact binding identity for ${key}`); statuses[key] = 'failed'; continue; }
    if (!run || artifact.run_id !== run.run_id || artifact.snapshot_id !== snap.snapshot_id || artifact.project_uuid !== snap.project_uuid || !validSha(snap.root_sha256) || !validSha(artifact.root_sha256) || artifact.root_sha256.toLowerCase() !== snap.root_sha256.toLowerCase()) { blockers.push(`artifact binding identity mismatch for ${key}`); statuses[key] = 'conflict'; continue; }
    if (REQUIRED_ARTIFACT_KINDS.some(kind => kind === artifact.kind)) {
      const path = projectPathKey(artifact.locator);
      if (path === null) {
        blockers.push(`invalid required artifact path for ${key}`); statuses[key] = 'failed'; continue;
      }
      const previous = requiredFiles.get(path);
      if (previous !== undefined) {
        blockers.push(`required artifact path shared by ${previous} and ${key}`);
        statuses[previous] = statuses[key] = 'conflict';
        continue;
      }
      requiredFiles.set(path, key);
      const sourceFile = inventoryByPath.get(path);
      if (artifact.kind === 'enet') {
        if (sourceFile) { blockers.push(`ENET path overlaps the snapshot inventory for ${key}`); statuses[key] = 'conflict'; continue; }
      } else if (!sourceFile || sourceFile.path !== artifact.locator || sourceFile.bytes !== artifact.bytes || sourceFile.sha256.toLowerCase() !== artifact.sha256.toLowerCase()) {
        blockers.push(`source artifact does not match snapshot inventory for ${key}`); statuses[key] = 'conflict'; continue;
      }
    }
    if (artifact.revision !== authority.observed_value) { blockers.push(`revision conflict for ${key}`); statuses[key] = 'conflict'; continue; }
    revisions.add(artifact.revision); selectedAuthority ??= authority.evidence_id; statuses[key] = 'verified';
  }
  if (revisions.size !== 1) { blockers.push('required artifacts do not share one revision'); statuses.revision = revisions.size === 0 ? 'unknown' : 'conflict'; }
  else if (input.expected_revision !== undefined && input.expected_revision !== [...revisions][0]) { blockers.push('expected revision does not match observed artifacts'); statuses.revision = 'conflict'; }
  else { statuses.revision = 'verified'; checks.revision = true; }

  if (!verifier || !run || byAuthority.size === 0) {
    unknowns.push('trusted authority verifier unavailable'); statuses.authority = 'unknown';
  } else {
    const outcomes = new Map<string, { status: IndependentStatus; reason: string }>();
    for (const [evidenceId, claimed] of byAuthority) {
      const authority = authorityById.get(evidenceId);
      const outcome = authority ? verifyCoverage(verifier, authority, run, snap.inventory_sha256, claimed)
        : rejectedAuthority.get(evidenceId) ?? { status: 'unknown' as const, reason: 'authority observation unavailable' };
      outcomes.set(evidenceId, outcome);
      statuses[`authority:${evidenceId}`] = outcome.status;
      if (outcome.status !== 'verified') {
        blockers.push(`authority verification ${outcome.status}: ${outcome.reason}`);
        if (outcome.status === 'unknown') unknowns.push(outcome.reason);
      }
    }
    if ([...outcomes.values()].every(outcome => outcome.status === 'verified')) { statuses.authority = 'verified'; checks.authority = true; }
    else statuses.authority = [...outcomes.values()].some(outcome => outcome.status === 'conflict') ? 'conflict' : 'unknown';
  }
  const missingKinds = REQUIRED_ARTIFACT_KINDS.filter(kind => !observedKinds.has(kind));
  for (const kind of missingKinds) {
    const key = `required-artifact:${kind}`;
    statuses[key] = 'unknown';
    blockers.push(`missing required artifact kind: ${kind}`);
    unknowns.push(key);
  }
  checks.artifacts = missingKinds.length === 0 && input.artifacts.every(artifact => artifact && statuses[`${artifact.kind}:${artifact.locator}`] === 'verified');
  const allChecks = Object.values(checks).every(Boolean);
  return { schema_version: 1, kind: 'jlceda-independent-revision-witness-verification', state: allChecks && blockers.length === 0 ? 'verified' : 'blocked', statuses, revision: revisions.size === 1 ? ([...revisions][0] ?? null) : null, authority_evidence_id: selectedAuthority, blockers, unknowns, checks };
}
