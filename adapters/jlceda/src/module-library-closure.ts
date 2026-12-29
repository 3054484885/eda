/**
 * Candidate-only dependency closure for cross-project module reuse.
 *
 * This compiler consumes the M4.1-A evidence package and caller supplied
 * per-component library observations. Names, UUIDs and hashes are retained as
 * claims; none is treated as equivalence without an explicit source/target
 * correspondence and revision witness.
 */

type JsonObject = Record<string, unknown>;

import {sourceBindings, type BoundProject, type SourceBinding} from './source-context.js';
import type {PackageWitnessInput} from './source-package-witness.js';
import {observeModulePackages} from './source-module-package.js';

const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  const row = object(value);
  if (row) return '{' + Object.keys(row).sort().map(key => JSON.stringify(key) + ':' + stableJson(row[key])).join(',') + '}';
  return JSON.stringify(value);
};

export type LibraryClosureBlockerCode =
  | 'invalid-module-package'
  | 'missing-component-observation'
  | 'duplicate-component-observation'
  | 'missing-library-kind'
  | 'missing-source-identity'
  | 'missing-target-identity'
  | 'ambiguous-source-identity'
  | 'ambiguous-target-identity'
  | 'source-target-identity-conflict'
  | 'unresolved-dependency'
  | 'missing-revision-witness'
  | 'missing-pin-inventory'
  | 'missing-pad-inventory'
  | 'pin-pad-mapping-unverified'
  | 'uuid-remap-unverified'
  | 'content-equivalence-unverified'
  | 'unsupported-library-kind';

export type LibraryKind = 'device' | 'symbol' | 'footprint' | 'model3d' | 'model' | 'pin' | 'pad' | 'pin-pad';
export type LibraryClosureState = 'candidate' | 'blocked' | 'unknown';

export interface LibraryIdentityClaim {
  kind: LibraryKind;
  source_uuid: string | null;
  target_uuid: string | null;
  source_name: string | null;
  target_name: string | null;
  source_mpn: string | null;
  target_mpn: string | null;
  source_revision: string | null;
  target_revision: string | null;
  source_sha256: string | null;
  target_sha256: string | null;
  identity_state: 'unresolved' | 'candidate' | 'conflict';
  equivalence_state: 'not-run' | 'unverified' | 'conflict';
  evidence: unknown[];
}

export interface ModuleLibraryObservation {
  component_id: string;
  observations: unknown[];
  libraries?: unknown[];
  dependencies?: unknown[];
  identity?: JsonObject;
  device?: unknown;
  symbol?: unknown;
  footprint?: unknown;
  model3d?: unknown;
  model?: unknown;
  pins?: unknown;
  pads?: unknown;
  pin_pad?: unknown;
  pin_pad_mapping?: unknown;
  revision?: unknown;
  uuid_remap?: unknown;
}

export interface ModuleLibraryClosureInput {
  module_package: unknown;
  component_observations: ModuleLibraryObservation[];
  /** Optional source-bound context. Inputs are recomputed from their original request/observation pair. */
  witness_context?: {
    project: BoundProject;
    binding: SourceBinding;
    page_uuid: string;
    package_witnesses: PackageWitnessInput[];
  };
}

export interface LibraryClosureBlocker {
  code: LibraryClosureBlockerCode;
  component_id: string | null;
  kind: LibraryKind | null;
  path: string;
  detail: string;
}

