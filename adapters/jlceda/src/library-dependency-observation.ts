import {createHash} from 'node:crypto';
import {types} from 'node:util';

export type DependencyResolutionState =
  | 'resolved'
  | 'ambiguous'
  | 'absent'
  | 'unsupported'
  | 'unknown'
  | 'conflict';

export type DependencyObservationState =
  | 'observed'
  | 'missing-reference'
  | 'empty-reference'
  | 'invalid-reference';

export interface DependencyLocator {
  source_path: string;
  source_sha256: string;
  document_id: string;
  document_type: string;
  field_path: string;
  atom_id?: string | null;
  line?: number | null;
  page?: number | null;
  coordinates?: unknown;
  [key: string]: unknown;
}

export interface DependencyNamespace {
  namespace_id: string;
  /** Declares whether identity covers a whole project, one source document, or a target library. */
  identity_scope?: 'complete-project' | 'single-source-document' | 'target-library';
  snapshot_id?: string | null;
  revision?: string | null;
  root_sha256?: string | null;
  [key: string]: unknown;
}

export interface DependencyTargetCandidate {
  // In-memory candidates and their identity/locator records use enumerable own
  // data fields; accessors and proxies are rejected before candidate reads.
  // Evidence entries remain unknown, with descriptor-only preflight before cloning.
  dependency_kind: string;
  namespace_id: string;
  snapshot_id?: string | null;
  revision?: string | null;
  root_sha256?: string | null;
  source_reference?: string | null;
  target_identity: {id: string; kind: string; [key: string]: unknown};
  target_locator?: unknown;
  evidence?: unknown[];
  [key: string]: unknown;
}

export interface DependencyInventoryCoverage {
  inventory_id?: string | null;
  target_namespace_id?: string | null;
  target_snapshot_id?: string | null;
  target_revision?: string | null;
  target_root_sha256?: string | null;
  enumeration_status?: 'complete' | 'partial' | 'failed' | 'unknown';
  complete?: boolean;
  truncated?: boolean;
  parser_status?: 'success' | 'partial' | 'failed' | 'unknown';
  supported_dependency_kinds?: string[];
  [key: string]: unknown;
}

export interface LibraryDependencyObservationInput {
  schema_version?: 1;
  kind?: 'jlceda-library-dependency-observation-input';
  source_snapshot: DependencyNamespace;
  owner: {id: string; kind: string; [key: string]: unknown};
  dependency_kind: string;
  relation: string;
  /** Omission, null, empty string and malformed values remain distinct. */
  raw_reference?: unknown;
  source_locator: DependencyLocator;
  target_namespace?: DependencyNamespace | null;
  /** Explicit candidates; a candidate is never treated as validated equivalence. */
  target_candidates?: DependencyTargetCandidate[];
  /** Only direct target-ID lookup can establish absence from a complete inventory. */
  reference_mode?: 'target_id' | 'source_id_mapping';
  coverage: DependencyInventoryCoverage;
  verification?: unknown;
}

export interface LibraryDependencyObservation {
  schema_version: 1;
  kind: 'jlceda-library-dependency-observation';
  observation_id: string;
  source_snapshot: DependencyNamespace;
  owner: LibraryDependencyObservationInput['owner'];
  dependency_kind: string;
  relation: string;
  observation_state: DependencyObservationState;
  raw_reference: unknown;
  source_locator: DependencyLocator;
  target_namespace: DependencyNamespace | null;
  resolution: {
    state: DependencyResolutionState;
    reference_mode: 'target_id' | 'source_id_mapping';
    target: DependencyTargetCandidate | null;
    candidates: DependencyTargetCandidate[];
    evidence: unknown[];
    reason: string;
  };
  coverage: DependencyInventoryCoverage & {absent_authorized: boolean};
  verification: {
    state: 'candidate-unreviewed';
    equivalence: 'not-verified';
    engineering_verified: false;
    caller_claim: unknown;
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const rejectNonJsonSerializable = (): never => {
  throw new Error('Dependency observation input must be JSON-serializable.');
};

const assertIdentityData = (value: unknown, visited = new Map<object, 'visiting' | 'visited'>()): void => {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return;
  if (types.isProxy(value)) rejectNonJsonSerializable();
  const state = visited.get(value);
  if (state === 'visiting') rejectNonJsonSerializable();
  if (state === 'visited') return;
  visited.set(value, 'visiting');
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined) throw new Error('Dependency observation input must be JSON-serializable.');
      if (!('value' in descriptor)) rejectNonJsonSerializable();
      assertIdentityData(descriptor.value, visited);
    }
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      for (const key of Object.keys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (descriptor === undefined) throw new Error('Dependency observation input must be JSON-serializable.');
        if (!('value' in descriptor)) rejectNonJsonSerializable();
        assertIdentityData(descriptor.value, visited);
      }
    }
  }
  visited.set(value, 'visited');
};

