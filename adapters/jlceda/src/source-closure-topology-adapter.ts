import {isDeepStrictEqual as same} from 'node:util';
import {observeBlockedTopology, deriveScopedTopologyCandidate, type ScopedTopologyCandidateInput} from './scoped-topology-candidate.js';
import {validateSourceClosureInput, type SourceClosureOptions} from './source-closure-input.js';

type Json = Record<string, any>;

const object = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value);
const sha = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);

export interface SourceClosureTopologyAdapterContext {
  projection?: ScopedTopologyCandidateInput['projection'];
  topology?: ScopedTopologyCandidateInput['topology'];
  selected_page_uuid?: string;
  selected_board_uuid?: string;
  enet?: SourceClosureOptions['enet'];
  /** Independently regenerated from the captured project, host tree and ENET. */
  observed_closure_id?: string;
}

export interface SourceClosureTopologyAdapterBlocked {
  schema_version: 1;
  kind: 'jlceda-source-closure-topology-adapter';
  state: 'blocked';
  status: 'blocked';
  engineering_verified: false;
  reason_code: string;
  blockers: Array<{code: string; message: string; evidence_refs?: string[]}>;
  closure_id: string | null;
  source_project: Json | null;
  exports: Json[];
  selection: {selected_page_uuid: string | null; selected_board_uuid: string | null; primitive_ids: string[]; logical_ids: string[]};
  topology: ScopedTopologyCandidateInput['topology'] | null;
  unknowns: unknown[];
  conflicts: unknown[];
  scope: Json & {electrical_state: 'emitted-only' | 'unknown'};
  observation: ReturnType<typeof observeBlockedTopology> | null;
  candidate: null | ReturnType<typeof deriveScopedTopologyCandidate>;
}

export type SourceClosureTopologyAdapterResult = SourceClosureTopologyAdapterBlocked | {
  schema_version: 1;
  kind: 'jlceda-source-closure-topology-adapter';
  state: 'candidate';
  status: 'candidate';
  engineering_verified: false;
  reason_code: 'candidate-ready-for-independent-review';
  blockers: [];
  closure_id: string;
  source_project: Json | null;
  exports: Json[];
  selection: {selected_page_uuid: string | null; selected_board_uuid: string | null; primitive_ids: string[]; logical_ids: string[]};
  topology: ScopedTopologyCandidateInput['topology'];
  unknowns: unknown[];
  conflicts: unknown[];
  scope: {electrical_state: 'emitted-only'};
  candidate: ReturnType<typeof deriveScopedTopologyCandidate>;
};

function blocked(closure: unknown, code: string, message: string): SourceClosureTopologyAdapterBlocked {
  const row = object(closure) ? closure : undefined;
  const closureBlockers = Array.isArray(row?.blockers) ? row.blockers.filter(object).map((value: Json) => ({
    ...value,
    code: text(value.code) ? value.code : 'closure-blocker',
    message: text(value.message) ? value.message : 'Source closure is blocked',
    ...(Array.isArray(value.evidence_refs) ? {evidence_refs: value.evidence_refs.filter(text)} : {}),
  })) : [];
  return {
    schema_version: 1,
    kind: 'jlceda-source-closure-topology-adapter',
    state: 'blocked',
    status: 'blocked',
    engineering_verified: false,
    reason_code: code,
    blockers: [{code, message}, ...closureBlockers],
    closure_id: text(row?.closure_id) ? row.closure_id : null,
    source_project: object(row?.source_project) ? row.source_project : null,
    exports: Array.isArray(row?.scope?.exports) ? row.scope.exports : [],
    selection: {selected_page_uuid:null,selected_board_uuid:null,primitive_ids:[],logical_ids:[]},
    topology: null, observation: null,
    unknowns: Array.isArray(row?.unknowns) ? row.unknowns : [],
    conflicts: Array.isArray(row?.conflicts) ? row.conflicts : [],
    scope: {...(object(row?.scope) ? row.scope : {}), electrical_state: row?.scope?.electrical_state === 'emitted-only' ? 'emitted-only' : 'unknown'},
    candidate: null,
  };
}

