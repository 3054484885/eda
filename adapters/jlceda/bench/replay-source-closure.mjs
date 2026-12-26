// Frozen RA6E2 N2 replay. Private JSON goes to stdout only.
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readSourceInput, recheckSourceInput} from '../build/source-input.js';
import {parseStrictJson} from '../build/probe.js';
import {stableJson} from '../build/project-tree.js';
import {observeNativeE5EndpointReadback} from '../build/native-e5-endpoint-readback.js';
import {compileScopedTopologyCandidateFromClosure} from '../build/source-closure-topology-adapter.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => hash(stableJson(value));
const [run, closureFile, resolvedFile] = process.argv.slice(2);
assert.equal(process.argv.length, 5, 'Expected E5 run, N1 closure and ENET resolution paths');
const root = path.resolve(run);
const sources = await Promise.all([closureFile, resolvedFile, path.join(root, 'native-endpoint-readback.json')]
  .map(file => readSourceInput(path.resolve(file), 16 * 1024 * 1024)));
const [closure, {candidate}, prior] = sources.map(s => parseStrictJson(new TextDecoder('utf8', {fatal:true}).decode(s.bytes)));
// Only byte-identical archived inputs predate the all-page check. Never infer legacy from missing fields.
const archived = new Set([
  '834fac0f6b4cde17277109de93fbd1223acd34e6590b4beee0ab036b9279ae4d',
  'a6f0f4441e52e136fad90d45395a28096d5983f42e66afb2dc3ad0706524900a',
]).has(hash(sources[0].bytes));
const current = await observeNativeE5EndpointReadback(root, prior.provenance.selected_primitive_ids, !archived);
const check = current.page_check;
if (!archived) assert.equal(check.closure_id, closure.closure_id, 'N1 differs from captured source and export');
assert.deepEqual(current.projection, prior.projection);
assert.equal(current.provenance.saved_inventory_sha256, closure.source_project.root_sha256);
assert.equal(candidate.kind, 'enet-module-candidate');
assert.equal(current.artifact.enet_sha256, candidate.source_sha256);
assert.deepEqual(candidate.selection.component_ids.toSorted(), closure.logical_components.map(c => c.unique_id).sort());
const nets = scope => candidate.nets.filter(n => n.scope === scope).map(n => ({
  raw_name:n.name,
  endpoints:[...n.selected_pins, ...n.external_pins].map(({component_id, pin_id}) => ({component_id, pin_id})),
}));
const payload = {project_uuid:current.artifact.project_uuid, enet_sha256:candidate.source_sha256,
  internal_nets:nets('internal-export'), boundary_nets:nets('boundary-export')};
assert.equal(payload.internal_nets.length + payload.boundary_nets.length, candidate.nets.length);
const topology = {...payload, digest:digest(payload)};
const result = compileScopedTopologyCandidateFromClosure(closure, {projection:current.projection, topology,
  ...(check ? {observed_closure_id:check.closure_id} : {}),
  selected_page_uuid:current.artifact.page_uuid, selected_board_uuid:current.artifact.board_uuid});
assert.equal(result.reason_code, 'source-closure-blocked', result.blockers[0]?.message);
assert.equal(result.candidate, null);
assert.deepEqual(result.blockers.slice(1), closure.blockers);
assert.equal(result.observation.components.reduce((sum,c) => sum + c.pins.length, 0), 69);
assert.deepEqual(result.observation.conflicts, []);
assert.deepEqual(result.observation.unknown.map(x => x.kind), ['boundary-locator']);
await Promise.all(sources.map(recheckSourceInput));
const [closure_sha256, resolution_sha256, readback_sha256] = sources.map(s => hash(s.bytes));
const record = {schema_version:1, kind:'m41-n2-blocked-replay',
  inputs:{closure_sha256, resolution_sha256, readback_sha256, projection_sha256:digest(current.projection),
    topology_sha256:topology.digest, inventory_sha256:current.provenance.saved_inventory_sha256},
  ...(check ? {page_check:{closure_id:check.closure_id, census:closure.coverage.page_census,
    tree_sha256:digest(check.tree), tree_summary:check.tree.summary, manifest_hints:check.tree.manifest_hint_discrepancies}} : {}),
  summary:current.pin_pad_net_candidates.summary, result};
process.stdout.write(JSON.stringify({...record, record_sha256:digest(record)}) + '\n');