export interface ModuleLibraryClosureResult {
  schema_version: 1;
  kind: 'jlceda-module-library-closure';
  state: LibraryClosureState;
  review_state: 'candidate-unreviewed';
  module_package: unknown;
  components: Array<{
    component_id: string;
    state: LibraryClosureState;
    identities: LibraryIdentityClaim[];
    dependencies: unknown[];
    pins: unknown[];
    pads: unknown[];
    pin_pad_mappings: unknown[];
    revision: unknown;
    uuid_remap: unknown;
    blockers: LibraryClosureBlocker[];
    observation: unknown;
    recomputed_package_observation: unknown;
  }>;
  closure: {
    required_kinds: LibraryKind[];
    observed_kinds: LibraryKind[];
    missing_kinds: LibraryKind[];
    dependency_state: 'not-verified' | 'blocked';
    pin_pad_state: 'not-verified' | 'blocked';
    uuid_remap_state: 'not-verified' | 'blocked';
    content_equivalence_state: 'not-verified' | 'blocked';
  };
  blockers: LibraryClosureBlocker[];
  assessments: {
    functional_recognition: 'not-run';
    source_target_content_equivalence: 'not-verified';
    electrical_verification: 'not-run';
    physical_mapping: 'not-verified';
    host_import: 'not-run';
    save_reopen: 'not-run';
    engineering_verification: 'not-run';
  };
  provenance: {
    module_package_kind: string | null;
    module_candidate_id: string | null;
    source_snapshot: unknown;
    observation_count: number;
  };
  limits: string[];
}

const object = (value: unknown): JsonObject | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : null;
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value : null;
const sha = (value: unknown): string | null => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value) ? value : null;
const clone = <T>(value: T): T => structuredClone(value);

const kinds: LibraryKind[] = ['device', 'symbol', 'footprint', 'model3d', 'model', 'pin', 'pad'];
const requiredKinds: LibraryKind[] = ['device', 'symbol', 'footprint', 'model3d', 'pin', 'pad'];

function componentIdentity(component: ModuleLibraryObservation, kind: LibraryKind, value: unknown): LibraryIdentityClaim {
  const row = object(value);
  const source = object(row?.source) ?? object(row?.source_identity) ?? {};
  const target = object(row?.target) ?? object(row?.target_identity) ?? {};
  const sourceUuid = text(source.uuid) ?? text(source.id) ?? text(row?.source_uuid);
  const targetUuid = text(target.uuid) ?? text(target.id) ?? text(row?.target_uuid);
  const sourceName = text(source.name) ?? text(row?.source_name);
  const targetName = text(target.name) ?? text(row?.target_name);
  const sourceMpn = text(source.mpn) ?? text(row?.source_mpn);
  const targetMpn = text(target.mpn) ?? text(row?.target_mpn);
  const sourceRevision = text(source.revision) ?? text(row?.source_revision);
  const targetRevision = text(target.revision) ?? text(row?.target_revision);
  const sourceSha = sha(source.sha256) ?? sha(row?.source_sha256);
  const targetSha = sha(target.sha256) ?? sha(row?.target_sha256);
  const sourceKnown = Boolean(sourceUuid || sourceName || sourceMpn || sourceSha);
  const targetKnown = Boolean(targetUuid || targetName || targetMpn || targetSha);
  const conflicting = sourceUuid && targetUuid && sourceUuid === targetUuid && sourceSha && targetSha && sourceSha !== targetSha;
  const identityState: LibraryIdentityClaim['identity_state'] = conflicting ? 'conflict' : sourceKnown && targetKnown ? 'candidate' : 'unresolved';
  const equivalenceState: LibraryIdentityClaim['equivalence_state'] = conflicting ? 'conflict' : 'unverified';
  return {kind, source_uuid: sourceUuid, target_uuid: targetUuid, source_name: sourceName, target_name: targetName,
    source_mpn: sourceMpn, target_mpn: targetMpn, source_revision: sourceRevision, target_revision: targetRevision,
    source_sha256: sourceSha, target_sha256: targetSha, identity_state: identityState,
    equivalence_state: equivalenceState, evidence: [clone(component.observations), clone(value)]};
}

function sourceInventorySignature(value: unknown): string | null {
  const row = object(value);
  if (!row || !object(row.source) || !object(row.atom)) return null;
  // Compare only source-backed inventory facts; caller-added review annotations
  // may coexist, but cannot replace the locator, source atom, or pin/pad number.
  return stableJson({source: row.source, atom: row.atom, number: row.number ?? null,
    number_claims: row.number_claims ?? row.number_claim ?? null});
}

function sourceInventoryMatches(claimed: unknown, recomputed: unknown): boolean {
  if (!Array.isArray(claimed) || !Array.isArray(recomputed) || claimed.length !== recomputed.length) return false;
  const signatures = (rows: unknown[]) => rows.map(sourceInventorySignature).sort();
  const left = signatures(claimed), right = signatures(recomputed);
  return left.every((value, index) => value !== null && value === right[index]);
}

