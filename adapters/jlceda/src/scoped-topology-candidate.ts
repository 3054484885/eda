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
  source_locators: ReadonlyArray<{primitive_id:string; coverage:'exact'|'partial'|'unknown'; locator?: {path:string; sha256:string; document_uuid:string; document_type:string; atom_id:string; line:number}}>;
  footprint_mapping: ReadonlyArray<{primitive_id:string; state:'verified-source'|'matching-declaration-only'|'missing'|'conflict'|'derived'; footprint_id?:string; source_locator?: {path:string; sha256:string; document_uuid:string; document_type:string; atom_id:string; line:number}}>;
  coverage_state: 'emitted-only'|'design-wide-verified';
  topology: {
    project_uuid: string; enet_sha256: string; digest: string;
    internal_nets: Array<{raw_name:string; endpoints:Array<{component_id:string; pin_id:string}>}>;
    boundary_nets: Array<{raw_name:string; endpoints:Array<{component_id:string; pin_id:string}>}>;
  };
}

function fail(message: string): never { throw new Error(`Topology candidate rejected: ${message}`); }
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
  if (selectedIds.length !== primitiveIds.length || selectedIds.some(id => !primitiveIds.includes(id))) fail('selected primitive set differs from binding');
  if (p.coverage.selected_unresolved_primitive_count !== 0) fail('selected primitive has unresolved identity or pin coverage');
  const logical = selected.filter(c => c.identity_state === 'matched-identity' && c.pin_coverage === 'exact');
  const observedLogical = logical.map(c => c.unique_id.value).filter((v): v is string => text(v));
  if (observedLogical.length !== logicalIds.length || observedLogical.some(id => !logicalIds.includes(id))) fail('logical component set differs from binding');
  if (new Set(observedLogical).size !== observedLogical.length) fail('logical component identity is duplicated');
  if (selected.some(c => c.identity_state !== 'matched-identity' || c.pin_coverage !== 'exact')) fail('selected component is not exact');
  const selectedLogical = new Set(logicalIds);
  const nets = p.nets.filter(n => n.endpoints.some(e => selectedLogical.has(e.component_id)));
  const internal = input.topology.internal_nets;
  const boundary = input.topology.boundary_nets;
  if (!internal.length) fail('no internal interconnect observed');
  if (!boundary.length) fail('no external boundary observed');
  const selectedPins = new Set(selected.flatMap(c => c.pins.map(pin => `${c.unique_id.value}:${pin.number.value}`)));
  for (const net of internal) for (const endpoint of net.endpoints) if (!selectedPins.has(`${endpoint.component_id}:${endpoint.pin_id}`)) fail('topology endpoint mismatch');
  const conflicts: Json[] = [];
  const unknown: Json[] = [];
  for (const c of selected) for (const pin of c.pins) {
    if (pin.state !== 'matched-pin' || pin.enet_pin === null) unknown.push({kind:'pin',primitive_id:c.primitive_id,pin:pin.number.value,state:pin.state});
    if (pin.network_state === 'unknown') unknown.push({kind:'network',primitive_id:c.primitive_id,pin:pin.number.value});
  }
  if (unknown.length) fail('selected pin or network evidence is unresolved');
  const locatorByPrimitive = new Map(input.source_locators.map(row => [row.primitive_id, row]));
  const footprintByPrimitive = new Map(input.footprint_mapping.map(row => [row.primitive_id, row]));
  const sourceLocatorRows = primitiveIds.map(id => locatorByPrimitive.get(id) ?? {primitive_id:id, coverage:'unknown' as const});
  const footprintRows = primitiveIds.map(id => footprintByPrimitive.get(id) ?? {primitive_id:id, state:'missing' as const});
  const locatorGate = sourceLocatorRows.every(row => row.coverage === 'exact' && row.locator !== undefined && row.locator.sha256 === input.binding.source_page_sha256);
  const footprintGate = footprintRows.every(row => row.state === 'verified-source' && text(row.footprint_id) && row.source_locator !== undefined);
  const coverageGate = input.coverage_state === 'design-wide-verified' && input.binding.design_wide_coverage === 'verified';
  const gateState = locatorGate && footprintGate && coverageGate ? 'ready-for-independent-review' as const : 'blocked' as const;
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
      design_wide_coverage: input.binding.design_wide_coverage,
      coverage_state: input.coverage_state,
    },
    components: logical.map(c => ({
      logical_id: c.unique_id.value!, designator: c.designator.value, primitive_ids: selected.filter(x => x.unique_id.value === c.unique_id.value).map(x => x.primitive_id),
      source: c.source, source_part: c.source_part, enet_component: c.enet_component,
      pins: c.pins.map(pin => ({number: pin.number.value, name: pin.name.value, source: pin.source, enet_pin: pin.enet_pin, network_state: pin.network_state})),
    })),
    nets: nets.map(n => ({raw_name:n.raw_name,state:n.state,endpoints:n.endpoints.map(e => ({component_id:e.component_id,pin_id:e.pin_id,source_pointer:e.source_pointer,source_mapping:e.source_mapping,membership:e.membership}))})),
    source_locators: sourceLocatorRows,
    footprint_mapping: footprintRows,
    coverage: {selected_primitive_count: selected.length, selected_logical_count: logical.length, internal_net_count: internal.length, boundary_net_count: boundary.length, design_wide_coverage: input.binding.design_wide_coverage},
    assessment: {topology: 'passed-within-emitted-enet', scope: input.binding.design_wide_coverage === 'verified' ? 'design-wide' : 'emitted-only'},
    unknown,
    conflicts,
    provenance: {projection_kind:p.kind, projection_scope:p.scope, source_sha256:p.source.sha256, enet_sha256:p.export_source.sha256, source_revision:input.binding.source_revision},
  };
}

