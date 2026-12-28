// Run from adapters/jlceda after npm run build:
// node bench/bench-topology-selection.mjs <baseline-scoped-topology-candidate.js>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { deriveScopedTopologyCandidate as current } from '../build/scoped-topology-candidate.js';
import { stableJson } from '../build/project-tree.js';

assert(process.argv.length === 3,
  'Usage: node bench/bench-topology-selection.mjs <baseline-scoped-topology-candidate.js>');
const baselineUrl = pathToFileURL(resolve(process.argv[2]));
const currentUrl = new URL('../build/scoped-topology-candidate.js', import.meta.url);
const { deriveScopedTopologyCandidate: baseline } = await import(baselineUrl.href);
assert.equal(typeof baseline, 'function', 'Baseline must export deriveScopedTopologyCandidate');
const hash = value => createHash('sha256').update(value).digest('hex');

function fixture(count) {
  const project_uuid = 'c'.repeat(16);
  const enet_sha256 = 'b'.repeat(64);
  const source_revision = 'rev-1';
  const source = { path: 'sch/P1.esch2', sha256: 'a'.repeat(64) };
  const projection = {
    kind: 'jlceda-scoped-source-endpoint-projection',
    scope: 'explicit-selection',
    engineering_verified: false,
    source,
    export_source: { project_uuid, sha256: enet_sha256, bytes: 100 },
    coverage: { selected_unresolved_primitive_count: 0 },
    components: [],
    nets: [],
  };
  const primitive_ids = [], logical_ids = [], source_locators = [], footprint_mapping = [];
  const declarations = [
    { raw_name: 'SIG', endpoints: [{ component_id: 'c0', pin_id: '1' }, { component_id: 'c1', pin_id: '1' }] },
    { raw_name: 'GND', endpoints: [{ component_id: 'c0', pin_id: '2' }, { component_id: 'outside', pin_id: '1' }] },
  ];
  const pageAtom = atom_id => ({ ...source, document_uuid: 'page', document_type: 'SCH_PAGE', atom_id, line: 1 });
  const boundaryMapping = { component_source: pageAtom('outside'), pin_source: pageAtom('outside-1') };
  for (const [index, net] of declarations.entries()) {
    projection.nets.push({
      ...net,
      state: index === 0 ? 'internal-interconnect' : 'external-endpoints',
      endpoints: net.endpoints.map(endpoint => endpoint.component_id === 'outside'
        ? { ...endpoint, membership: 'external-mapped-page-pin', source_mapping: boundaryMapping }
        : { ...endpoint, membership: 'selected' }),
    });
  }
  for (let index = 0; index < count; index++) {
    const id = `c${index}`, primitive_id = `part-${index}`, footprint_id = `fp-${index}`;
    const namespace_id = `device-${index}`;
    const source_locator = { ...source, document_uuid: namespace_id, document_type: 'DEVICE',
      atom_id: 'META', line: 1, field: '/attributes/Footprint' };
    const pinNets = index === 0 ? ['SIG', 'GND'] : [index === 1 ? 'SIG' : ''];
    const pins = pinNets.map((net, pinIndex) => {
      const number = String(pinIndex + 1), name = `P${number}`;
      return { number: { value: number }, name: { value: name },
        source: pageAtom(`${primitive_id}-${number}`), pin_type: 'passive',
        state: 'matched-pin', enet_pin: { number, name, net },
        network_state: net ? 'reported-network' : 'unconnected-reported' };
    });
    projection.components.push({ unique_id: { value: id }, designator: { value: `U${index + 1}` },
      primitive_id, selected: true, identity_state: 'matched-identity', pin_coverage: 'exact',
      source: pageAtom(primitive_id), source_part: { atom_id: `template-${index}` },
      enet_component: { pointer: `/components/${id}` }, pins,
      footprint: { value: footprint_id }, device_footprint: { value: footprint_id, source: source_locator } });
    primitive_ids.push(primitive_id);
    logical_ids.push(id);
    source_locators.push({ primitive_id, revision: source_revision, coverage: 'exact', locator: pageAtom(primitive_id) });
    footprint_mapping.push({ primitive_id, revision: source_revision, state: 'verified-source',
      footprint_id, namespace_id, source_object_id: footprint_id, source_locator });
  }
  const topology = { project_uuid, enet_sha256, internal_nets: [declarations[0]], boundary_nets: [declarations[1]] };
  return { projection, primitive_ids, logical_ids, source_locators, footprint_mapping, coverage_state: 'emitted-only',
    topology: { ...topology, digest: hash(stableJson(topology)) },
    binding: { project_uuid, source_revision, source_page_sha256: source.sha256, enet_sha256,
      enet_scope: 'one-emitted-enet-export', design_wide_coverage: 'unverified' } };
}

const warmupRounds = 12, measuredRounds = 31;
const median = values => values.toSorted((a, b) => a - b)[measuredRounds >> 1];
const samples = [];
for (const count of [25, 200, 1000]) {
  const input = fixture(count);
  const expected = baseline(input);
  assert.equal(expected.coverage.selected_primitive_count, count);
  assert.equal(expected.gate.footprint_mapping, 'passed');
  assert.equal(expected.assessment.topology, 'consistent-with-emitted-enet');
  assert.ok(isDeepStrictEqual(current(input), expected), `Output differs for ${count} components`);
  const expectedJson = JSON.stringify(expected);
  const callsPerRound = count === 1000 ? 1 : 25;
  const ms = { baseline: [], current: [] };
  for (let round = 0; round < warmupRounds + measuredRounds; round++) {
    const order = round % 2 === 0 ? ['baseline', 'current'] : ['current', 'baseline'];
    for (const label of order) {
      const derive = label === 'baseline' ? baseline : current;
      let elapsed = 0;
      for (let call = 0; call < callsPerRound; call++) {
        const started = performance.now();
        const actual = derive(input);
        elapsed += performance.now() - started;
        assert.ok(JSON.stringify(actual) === expectedJson, `Output differs for ${count} components, ${label}, round ${round + 1}`);
      }
      if (round >= warmupRounds) ms[label].push(elapsed / callsPerRound);
    }
  }
  const baselineMs = median(ms.baseline), currentMs = median(ms.current);
  samples.push({ selected_components: count, calls_per_round: callsPerRound,
    baseline_median_ms: baselineMs, current_median_ms: currentMs, speedup: baselineMs / currentMs,
    output_sha256: hash(expectedJson) });
}
console.log(JSON.stringify({ node: process.version, workload: 'synthetic topology selection',
  baseline_js_sha256: hash(readFileSync(baselineUrl)), current_js_sha256: hash(readFileSync(currentUrl)),
  warmup_rounds: warmupRounds, measured_rounds: measuredRounds, output_byte_equal: true, samples }, null, 2));