function valuesFor(component: ModuleLibraryObservation, kind: LibraryKind): unknown[] {
  const direct = component[kind === 'model3d' ? 'model3d' : kind === 'pin-pad' ? 'pin_pad' : kind === 'pin' ? 'pins' : kind === 'pad' ? 'pads' : kind] ??
    (kind === 'pin-pad' ? component.pin_pad_mapping : undefined);
  return direct === undefined ? [] : array(direct).length ? array(direct) : [direct];
}

/** Compile source/target library observations into a conservative dependency closure. */
export function compileModuleLibraryClosure(input: ModuleLibraryClosureInput): ModuleLibraryClosureResult {
  const pkg = object(input.module_package);
  const blockers: LibraryClosureBlocker[] = [];
  const add = (code: LibraryClosureBlockerCode, component_id: string | null, kind: LibraryKind | null, path: string, detail: string) => blockers.push({code, component_id, kind, path, detail});
  if (!pkg || pkg.kind !== 'jlceda-module-evidence-package') add('invalid-module-package', null, null, '/module_package', 'M4.1-A module evidence package is required.');
  const packageComponents = pkg ? array(object(pkg.module)?.components) : [];
  const packageIds = packageComponents.map(row => text(object(row)?.component_id)).filter((id): id is string => Boolean(id));
  if (!input.component_observations.length) add('missing-component-observation', null, null, '/component_observations', 'At least one per-component library observation is required.');
  const seen = new Set<string>();
  const observationIds = new Set((input.component_observations ?? []).map(item => text(item.component_id)).filter((id): id is string => Boolean(id)));
  const packageIdSet = new Set(packageIds);
  if (!packageIds.length || packageIds.length !== packageComponents.length || packageIdSet.size !== packageIds.length) {
    add('invalid-module-package', null, null, '/module_package/module/components', 'The module package requires nonempty, distinct component identities.');
  }
  if (packageIdSet.size !== observationIds.size || [...packageIdSet].some(id => !observationIds.has(id))) {
    add('missing-component-observation', null, null, '/component_observations', 'Per-component observations must exactly cover the M4.1-A package component set.');
  }
  const packageSnapshot = object(pkg?.source_snapshot);
  let recomputedPackages: Map<string, unknown> | null = null;
  if (input.witness_context) {
    const context = input.witness_context;
    const packagePage = text(object(pkg?.source_page)?.page_uuid);
    const sources = packageComponents.map(row => object(object(row)?.source)).filter((row): row is JsonObject => Boolean(row));
    const sourceMatches = packagePage === context.page_uuid && sources.length === packageComponents.length &&
      sources.every(source => source.path === context.binding.path && source.sha256 === context.binding.observation.source.sha256);
    if (!sourceMatches) {
      add('source-target-identity-conflict', null, null, '/witness_context', 'Bound source project, page, path and digest must match every module package component locator.');
    } else {
      try {
        const bindings = sourceBindings(context.project).filter(binding => binding.uuid === context.page_uuid &&
          binding.doc_type === context.binding.doc_type && binding.path === context.binding.path &&
          binding.observation.source.sha256 === context.binding.observation.source.sha256);
        if (bindings.length !== 1) throw Error('Witness page binding does not belong to the observed project');
        const observed = observeModulePackages(context.project, bindings[0]!, context.page_uuid, packageIds, context.package_witnesses);
        const byId = new Map(observed.components.map(component => [component.component_source.atom_id, component]));
        for (const row of packageComponents) {
          const id = text(object(row)?.component_id);
          const locator = object(object(row)?.source);
          const actual = id ? byId.get(id)?.component_source : undefined;
          if (!locator || !actual || (['path', 'sha256', 'document_uuid', 'document_type', 'line', 'atom_id'] as const)
            .some(key => locator[key] !== actual[key])) {
            add('source-target-identity-conflict', id, null, '/module_package/module/components/source',
              'Component locator does not match the recomputed source atom.');
            if (id) byId.delete(id);
          }
        }
        recomputedPackages = byId;
      } catch (error) {
        add('source-target-identity-conflict', null, null, '/witness_context/package_witnesses', `Existing package witness recomputation rejected this context: ${error instanceof Error ? error.message : 'unknown error'}`);
      }
    }
  }
  for (const item of input.component_observations ?? []) {
    const observations = array(item.observations);
    if (!packageSnapshot || !observations.length || observations.some(value => {
      const snapshot = object(object(value)?.source_snapshot);
      return !snapshot || stableJson(snapshot) !== stableJson(packageSnapshot);
    })) {
      add('source-target-identity-conflict', text(item.component_id), null, '/source_snapshot', 'Every component observation must carry a source_snapshot exactly matching the module package.');
    }
  }
  const components = (input.component_observations ?? []).map((inputComponent) => {
    const componentId = text(inputComponent.component_id) ?? '';
    const localBlockers: LibraryClosureBlocker[] = [];
    const localAdd = (code: LibraryClosureBlockerCode, kind: LibraryKind | null, path: string, detail: string) => { const b = {code, component_id: componentId || null, kind, path, detail}; localBlockers.push(b); blockers.push(b); };
    if (!componentId) localAdd('missing-component-observation', null, '/component_id', 'Component observation must have a non-empty component_id.');
    if (seen.has(componentId)) localAdd('duplicate-component-observation', null, '/component_id', 'Duplicate component observations are ambiguous.');
    seen.add(componentId);
    if (packageIds.length && !packageIds.includes(componentId)) localAdd('missing-component-observation', null, '/component_id', 'Component is absent from the M4.1-A module package.');
    const identities: LibraryIdentityClaim[] = [];
    const observedKinds = new Set<LibraryKind>();
    for (const kind of kinds) {
      const values = valuesFor(inputComponent, kind);
      if (!values.length) {
        if (requiredKinds.includes(kind)) localAdd('unresolved-dependency', kind, `/${kind}`, `No source/target ${kind} observation was supplied.`);
        continue;
      }
      observedKinds.add(kind);
      if (values.length !== 1 && !['pin', 'pad'].includes(kind)) localAdd('ambiguous-target-identity', kind, `/${kind}`, `Multiple ${kind} observations cannot be selected automatically.`);
      values.forEach((value, index) => {
        const claim = componentIdentity(inputComponent, kind, value);
        identities.push(claim);
        const path = values.length > 1 && (kind === 'pin' || kind === 'pad') ? `/${kind}s/${index}` : `/${kind}`;
        if (claim.identity_state === 'unresolved') localAdd('unresolved-dependency', kind, path, 'Source or target identity is incomplete.');
        if (claim.identity_state === 'conflict') localAdd('source-target-identity-conflict', kind, path, 'Source and target claims conflict; name or hash alone cannot resolve it.');
        if (!claim.source_revision || !claim.target_revision) localAdd('missing-revision-witness', kind, path, 'Both source and target revision witnesses are required.');
        if (claim.source_uuid && claim.target_uuid && claim.source_uuid !== claim.target_uuid) localAdd('uuid-remap-unverified', kind, path, 'UUID remap is preserved as a candidate and requires host evidence.');
      });
    }
    const dependencyRows = array(inputComponent.dependencies ?? inputComponent.libraries);
    const unresolvedDependencies = dependencyRows.filter(value => {
      const row = object(value);
      if (!row) return true;
      // Accept only an explicit resolved status. The versioned observer stores
      // it under resolution.state; legacy top-level state is supported, but
      // missing, malformed, unknown, or contradictory states fail closed.
      const hasResolution = Object.hasOwn(row, 'resolution');
      const resolution = object(row.resolution);
      if (hasResolution && (!resolution || !Object.hasOwn(resolution, 'state'))) return true;
      const states: unknown[] = [];
      if (Object.hasOwn(row, 'state')) states.push(row.state);
      if (resolution) states.push(resolution.state);
      return states.length === 0 || states.some(state => state !== 'resolved') || row.resolved === false;
    });
    if (unresolvedDependencies.length) localAdd('unresolved-dependency', null, '/dependencies', 'One or more declared dependencies are unknown, unresolved or conflicting.');
    const pins = array(inputComponent.pins);
    const pads = array(inputComponent.pads);
    const mappings = array(inputComponent.pin_pad_mapping ?? inputComponent.pin_pad);
    if (!pins.length) localAdd('missing-pin-inventory', 'pin', '/pins', 'Pin inventory is empty or unavailable.');
    if (!pads.length) localAdd('missing-pad-inventory', 'pad', '/pads', 'Pad inventory is empty or unavailable.');
    if (!mappings.length) localAdd('pin-pad-mapping-unverified', 'pin-pad', '/pin_pad_mapping', 'No pin-to-pad mapping observation is supplied.');
    // Serialized state is caller-controlled. Without the existing authenticated
    // source-package witness verifier, every mapping remains unverified.
    localAdd('pin-pad-mapping-unverified', 'pin-pad', '/pin_pad_mapping', 'Pin-to-pad mappings require recomputation through the bound source-package witness verifier; caller state is not trusted.');
    const revision = object(inputComponent.revision);
    if (!revision) {
      localAdd('missing-revision-witness', null, '/revision', inputComponent.revision === undefined
        ? 'Component revision observation is absent.'
        : 'Component revision observation must carry source and target claims.');
    } else {
      for (const side of ['source', 'target'] as const) {
        const declared = text(revision[side]);
        if (!declared) {
          localAdd('missing-revision-witness', null, `/revision/${side}`, `A nonempty top-level ${side} revision claim is required.`);
          continue;
        }
        const field = side === 'source' ? 'source_revision' : 'target_revision';
        if (identities.some(identity => identity[field] !== null && identity[field] !== declared)) {
          localAdd('source-target-identity-conflict', null, `/revision/${side}`, `Top-level ${side} revision claim conflicts with the per-library revision claims.`);
        }
      }
    }
    const uuidRemap = object(inputComponent.uuid_remap);
    const remapState = text(uuidRemap?.state);
    // uuid_remap is caller-supplied observation data. Its serialized state cannot
    // authenticate itself, including an explicit "verified" value.
    localAdd('uuid-remap-unverified', null, '/uuid_remap',
      !uuidRemap || !remapState
        ? 'UUID remap is missing; automatic remap is blocked.'
        : `Caller-supplied UUID remap state "${remapState}" is not authenticated; automatic remap is blocked.`);
    const recomputed = recomputedPackages?.get(componentId) ?? null;
    if (input.witness_context && !recomputed) {
      localAdd('missing-component-observation', null, '/witness_context', 'No independently recomputed source package observation exists for this component.');
    } else if (input.witness_context && recomputed) {
      const observed = object(recomputed);
      const source = object(observed?.component_source);
      const comparisons = object(observed?.library_comparisons);
      const expectedSourceUuids: Partial<Record<LibraryKind, unknown>> = {
        device: object(observed?.device)?.uuid,
        symbol: object(object(comparisons?.symbol)?.instance)?.value,
        footprint: object(object(comparisons?.footprint)?.instance)?.value,
      };
      if (source?.atom_id !== componentId) {
        localAdd('source-target-identity-conflict', null, '/component_id', 'Component ID does not match the independently recomputed source component locator.');
      }
      for (const kind of ['device', 'symbol', 'footprint'] as const) {
        const claimed = identities.find(identity => identity.kind === kind);
        const expected = text(expectedSourceUuids[kind]);
        if (!expected) {
          localAdd('unresolved-dependency', kind, `/${kind}/source_uuid`, 'Bound source project did not provide a comparable source library UUID; the caller claim remains unresolved.');
        } else if (claimed?.source_uuid !== expected) {
          localAdd('source-target-identity-conflict', kind, `/${kind}/source_uuid`, 'Caller source UUID does not match the bound source project observation. Target UUID and target-side identity remain unverified.');
        }
      }
      for (const [field, recomputedField, kind] of [
        ['pins', 'pins', 'pin'], ['pads', 'pads', 'pad'],
      ] as const) {
        if (!sourceInventoryMatches(inputComponent[field] ?? [], observed?.[recomputedField] ?? [])) {
          localAdd('source-target-identity-conflict', kind, `/${field}`, `Caller ${field} inventory does not preserve the independently recomputed source locators, atoms and number claims.`);
        }
      }
    }
    const uuidRemapClaim = inputComponent.uuid_remap === undefined ? null : clone(inputComponent.uuid_remap);
    const componentState: LibraryClosureState = localBlockers.length ? 'blocked' : 'candidate';
    return {component_id: componentId, state: componentState, identities, dependencies: clone(inputComponent.dependencies ?? inputComponent.libraries ?? []), pins: clone(pins), pads: clone(pads), pin_pad_mappings: clone(mappings), revision: clone(inputComponent.revision ?? null), uuid_remap: {claim: uuidRemapClaim, verification_state: 'not-verified'}, blockers: localBlockers, observation: clone(inputComponent), recomputed_package_observation: clone(recomputed)};
  });
  const observedKinds = [...new Set(components.flatMap(component => component.identities.map(identity => identity.kind)))];
  if (!packageSnapshot || !text(packageSnapshot.snapshot_id) || !sha(packageSnapshot.root_sha256) || !text(packageSnapshot.revision)) {
    add('invalid-module-package', null, null, '/module_package/source_snapshot', 'The module package must carry snapshot_id, root_sha256 and revision before library closure.');
  }
  const missingKinds = requiredKinds.filter(kind => !observedKinds.includes(kind));
  if (missingKinds.length) add('unresolved-dependency', null, null, '/closure/missing_kinds', `Required library kinds missing: ${missingKinds.join(', ')}.`);
  // No caller-provided serialized observations can promote this aggregate.
  // Even a clean candidate needs the bound source-package verifier and host readback.
  add('content-equivalence-unverified', null, null, '/closure', 'Candidate closure remains unverified until existing authenticated witnesses and host readback are recomputed.');
  const uniqueBlockers = [...new Map(blockers.map(b => [`${b.code}:${b.component_id}:${b.kind}:${b.path}`, b])).values()];
  const state: LibraryClosureState = uniqueBlockers.some(b => b.code === 'invalid-module-package' || b.code.includes('conflict') || b.code.includes('missing') || b.code.includes('unresolved')) ? 'blocked' : 'unknown';
  return {
    schema_version: 1, kind: 'jlceda-module-library-closure', state, review_state: 'candidate-unreviewed', module_package: clone(input.module_package), components,
    closure: {required_kinds: requiredKinds, observed_kinds: observedKinds, missing_kinds: missingKinds, dependency_state: state === 'blocked' ? 'blocked' : 'not-verified', pin_pad_state: state === 'blocked' ? 'blocked' : 'not-verified', uuid_remap_state: state === 'blocked' ? 'blocked' : 'not-verified', content_equivalence_state: state === 'blocked' ? 'blocked' : 'not-verified'},
    blockers: uniqueBlockers,
    assessments: {functional_recognition: 'not-run', source_target_content_equivalence: 'not-verified', electrical_verification: 'not-run', physical_mapping: 'not-verified', host_import: 'not-run', save_reopen: 'not-run', engineering_verification: 'not-run'},
    provenance: {module_package_kind: text(pkg?.kind), module_candidate_id: text(object(pkg?.module)?.candidate_id), source_snapshot: clone(pkg?.source_snapshot ?? null), observation_count: input.component_observations.length},
    limits: ['When witness_context is supplied, observeModulePackages reruns the existing verifyLibraryImportEvidence/resolvePackageWitnesses chain against the bound source project and original request/observation pair; its scope remains the selected instance and declared device/symbol/footprint evidence.', 'Source library dependency traversal remains limited to known DEVICE META Symbol/Footprint references; external assets, 3D/model binaries and inherited dependencies are not closed.', 'Names, package strings, UUIDs or matching hashes alone never establish content equivalence or engineering applicability.', 'Pin-pad, physical connectivity, fresh-process persistence, DRC/ERC, simulation and manufacturing acceptance remain unverified; no EDA host write is performed.'],
  };
}
