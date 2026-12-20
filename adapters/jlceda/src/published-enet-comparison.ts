import { createHash } from 'node:crypto';
import { ENET_V2_MAX_BYTES, normalizeEnetV2 } from './enet-v2.js';

const identityKeys = ['Designator', 'Device', 'Footprint', 'Symbol'] as const;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function project(bytes: Buffer) {
  const source = { bytes: bytes.length, sha256: digest(bytes) };
  if (bytes.length > ENET_V2_MAX_BYTES) return { source, error: 'source-limit' as const };
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return { source, error: 'invalid-utf8' as const }; }
  const normalized = normalizeEnetV2(text);
  if (!normalized.graph) return { source, error: normalized.error ?? 'no-graph' };
  const raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  const projectId = typeof raw.projectId === 'string' && raw.projectId.length > 0 ? raw.projectId as string : null;
  const components = new Map(normalized.graph.components.map(c => [c.id, c]));
  return { source, projectId, components };
}

/** Compare a published export with a later export of the same view. No revision or host authority is granted here. */
export function comparePublishedEnet(expected: Buffer, observed: Buffer) {
  const a = project(expected), b = project(observed);
  const base = { schema_version: 1, kind: 'jlceda-published-enet-projection-comparison',
    published: a.source, reexported: b.source, source_authenticated: false, engineering_verified: false } as const;
  if (!a.components || !b.components) return { ...base, status: 'not-comparable' as const,
    errors: { published: a.error ?? null, reexported: b.error ?? null }, summary: null, differences: null };
  const differences: { component: string; pin?: string; field: string; published?: string; reexported?: string }[] = [];
  let matchingComponents = 0, matchingEndpoints = 0, publishedOnly = 0, reexportedOnly = 0, changedNets = 0;
  let publishedEndpoints = 0, reexportedEndpoints = 0, matchingEmptyNetEndpoints = 0, matchingComponentsWithMissingFields = 0;
  for (const id of [...new Set([...a.components.keys(), ...b.components.keys()])].sort()) {
    const left = a.components.get(id), right = b.components.get(id);
    const start = differences.length;
    if (!left || !right) differences.push({ component: id, field: 'component-presence', ...(left ? { published: 'present' } : { reexported: 'present' }) });
    else for (const field of identityKeys) {
      const l = left.props[field], r = right.props[field];
      if (l !== r) differences.push({ component: id, field, ...(l !== undefined ? { published: l } : {}), ...(r !== undefined ? { reexported: r } : {}) });
    }
    if (left && right && differences.length === start) {
      matchingComponents++;
      if (identityKeys.some(field => !left.props[field])) matchingComponentsWithMissingFields++;
    }
    const lp = new Map(left?.pins.map(p => [p.id, p.net]));
    const rp = new Map(right?.pins.map(p => [p.id, p.net]));
    publishedEndpoints += lp.size;
    reexportedEndpoints += rp.size;
    for (const pin of [...new Set([...lp.keys(), ...rp.keys()])].sort()) {
      const l = lp.get(pin), r = rp.get(pin);
      if (l !== undefined && r !== undefined && l === r) { matchingEndpoints++; if (l === '') matchingEmptyNetEndpoints++; continue; }
      if (l === undefined) reexportedOnly++;
      else if (r === undefined) publishedOnly++;
      else changedNets++;
      differences.push({ component: id, pin, field: 'net', ...(l !== undefined ? { published: l } : {}), ...(r !== undefined ? { reexported: r } : {}) });
    }
  }
  const project_identity = a.projectId === null || b.projectId === null ? 'unavailable' : a.projectId === b.projectId ? 'same' : 'different';
  const summary = { project_identity, published_components: a.components.size, reexported_components: b.components.size,
    matching_component_identity_projections: matchingComponents, matching_components_with_missing_identity_fields: matchingComponentsWithMissingFields,
    published_endpoints: publishedEndpoints, reexported_endpoints: reexportedEndpoints,
    matching_endpoints: matchingEndpoints, matching_empty_net_endpoints: matchingEmptyNetEndpoints,
    matching_nonempty_net_endpoints: matchingEndpoints - matchingEmptyNetEndpoints, published_only_endpoints: publishedOnly, reexported_only_endpoints: reexportedOnly, changed_nets: changedNets };
  const status = differences.length ? 'different-projection' : matchingEndpoints > 0 ? 'matching-projection' : 'empty-projection';
  return { ...base, status, summary, differences };
}
