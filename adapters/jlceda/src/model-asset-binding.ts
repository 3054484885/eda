import {createHash} from 'node:crypto';
import type {LibraryDependencyObservation} from './library-dependency-observation.js';

export interface ModelAssetNamespace {
  namespace_id: string;
  snapshot_id?: string | null;
  revision?: string | null;
}

export interface ModelAssetMapping {
  source_reference: unknown;
  target_namespace: ModelAssetNamespace;
  asset_id: string;
  relative_locator: string;
  expected_bytes?: number | null;
  expected_sha256?: string | null;
}

export interface FrozenModelAsset {
  target_namespace: ModelAssetNamespace;
  relative_locator: string;
  bytes: Uint8Array;
}

export interface ModelAssetBindingInput {
  observations: LibraryDependencyObservation[];
  target_namespace: ModelAssetNamespace;
  mappings: ModelAssetMapping[];
  frozen_assets: FrozenModelAsset[];
}

export type ModelAssetBindingState = 'candidate' | 'unknown' | 'ambiguous' | 'conflict' | 'unsupported';

export interface ModelAssetAssessment {
  mapping: ModelAssetMapping;
  state: ModelAssetBindingState;
  actual_bytes: number | null;
  actual_sha256: string | null;
  bytes_verified: boolean;
  frozen_asset_indexes: number[];
  blockers: string[];
}

export interface ModelAssetBindingSidecar {
  schema_version: 1;
  kind: 'jlceda-model-asset-binding';
  target_namespace: ModelAssetNamespace;
  frozen_assets: {
    target_namespace: ModelAssetNamespace;
    relative_locator: string;
    actual_bytes: number;
    actual_sha256: string;
  }[];
  assets: ModelAssetAssessment[];
  entries: {
    claim: LibraryDependencyObservation;
    reference_match: 'matched' | 'unmatched' | 'unknown';
    asset_indexes: number[];
    state: ModelAssetBindingState;
    blockers: string[];
  }[];
  model3d_resolution: 'unsupported';
  revision_authority: 'unknown';
  engineering_verified: false;
  blockers: string[];
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const identityKeys = ['namespace_id', 'snapshot_id', 'revision'] as const;
const complete = (namespace: ModelAssetNamespace) => identityKeys.every(key => text(namespace[key]));
const same = (left: ModelAssetNamespace, right: ModelAssetNamespace) =>
  identityKeys.every(key => left[key] === right[key]);
const relative = (value: unknown): value is string => text(value) &&
  !/[\\:%?#\u0000-\u001f\u007f]/.test(value) && value.split('/').every(part => part !== '' && part !== '.' && part !== '..');

// Fail explicitly instead of silently losing caller claims during JSON serialization.
function jsonCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_key, item: unknown) => {
    if (item === undefined || typeof item === 'function' || typeof item === 'symbol' ||
        typeof item === 'bigint' || (typeof item === 'number' && !Number.isFinite(item))) {
      throw new Error('Model asset declarations must be JSON-serializable without loss.');
    }
    return item;
  })) as T;
}

