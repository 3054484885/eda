/**
 * Evidence-bound, candidate-only package for a cross-project schematic module.
 * This compiler aggregates existing source observations; it does not authenticate
 * user-supplied snapshot identity or prove electrical/physical equivalence.
 */

import {stableJson} from './project-tree.js';

type JsonRecord = Record<string, unknown>;

export type ModuleEvidenceBlockerCode =
  | 'invalid-source-snapshot-identity'
  | 'source-identity-not-complete-project'
  | 'missing-source-observation-snapshot'
  | 'source-observation-snapshot-mismatch'
  | 'source-export-revision-unverified'
  | 'net-observation-mismatch'
  | 'boundary-classification-mismatch'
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
  /** Project identity from the complete-project source observation. */
  project_id: string;
  /** SHA-256 of the complete EPRJ3 project snapshot manifest/root. */
  root_sha256: string;
  /** Exact project revision or immutable source locator; never inferred. */
  revision: string;
  /** Exact source-project producer kind; does not authenticate caller-supplied values. */
  identity_kind: 'jlceda-source-project-observation';
  /** The source identity covers the complete project tree, including EPRJ3 siblings. */
  identity_scope: 'complete-project';
}

export interface ModuleEvidencePackageInput {
  /** Exact supported producer kind for complete EPRJ3 project identity. */
  identity_kind: 'jlceda-source-project-observation';
  /** Explicitly scope module evidence to the complete project snapshot. */
  identity_scope: 'complete-project';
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

const validSnapshot = (value: unknown): value is SourceSnapshotIdentity => {
  const row = record(value);
  return !!row && !!nonemptyString(row.snapshot_id) && !!nonemptyString(row.project_id) &&
    sha256(row.root_sha256) && !!nonemptyString(row.revision);
};
const sameSnapshot = (left: unknown, right: unknown): boolean => {
  if (!validSnapshot(left) || !validSnapshot(right)) return false;
  return left.project_id === right.project_id && left.snapshot_id === right.snapshot_id &&
    left.root_sha256.toLowerCase() === right.root_sha256.toLowerCase() && left.revision === right.revision;
};
const incompleteProjectIdentityFields = (value: unknown): string[] => {
  const row = record(value);
  if (!row) return [];
  const fields: string[] = [];
  if (row.identity_scope !== 'complete-project') fields.push('identity_scope');
  if (row.identity_kind !== 'jlceda-source-project-observation') fields.push('identity_kind');
  return fields;
};
type AddBlocker = (code: ModuleEvidenceBlockerCode, path: string, detail: string) => void;
const endpointKey = (component: unknown, pin: unknown) =>
  nonemptyString(component) && nonemptyString(pin) ? JSON.stringify([component, pin]) : null;
const sameSet = (a: Map<string, JsonRecord>, b: Map<string, JsonRecord>) =>
  a.size === b.size && [...a].every(([key, row]) => stableJson(row) === stableJson(b.get(key)));
function endpoints(value: unknown, useExportRef = false): Map<string, JsonRecord> | null {
  if (!Array.isArray(value)) return null;
  const result = new Map<string, JsonRecord>();
  for (const entry of value) {
    const ref = useExportRef ? record(record(entry)?.export_ref) : record(entry);
    const key = endpointKey(ref?.component_id, ref?.pin_id);
    if (!ref || !key || !nonemptyString(ref.source_pointer) || result.has(key)) return null;
    result.set(key, ref);
  }
  return result;
}

function reconcilePortNets(graph: JsonRecord | null, netlist: JsonRecord | null, ports: JsonRecord | null,
    selections: JsonRecord[], pinMappings: unknown[], add: AddBlocker) {
  const netlistDigest = record(netlist?.export_source)?.sha256;
  const portDigest = record(ports?.export_source)?.sha256;
  const sameExport = sha256(netlistDigest) && sha256(portDigest) && netlistDigest === portDigest;
  if (!sameExport) {
    add('net-observation-mismatch', '/evidence/ports/export_source/sha256', 'Both observations must declare the same export digest. This is a consistency check, not source authentication.');
  }
  const invalidNames = new Set<string>();
  const owners = new Map<string, Set<string>>();
  const observeRef = (ref: JsonRecord | null, name: string) => {
    const key = endpointKey(ref?.component_id, ref?.pin_id);
    if (!key) return;
    const names = owners.get(key) ?? new Set<string>();
    names.add(name);
    owners.set(key, names);
  };
  const byName = (value: unknown, path: string, usesExportRef = false) => {
    const rows = new Map<string, {row: JsonRecord; index: number}>();
    if (!Array.isArray(value)) {
      add('net-observation-mismatch', path, 'An explicit net inventory is required.');
      return rows;
    }
    value.forEach((entry, index) => {
      const row = record(entry);
      const name = nonemptyString(row?.name);
      if (!row || !name) {
        add('net-observation-mismatch', `${path}/${index}`, 'Net identity is missing.');
        return;
      }
      for (const ref of [...array(row.pins), ...array(row.external_pins)]) observeRef(record(ref), name);
      for (const ep of array(row.selected_pins)) {
        const ref = record(ep);
        observeRef(usesExportRef ? record(ref?.export_ref) : ref, name);
      }
      if (rows.has(name)) {
        invalidNames.add(name);
        add('net-observation-mismatch', `${path}/${index}`, 'Net identity is repeated; all observations of that name are excluded.');
      } else rows.set(name, {row, index});
    });
    return rows;
  };
  const graphPath = '/evidence/netlist/export_subgraph/nets';
  const portPath = '/evidence/ports/nets';
  const graphNets = byName(graph?.nets, graphPath);
  const portNets = byName(ports?.nets, portPath, true);
  const graphUnconnected = endpoints(graph?.unconnected_pins);
  const portUnconnected = endpoints(ports?.unconnected_pins, true);
  const unconnectedKeys = new Set<string>();
  for (const ref of [...array(graph?.unconnected_pins), ...array(ports?.unconnected_pins).map(entry => record(entry)?.export_ref)]) {
    const row = record(ref);
    const key = endpointKey(row?.component_id, row?.pin_id);
    if (key) unconnectedKeys.add(key);
  }
  for (const [key, names] of owners) {
    if (unconnectedKeys.has(key)) {
      add('net-observation-mismatch', '/evidence/netlist/export_subgraph/unconnected_pins', 'An endpoint appears as both connected and unconnected; the implicated nets are excluded.');
      for (const name of names) invalidNames.add(name);
    }
    if (names.size < 2) continue;
    for (const name of names) {
      invalidNames.add(name);
      const observed = graphNets.get(name) ?? portNets.get(name)!;
      const base = graphNets.has(name) ? graphPath : portPath;
      add('net-observation-mismatch', `${base}/${observed.index}`, 'This net shares an endpoint with another net; all implicated nets are excluded.');
    }
  }
  const exportIds = new Map<string, string>();
  const selectedIds = new Set<string>();
  for (const row of selections) {
    const sourceId = nonemptyString(row.component_id);
    const exportId = nonemptyString(row.export_component_id);
    if (!sourceId || !exportId || exportIds.has(sourceId) || selectedIds.has(exportId)) {
      add('unresolved-component-bindings', '/evidence/netlist/selections', 'Selected component and export identities must be present and unique.');
    } else {
      exportIds.set(sourceId, exportId);
      selectedIds.add(exportId);
    }
  }
  const mappingByEndpoint = new Map<string, JsonRecord>();
  const mappingRows = pinMappings.map(entry => {
    const row = record(entry);
    const component = nonemptyString(row?.component_id);
    return {entry, row, id: nonemptyString(row?.pin_id),
      key: endpointKey(component && exportIds.get(component), record(row?.export_pin)?.number)};
  });
  const sourceCounts = new Map<string, number>();
  const endpointCounts = new Map<string, number>();
  for (const {id, key} of mappingRows) {
    if (id) sourceCounts.set(id, (sourceCounts.get(id) ?? 0) + 1);
    if (key) endpointCounts.set(key, (endpointCounts.get(key) ?? 0) + 1);
  }
  const reconciledPins: unknown[] = [];
  for (const {entry, row, id, key} of mappingRows) {
    if ((id && sourceCounts.get(id)! > 1) || (key && endpointCounts.get(key)! > 1)) {
      add('unresolved-pin-bindings', '/evidence/netlist/pin_mappings', 'Repeated source pin or export endpoint excludes every conflicting mapping.');
      continue;
    }
    reconciledPins.push(entry);
    if (!row || !key || !id || !record(row.source)) {
      add('unresolved-pin-bindings', '/evidence/netlist/pin_mappings', 'Each source pin needs a unique export endpoint mapping and source locator.');
    } else mappingByEndpoint.set(key, row);
  }
  const matched: JsonRecord[] = [];
  const mapped = new Set<string>();
  for (const [name, {row: graph, index}] of graphNets) {
    if (invalidNames.has(name) || !sameExport) continue;
    const observed = portNets.get(name);
    if (!observed) {
      add('net-observation-mismatch', `${graphPath}/${index}`, 'Export net has no corresponding port observation.');
      continue;
    }
    const port = observed.row;
    const path = `${portPath}/${observed.index}`;
    const all = endpoints(graph.pins);
    const selected = endpoints(graph.selected_pins);
    const external = endpoints(graph.external_pins);
    const portSelected = endpoints(port.selected_pins, true);
    const portExternal = endpoints(port.external_pins);
    if (!all || !selected?.size || !external || !portSelected || !portExternal ||
        all.size !== selected.size + external.size || !sameSet(all, new Map([...selected, ...external])) ||
        !sameSet(selected, portSelected) || !sameSet(external, portExternal) ||
        port.id !== JSON.stringify(['export-net', name]) ||
        [...selected.values()].some(ref => !selectedIds.has(String(ref.component_id))) ||
        [...external.values()].some(ref => selectedIds.has(String(ref.component_id)))) {
      add('net-observation-mismatch', path, 'Net identity and complete, disjoint selected/external endpoint sets must match.');
      continue;
    }
    const complete = array(port.selected_pins).every(entry => {
      const endpoint = record(entry);
      const ref = record(endpoint?.export_ref);
      const key = endpointKey(ref?.component_id, ref?.pin_id);
      const mapping = key && mappingByEndpoint.get(key);
      const pin = record(endpoint?.source_pin);
      const exportPin = mapping ? record(mapping.export_pin) : null;
      const exportPinSource = record(exportPin?.source);
      return mapping && exportPin?.net === name && exportPinSource?.sha256 === netlistDigest &&
        exportPinSource?.pointer === ref?.source_pointer && exportPin.connection_state === 'net-reported' &&
        endpoint?.state === 'source-pin-candidate' &&
        pin?.pin_id === mapping.pin_id && pin?.component_id === mapping.component_id &&
        stableJson(pin?.source) === stableJson(mapping.source);
    });
    if (!complete || port.source_coverage !== 'all-export-selected-pins-mapped') {
      add('incomplete-net-pin-coverage', path, 'Each selected endpoint must trace to the corresponding source pin and export net.');
      continue;
    }
    for (const key of selected.keys()) mapped.add(key);
    const boundary = external.size ? 'boundary-export' : 'internal-export';
    const classification = external.size ? 'boundary-port-candidate' : 'internal-net-candidate';
    if (graph.boundary !== boundary || port.export_boundary !== boundary || port.interface_kind !== classification) {
      add('boundary-classification-mismatch', path, 'Internal and boundary labels must agree with the external endpoint set.');
      continue;
    }
    matched.push(port);
  }
  for (const [name, {index}] of portNets) {
    if (!graphNets.has(name)) add('net-observation-mismatch', `${portPath}/${index}`, 'Port observation has no corresponding export net.');
  }
  if (!graphUnconnected || !portUnconnected || !sameSet(graphUnconnected, portUnconnected)) {
    add('net-observation-mismatch', '/evidence/ports/unconnected_pins', 'The explicit unconnected endpoint inventories must agree.');
  } else if (sameExport) {
    for (const [index, entry] of array(ports?.unconnected_pins).entries()) {
      const row = record(entry);
      const ref = record(row?.export_ref);
      const key = endpointKey(ref?.component_id, ref?.pin_id);
      const mapping = key && mappingByEndpoint.get(key);
      const exportPin = mapping ? record(mapping.export_pin) : null;
      const source = record(exportPin?.source);
      const candidates = array(row?.source_candidates);
      const candidate = record(candidates[0]);
      if (!key || owners.has(key) || !mapping || exportPin?.net !== '' || source?.sha256 !== netlistDigest ||
          source?.pointer !== ref?.source_pointer || exportPin.connection_state !== 'unconnected-reported' ||
          exportPin.intentional_nc !== 'unknown' || row?.mapping_state !== 'source-pin-candidate' ||
          row?.state !== 'unconnected-reported' || row?.intentional_nc !== 'unknown' || candidates.length !== 1 ||
          candidate?.component_id !== mapping.component_id || candidate?.pin_id !== mapping.pin_id ||
          stableJson(candidate?.source) !== stableJson(mapping.source)) {
        add('incomplete-net-pin-coverage', `/evidence/ports/unconnected_pins/${index}`, 'Unconnected endpoint must trace to the same export and source pin, with NC intent unknown.');
      } else mapped.add(key);
    }
  }
  if ([...mappingByEndpoint.keys()].some(key => !mapped.has(key))) {
    add('incomplete-net-pin-coverage', '/evidence/netlist/pin_mappings', 'A mapped source pin has no matching selected export endpoint.');
  }
  return {nets: matched, pins: reconciledPins};
}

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
  const exportSubgraph = record(netlist?.export_subgraph);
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
  const snapshot = input.source_snapshot;
  // A source-document content digest is useful provenance, but it cannot stand
  // in for the identity of the complete EPRJ3 project and its sibling files.
  for (const [value, basePath] of [
    [record(input), ''],
    [record(snapshot), '/source_snapshot'],
    [record(candidate?.source_snapshot), '/evidence/candidate/source_snapshot'],
    [record(netlist?.source_snapshot), '/evidence/netlist/source_snapshot'],
    [record(ports?.source_snapshot), '/evidence/ports/source_snapshot'],
  ] as const) {
    for (const field of incompleteProjectIdentityFields(value)) {
      add('source-identity-not-complete-project', `${basePath}/${field}`,
        'Identity scope must explicitly identify a complete EPRJ3 project snapshot.');
    }
  }
  if (!validSnapshot(snapshot)) {
    add('invalid-source-snapshot-identity', '/source_snapshot', 'Snapshot id, project id, 64-hex root SHA-256, and immutable revision are required.');
  }
  for (const [label, observation] of [['candidate', candidate], ['netlist', netlist], ['ports', ports]] as const) {
    const observed = observation?.source_snapshot;
    const path = `/evidence/${label}/source_snapshot`;
    if (!validSnapshot(observed)) {
      add('missing-source-observation-snapshot', path, 'The observation lacks an exact snapshot identity claim.');
    } else if (validSnapshot(snapshot) && !sameSnapshot(observed, snapshot)) {
      add('source-observation-snapshot-mismatch', path,
        'Observation snapshot id, project id, root digest or revision differs from the package claim.');
    }
  }
  // The byte snapshot verifier cannot attest the same-revision export or bind
  // these three derived observations to it. Caller input cannot fill this gap.
  add('source-export-revision-unverified', '/evidence/netlist/export_source', 'No trusted same-revision export binding is available to this compiler.');
  const {nets: portNets, pins: reconciledPins} = reconcilePortNets(exportSubgraph, netlist, ports, mappedComponents, pinMappings, add);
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
  const pinClaims = pinMappings.flatMap(entry => {
    const pin = record(entry);
    if (!pin) return [];
    return array(pin.contacts).flatMap(contact => {
      const row = record(contact);
      return row ? [{...row, pin_id: pin.pin_id, component_id: pin.component_id, source: pin.source, comparison: row.comparison}] : [];
    });
  });
  const conflicts: unknown[] = [
    ...array(candidate?.conflicts),
    ...array(netlist?.conflicts),
    ...array(ports?.conflicts),
    ...pinMappings.flatMap(entry => {
      const pin = record(entry);
      return pin?.name_comparison === 'different-source-claims' ? [pin] : [];
    }),
    ...pinClaims.filter(claim => claim.comparison === 'different-name-claims'),
  ];
  const unknowns: unknown[] = [
    ...array(candidate?.unknowns),
    ...array(netlist?.unknowns),
    ...array(ports?.unknowns),
    ...pinClaims.filter(claim => claim.comparison === 'unknown-wire-name' || claim.comparison === 'unmapped-export-pin'),
    ...array(candidate?.unsupported_partition_groups),
    ...array(candidate?.unresolved_page_components),
    ...array(candidate?.unresolved_page_pins),
    ...array(netlist?.unresolved_source_pins),
    ...array(record(netlist?.export_subgraph)?.unconnected_pins),
    ...array(ports?.unresolved_source_pins),
    ...array(ports?.unconnected_pins),
  ];
  if (conflicts.length) add('source-conflicts-present', '/module/conflicts', 'Input observations contain explicit conflicts; they are retained and block candidate closure.');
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
      pins: clone(reconciledPins),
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
      'Snapshot claims are compared exactly. Available byte verification cannot authenticate the export against that revision, so the package remains blocked.',
      'Component contact and ENET name/number correspondences remain source observations or candidates, not proof of electrical equivalence or complete connectivity.',
      'Internal-net and boundary-port labels are candidate classifications from the supplied export observation; hidden, unexported or unsupported topology may remain unknown.',
      'No functional recognition, device applicability, library dependency closure, pin-pad physical mapping, PCB reuse, host generation, save/reopen, DRC, simulation or engineering verification is performed.',
      'The original candidate, netlist and port observations are preserved verbatim under evidence; unknown and conflict records are never silently discarded.',
    ],
  };
}