const assertCandidateData = (value: unknown, visited = new Set<object>()): void => {
  if (typeof value !== 'object' || value === null || visited.has(value)) return;
  if (types.isProxy(value)) rejectNonJsonSerializable();
  visited.add(value);
  if (Array.isArray(value) && Object.getPrototypeOf(value) !== Array.prototype) rejectNonJsonSerializable();
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (!('value' in descriptor)) rejectNonJsonSerializable();
    if (Array.isArray(value) && key !== 'length' &&
        (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key) || !descriptor.enumerable)) {
      rejectNonJsonSerializable();
    }
    assertCandidateData(descriptor.value, visited);
  }
};

const assertCandidateRecord = (value: unknown, fields: string[]): void => {
  if (!isObject(value)) return;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) rejectNonJsonSerializable();
  for (const field of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    if (descriptor === undefined ? field in value : !descriptor.enumerable) rejectNonJsonSerializable();
  }
};

const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let index = 0; index < value.length; index++) {
      if (!Object.hasOwn(value, index)) {
        rejectNonJsonSerializable();
      }
      items.push(stableJson(value[index]));
    }
    return `[${items.join(',')}]`;
  }
  if (isObject(value)) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      rejectNonJsonSerializable();
    }
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    rejectNonJsonSerializable();
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) rejectNonJsonSerializable();
  return encoded;
};

const clone = <T>(value: T): T => structuredClone(value);
const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

function observationState(input: LibraryDependencyObservationInput): DependencyObservationState {
  if (!Object.hasOwn(input, 'raw_reference')) return 'missing-reference';
  if (input.raw_reference === '') return 'empty-reference';
  if (!nonEmptyString(input.raw_reference)) return 'invalid-reference';
  return 'observed';
}

function inventoryIsCompleteFor(input: LibraryDependencyObservationInput): boolean {
  const coverage = input.coverage;
  const targetNamespace = input.target_namespace;
  return Boolean(
    targetNamespace && nonEmptyString(targetNamespace.namespace_id) &&
    coverage.target_namespace_id === targetNamespace.namespace_id &&
    nonEmptyString(coverage.inventory_id) &&
    nonEmptyString(targetNamespace.snapshot_id) && nonEmptyString(targetNamespace.revision) &&
    nonEmptyString(targetNamespace.root_sha256) && /^[a-f0-9]{64}$/i.test(targetNamespace.root_sha256) &&
    coverage.target_snapshot_id === targetNamespace.snapshot_id &&
    coverage.target_revision === targetNamespace.revision &&
    coverage.target_root_sha256 === targetNamespace.root_sha256 &&
    coverage.enumeration_status === 'complete' && coverage.complete === true &&
    coverage.truncated === false && coverage.parser_status === 'success' &&
    Array.isArray(coverage.supported_dependency_kinds) &&
    Array.prototype.includes.call(coverage.supported_dependency_kinds, input.dependency_kind)
  );
}

/**
 * Compile one caller-provided dependency observation into a conservative,
 * machine-readable record. This is a pure function: it performs no EDA or I/O.
 */
