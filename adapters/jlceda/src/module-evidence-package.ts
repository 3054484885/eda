/**
 * Evidence-bound, candidate-only package for a cross-project schematic module.
 * This compiler aggregates existing source observations; it does not authenticate
 * user-supplied snapshot identity or prove electrical/physical equivalence.
 */

type JsonRecord = Record<string, unknown>;

export type ModuleEvidenceBlockerCode =
  | 'invalid-source-snapshot-identity'
  | 'source-page-unbound'
  | 'candidate-source-mismatch'
  | 'missing-netlist-observation'
  | 'missing-port-observation'
  | 'insufficient-components'
  | 'empty-pin-inventory'
  | 'empty-internal-net-inventory'
  | 'empty-boundary-port-inventory'
  | 'unresolved-component-bindings'
  | 'unresolved-pin-bindings'
  | 'incomplete-net-pin-coverage'
  | 'ambiguous-net-classification'
  | 'source-conflicts-present'
  | 'source-unknowns-present';

export interface SourceSnapshotIdentity {
  /** Stable ID assigned by snapshot-project, when available. */
  snapshot_id: string;
  /** SHA-256 of the complete EPRJ3 project snapshot manifest/root. */
  root_sha256: string;
  /** Exact project revision or immutable source locator; never inferred. */
  revision: string;
}

export interface ModuleEvidencePackageInput {
  source_snapshot: SourceSnapshotIdentity;
  /** Existing output of discoverSourceModuleCandidates. */
  candidate: unknown;
  /** Existing output of bindSourceModuleNetlist. */
  netlist: unknown;
  /** Existing output of prepareModulePorts. */
  ports: unknown;
}

export interface ModuleEvidenceBlocker {
  code: ModuleEvidenceBlockerCode;
  path: string;
  detail: string;
}

export interface ModuleEvidencePackageResult {
  schema_version: 1;
  kind: 'jlceda-module-evidence-package';
  state: 'candidate' | 'blocked';
  review_state: 'candidate-unreviewed';
  source_snapshot: SourceSnapshotIdentity;
  source_page: { page_uuid: string | null; source_paths: string[]; source_sha256: string[] };
  module: {
    candidate_id: string | null;
    component_ids: string[];
    components: unknown[];
    pins: unknown[];
    internal_nets: unknown[];
    boundary_ports: unknown[];
    conflicts: unknown[];
    unknowns: unknown[];
  };
  assessments: {
    functional_recognition: 'not-run';
    electrical_closure: 'not-verified' | 'blocked';
    library_dependency_closure: 'not-verified';
    pin_pad_mapping: 'not-verified';
    physical_mapping: 'not-verified';
    host_generation: 'not-run';
    save_reopen: 'not-run';
    engineering_verification: 'not-run';
  };
  blockers: ModuleEvidenceBlocker[];
  provenance: {
    source_snapshot_identity: 'caller-supplied-not-authenticated';
    source_observations: {
      candidate_kind: string | null;
      netlist_kind: string | null;
      ports_kind: string | null;
      candidate_id: string | null;
      page_uuid: string | null;
      source_sha256: string[];
    };
  };
  evidence: {
    candidate: unknown;
    netlist: unknown;
    ports: unknown;
  };
  limits: string[];
}

const record = (value: unknown): JsonRecord | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : null;
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const nonemptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value : null;
const sha256 = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const clone = <T>(value: T): T => structuredClone(value);

/**
 * Compile the extant source candidate/netlist/port observations into a stable
 * evidence package. A package may be candidate only when the required graph
 * facts are present; unresolved evidence is retained and blocks progression.
 */
