import {createHash} from 'node:crypto';
import type {projectScopedMultiunitEndpoints} from './scoped-multiunit-endpoints.js';

type Projection = ReturnType<typeof projectScopedMultiunitEndpoints>;
type Json = Record<string, unknown>;
const object = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && !/[\x00-\x1f\x7f]/.test(v);
const sha = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

export interface ScopedTopologyCandidateInput {
  projection: Projection;
  binding: {
    project_uuid: string;
    source_revision: string;
    source_page_sha256: string;
    enet_sha256: string;
    enet_scope: 'one-emitted-enet-export';
    design_wide_coverage: 'unverified' | 'verified';
  };
  primitive_ids: readonly string[];
  logical_ids: readonly string[];
  source_locators: ReadonlyArray<{primitive_id:string; revision?:string; coverage:'exact'|'partial'|'unknown'; locator?: {path:string; sha256:string; document_uuid:string; document_type:string; atom_id:string; line:number}}>;
  footprint_mapping: ReadonlyArray<{primitive_id:string; revision?:string; state:'verified-source'|'matching-declaration-only'|'missing'|'conflict'|'derived'; footprint_id?:string; namespace_id?:string; source_object_id?:string; source_locator?: {path:string; sha256:string; document_uuid:string; document_type:string; atom_id:string; line:number; field?:string}}>;
  coverage_state: 'emitted-only'|'design-wide-verified';
  coverage_evidence?: {kind:'complete-project-inventory'; project_uuid:string; source_revision:string; root_sha256:string; inventory_sha256:string; page_count:number; pages:Array<{path:string;sha256:string;document_uuid:string;document_type:string}>; hierarchy_complete:boolean; netlist_scope:'all-project-documents'; digest:string};
  topology: {
    project_uuid: string; enet_sha256: string; digest: string;
    internal_nets: Array<{raw_name:string; endpoints:Array<{component_id:string; pin_id:string}>}>;
    boundary_nets: Array<{raw_name:string; endpoints:Array<{component_id:string; pin_id:string}>}>;
  };
}

