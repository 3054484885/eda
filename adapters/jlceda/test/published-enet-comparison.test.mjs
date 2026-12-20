import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { comparePublishedEnet } from '../build/published-enet-comparison.js';

const part = (id, designator, pins, symbol) => ({
  props: { 'Unique ID': id, Designator: designator, Device: 'D', Footprint: 'F', ...(symbol ? { Symbol: symbol } : {}) },
  pinInfoMap: Object.fromEntries(Object.entries(pins).map(([number, net]) => [number, { number, net, name: '' }]))
});
const enet = (components, projectId) => Buffer.from(JSON.stringify({ version: '2.0.0', projectId, components,
  designRule: {}, differentialPair: {}, netClass: {}, equalLengthNetGroup: {} }));

test('matches the scoped projection across order and project IDs without claiming authority', () => {
  const a = part('a', 'R1', { 1: '', 2: 'GND' });
  const b = part('b', 'LED1', { 1: 'GND' });
  const actual = comparePublishedEnet(enet({ a, b }, 'published'), enet({ b, a }, 'reexported'));
  assert.equal(actual.status, 'matching-projection');
  assert.equal(actual.summary.project_identity, 'different');
  assert.equal(actual.summary.matching_endpoints, 3);
  assert.equal(actual.source_authenticated, false);
  assert.equal(actual.engineering_verified, false);
  assert.notEqual(actual.published.sha256, actual.reexported.sha256);
});

test('distinguishes renamed net, absent endpoint, empty net, and changed symbol', () => {
  const actual = comparePublishedEnet(enet({ a: part('a', 'R1', { 1: '', 2: 'GND' }, 'sym1') }),
    enet({ a: part('a', 'R1', { 2: 'GND2', 3: '' }, 'sym2') }, 'id'));
  assert.equal(actual.status, 'different-projection');
  assert.equal(actual.summary.project_identity, 'unavailable');
  assert.equal(actual.summary.matching_component_identity_projections, 0);
  assert.equal(actual.summary.changed_nets, 1);
  assert.equal(actual.summary.published_only_endpoints, 1);
  assert.equal(actual.summary.reexported_only_endpoints, 1);
  assert.deepEqual(actual.differences, [
    { component: 'a', field: 'Symbol', published: 'sym1', reexported: 'sym2' },
    { component: 'a', pin: '1', field: 'net', published: '' },
    { component: 'a', pin: '2', field: 'net', published: 'GND', reexported: 'GND2' },
    { component: 'a', pin: '3', field: 'net', reexported: '' }
  ]);
});

test('rejects duplicate endpoint keys and malformed UTF-8 before comparing', () => {
  const source = enet({ a: part('a', 'R1', { 1: 'GND' }) });
  const duplicate = Buffer.from(source.toString().replace('"1":{"number"', '"1":{},"\\u0031":{"number"'));
  const invalid = comparePublishedEnet(duplicate, Buffer.from([0xc3, 0x28]));
  assert.equal(invalid.status, 'not-comparable');
  assert.deepEqual(invalid.errors, { published: 'invalid-json', reexported: 'invalid-utf8' });
  assert.equal(invalid.differences, null);
});

test('does not treat two empty exports, or same net on another component, as a match', () => {
  assert.equal(comparePublishedEnet(enet({}), enet({})).status, 'empty-projection');
  const actual = comparePublishedEnet(enet({ a: part('a', 'R1', { 1: 'GND' }) }), enet({ b: part('b', 'R1', { 1: 'GND' }) }));
  assert.equal(actual.status, 'different-projection');
  assert.equal(actual.summary.matching_endpoints, 0);
  assert.equal(actual.summary.published_only_endpoints, 1);
  assert.equal(actual.summary.reexported_only_endpoints, 1);
});

test('reports equal empty nets and missing identity fields without implying electrical connectivity', () => {
  const source = enet({ a: part('a', 'R1', { 1: '' }) });
  const actual = comparePublishedEnet(source, source);
  assert.equal(actual.status, 'matching-projection');
  assert.equal(actual.summary.matching_empty_net_endpoints, 1);
  assert.equal(actual.summary.matching_nonempty_net_endpoints, 0);
  assert.equal(actual.summary.matching_components_with_missing_identity_fields, 1);
  assert.equal(actual.engineering_verified, false);
});