function sourceLocator(value: unknown): ScopedTopologyCandidateInput['source_locators'][number]['locator'] | undefined {
  if (!object(value) || !text(value.path) || !sha(value.sha256) || !text(value.document_uuid) || !text(value.document_type) || !text(value.atom_id) || !Number.isInteger(value.line) || value.line <= 0) return undefined;
  return {path: value.path, sha256: value.sha256, document_uuid: value.document_uuid, document_type: value.document_type, atom_id: value.atom_id, line: value.line};
}

function compileSourceLocators(closure: Json, revision: string): ScopedTopologyCandidateInput['source_locators'] {
  return (Array.isArray(closure.primitives) ? closure.primitives : []).map((primitive: Json) => {
    const locator = sourceLocator(primitive.source_locator);
    return {primitive_id: String(primitive.primitive_id), revision, coverage: locator ? 'exact' as const : 'unknown' as const, ...(locator ? {locator} : {})};
  });
}

function compileFootprintMappings(closure: Json): ScopedTopologyCandidateInput['footprint_mapping'] {
  return (Array.isArray(closure.primitives) ? closure.primitives : []).map((primitive: Json) => {
    const footprint = primitive.identity?.footprint;
    const value = text(footprint?.value) ? footprint.value : undefined;
    // A declaration is retained as a candidate mapping. The adapter never
    // upgrades it to verified-source and never accepts a PCB locator as source.
    return {
      primitive_id: String(primitive.primitive_id),
      state: value && footprint?.state === 'observed' ? 'matching-declaration-only' as const : 'missing' as const,
      ...(value ? {footprint_id: value} : {}),
    };
  });
}

function getExport(closure: Json, context: SourceClosureTopologyAdapterContext, pageUuid: string | undefined): Json | undefined {
  const exports = closure.scope?.exports;
  if (!Array.isArray(exports) || exports.length === 0) return undefined;
  const candidates = exports.filter((row: unknown): row is Json => object(row) && (!pageUuid || row.page_uuid === pageUuid));
  if (candidates.length !== 1) return undefined;
  const row = candidates[0]!;
  const enet = context.enet;
  if (enet?.sha256 !== undefined && enet.sha256 !== row.export_hash) return undefined;
  if (enet?.project_uuid !== undefined && enet.project_uuid !== row.project_uuid) return undefined;
  if (enet?.snapshot_id !== undefined && enet.snapshot_id !== row.snapshot_id) return undefined;
  if (enet?.page_uuid !== undefined && enet.page_uuid !== row.page_uuid) return undefined;
  if (enet?.revision !== undefined && enet.revision !== row.revision) return undefined;
  if (enet?.scope !== undefined && enet.scope !== row.scope) return undefined;
  if (enet?.bytes !== undefined && enet.bytes !== row.bytes) return undefined;
  return row;
}