export function compileModuleEvidencePackage(input: ModuleEvidencePackageInput): ModuleEvidencePackageResult {
  const candidate = record(input.candidate);
  const netlist = record(input.netlist);
  const ports = record(input.ports);
  const module = record(netlist?.module);
  const candidateSelection = record(candidate?.selection);
  const netlistSelection = record(module?.selection);
  const portNets = array(ports?.nets).map(record).filter((x): x is JsonRecord => x !== null);
  const sourceComponents = array(module?.components);
  const pinMappings = array(netlist?.pin_mappings);
  const mappedComponents = array(netlist?.selections).map(record).filter((x): x is JsonRecord => x !== null);
  const componentIds = array(netlistSelection?.component_ids)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const sortedComponentIds = [...new Set(componentIds)].sort();
  const matchingCandidate = array(candidate?.candidates).map(record).find((x) => {
    const selection = record(x?.selection);
    const ids = array(selection?.component_ids).filter((id): id is string => typeof id === 'string');
    return JSON.stringify([...new Set(ids)].sort()) === JSON.stringify(sortedComponentIds);
  });
  const candidateId = nonemptyString(matchingCandidate?.candidate_id);
  const pageUuid = nonemptyString(netlistSelection?.page_uuid) ?? nonemptyString(candidateSelection?.page_uuid) ??
    nonemptyString(record(matchingCandidate?.selection)?.page_uuid);

  const blockers: ModuleEvidenceBlocker[] = [];
  const add = (code: ModuleEvidenceBlockerCode, path: string, detail: string) => blockers.push({code, path, detail});
  if (!input.source_snapshot || !nonemptyString(input.source_snapshot.snapshot_id) ||
      !sha256(input.source_snapshot.root_sha256) || !nonemptyString(input.source_snapshot.revision)) {
    add('invalid-source-snapshot-identity', '/source_snapshot', 'A snapshot id, 64-hex root SHA-256, and immutable revision are required.');
  }
  if (!pageUuid) add('source-page-unbound', '/source_page/page_uuid', 'No exact source page UUID is bound by the module observations.');
  if (!candidate) add('candidate-source-mismatch', '/evidence/candidate', 'Candidate observation must be a JSON object.');
  if (!netlist || !module) add('missing-netlist-observation', '/evidence/netlist', 'A source module netlist observation is required.');
  if (!ports) add('missing-port-observation', '/evidence/ports', 'A prepared module ports observation is required.');

  if (!matchingCandidate) {
    add('candidate-source-mismatch', '/evidence/candidate/candidates', 'No discovered candidate has the exact component membership selected by the netlist observation.');
  }
  if (componentIds.length < 2 || sourceComponents.length < 2) {
    add('insufficient-components', '/module/components', 'At least two selected source components with netlist projection are required.');
  }
  if (!pinMappings.length) add('empty-pin-inventory', '/module/pins', 'No selected pin observations were supplied.');
  if (!portNets.some((net) => net.interface_kind === 'internal-net-candidate')) {
    add('empty-internal-net-inventory', '/module/internal_nets', 'At least one exported net with no observed external peers is required as an internal-net candidate.');
  }
  if (!portNets.some((net) => net.interface_kind === 'boundary-port-candidate')) {
    add('empty-boundary-port-inventory', '/module/boundary_ports', 'At least one exported net with observed external peers is required as a boundary-port candidate.');
  }
  if (mappedComponents.some((item) => item.export_component_id === null || item.state !== 'identity-candidate')) {
    add('unresolved-component-bindings', '/evidence/netlist/selections', 'One or more selected components lack a unique corroborated export identity.');
  }
  if (pinMappings.some((item) => {
    const row = record(item);
    return !row || row.state !== 'number-candidate' || !record(row.export_pin);
  })) {
    add('unresolved-pin-bindings', '/evidence/netlist/pin_mappings', 'At least one source pin is unresolved or only ambiguously mapped to the exported netlist.');
  }
  if (portNets.some((net) => net.source_coverage !== 'all-export-selected-pins-mapped')) {
    add('incomplete-net-pin-coverage', '/evidence/ports/nets', 'At least one net does not have complete selected-pin mapping coverage.');
  }
  if (portNets.some((net) => !['internal-net-candidate', 'boundary-port-candidate'].includes(String(net.interface_kind)))) {
    add('ambiguous-net-classification', '/evidence/ports/nets', 'A net lacks an explicit internal/boundary candidate classification.');
  }

  const conflicts: unknown[] = [
    ...array(candidate?.conflicts),
    ...array(netlist?.conflicts),
    ...array(ports?.conflicts),
    ...array(candidate?.unresolved_page_components),
    ...array(candidate?.unresolved_page_pins),
    ...array(netlist?.unresolved_source_pins),
    ...array(record(netlist?.export_subgraph)?.unconnected_pins),
    ...array(ports?.unresolved_source_pins),
    ...array(ports?.unconnected_pins),
  ];
  const unknowns: unknown[] = [
    ...array(candidate?.unknowns),
    ...array(netlist?.unknowns),
    ...array(ports?.unknowns),
    ...array(candidate?.unsupported_partition_groups),
    ...array(candidate?.unresolved_page_components),
    ...array(candidate?.unresolved_page_pins),
    ...array(netlist?.unresolved_source_pins),
    ...array(record(netlist?.export_subgraph)?.unconnected_pins),
    ...array(ports?.unresolved_source_pins),
    ...array(ports?.unconnected_pins),
  ];
  if (conflicts.length) add('source-conflicts-present', '/module/conflicts', 'Input observations contain conflict or unresolved rows; they are retained and block candidate closure.');
  if (unknowns.length) add('source-unknowns-present', '/module/unknowns', 'Input observations contain unknown or unsupported rows; they are retained and block candidate closure.');

  const allSources = [
    ...array(matchingCandidate?.components).map((component) => record(record(component)?.source)),
    ...array(sourceComponents).map((component) => record(record(component)?.source)),
  ].filter((x): x is JsonRecord => x !== null);
  const sourcePaths = [...new Set(allSources.flatMap((source) => nonemptyString(source.path) ?? []))].sort();
  const sourceHashes = [...new Set(allSources.flatMap((source) => sha256(source.sha256) ? [source.sha256] : []))].sort();
  const candidateSourceHashes = array(matchingCandidate?.components).flatMap((component) => {
    const source = record(record(component)?.source);
    return sha256(source?.sha256) ? [source.sha256] : [];
  });
  const netlistSourceHashes = sourceComponents.flatMap((component) => {
    const source = record(record(component)?.source);
    return sha256(source?.sha256) ? [source.sha256] : [];
  });
  const sourcePageHash = [...new Set([...candidateSourceHashes, ...netlistSourceHashes])].sort();
  if (!sourcePageHash.length || candidateSourceHashes.length !== array(matchingCandidate?.components).length ||
      netlistSourceHashes.length !== sourceComponents.length) {
    add('candidate-source-mismatch', '/source_page/source_sha256', 'Every selected component must retain a valid source-page SHA-256 locator.');
  }
  if (new Set([...candidateSourceHashes, ...sourceComponents.flatMap((component) => {
    const source = record(record(component)?.source);
    return sha256(source?.sha256) ? [source.sha256] : [];
  })]).size > 1) {
    add('candidate-source-mismatch', '/source_page/source_sha256', 'Candidate and netlist observations refer to different source file digests.');
  }

  const internals = portNets.filter((net) => net.interface_kind === 'internal-net-candidate');
  const boundaries = portNets.filter((net) => net.interface_kind === 'boundary-port-candidate');
  const uniqueBlockers = [...new Map(blockers.map((b) => [`${b.code}:${b.path}`, b])).values()];
  const state = uniqueBlockers.length ? 'blocked' : 'candidate';
  return {
    schema_version: 1,
    kind: 'jlceda-module-evidence-package',
    state,
    review_state: 'candidate-unreviewed',
    source_snapshot: clone(input.source_snapshot),
    source_page: {page_uuid: pageUuid, source_paths: sourcePaths, source_sha256: sourcePageHash},
    module: {
      candidate_id: candidateId,
      component_ids: [...new Set(componentIds)].sort(),
      components: clone(sourceComponents),
      pins: clone(pinMappings),
      internal_nets: clone(internals),
      boundary_ports: clone(boundaries),
      conflicts: clone(conflicts),
      unknowns: clone(unknowns),
    },
    assessments: {
      functional_recognition: 'not-run',
      electrical_closure: state === 'blocked' ? 'blocked' : 'not-verified',
      library_dependency_closure: 'not-verified',
      pin_pad_mapping: 'not-verified',
      physical_mapping: 'not-verified',
      host_generation: 'not-run',
      save_reopen: 'not-run',
      engineering_verification: 'not-run',
    },
    blockers: uniqueBlockers,
    provenance: {
      source_snapshot_identity: 'caller-supplied-not-authenticated',
      source_observations: {
        candidate_kind: nonemptyString(candidate?.kind),
        netlist_kind: nonemptyString(netlist?.kind),
        ports_kind: nonemptyString(ports?.kind),
        candidate_id: candidateId,
        page_uuid: pageUuid,
        source_sha256: sourceHashes,
      },
    },
    evidence: {candidate: clone(input.candidate), netlist: clone(input.netlist), ports: clone(input.ports)},
    limits: [
      'Snapshot id, root hash and revision are caller-supplied provenance claims; this compiler does not authenticate them against evidence_base snapshot records.',
      'Component contact and ENET name/number correspondences remain source observations or candidates, not proof of electrical equivalence or complete connectivity.',
      'Internal-net and boundary-port labels are candidate classifications from the supplied export observation; hidden, unexported or unsupported topology may remain unknown.',
      'No functional recognition, device applicability, library dependency closure, pin-pad physical mapping, PCB reuse, host generation, save/reopen, DRC, simulation or engineering verification is performed.',
      'The original candidate, netlist and port observations are preserved verbatim under evidence; unknown and conflict records are never silently discarded.',
    ],
  };
}