function fail(message: string): never { throw new Error(`Topology candidate rejected: ${message}`); }
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (object(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function digest(value: unknown): string { return createHash('sha256').update(stableJson(value)).digest('hex'); }
function unique(values: readonly string[], label: string): string[] {
  if (!Array.isArray(values) || values.length === 0 || values.some(v => !text(v))) fail(`${label} must be a nonempty string list`);
  const out = [...values];
  if (new Set(out).size !== out.length) fail(`${label} contains duplicates`);
  return out;
}
function requireIdentity(input: ScopedTopologyCandidateInput): void {
  const p = input.projection;
  if (!object(p) || p.engineering_verified !== false) fail('projection must remain observation-only');
  if (p.scope !== 'explicit-selection') fail('only explicit complete selection can become a candidate');
  if (input.binding.design_wide_coverage !== 'verified' && input.binding.design_wide_coverage !== 'unverified') fail('invalid design coverage state');
  if (!text(input.binding.project_uuid) || p.export_source.project_uuid !== input.binding.project_uuid) fail('project identity mismatch');
  if (!sha(input.binding.enet_sha256) || p.export_source.sha256 !== input.binding.enet_sha256) fail('ENET digest mismatch');
  if (!sha(input.binding.source_page_sha256) || p.source.sha256 !== input.binding.source_page_sha256) fail('source page digest mismatch');
  if (input.topology.project_uuid !== input.binding.project_uuid || input.topology.enet_sha256 !== input.binding.enet_sha256 || !sha(input.topology.digest)) fail('topology identity mismatch');
  if (!text(input.binding.source_revision)) fail('source revision is required');
  if (input.binding.enet_scope !== 'one-emitted-enet-export') fail('unsupported ENET scope');
}

/**
 * Derive a reviewable topology candidate. This is a proposal artifact only:
 * it never upgrades engineering verification and never writes an EDA project.
 */
export function deriveScopedTopologyCandidate(input: ScopedTopologyCandidateInput) {
  requireIdentity(input);
  const primitiveIds = unique(input.primitive_ids, 'primitive_ids');
  const logicalIds = unique(input.logical_ids, 'logical_ids');
  const p = input.projection;
  const selected = p.components.filter(c => c.selected);
  const selectedIds = selected.map(c => c.primitive_id);
  if (new Set(selectedIds).size !== selectedIds.length || selectedIds.length !== primitiveIds.length || selectedIds.some(id => !primitiveIds.includes(id)) || primitiveIds.some(id => !selectedIds.includes(id))) fail('selected primitive set differs from binding');
  if (p.coverage.selected_unresolved_primitive_count !== 0) fail('selected primitive has unresolved identity or pin coverage');
  const logical = selected.filter(c => c.identity_state === 'matched-identity' && c.pin_coverage === 'exact');
  const observedLogical = logical.map(c => c.unique_id.value).filter((v): v is string => text(v));
  const observedLogicalSet = new Set(observedLogical);
  if (observedLogical.length !== logical.length || observedLogical.some(id => !logicalIds.includes(id)) || observedLogicalSet.size !== logicalIds.length || logicalIds.some(id => !observedLogicalSet.has(id))) fail('logical component set differs from binding');
  if (selected.some(c => c.identity_state !== 'matched-identity' || c.pin_coverage !== 'exact')) fail('selected component is not exact');
  const selectedLogical = new Set(logicalIds);
  if (p.components.some(c => !c.selected && text(c.unique_id.value) && selectedLogical.has(c.unique_id.value))) fail('partial logical component unit selection');
  const nets = p.nets.filter(n => n.endpoints.some(e => selectedLogical.has(e.component_id)));
  const internal = input.topology.internal_nets;
  const boundary = input.topology.boundary_nets;
  if (!internal.length) fail('no internal interconnect observed');
  if (!boundary.length) fail('no external boundary observed');
  const selectedPins = new Set(selected.flatMap(c => c.pins.map(pin => `${c.unique_id.value}:${pin.number.value}`)));
  for (const net of [...internal, ...boundary]) for (const endpoint of net.endpoints) {
    const key = `${endpoint.component_id}:${endpoint.pin_id}`;
    if (selectedLogical.has(endpoint.component_id) && !selectedPins.has(key)) fail('topology endpoint mismatch');
    if (!nets.some(projected => projected.raw_name === net.raw_name && projected.endpoints.some(e => e.component_id === endpoint.component_id && e.pin_id === endpoint.pin_id &&
      (selectedLogical.has(endpoint.component_id) ? e.membership === 'selected' : e.membership !== 'selected')))) fail('topology endpoint is absent or inconsistent in projection network membership');
  }
  const conflicts: Json[] = [];
  const unknown: Json[] = [];
  for (const c of selected) for (const pin of c.pins) {
    if (pin.state !== 'matched-pin' || pin.enet_pin === null) unknown.push({kind:'pin',primitive_id:c.primitive_id,pin:pin.number.value,state:pin.state});
    if (pin.network_state === 'unknown') unknown.push({kind:'network',primitive_id:c.primitive_id,pin:pin.number.value});
  }
  if (unknown.length) fail('selected pin or network evidence is unresolved');
  const selectedPrimitiveSet = new Set(primitiveIds);
  const checkRows = (rows: ReadonlyArray<{primitive_id:string; revision?:string}>, label: string) => {
    const ids = rows.map(row => row.primitive_id);
    if (new Set(ids).size !== ids.length) fail(`${label} contains duplicate primitive rows`);
    if (ids.some(id => !selectedPrimitiveSet.has(id))) fail(`${label} contains extra primitive row`);
  };
  checkRows(input.source_locators, 'source_locators');
  checkRows(input.footprint_mapping, 'footprint_mapping');
  const locatorByPrimitive = new Map(input.source_locators.map(row => [row.primitive_id, row]));
  const footprintByPrimitive = new Map(input.footprint_mapping.map(row => [row.primitive_id, row]));
  const sourceLocatorRows = primitiveIds.map(id => locatorByPrimitive.get(id) ?? {primitive_id:id, coverage:'unknown' as const});
  const footprintRows = primitiveIds.map(id => footprintByPrimitive.get(id) ?? {primitive_id:id, state:'missing' as const});
  const sourceByPrimitive = new Map(selected.map(row => [row.primitive_id, row]));
  const validLocator = (row: typeof sourceLocatorRows[number]) => row.coverage === 'exact' && row.revision === input.binding.source_revision && row.locator !== undefined &&
    text(row.locator.path) && row.locator.path === p.source.path && sha(row.locator.sha256) && row.locator.sha256 === input.binding.source_page_sha256 &&
    text(row.locator.document_uuid) && text(row.locator.document_type) && text(row.locator.atom_id) && Number.isInteger(row.locator.line) && row.locator.line > 0 &&
    sourceByPrimitive.get(row.primitive_id)?.source.atom_id === row.locator.atom_id;
  const validFootprintLocator = (row: typeof footprintRows[number]) => {
    const component = sourceByPrimitive.get(row.primitive_id);
    const source = component?.device_footprint?.source;
    const value = component?.device_footprint?.value;
    const locator = row.source_locator;
    return locator !== undefined && object(source) && object(locator) && text(locator.path) && locator.path === source.path &&
      sha(locator.sha256) && locator.sha256 === source.sha256 && locator.sha256 === input.binding.source_page_sha256 &&
      text(locator.document_uuid) && locator.document_uuid === source.document_uuid && locator.document_type === 'DEVICE' && source.document_type === 'DEVICE' &&
      locator.atom_id === source.atom_id && locator.atom_id === 'META' && locator.field === source.field && locator.field === '/attributes/Footprint' &&
      Number.isInteger(locator.line) && locator.line === source.line && locator.line > 0 && row.namespace_id === locator.document_uuid &&
      row.source_object_id === value && row.footprint_id === value && component?.footprint?.value === value && text(value);
  };
  const locatorGate = sourceLocatorRows.every(validLocator);
  const footprintGate = footprintRows.every(row => row.state === 'verified-source' && row.revision === input.binding.source_revision &&
    row.revision === input.source_locators.find(locator => locator.primitive_id === row.primitive_id)?.revision && text(row.footprint_id) && validFootprintLocator(row));
  const coverage = input.coverage_evidence;
  const coveragePayload = coverage && {kind:coverage.kind,project_uuid:coverage.project_uuid,source_revision:coverage.source_revision,root_sha256:coverage.root_sha256,inventory_sha256:coverage.inventory_sha256,page_count:coverage.page_count,pages:coverage.pages,hierarchy_complete:coverage.hierarchy_complete,netlist_scope:coverage.netlist_scope};
  const coverageGate = input.coverage_state === 'design-wide-verified' && input.binding.design_wide_coverage === 'verified' && coverage !== undefined &&
    coverage.kind === 'complete-project-inventory' && coverage.project_uuid === input.binding.project_uuid && coverage.source_revision === input.binding.source_revision &&
    sha(coverage.root_sha256) && sha(coverage.inventory_sha256) && Number.isInteger(coverage.page_count) && coverage.page_count > 0 &&
    Array.isArray(coverage.pages) && coverage.pages.length === coverage.page_count && coverage.hierarchy_complete === true && coverage.netlist_scope === 'all-project-documents' &&
    coverage.pages.every(page => text(page.path) && sha(page.sha256) && text(page.document_uuid) && text(page.document_type)) &&
    new Set(coverage.pages.map(page => page.document_uuid)).size === coverage.pages.length && sha(coverage.digest) && coverage.digest === digest(coveragePayload);
  const pinsByLogical = new Map<string, Array<{primitive_id:string; pin:Projection['components'][number]['pins'][number]}>>();
  for (const c of logical) {
    const rows = pinsByLogical.get(c.unique_id.value!) ?? [];
    rows.push(...c.pins.map(pin => ({primitive_id:c.primitive_id,pin})));
    pinsByLogical.set(c.unique_id.value!,rows);
  }
  const duplicatePinNumbers = new Set<string>();
  for (const [logicalId,rows] of pinsByLogical) {
    const byNumber = new Map<string,typeof rows>();
    for (const row of rows) {
      const number = row.pin.number.value;
      if (!text(number)) continue;
      const group = byNumber.get(number) ?? [];
      group.push(row);
      byNumber.set(number,group);
    }
    for (const [number,group] of byNumber) if (group.length > 1) {
      duplicatePinNumbers.add(`${logicalId}:${number}`);
      conflicts.push({kind:'duplicate-logical-pin-number',logical_id:logicalId,pin_number:number,primitive_ids:group.map(row=>row.primitive_id)});
    }
  }
  const gateState = locatorGate && footprintGate && coverageGate && conflicts.length === 0 ? 'ready-for-independent-review' as const : 'blocked' as const;
  return {
    schema_version: 1 as const,
    kind: 'jlceda-scoped-topology-candidate' as const,
    state: 'candidate' as const,
    engineering_verified: false as const,
    gate: {state: gateState, source_locator: locatorGate ? 'passed' as const : 'blocked' as const, footprint_mapping: footprintGate ? 'passed' as const : 'blocked' as const, coverage: coverageGate ? 'passed' as const : 'blocked' as const},
    identity: {
      project_uuid: input.binding.project_uuid,
      source_revision: input.binding.source_revision,
      source: p.source,
      enet: {sha256: input.binding.enet_sha256, bytes: p.export_source.bytes, scope: input.binding.enet_scope},
      design_wide_coverage: coverageGate ? 'verified' as const : 'unverified' as const,
      coverage_state: coverageGate ? input.coverage_state : 'emitted-only' as const,
    },
    components: logicalIds.map(logicalId => {
      const group = logical.filter(c => c.unique_id.value === logicalId);
      if (!group.length) fail('logical component group is empty');
      const c = group[0]!;
      return {
        logical_id: c.unique_id.value!, designator: c.designator.value, primitive_ids: group.map(x => x.primitive_id),
        source: c.source, source_part: c.source_part, enet_component: c.enet_component,
        units: group.map(unit => ({primitive_id:unit.primitive_id,source:unit.source,source_part:unit.source_part,enet_component:unit.enet_component})),
        pins: group.flatMap(unit => unit.pins.map(pin => ({primitive_id:unit.primitive_id,number:pin.number.value,name:pin.name.value,source:pin.source,enet_pin:pin.enet_pin,network_state:pin.network_state,identity_conflict:duplicatePinNumbers.has(`${logicalId}:${pin.number.value}`)?'duplicate-logical-pin-number' as const:null}))),
      };
    }),
    nets: nets.map(n => ({raw_name:n.raw_name,state:n.state,endpoints:n.endpoints.map(e => ({component_id:e.component_id,pin_id:e.pin_id,source_pointer:e.source_pointer,source_mapping:e.source_mapping,membership:e.membership}))})),
    source_locators: sourceLocatorRows,
    footprint_mapping: footprintRows,
    coverage: {selected_primitive_count: selected.length, selected_logical_count: logicalIds.length, internal_net_count: internal.length, boundary_net_count: boundary.length, design_wide_coverage: coverageGate ? 'verified' : 'unverified'},
    assessment: {topology: 'passed-within-emitted-enet', scope: coverageGate ? 'design-wide' : 'emitted-only'},
    unknown,
    conflicts,
    provenance: {projection_kind:p.kind, projection_scope:p.scope, source_sha256:p.source.sha256, enet_sha256:p.export_source.sha256, source_revision:input.binding.source_revision},
  };
}