function invalidIdentity(closure: Json, projection: ScopedTopologyCandidateInput['projection']): {code: string; message: string} | undefined {
  const logical: Json[] = closure.logical_components;
  const logicalIds = logical.map((row: Json) => row.unique_id);
  if (logicalIds.some((id: unknown) => !text(id))) return {code: 'unresolved-logical-unit', message: 'Source closure contains a logical unit without a resolved Unique ID'};
  if (new Set(logicalIds).size !== logicalIds.length) return {code: 'duplicate-logical-id', message: 'Source closure contains duplicate logical Unique IDs'};
  const mismatch = {code: 'logical-primitive-mismatch', message: 'Logical component primitive membership is unresolved or inconsistent'};
  const remaining = new Map<string, Json>(closure.primitives.map((p: Json) => [p.primitive_id, p]));
  const selected = new Map(projection.components.filter(c => c.selected).map(c => [c.primitive_id, c]));
  const missingFootprints = new Set(closure.blockers.filter((b:Json)=>b?.code==='primitive-footprint-locator-missing')
    .map((b:Json)=>b.primitive_id));
  const links = (Array.isArray(closure.relations) ? closure.relations : []).filter((r:Json)=>r?.kind==='device-symbol');
  const seen = new Set<string>();
  for (const row of logical) {
    if (!text(row.logical_component_id) || seen.has(row.logical_component_id) || (row.state !== 'candidate' && !(closure.status==='blocked' && row.state==='conflict')) ||
        row.board !== projection.source.board_uuid || !row.primitive_ids.length || row.expected_primitive_count !== row.primitive_ids.length) return mismatch;
    seen.add(row.logical_component_id);
    const parts = new Set<string>();
    for (const id of row.primitive_ids) {
      const primitive = remaining.get(id);
      const locator = sourceLocator(primitive?.source_locator);
      if (!primitive || primitive.logical_component_id !== row.logical_component_id ||
          primitive.identity?.unique_id?.state !== 'observed' || primitive.identity.unique_id.value !== row.unique_id ||
          selected.get(id)?.unique_id?.value !== row.unique_id || !locator || locator.document_type !== 'SCH_PAGE' ||
          locator.document_uuid !== projection.source.page_uuid || locator.path !== projection.source.path ||
          locator.sha256 !== projection.source.sha256 || locator.atom_id !== id) return mismatch;
      const unit = selected.get(id)!;
      if (!unit.source || Object.entries(locator).some(([k,v]) => (unit.source as Json)[k] !== v) ||
          !text(primitive.part_id) || primitive.part_id !== unit.part_id ||
          parts.has(primitive.part_id) || !text(primitive.designator?.value) ||
          primitive.designator.value !== unit.designator?.value || !Array.isArray(unit.pins) || !unit.pins.length) return mismatch;
      parts.add(primitive.part_id);
      const symbol = primitive.identity.symbol;
      const template = row.primitive_ids.length > 1 && row.state === 'candidate';
      const matches = (claim: Json, observed: Json) => claim?.state === 'observed' && observed?.state === 'explicit' &&
        text(claim.value) && claim.value === observed.value && claim.locators?.length === 1 &&
        !!sourceLocator(claim.locators[0]?.source) && same(claim.locators, observed.claims);
      const missingSymbol = symbol?.state === 'missing' && symbol.value === null &&
        symbol.locators?.length === 0 && unit.symbol?.state === 'missing' && primitive.state === 'unresolved';
      if (!matches(primitive.identity.device, unit.device) || !matches(primitive.identity.unique_id, unit.unique_id) ||
          !matches(primitive.designator, unit.designator) || !(matches(symbol, unit.symbol) || missingSymbol)) return mismatch;
      // A DEVICE declaration cannot replace a direct page ATTR or inline instance attribute.
      const fp = primitive.identity.footprint, direct = unit.footprint;
      const attr = fp?.locators?.[0]?.source;
      const missing = closure.status === 'blocked' && missingFootprints.has(id) && primitive.state === 'unresolved' &&
        fp?.state === 'missing' && fp.value === null && same(fp.locators, []) &&
        direct?.state === 'missing' && direct.value === null && same(direct.claims, []);
      const observed = !missingFootprints.has(id) && matches(fp, direct) && Array.isArray(fp.locators) &&
        fp.locators[0].value === fp.value && attr.document_type === 'SCH_PAGE' &&
        attr.document_uuid === locator.document_uuid && attr.sha256 === locator.sha256 && attr.path === locator.path &&
        ((attr.field === '/value' && attr.atom_id !== id) ||
         (attr.field === '/attrs/Footprint' && attr.atom_id === id && attr.line === locator.line));
      if (!missing && !observed)
        return {code:'source-footprint-mismatch',message:'Direct footprint claim or missing-instance evidence differs from the source projection'};
      if (template || 'pin_basis' in primitive || 'device_symbol' in primitive || 'source_part' in primitive) {
        if (!template || primitive.pin_basis !== 'device-symbol-part' ||
            !sourceLocator(primitive.device_symbol?.source) || !same(primitive.device_symbol, unit.device_symbol) ||
            primitive.device_symbol.source.document_uuid !== primitive.identity.device.value ||
            !sourceLocator(primitive.source_part) || !same(primitive.source_part, unit.source_part) ||
            primitive.source_part.atom_id !== primitive.part_id || primitive.source_part.document_uuid !== primitive.device_symbol.value ||
            !links.some((r:Json)=>r.from_id===unit.device.value && r.to_id===unit.device_symbol?.value &&
              r.state==='observed' && same(r.source_locator,unit.device_symbol?.source)))
          return mismatch;
      }
      // Only archived, explicitly blocked multi-unit conflicts lacked template pins.
      const legacy = missingSymbol && row.state === 'conflict' && row.primitive_ids.length > 1 &&
        !primitive.pins.length && closure.blockers.some((b:Json)=>b.code==='primitive-pin-locator-missing' && b.primitive_id===id) &&
        closure.blockers.some((b:Json)=>b.code==='multiunit-identity-ambiguous' && b.logical_component_id===row.logical_component_id);
      if (!legacy) {
        const invalid = {code:'source-pin-mismatch',message:'Incomplete or conflicting source pin evidence'};
        const pins = new Map<string,typeof unit.pins[number]>();
        for (const pin of unit.pins) {
          const key = pin.source.atom_id;
          // Identical repeated projection rows stay visible as topology conflicts.
          if (pins.has(key) && !same(pins.get(key),pin)) return invalid;
          pins.set(key,pin);
        }
        for (const claim of primitive.pins) {
          const pin = pins.get(claim.pin_id);
          if (!pin || claim.state !== 'observed' || claim.net !== null || claim.intentional_nc !== 'unknown' ||
              !sourceLocator(claim.source_locator) || !same(claim.source_locator,pin.source) ||
              !matches(claim.number,pin.number) || !matches(claim.name,pin.name)) return invalid;
          pins.delete(claim.pin_id);
        }
        if (pins.size) return invalid;
      }
      remaining.delete(id);
    }
  }
  return remaining.size ? mismatch : undefined;
}

