import { createHash } from 'node:crypto';

export type IndependentStatus = 'verified' | 'unknown' | 'conflict' | 'unsupported' | 'failed';
export type IndependentGateState = 'verified' | 'blocked';

export interface RevisionAuthorityObservation {
  evidence_id: string;
  authority: 'source-commit' | 'project-revision' | 'host-readback';
  observed_value: string;
  locator: string;
  verification_state: 'observed' | 'blocked' | 'unknown';
}

export type EnetSide = 'schematic' | 'pcb';

export interface RevisionArtifactObservation {
  enet_side?: EnetSide;
  document_uuid?: string;
  kind: 'manifest' | 'inventory' | 'schematic-page' | 'pcb-page' | 'binding' | 'enet' | 'project-scope' | 'page-scope' | 'board-scope';
  locator: string;
  bytes: number;
  sha256: string;
  revision: string;
  authority_evidence_id: string;
  coverage: 'complete' | 'partial' | 'unknown';
}

export interface RevisionRunContext {
  run_id: string;
  snapshot_id: string;
  project_uuid: string;
  host_session_id?: string;
  schematic_document_uuid?: string;
  pcb_document_uuid?: string;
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

export interface AuthorityVerifier {
  verify(observation: RevisionAuthorityObservation, context: RevisionRunContext): { status: IndependentStatus; reason: string };
}

/** Read from a supervisor-owned capture, not from a locator supplied by the report. */
export interface EnetCaptureReader {
  read(side: EnetSide, context: RevisionRunContext): {
    locator: string;
    file_identity: string;
    export_id: string;
    run_id: string;
    host_session_id: string;
    document_uuid: string;
    bytes: Uint8Array;
  } | undefined;
}

export interface IndependentRevisionWitnessResult {
  schema_version: 2;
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
const REQUIRED_ARTIFACT_KINDS = ['manifest', 'schematic-page', 'pcb-page', 'enet'] as const;

const SHA256 = /^[0-9a-f]{64}$/i;
const stableDigest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validSha = (value: unknown): value is string => typeof value === 'string' && SHA256.test(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const ordinal = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;
const revisionAuthorities = new Set<unknown>(['source-commit', 'project-revision', 'host-readback']);

/**
 * Independent A1.2 verifier port. It recomputes structural bindings and calls
 * an explicitly supplied trusted authority verifier. Without that port the
 * authority check remains unknown and the aggregate gate is blocked.
 */
export function verifyIndependentRevisionWitness(input: IndependentRevisionWitnessInput, verifier?: AuthorityVerifier, captureReader?: EnetCaptureReader): IndependentRevisionWitnessResult {
  const blockers: string[] = [];
  const unknowns: string[] = [];
  const statuses: Record<string, IndependentStatus> = {};
  const checks = { snapshot: false, inventory: false, artifacts: false, authority: false, run: false, revision: false, enet: false };
  if (!input || !input.snapshot || !Array.isArray(input.snapshot.inventory) || !Array.isArray(input.authority) || !Array.isArray(input.artifacts) || !Array.isArray(input.runs)) {
    return { schema_version: 2, kind: 'jlceda-independent-revision-witness-verification', state: 'blocked', statuses: { input: 'failed' }, revision: null, authority_evidence_id: null, blockers: ['malformed input'], unknowns: [], checks };
  }
  const snap = input.snapshot;
  if (!nonempty(snap.snapshot_id) || !nonempty(snap.project_uuid) || !validSha(snap.root_sha256) || !validSha(snap.inventory_sha256)) {
    blockers.push('snapshot identity or digest is invalid'); statuses.snapshot = 'failed';
  } else {
    statuses.snapshot = 'verified'; checks.snapshot = true;
  }

  const inventoryByPath = new Map<string, typeof snap.inventory[number]>();
  const invalidInventoryRow = snap.inventory.some(row => {
    if (!row || !nonempty(row.path) || inventoryByPath.has(row.path) || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || !validSha(row.sha256)) return true;
    inventoryByPath.set(row.path, row);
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
  if (!run || run.snapshot_id !== snap.snapshot_id || run.project_uuid !== snap.project_uuid) {
    blockers.push('expected run is missing, ambiguous, or not bound to snapshot/project'); statuses.run = 'conflict';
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
  const referencedAuthorityIds = new Set<string>();
  let selectedAuthority: string | null = null;
  const artifactKeys = new Set<string>();
  const observedKinds = new Set<RevisionArtifactObservation["kind"]>();
  for (const [index, artifact] of input.artifacts.entries()) {
    if (!artifact || !nonempty(artifact.kind) || !nonempty(artifact.locator)) {
      blockers.push(`invalid artifact observation at index ${index}`);
      continue;
    }
    const key = `${artifact.kind}:${artifact.locator}`;
    if (artifactKeys.has(key)) {
      blockers.push(`duplicate artifact observation for ${key}`); statuses[key] = 'conflict'; continue;
    }
    artifactKeys.add(key);
    observedKinds.add(artifact.kind);
    const authority = authorityById.get(artifact.authority_evidence_id);
    referencedAuthorityIds.add(artifact.authority_evidence_id);
    if (!authority) { blockers.push(`missing authority for ${key}`); statuses[key] = 'unknown'; unknowns.push(key); continue; }
    if (!nonempty(artifact.locator) || artifact.coverage !== 'complete') { unknowns.push(`${key}:incomplete-coverage`); statuses[key] = 'unknown'; continue; }
    if (!validSha(artifact.sha256) || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 || !nonempty(artifact.revision)) { blockers.push(`invalid artifact ${key}`); statuses[key] = 'failed'; continue; }
    if (artifact.kind === 'manifest' || artifact.kind === 'schematic-page' || artifact.kind === 'pcb-page') {
      const rule = artifact.kind === 'manifest' ? {suffix: '.eprj3', prefix: '', doc: undefined} : artifact.kind === 'schematic-page'
        ? {suffix: '.esch2', prefix: 'sch/', doc: run?.schematic_document_uuid}
        : {suffix: '.epcb2', prefix: 'pcb/', doc: run?.pcb_document_uuid};
      const path = artifact.locator;
      const pathSegments = path.split('/');
      const safePath = pathSegments.every(segment => segment && segment !== '.' && segment !== '..' &&
        !/[<>:"\\|?*\x00-\x1f\x7f]/u.test(segment) && !/[. ]$/u.test(segment));
      const rolePath = path.endsWith(rule.suffix) && (rule.prefix ? path.startsWith(rule.prefix) : pathSegments.length === 1);
      const roleDoc = artifact.kind === 'manifest' ? artifact.document_uuid === undefined :
        nonempty(rule.doc) && artifact.document_uuid === rule.doc;
      if (!safePath || !rolePath || !roleDoc || artifact.bytes === 0) {
        blockers.push(`source artifact has the wrong role path or active document binding for ${key}`);
        statuses[key] = 'conflict'; continue;
      }
      const sourceFile = inventoryByPath.get(path);
      if (!sourceFile || sourceFile.bytes !== artifact.bytes || sourceFile.sha256.toLowerCase() !== artifact.sha256.toLowerCase()) {
        blockers.push(`source artifact does not match snapshot inventory for ${key}`); statuses[key] = 'conflict'; continue;
      }
    }
    if (artifact.revision !== authority.observed_value) { blockers.push(`revision conflict for ${key}`); statuses[key] = 'conflict'; continue; }
    revisions.add(artifact.revision); selectedAuthority ??= authority.evidence_id; statuses[key] = 'verified';
  }
  if (revisions.size !== 1) { blockers.push('required artifacts do not share one revision'); statuses.revision = revisions.size === 0 ? 'unknown' : 'conflict'; }
  else if (input.expected_revision !== undefined && input.expected_revision !== [...revisions][0]) { blockers.push('expected revision does not match observed artifacts'); statuses.revision = 'conflict'; }
  else { statuses.revision = 'verified'; checks.revision = true; }

  if (!verifier || !run || referencedAuthorityIds.size === 0) {
    unknowns.push('trusted authority verifier unavailable'); statuses.authority = 'unknown';
  } else {
    const outcomes = new Map<string, { status: IndependentStatus; reason: string }>();
    for (const evidenceId of referencedAuthorityIds) {
      const authority = authorityById.get(evidenceId);
      const outcome = authority ? verifier.verify(authority, run) : rejectedAuthority.get(evidenceId) ?? { status: 'unknown' as const, reason: 'authority observation unavailable' };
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
  const exactSourceRoles = REQUIRED_ARTIFACT_KINDS.filter(kind => kind !== 'enet').every(kind => {
    const count = input.artifacts.filter(row => row?.kind === kind).length;
    if (count > 1) blockers.push(`multiple source artifacts for active role: ${kind}`);
    return count === 1;
  });
  checks.artifacts = exactSourceRoles && missingKinds.length === 0 && input.artifacts.every(artifact => artifact && statuses[`${artifact.kind}:${artifact.locator}`] === 'verified');
  const sides = ['schematic', 'pcb'] as const;
  const enets = input.artifacts.filter(artifact => artifact?.kind === 'enet');
  const pair = sides.map(side => enets.filter(artifact => artifact.enet_side === side));
  const [schematic, pcb] = pair.map(rows => rows.length === 1 ? rows[0] : undefined);
  if (enets.length !== 2 || !schematic || !pcb || schematic.locator === pcb.locator) {
    statuses.enet = 'conflict'; blockers.push('distinct schematic and PCB ENET observations are required');
  } else if (!checks.artifacts || schematic.bytes === 0 || pcb.bytes === 0) {
    statuses.enet = 'failed'; blockers.push('both ENET observations must be complete and nonempty');
  } else if (!captureReader || !run || !nonempty(run.host_session_id) || !nonempty(run.schematic_document_uuid) ||
      !nonempty(run.pcb_document_uuid) || run.schematic_document_uuid === run.pcb_document_uuid) {
    statuses.enet = 'unknown'; unknowns.push('independent ENET capture or run document identity unavailable');
  } else {
    try {
      const captures = sides.map(side => captureReader.read(side, run));
      const matches = captures.every((capture, i) => {
        const row = i === 0 ? schematic : pcb;
        const documentUuid = i === 0 ? run.schematic_document_uuid : run.pcb_document_uuid;
        return capture && capture.locator === row.locator && nonempty(capture.file_identity) && nonempty(capture.export_id) &&
          capture.run_id === run.run_id && capture.host_session_id === run.host_session_id && capture.document_uuid === documentUuid &&
          capture.bytes instanceof Uint8Array && capture.bytes.length === row.bytes &&
          createHash('sha256').update(capture.bytes).digest('hex') === row.sha256.toLowerCase();
      });
      if (matches && captures[0]!.file_identity !== captures[1]!.file_identity && captures[0]!.export_id !== captures[1]!.export_id) {
        statuses.enet = 'verified'; checks.enet = true;
      } else {
        statuses.enet = 'conflict'; blockers.push('independent ENET captures do not match distinct exports from this run');
      }
    } catch {
      statuses.enet = 'failed'; blockers.push('independent ENET capture reader failed');
    }
  }
  const allChecks = Object.values(checks).every(Boolean);
  return { schema_version: 2, kind: 'jlceda-independent-revision-witness-verification', state: allChecks && blockers.length === 0 ? 'verified' : 'blocked', statuses, revision: revisions.size === 1 ? ([...revisions][0] ?? null) : null, authority_evidence_id: selectedAuthority, blockers, unknowns, checks };
}