export function compileLibraryDependencyObservation(
  input: LibraryDependencyObservationInput
): LibraryDependencyObservation {
  if (types.isProxy(input)) rejectNonJsonSerializable();
  if (isObject(input)) {
    for (const key of [
      'source_snapshot', 'owner', 'dependency_kind', 'relation', 'raw_reference',
      'source_locator', 'target_namespace', 'reference_mode', 'coverage', 'target_candidates',
      'verification',
    ]) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (descriptor === undefined) {
        for (let prototype = Object.getPrototypeOf(input); prototype !== null; prototype = Object.getPrototypeOf(prototype)) {
          if (types.isProxy(prototype)) rejectNonJsonSerializable();
          if (Object.getOwnPropertyDescriptor(prototype, key) !== undefined) rejectNonJsonSerializable();
        }
      } else {
        if (!('value' in descriptor)) rejectNonJsonSerializable();
        if (key === 'target_candidates') {
          if (!descriptor.enumerable) rejectNonJsonSerializable();
          assertCandidateData(descriptor.value);
        } else if (key === 'verification') {
          if (types.isProxy(descriptor.value)) rejectNonJsonSerializable();
        }
        else assertIdentityData(descriptor.value);
      }
    }
  }
  if (!isObject(input) || !isObject(input.source_snapshot) || !isObject(input.owner) ||
      !isObject(input.source_locator) || !isObject(input.coverage) ||
      !nonEmptyString(input.dependency_kind) || !nonEmptyString(input.relation)) {
    throw new Error('Source snapshot, owner, dependency kind, relation, locator and coverage are required.');
  }
  for (const field of ['schema_version', 'kind']) {
    const descriptor = Object.getOwnPropertyDescriptor(input, field);
    if (descriptor !== undefined && !('value' in descriptor)) rejectNonJsonSerializable();
  }
  const verificationDescriptor = Object.getOwnPropertyDescriptor(input, 'verification');
  if (verificationDescriptor?.enumerable === false) {
    rejectNonJsonSerializable();
  }
  if ((Object.hasOwn(input, 'schema_version') && input.schema_version !== 1) ||
      (Object.hasOwn(input, 'kind') && input.kind !== 'jlceda-library-dependency-observation-input')) {
    throw new Error('Unsupported dependency observation input schema version or kind.');
  }
  for (const field of ['namespace_id', 'snapshot_id', 'revision', 'root_sha256']) {
    const descriptor = Object.getOwnPropertyDescriptor(input.source_snapshot, field);
    if (descriptor?.enumerable === false) rejectNonJsonSerializable();
  }
  for (const field of ['source_path', 'source_sha256', 'document_id', 'document_type', 'field_path']) {
    const descriptor = Object.getOwnPropertyDescriptor(input.source_locator, field);
    if (descriptor?.enumerable === false) rejectNonJsonSerializable();
  }
  for (const field of ['id', 'kind']) {
    const descriptor = Object.getOwnPropertyDescriptor(input.owner, field);
    if (descriptor?.enumerable === false) rejectNonJsonSerializable();
  }
  for (const field of [
    'inventory_id', 'target_namespace_id', 'target_snapshot_id', 'target_revision',
    'target_root_sha256', 'enumeration_status', 'complete', 'truncated',
    'parser_status', 'supported_dependency_kinds',
  ]) {
    const descriptor = Object.getOwnPropertyDescriptor(input.coverage, field);
    if (descriptor?.enumerable === false) rejectNonJsonSerializable();
  }
  const declaredKinds = Object.getOwnPropertyDescriptor(input.coverage, 'supported_dependency_kinds')?.value;
  if (Array.isArray(declaredKinds)) {
    for (let index = 0; index < declaredKinds.length; index++) {
      if (Object.getOwnPropertyDescriptor(declaredKinds, String(index))?.enumerable === false) {
        rejectNonJsonSerializable();
      }
    }
  }
  if (!nonEmptyString(input.owner.id) || !nonEmptyString(input.owner.kind) ||
      !nonEmptyString(input.source_snapshot.namespace_id) || !nonEmptyString(input.source_snapshot.snapshot_id) ||
      !nonEmptyString(input.source_snapshot.revision) || !nonEmptyString(input.source_snapshot.root_sha256) ||
      !/^[a-f0-9]{64}$/i.test(input.source_snapshot.root_sha256) ||
      !nonEmptyString(input.source_locator.source_path) ||
      !nonEmptyString(input.source_locator.source_sha256) || !/^[a-f0-9]{64}$/i.test(input.source_locator.source_sha256) ||
      !nonEmptyString(input.source_locator.document_id) ||
      !nonEmptyString(input.source_locator.document_type) ||
      !nonEmptyString(input.source_locator.field_path)) {
    throw new Error('Owner, source snapshot and source locator identities must be explicit.');
  }
  const targetNamespace = input.target_namespace;
  if (targetNamespace !== undefined && targetNamespace !== null) {
    for (const field of ['namespace_id', 'snapshot_id', 'revision', 'root_sha256']) {
      const descriptor = Object.getOwnPropertyDescriptor(targetNamespace, field);
      if (descriptor?.enumerable === false) rejectNonJsonSerializable();
    }
    if (!nonEmptyString(targetNamespace.namespace_id)) {
      throw new Error('Target namespace identity must be explicit when supplied.');
    }
  }
  const mode = input.reference_mode === undefined ? 'target_id' : input.reference_mode;
  if (mode !== 'target_id' && mode !== 'source_id_mapping') throw new Error('Unsupported dependency reference mode.');
  const candidates = input.target_candidates === undefined ? [] : input.target_candidates;
  if (Array.isArray(candidates)) {
    for (let index = 0; index < candidates.length; index++) {
      if (!Object.hasOwn(candidates, index)) {
        throw new Error('Target candidates must carry explicit kind, namespace and identity.');
      }
      const candidate = candidates[index];
      assertCandidateRecord(candidate, [
        'dependency_kind', 'namespace_id', 'snapshot_id', 'revision', 'root_sha256',
        'source_reference', 'target_identity', 'target_locator', 'evidence',
      ]);
      if (isObject(candidate)) {
        assertCandidateRecord(candidate.target_identity, ['id', 'kind']);
        assertCandidateRecord(candidate.target_locator, ['document_id', 'document_type']);
      }
    }
  }
  if (!Array.isArray(candidates) || Array.from(candidates).some(candidate =>
    !isObject(candidate) || !nonEmptyString(candidate.dependency_kind) ||
    !nonEmptyString(candidate.namespace_id) || !isObject(candidate.target_identity) ||
    !nonEmptyString(candidate.target_identity.id) || !nonEmptyString(candidate.target_identity.kind))) {
    throw new Error('Target candidates must carry explicit kind, namespace and identity.');
  }
  if (candidates.some(candidate => candidate.evidence !== undefined && !Array.isArray(candidate.evidence))) {
    throw new Error('Target candidate evidence must be an array when supplied.');
  }
  for (const {evidence} of candidates) {
    if (evidence === undefined) continue;
    for (let index = 0; index < evidence.length; index++) {
      if (!Object.hasOwn(evidence, index)) {
        throw new Error('Target candidate evidence arrays must not contain missing slots.');
      }
    }
  }

  const obsState = observationState(input);
  const reference = input.raw_reference;
  const supported = Array.isArray(input.coverage.supported_dependency_kinds) &&
    Array.prototype.includes.call(input.coverage.supported_dependency_kinds, input.dependency_kind);
  const namespaceMatches = Boolean(input.target_namespace &&
    input.coverage.target_namespace_id === input.target_namespace.namespace_id);
  const referenceCandidates = candidates.filter(candidate => mode === 'target_id'
    ? candidate.target_identity.id === input.raw_reference
    : candidate.source_reference === input.raw_reference);
  const matchingReferences = referenceCandidates.filter(candidate =>
    candidate.namespace_id === input.target_namespace?.namespace_id);
  const hasStaleCandidate = matchingReferences.some(candidate =>
    (nonEmptyString(candidate.snapshot_id) && candidate.snapshot_id !== input.target_namespace?.snapshot_id) ||
    (nonEmptyString(candidate.revision) && candidate.revision !== input.target_namespace?.revision) ||
    (nonEmptyString(candidate.root_sha256) && candidate.root_sha256 !== input.target_namespace?.root_sha256) ||
    (nonEmptyString(candidate.snapshot_id) && nonEmptyString(input.coverage.target_snapshot_id) && candidate.snapshot_id !== input.coverage.target_snapshot_id) ||
    (nonEmptyString(candidate.revision) && nonEmptyString(input.coverage.target_revision) && candidate.revision !== input.coverage.target_revision) ||
    (nonEmptyString(candidate.root_sha256) && nonEmptyString(input.coverage.target_root_sha256) && candidate.root_sha256 !== input.coverage.target_root_sha256));
  const hasUnboundCandidate = matchingReferences.some(candidate =>
    !nonEmptyString(candidate.snapshot_id) || !nonEmptyString(candidate.revision) ||
    !nonEmptyString(candidate.root_sha256) || !/^[a-f0-9]{64}$/i.test(candidate.root_sha256) ||
    !nonEmptyString(input.target_namespace?.snapshot_id) || !nonEmptyString(input.target_namespace?.revision) ||
    !nonEmptyString(input.target_namespace?.root_sha256) ||
    !nonEmptyString(input.coverage.target_snapshot_id) || !nonEmptyString(input.coverage.target_revision) ||
    !nonEmptyString(input.coverage.target_root_sha256));
  let state: DependencyResolutionState;
  let reason: string;

  if (!supported) {
    state = 'unsupported';
    reason = 'Dependency kind is outside the declared parser and inventory coverage.';
  } else if (obsState !== 'observed' || !namespaceMatches) {
    state = 'unknown';
    reason = obsState !== 'observed'
      ? 'A usable reference was not observed at the source locator.'
      : 'Target namespace is missing or does not match the declared inventory.';
  } else {
    if (hasStaleCandidate) {
      state = 'conflict';
      reason = 'A matching target candidate conflicts with the target namespace or inventory coverage snapshot, revision or root digest.';
    } else if (hasUnboundCandidate) {
      state = 'unknown';
      reason = 'A matching target candidate or inventory coverage lacks snapshot, revision or root-digest binding.';
    } else if (matchingReferences.some(candidate => candidate.dependency_kind !== input.dependency_kind ||
        candidate.target_identity.kind !== input.dependency_kind)) {
      state = 'conflict';
      reason = 'A matching target identity or candidate declares a different dependency kind.';
    } else if (matchingReferences.length > 1) {
      state = 'ambiguous';
      reason = 'More than one target candidate matches the reference.';
    } else if (matchingReferences.length === 1) {
      const candidate = matchingReferences[0]!;
      const documentKind = ['DEVICE', 'SYMBOL', 'FOOTPRINT'].includes(candidate.dependency_kind);
      const locator = isObject(candidate.target_locator) ? candidate.target_locator : undefined;
      const locatedId = locator?.document_id;
      const locatedType = locator?.document_type;
      if (documentKind &&
          ((nonEmptyString(locatedId) && locatedId !== candidate.target_identity.id) ||
           (nonEmptyString(locatedType) && locatedType !== candidate.target_identity.kind))) {
        state = 'conflict';
        reason = 'The target document locator conflicts with its declared identity or kind.';
      } else if (documentKind && (!nonEmptyString(locatedId) || !nonEmptyString(locatedType))) {
        state = 'unknown';
        reason = 'A complete target document locator was not supplied.';
      } else if (!inventoryIsCompleteFor(input)) {
        state = 'unknown';
        reason = 'A matching row was observed without explicitly identified, complete, successful target inventory coverage.';
      } else {
        state = 'resolved';
        reason = 'One target candidate matches within the declared target namespace.';
      }
    } else if (mode === 'target_id' && inventoryIsCompleteFor(input)) {
      state = 'absent';
      reason = 'The exact target ID was not found in a complete, successful inventory covering this dependency kind.';
    } else {
      state = 'unknown';
      reason = mode === 'source_id_mapping'
        ? 'No explicit source-to-target mapping was observed; this does not establish target absence.'
        : 'No matching target was observed and inventory completeness is not proven.';
    }
  }

  const identity = {
    source_snapshot: input.source_snapshot,
    owner: input.owner,
    dependency_kind: input.dependency_kind,
    relation: input.relation,
    ...(Object.hasOwn(input, 'raw_reference') ? {raw_reference: input.raw_reference} : {}),
    source_locator: input.source_locator,
    target_namespace: input.target_namespace ?? null,
    reference_mode: mode,
  };
  const observationId = `depobs-${createHash('sha256').update(stableJson(identity)).digest('hex')}`;
  return {
    schema_version: 1,
    kind: 'jlceda-library-dependency-observation',
    observation_id: observationId,
    source_snapshot: clone(input.source_snapshot),
    owner: clone(input.owner),
    dependency_kind: input.dependency_kind,
    relation: input.relation,
    observation_state: obsState,
    raw_reference: Object.hasOwn(input, 'raw_reference') ? clone(input.raw_reference) : null,
    source_locator: clone(input.source_locator),
    target_namespace: input.target_namespace ? clone(input.target_namespace) : null,
    resolution: {
      state,
      reference_mode: mode,
      target: state === 'resolved' && matchingReferences.length === 1 ? clone(matchingReferences[0]!) : null,
      candidates: clone(referenceCandidates),
      evidence: clone(referenceCandidates.flatMap(candidate => candidate.evidence ?? [])),
      reason,
    },
    coverage: {...clone(input.coverage), absent_authorized: state === 'absent'},
    verification: {
      state: 'candidate-unreviewed',
      equivalence: 'not-verified',
      engineering_verified: false,
      caller_claim: input.verification === undefined ? null : clone(input.verification),
    },
  };
}