/** Pure offline evidence sidecar. Locators are data and are never opened. */
export function compileModelAssetBinding(input: ModelAssetBindingInput): ModelAssetBindingSidecar {
  if (!object(input) || !object(input.target_namespace) || !Array.isArray(input.observations) ||
      !Array.isArray(input.mappings) || !Array.isArray(input.frozen_assets) ||
      input.observations.some(claim => !object(claim) || claim.schema_version !== 1 ||
        claim.kind !== 'jlceda-library-dependency-observation' || !text(claim.observation_id) ||
        !object(claim.source_locator) || !object(claim.source_snapshot)) ||
      input.mappings.some(mapping => !object(mapping) || !object(mapping.target_namespace)) ||
      input.frozen_assets.some(asset => !object(asset) || !object(asset.target_namespace) ||
        !(asset.bytes instanceof Uint8Array))) {
    throw new Error('Model binding requires observations, target namespace, mappings and frozen Uint8Array assets.');
  }
  if ([input.observations, input.mappings, input.frozen_assets].some(rows => rows.length > 8192)) {
    throw new Error('Model binding count limit exceeded (8192 per collection).');
  }
  let totalBytes = 0;
  for (const asset of input.frozen_assets) {
    if (asset.bytes.byteLength > 16 * 1024 * 1024) throw new Error('Model asset byte limit exceeded (16 MiB).');
    totalBytes += asset.bytes.byteLength;
    if (totalBytes > 64 * 1024 * 1024) throw new Error('Model total byte limit exceeded (64 MiB).');
  }
  const targetNamespace = jsonCopy(input.target_namespace);
  const mappings = jsonCopy(input.mappings);
  const claims = jsonCopy(input.observations);
  const frozenAssets = input.frozen_assets.map(asset => {
    // Copy caller memory before hashing; never retain raw bytes in the JSON sidecar.
    const bytes = Uint8Array.from(asset.bytes);
    return {target_namespace: jsonCopy(asset.target_namespace), relative_locator: jsonCopy(asset.relative_locator),
      actual_bytes: bytes.byteLength, actual_sha256: createHash('sha256').update(bytes).digest('hex')};
  });
  const assets: ModelAssetAssessment[] = mappings.map(mapping => {
    const blockers: string[] = [];
    const namespace = mapping.target_namespace;
    const bound = complete(namespace) && complete(targetNamespace);
    const identityConflict = identityKeys.some(key => text(namespace[key]) && text(targetNamespace[key]) &&
      namespace[key] !== targetNamespace[key]);
    if (!bound) blockers.push('target-identity-incomplete');
    if (identityConflict) blockers.push('target-identity-conflict');
    if (!text(mapping.asset_id)) blockers.push('asset-id-missing');
    if (!relative(mapping.relative_locator)) blockers.push('asset-locator-unsupported');
    const expectedSize = Number.isSafeInteger(mapping.expected_bytes) && mapping.expected_bytes! >= 0;
    const expectedDigest = digest(mapping.expected_sha256);
    if (!expectedSize) blockers.push('expected-bytes-invalid');
    if (!expectedDigest) blockers.push('expected-sha256-invalid');
    const frozenIndexes = complete(namespace) && relative(mapping.relative_locator)
      ? frozenAssets.flatMap((asset, index) => complete(asset.target_namespace) &&
          same(asset.target_namespace, namespace) && asset.relative_locator === mapping.relative_locator ? [index] : [])
      : [];
    if (frozenIndexes.length === 0) blockers.push('frozen-bytes-missing');
    if (frozenIndexes.length > 1) blockers.push('frozen-bytes-ambiguous');
    const frozen = frozenIndexes.length === 1 ? frozenAssets[frozenIndexes[0]!]! : null;
    const actualBytes = frozen?.actual_bytes ?? null;
    const actualSha256 = frozen?.actual_sha256 ?? null;
    const sizeConflict = frozen !== null && expectedSize && mapping.expected_bytes !== actualBytes;
    const digestConflict = frozen !== null && expectedDigest && mapping.expected_sha256!.toLowerCase() !== actualSha256;
    if (sizeConflict) blockers.push('asset-bytes-conflict');
    if (digestConflict) blockers.push('asset-sha256-conflict');
    const bytesVerified = frozen !== null && expectedSize && expectedDigest && !sizeConflict && !digestConflict;
    const state: ModelAssetBindingState = identityConflict || sizeConflict || digestConflict ? 'conflict'
      : frozenIndexes.length > 1 ? 'ambiguous' : blockers.length ? 'unknown' : 'candidate';
    return {mapping, state, actual_bytes: actualBytes, actual_sha256: actualSha256,
      bytes_verified: bytesVerified, frozen_asset_indexes: frozenIndexes, blockers};
  });
  const entries: ModelAssetBindingSidecar['entries'] = claims.map(claim => {
    const usable = claim.observation_state === 'observed' && text(claim.raw_reference);
    const provenance = complete(claim.source_snapshot) && digest(claim.source_snapshot.root_sha256) &&
      ['source_path', 'document_id', 'document_type', 'field_path'].every(key => text(claim.source_locator[key])) &&
      digest(claim.source_locator.source_sha256) && object(claim.owner) && text(claim.owner.id) && text(claim.owner.kind);
    const indexes = usable ? assets.flatMap((asset, index) =>
      asset.mapping.source_reference === claim.raw_reference ? [index] : []) : [];
    const blockers = [...new Set(indexes.flatMap(index => assets[index]!.blockers))];
    if (!usable) blockers.push('source-reference-unusable');
    else if (!indexes.length) blockers.push('source-reference-unmapped');
    if (!provenance) blockers.push('source-provenance-incomplete');
    if (indexes.length > 1) blockers.push('source-reference-ambiguous');
    if (claim.dependency_kind !== 'MODEL3D') blockers.push('dependency-kind-unsupported');
    const states = indexes.map(index => assets[index]!.state);
    const state: ModelAssetBindingState = claim.dependency_kind !== 'MODEL3D' ? 'unsupported'
      : states.includes('conflict') ? 'conflict'
      : indexes.length > 1 || states.includes('ambiguous') ? 'ambiguous'
      : provenance && indexes.length === 1 && states[0] === 'candidate' ? 'candidate' : 'unknown';
    return {claim, reference_match: usable ? indexes.length ? 'matched' : 'unmatched' : 'unknown',
      asset_indexes: indexes, state, blockers};
  });
  return {schema_version: 1, kind: 'jlceda-model-asset-binding', target_namespace: targetNamespace,
    frozen_assets: frozenAssets, assets, entries, model3d_resolution: 'unsupported', revision_authority: 'unknown', engineering_verified: false,
    blockers: ['model3d-resolution-unsupported', 'revision-authority-unknown', 'engineering-not-verified']};
}