/**
 * Adapt a source closure into the topology candidate contract. This adapter
 * only maps already observed fields. It never fabricates revision, ENET,
 * locator, pin-pad, or topology evidence.
 */
export function compileScopedTopologyCandidateFromClosure(closure: unknown, context: SourceClosureTopologyAdapterContext = {}): SourceClosureTopologyAdapterResult {
  const input = object(closure) ? closure : {};
  const block = (code: string, message: string) => blocked(input, code, message);
  try {
    validateSourceClosureInput(input);
  } catch (error) {
    return blocked(null, 'source-closure-validation-failed', error instanceof Error ? error.message : String(error));
  }
  const pcbClaim=Array.isArray(input.relations)&&input.relations.some((r:Json)=>
    r?.kind==='schematic-pcb'&&r.state==='identity-candidate');
  if (context.observed_closure_id !== undefined || pcbClaim ||
      object(input.coverage) && ('page_census' in input.coverage || 'pcb_identity' in input.coverage ||
        'revision_receipt' in input.coverage)) {
    const census = input.coverage?.page_census;
    if (!object(census) || context.observed_closure_id !== input.closure_id ||
        (pcbClaim||'pcb_identity' in input.coverage)&&input.coverage.pcb_identity!=='same-board-declarations-v1' ||
        input.status !== 'blocked' || input.scope.electrical_state !== 'emitted-only' ||
        input.coverage.design_wide_coverage !== 'unverified' || census.enet_page_scope !== 'unknown' ||
        census.active_page !== context.projection?.source?.page_uuid || census.active_board !== context.projection?.source?.board_uuid ||
        !Array.isArray(census.selected) || !census.selected.length ||
        census.selected.some((row:Json)=>row?.state !== 'active-page'))
      return block('page-census-mismatch', 'Selected identities require a matching source replay across all pages');
  }
  const observationOnly = input.status === 'blocked' || input.blockers.length > 0;
  if (!context.projection || !context.topology || !Array.isArray(context.projection.components) || context.projection.components.some(c=>!object(c)))
    return block('topology-evidence-missing', 'Projection and topology evidence are both required');

  const revision = input.source_project?.revision;
  if (!text(revision) && !(observationOnly && revision === null)) return block('revision-unbound', 'Source closure does not carry an independently observed revision');
  const projectUuid = input.source_project?.project_uuid;
  const snapshotId = input.source_project?.snapshot_id;
  if (!text(projectUuid) || !text(snapshotId)) return block('revision-unbound', 'Source closure project and snapshot identity are incomplete');

  const pages = Array.isArray(input.scope?.pages) ? input.scope.pages.filter(object) : [];
  const source = context.projection.source;
  const boundPages = pages.filter((page: Json) => page.uuid === source?.page_uuid);
  const selectedPage = boundPages[0];
  if (boundPages.length !== 1 || !text(source?.page_uuid) || !text(source.board_uuid) ||
      (context.selected_page_uuid !== undefined && context.selected_page_uuid !== source.page_uuid) ||
      (context.selected_board_uuid !== undefined && context.selected_board_uuid !== source.board_uuid) ||
      !Array.isArray(input.scope.boards) || input.scope.boards.filter((b: Json)=>b?.uuid===source.board_uuid && b.state==='observed').length!==1 ||
      selectedPage.state !== 'observed' || selectedPage.locator !== source.path || !sha(selectedPage.source_hash))
    return block('revision-export-unbound', 'Selected source page or board does not match the projection');
  const exportRow = getExport(input, context, selectedPage.uuid);
  if (!exportRow || !sha(exportRow.export_hash) || exportRow.project_uuid !== projectUuid || exportRow.snapshot_id !== snapshotId || exportRow.page_uuid !== selectedPage.uuid || exportRow.revision !== revision || exportRow.scope !== 'one-emitted-enet-export')
    return block('revision-export-unbound', 'ENET export is not bound to the source project, snapshot, page and revision');
  if (exportRow.state !== 'observed' || !Number.isSafeInteger(exportRow.bytes) || exportRow.bytes <= 0 || exportRow.bytes !== context.projection.export_source?.bytes ||
      source.sha256 !== selectedPage.source_hash || context.projection.export_source.project_uuid !== projectUuid || context.projection.export_source.sha256 !== exportRow.export_hash)
    return block('revision-export-unbound', 'Projection identity does not match the source closure export binding');
  if (context.topology.project_uuid !== projectUuid || context.topology.enet_sha256 !== exportRow.export_hash)
    return block('revision-export-unbound', 'Topology identity does not match the source closure export binding');

  try {
    const identityError = invalidIdentity(input, context.projection);
    if (identityError) return block(identityError.code, identityError.message);
  } catch {
    return block('logical-primitive-mismatch', 'Malformed unit or source pin evidence');
  }
  const primitives = Array.isArray(input.primitives) ? input.primitives : [];
  const logical = Array.isArray(input.logical_components) ? input.logical_components : [];
  const selection = {selected_page_uuid:source.page_uuid,selected_board_uuid:source.board_uuid,
    primitive_ids:primitives.map((row: Json) => row.primitive_id),logical_ids:logical.map((row: Json) => row.unique_id)};
  const candidateInput = {
    projection: context.projection,
    binding: {
      project_uuid: projectUuid,
      source_revision: revision,
      source_page_sha256: selectedPage.source_hash,
      enet_sha256: exportRow.export_hash,
      enet_scope: 'one-emitted-enet-export' as const,
      design_wide_coverage: 'unverified' as const,
    },
    primitive_ids: selection.primitive_ids,
    logical_ids: selection.logical_ids,
    source_locators: revision === null ? [] : compileSourceLocators(input, revision),
    footprint_mapping: compileFootprintMappings(input),
    coverage_state: 'emitted-only' as const,
    topology: context.topology,
  };
  let candidate: ReturnType<typeof deriveScopedTopologyCandidate>;
  try {
    if (observationOnly) {
      const observation = observeBlockedTopology(candidateInput);
      const result = block('source-closure-blocked', 'Source closure is blocked. Topology is observation only.');
      return {...result, observation, selection, topology:context.topology,
        conflicts:[...result.conflicts,...observation.conflicts],unknowns:[...result.unknowns,...observation.unknown]};
    }
    candidate = deriveScopedTopologyCandidate(candidateInput);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return block('candidate-derivation-rejected', message);
  }
  if (candidate.gate.state === 'blocked') {
    const result = block('candidate-gate-blocked', 'Topology candidate remains blocked by its independent review gates');
    return {...result, candidate, selection, topology:context.topology, scope: {...result.scope, electrical_state: 'emitted-only'},
      conflicts: [...result.conflicts, ...candidate.conflicts], unknowns: [...result.unknowns, ...candidate.unknown]};
  }
  return {
    schema_version: 1,
    kind: 'jlceda-source-closure-topology-adapter',
    state: 'candidate',
    status: 'candidate',
    engineering_verified: false,
    reason_code: 'candidate-ready-for-independent-review',
    blockers: [],
    closure_id: text(input.closure_id) ? input.closure_id : '',
    source_project: object(input.source_project) ? input.source_project : null,
    exports: Array.isArray(input.scope?.exports) ? input.scope.exports : [],
    selection,
    topology: context.topology,
    unknowns: Array.isArray(input.unknowns) ? input.unknowns : [],
    conflicts: Array.isArray(input.conflicts) ? input.conflicts : [],
    scope: {electrical_state: 'emitted-only'},
    candidate,
  };
}
